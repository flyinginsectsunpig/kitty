import type { LedgerProblem, SpinDto, SpinPreviewDto } from "@kitty/api-client";
import { errorMessage, keepSpinKey, percentages } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { Link } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { BandPage } from "../../../../components/BandPage";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { useGroup } from "../../../../group/GroupContext";
import { useBand } from "../../../../groups/colour";
import { problemMessage } from "../../../../hooks/useAction";
import { useGoBack } from "../../../../hooks/useGoBack";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { font, makeStyles, radius, space } from "../../../../theme";
import { BAG_HEIGHT, Draw, SCENE_HEIGHT, type FishInfo } from "../../../../who-pays/Draw";
import { NamedFish } from "../../../../who-pays/NamedFish";
import { fishColour, fishLayout, fishSpots } from "../../../../who-pays/fish";

type Mode = "equal" | "weighted";

const MODES: { value: Mode; label: string; hint: string | null }[] = [
  { value: "equal", label: "Same chance", hint: null },
  { value: "weighted", label: "By what's owed", hint: "Whoever owes the most is likelier to pay." },
];
const ROWS = 3.5; // of fish in sight when there are too many for the screen: the half says there are more

const codeOf = (error: unknown) => (error as LedgerProblem | undefined)?.code;

/**
 * "Who pays?" (phase 6b): everyone's a fish with their chance on it. Pick who's in and how, then draw a name from the
 * bag. The ledger picks the winner and records it; the cat only brings up a name already chosen.
 */
