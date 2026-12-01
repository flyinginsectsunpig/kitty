import type { WrappedDto } from "@kitty/api-client";
import { builtinWrapped, cardFacts, datesLabel, errorMessage, moments, wrappedRange, type WrappedPreset, type WrappedWords } from "@kitty/core";
import { File, Paths } from "expo-file-system";
import { Stack } from "expo-router";
import * as Sharing from "expo-sharing";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useAi } from "../../../../ai";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Card, Screen } from "../../../../components/Screen";
import { config } from "../../../../config";
import { useGroup } from "../../../../group/GroupContext";
import { problemMessage } from "../../../../hooks/useAction";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { font, makeStyles, radius, space, useColors } from "../../../../theme";

const PRESETS: { value: WrappedPreset; label: string }[] = [
  { value: "everything", label: "Everything" },
  { value: "thisYear", label: "This year" },
  { value: "thisMonth", label: "This month" },
  { value: "lastMonth", label: "Last month" },
];
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type Loaded = { facts: WrappedDto; words: WrappedWords };

/** Kitty Wrapped (phase 6c): the group's story for some dates, one moment at a time, and a picture to share. */
export default function WrappedScreen() {
  const styles = useStyles();
  const c = useColors();
  const ledger = useLedger();
  const ai = useAi();
  const { group } = useGroup();
  const { online } = useOffline();
  const [preset, setPreset] = useState<WrappedPreset>("everything");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [at, setAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const latest = useRef(0);
  const shownFor = useRef<string | null>(null); // which group and dates the story on screen is for

  useEffect(() => {
    const key = `${group.id}:${preset}`;
    if (shownFor.current === key) return; // this story is already up (back online after a blip): keep the place
    const request = ++latest.current; // anything still on its way is for other dates now
    shownFor.current = null;
    setLoaded(null);
    setAt(0);
    setError(null);
    if (!online) return; // nothing new can load until the connection is back
    const range = wrappedRange(preset, today());
    void (async () => {
      try {
        const r = await ledger.GET("/groups/{groupId}/wrapped", { params: { path: { groupId: group.id }, query: range } });
        if (request !== latest.current) return;
        if (!r.data) return setError(problemMessage(r.error));
        const facts = r.data;
        let words: WrappedWords = builtinWrapped(facts);
        if (!facts.empty) {
          const said = await ai.wrapped(group.id, range.from, range.to);
          if (!("error" in said)) words = said; // the AI isn't there or refused: Kitty's own lines
        }
        if (request === latest.current) {
          shownFor.current = key;
          setLoaded({ facts, words });
        }
      } catch {
        if (request === latest.current) setError(errorMessage("network")!);
      }
    })();
  }, [ledger, ai, group.id, preset, online]);

  const shown = loaded ? moments(loaded.facts, loaded.words) : [];
  const dates = loaded ? datesLabel(loaded.facts.firstOn, loaded.facts.lastOn) : "";
  const moment = shown[at];

  const share = async () => {
    if (!loaded) return;
    setSharing(true);
    setError(null);
    try {
      // Kitty's own lines for the total, the big one and the banker: each carries its number. No balances, nothing of yours.
      const facts = cardFacts(loaded.facts).map((l) => clip(l, 80));
      const response = await fetch(`${config.webUrl.replace(/\/$/, "")}/wrapped/card`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: clip(shown[0]!.line, 60), dates: clip(dates || "All time", 40), facts }),
      });
      if (!response.ok) {
        const code = ((await response.json().catch(() => null)) as { code?: string } | null)?.code;
        return setError(errorMessage(code ?? "unexpected")!);
      }
      const file = new File(Paths.cache, "kitty-wrapped.png");
      await file.write(new Uint8Array(await response.arrayBuffer()));
      await Sharing.shareAsync(file.uri, { mimeType: "image/png", dialogTitle: shown[0]!.line });
    } catch {
      setError(errorMessage("network")!);
    } finally {
      setSharing(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: "Kitty Wrapped" }} />
      <View style={styles.presets}>
        {PRESETS.map((p) => (
          <Pressable key={p.value} accessibilityRole="button" accessibilityState={{ selected: preset === p.value }}
            onPress={() => setPreset(p.value)} style={[styles.chip, preset === p.value && styles.chipOn]}>
            <Text style={styles.chipText}>{p.label}</Text>
          </Pressable>
        ))}
      </View>
      {!online && <Text style={styles.muted}>Needs a connection</Text>}
      <ErrorBanner message={error} />
      {online && !loaded && !error && <ActivityIndicator accessibilityLabel="Loading" color={c.brand600} />}
      {loaded?.facts.empty && (
        <Card>
          <Text style={styles.body}>
            {`Nothing was spent in these dates.${
              loaded.facts.excludedCount > 0
                ? ` ${loaded.facts.excludedCount} ${loaded.facts.excludedCount === 1 ? "expense has" : "expenses have"} no exchange rate yet.`
                : ""
            }`}
          </Text>
        </Card>
      )}
      {loaded && !loaded.facts.empty && moment && (
        <>
          <View accessibilityLiveRegion="polite" style={styles.story}>
            {moment.key === "title" ? (
              <>
                <Text style={styles.kicker}>KITTY WRAPPED</Text>
                <Text style={styles.title}>{moment.line}</Text>
                {!!dates && <Text style={styles.dates}>{dates}</Text>}
                {loaded.facts.excludedCount > 0 && (
                  <Text style={styles.note}>
                    {loaded.facts.excludedCount} older {loaded.facts.excludedCount === 1 ? "expense has" : "expenses have"} no exchange rate yet, so{" "}
                    {loaded.facts.excludedCount === 1 ? "it isn't" : "they aren't"} counted.
                  </Text>
                )}
              </>
            ) : (
              <>
                {!!moment.figure && <Text style={styles.figure}>{moment.figure}</Text>}
                <Text style={styles.line}>{moment.line}</Text>
              </>
            )}
          </View>
          <View style={styles.nav}>
            <Button title="Back" variant="secondary" disabled={at === 0} onPress={() => setAt((i) => Math.max(0, i - 1))} />
            <Text style={styles.muted}>{`${at + 1} of ${shown.length}`}</Text>
            <Button title="Next" disabled={at === shown.length - 1} onPress={() => setAt((i) => Math.min(shown.length - 1, i + 1))} />
          </View>
          <Button title="Share" variant="secondary" busy={sharing} onPress={() => void share()} />
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  presets: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { borderWidth: 1, borderColor: c.border, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: space.xs },
  chipOn: { borderColor: c.brand600, backgroundColor: c.brand50 },
  chipText: { fontSize: font.sm, color: c.text },
  story: { minHeight: 240, justifyContent: "center", gap: space.sm, padding: space.xl, borderRadius: radius.card, backgroundColor: c.brand600 },
  kicker: { fontSize: 12, fontWeight: "600", letterSpacing: 2, color: c.onBrand, opacity: 0.85 },
  title: { fontSize: 28, fontWeight: "800", color: c.onBrand },
  dates: { fontSize: font.sm, color: c.onBrand, opacity: 0.9 },
  note: { fontSize: 12, color: c.onBrand, opacity: 0.85 },
  figure: { fontSize: font.title, fontWeight: "800", color: c.onBrand },
  line: { fontSize: font.lg, fontWeight: "600", color: c.onBrand },
  nav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md },
  body: { fontSize: font.sm, color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
}));