export default function RouletteScreen() {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const ledger = useLedger();
  const { group, me, reload } = useGroup();
  const { online } = useOffline();
  const band = useBand(group.id).band;
  const goBack = useGoBack(`/groups/${group.id}`);
  const members = group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }));
  const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? "Someone";

  const [mode, setMode] = useState<Mode>("equal");
  const [inIt, setInIt] = useState<string[]>(members.map((m) => m.id));
  const [preview, setPreview] = useState<SpinPreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null); // the chances' own, cleared when they load
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<SpinDto | null>(null);
  const [drawing, setDrawing] = useState<SpinDto | null>(null); // saved, and on its way out of the bag
  const [busy, setBusy] = useState(false);
  const scrolled = useRef(0); // how far down the fish are, when there are too many for the screen
  const key = useRef(randomUUID());
  const here = useRef(true);
  const latest = useRef(0); // only the newest preview request may set the chances

  const ids = members.map((m) => m.id).filter((id) => inIt.includes(id));
  const enough = ids.length >= 2;
  const idsKey = ids.join(",");

  const load = useCallback(async () => {
    const request = ++latest.current;
    setPreview(null);
    setPreviewError(null);
    if (!online || ids.length < 2) return;
    try {
      const r = await ledger.GET("/groups/{groupId}/spins/preview", { params: { path: { groupId: group.id }, query: { mode, memberIds: ids } } });
      if (request !== latest.current) return; // a newer choice of people or mode is on its way
      if (r.data) {
        setPreview(r.data);
        setPreviewError(null);
      } else {
        setPreviewError(problemMessage(r.error));
        if (codeOf(r.error) === "member_not_in_group") void reload(); // the people changed: fresh list, then chances
      }
    } catch {
      if (request === latest.current) setPreviewError(errorMessage("network")!);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, group.id, mode, idsKey, online, reload]);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  const changed = (next: { mode?: Mode; inIt?: string[] }) => {
    setResult(null);
    setError(null);
    setNotice(null);
    if (next.mode) setMode(next.mode);
    if (next.inIt) setInIt(next.inIt);
  };

  const told = useRef<string | null>(null); // the draw last announced: a tap can land just as it ends by itself
  const finish = (s: SpinDto) => {
    if (!here.current || told.current === s.id) return;
    told.current = s.id;
    setDrawing(null);
    setResult(s);
    AccessibilityInfo.announceForAccessibility(whoPays(nameOf(s.winnerMemberId)));
  };
  const reveal = async (s: SpinDto) => {
    if (await AccessibilityInfo.isReduceMotionEnabled()) finish(s);
    else setDrawing(s);
  };
  const again = () => {
    changed({});
    void load();
  };

  const spin = async () => {
    if (!preview || !enough || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setResult(null);
    try {
      const r = await ledger.POST("/groups/{groupId}/spins", {
        params: { path: { groupId: group.id } },
        body: {
          id: key.current,
          mode,
          memberIds: preview.entries.map((e) => e.memberId),
          expectedTickets: preview.entries.map((e) => ({ memberId: e.memberId, tickets: e.tickets })),
        },
        headers: { "Idempotency-Key": key.current },
      });
      const code = codeOf(r.error);
      if (!keepSpinKey(r.response.status, code)) key.current = randomUUID();
      if (r.data) return void (await reveal(r.data));
      if (code === "chances_changed") {
        setNotice(errorMessage("chances_changed")!);
        return void (await load());
      }
      setError(problemMessage(r.error));
      if (code === "member_not_in_group") void reload().then(load); // the people may have changed: fresh list, fresh chances
    } catch {
      setError(errorMessage("network")!); // no answer: keep the key, so a retry replays rather than spins again
    } finally {
      setBusy(false);
    }
  };

  const shares = preview ? percentages(preview.entries.map((e) => e.tickets)) : [];
  const chances = new Map(preview && enough ? preview.entries.map((e, i) => [e.memberId, shares[i]!]) : []);
  const winner = result ? nameOf(result.winnerMemberId) : null;
  const locked = busy || drawing !== null; // nothing changes while a spin is on its way or being shown
  const shown = drawing ?? result;

  const { small, scrolls } = fishLayout(members.length);
  const { spots, fish: size, row, height: allFish } = fishSpots(members.length, width);
  const fishHeight = scrolls ? ROWS * row : allFish;
  const height = Math.max(SCENE_HEIGHT, TOP + fishHeight + BAG_HEIGHT);
  const others = members.filter((m) => m.id !== me.id);
  const fish = members.map((m, i): FishInfo => {
    const chance = chances.get(m.id);
    const y = spots[i]!.y - (scrolls ? scrolled.current : 0);
    const hidden = y <= -size.height / 2 || y >= fishHeight + size.height / 2;
    return {
      id: m.id,
      name: m.displayName,
      chance: chance === undefined ? undefined : `${chance}%`,
      colour: fishColour(others.findIndex((o) => o.id === m.id), m.id === me.id),
      out: !(shown ? shown.entries.some((e) => e.memberId === m.id) : inIt.includes(m.id)),
      x: spots[i]!.x,
      y: TOP + (hidden ? Math.max(0, Math.min(fishHeight, y)) : y),
      hidden,
    };
  });
  const school = fish.map((f, i) => (
    <Pressable
      key={f.id}
      accessibilityRole="checkbox"
      accessibilityLabel={f.out ? `${f.name}, not in the draw` : f.chance ? `${f.name}, ${chances.get(f.id)} percent, in the draw` : `${f.name}, in the draw`}
      accessibilityState={{ checked: !f.out, disabled: locked }}
      disabled={locked}
      onPress={() => changed({ inIt: f.out ? [...inIt, f.id] : inIt.filter((id) => id !== f.id) })}
      style={[styles.fish, { left: spots[i]!.x - size.width / 2, top: spots[i]!.y - size.height / 2 }]}
    >
      <NamedFish name={f.name} chance={f.out ? undefined : f.chance} colour={f.colour} out={f.out} small={small} {...size} />
    </Pressable>
  ));

  return (
    <View style={styles.page}>
      <BandPage
        band={band}
        title="Who pays?"
        onBack={goBack}
        scroll={false}
        footer={
          result && winner ? (
            <>
              <Link href={`/groups/${group.id}/expenses/new?payer=${result.winnerMemberId}`} asChild>
                <Button title={`Add the bill, paid by ${winner === "You" ? "you" : winner}`} onPress={() => {}} />
              </Link>
              <Button title="Go again" variant="secondary" onPress={again} />
            </>
          ) : (
            <>
              <Button title="Draw a name" accessibilityLabel="Draw a name" onPress={() => void spin()} busy={locked} disabled={!online || !enough || !preview} />
              {!online && <Text style={styles.hint}>Needs a connection</Text>}
            </>
          )
        }
      >
        <ScrollView style={styles.page}>
          <View style={{ height, backgroundColor: band }}>
            <Draw fish={fish} winnerId={shown?.winnerMemberId ?? null} phase={drawing ? "drawing" : result ? "over" : "rest"} small={small} size={size} width={width} height={height}
              onDone={() => drawing && finish(drawing)} />
            {!shown &&
              (scrolls ? (
                <ScrollView nestedScrollEnabled style={[styles.school, { height: fishHeight }]} contentContainerStyle={{ height: allFish }}
                  contentOffset={{ x: 0, y: scrolled.current }} scrollEventThrottle={16} onScroll={(e) => void (scrolled.current = e.nativeEvent.contentOffset.y)}>
                  {school}
                </ScrollView>
              ) : (
                <View style={[styles.school, { height: fishHeight }]}>{school}</View>
              ))}
          </View>
          <View style={styles.under}>
            {result && winner ? (
              <>
                <Text style={styles.result}>{whoPays(winner)}</Text>
                <Text style={styles.hint}>Everyone in the group can see this.</Text>
              </>
            ) : (
              <View style={[styles.ask, drawing && styles.away]}>
                <View accessibilityRole="radiogroup" style={styles.modes}>
                  {MODES.map((m) => (
                    <Pressable key={m.value} accessibilityRole="radio" accessibilityState={{ checked: mode === m.value, disabled: locked }} disabled={locked}
                      onPress={() => changed({ mode: m.value })} style={[styles.mode, mode === m.value && styles.modeOn]}>
                      <Text style={[styles.modeText, mode === m.value && styles.modeTextOn]}>{m.label}</Text>
                    </Pressable>
                  ))}
                </View>
                {MODES.map((m) => m.value === mode && m.hint && <Text key={m.value} style={styles.hint}>{m.hint}</Text>)}
                <Text style={styles.hint}>{enough ? "Tap someone to leave them out." : "Pick at least two people."}</Text>
              </View>
            )}
            {notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
            <ErrorBanner message={error ?? previewError} />
          </View>
        </ScrollView>
      </BandPage>
      {drawing && (
        <Pressable testID="draw" style={StyleSheet.absoluteFill} onPress={() => finish(drawing)} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden />
      )}
    </View>
  );
}

const TOP = space.lg; // above the first fish, so its tail has room when it's thrown
const whoPays = (name: string) => (name === "You" ? "You pay." : `${name} pays.`);

const useStyles = makeStyles((c) => ({
  page: { flex: 1 },
  school: { position: "absolute", left: 0, right: 0, top: TOP },
  fish: { position: "absolute" },
  under: { padding: space.lg, gap: space.md },
  ask: { gap: space.sm },
  away: { opacity: 0 },
  modes: { flexDirection: "row", gap: space.xs, backgroundColor: c.track, borderRadius: radius.field, padding: space.xs },
  mode: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xs, borderRadius: radius.field - 3 },
  modeOn: { backgroundColor: c.card },
  modeText: { fontSize: font.sm, fontWeight: "600", color: c.muted, textAlign: "center" },
  modeTextOn: { color: c.text },
  hint: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  notice: { fontSize: font.sm, color: c.text, backgroundColor: c.warnBg, padding: space.md, borderRadius: radius.field },
  result: { fontSize: font.title, fontWeight: "700", color: c.text, textAlign: "center" },
}));
