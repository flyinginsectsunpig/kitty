import type { LedgerProblem, SpinDto, SpinPreviewDto } from "@kitty/api-client";
import { errorMessage, highlightSteps, keepSpinKey, percentages, ticketsLabel } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { Link, Stack } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../../components/Button";
import { Checkbox } from "../../../../components/Checkbox";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Card, Screen } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { problemMessage } from "../../../../hooks/useAction";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { colors, font, radius, space } from "../../../../theme";

type Mode = "equal" | "weighted";

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: "equal", label: "Equal", hint: "Everyone has the same chance." },
  { value: "weighted", label: "Weighted", hint: "Whoever owes the most is likelier to pay." },
];
const STEP_MS = 120;
const STEPS = 16;
const HOLD_MS = 600; // the winner stays lit for a moment before the result shows

const codeOf = (error: unknown) => (error as LedgerProblem | undefined)?.code;

/**
 * "Who pays?" (phase 6b): pick who's at the table and how, see the chances the ledger will use, spin. The ledger
 * picks the winner and records it; the highlight that steps through the names only shows a result already chosen.
 */
export default function RouletteScreen() {
  const ledger = useLedger();
  const { group, me, reload } = useGroup();
  const { online } = useOffline();
  const members = group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }));
  const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? "Someone";

  const [mode, setMode] = useState<Mode>("equal");
  const [inIt, setInIt] = useState<string[]>(members.map((m) => m.id));
  const [preview, setPreview] = useState<SpinPreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null); // the chances' own, cleared when they load
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<SpinDto | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const key = useRef(randomUUID());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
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
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const stopHighlight = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setHighlight(null);
    setRevealing(false);
  };

  const changed = (next: { mode?: Mode; inIt?: string[] }) => {
    stopHighlight();
    setResult(null);
    setError(null);
    setNotice(null);
    if (next.mode) setMode(next.mode);
    if (next.inIt) setInIt(next.inIt);
  };

  const reveal = async (s: SpinDto) => {
    if (await AccessibilityInfo.isReduceMotionEnabled()) return setResult(s);
    // Step down the list as it's shown and stop on the winner the ledger already picked; hold it, then say so.
    const order = members.map((m) => m.id).filter((id) => s.entries.some((e) => e.memberId === id));
    const steps = highlightSteps(order, s.winnerMemberId, Math.floor(Math.random() * order.length), STEPS);
    setRevealing(true);
    steps.forEach((id, i) => timers.current.push(setTimeout(() => setHighlight(id), i * STEP_MS)));
    timers.current.push(
      setTimeout(() => {
        setHighlight(null);
        setRevealing(false);
        setResult(s);
      }, (steps.length - 1) * STEP_MS + HOLD_MS),
    );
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
  const winner = result ? nameOf(result.winnerMemberId) : null;
  const locked = busy || revealing; // nothing changes while a spin is on its way or being shown

  return (
    <Screen>
      <Stack.Screen options={{ title: "Who pays?" }} />
      <Text style={styles.muted}>Kitty picks someone at random. Everyone in the group sees the result.</Text>
      <Card>
        <View accessibilityRole="radiogroup" style={styles.modes}>
          {MODES.map((m) => (
            <Pressable key={m.value} accessibilityRole="radio" accessibilityState={{ checked: mode === m.value, disabled: locked }} disabled={locked}
              onPress={() => changed({ mode: m.value })} style={[styles.mode, mode === m.value && styles.modeOn]}>
              <Text style={styles.body}>{m.label}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.small}>{MODES.find((m) => m.value === mode)!.hint}</Text>
      </Card>
      <Card>
        <Text style={styles.h2}>Who&apos;s at the table</Text>
        {members.map((m) => (
          <View key={m.id} style={[styles.person, highlight === m.id && styles.lit]}>
            <Checkbox label={m.displayName} checked={inIt.includes(m.id)} disabled={locked}
              onChange={(on) => changed({ inIt: on ? [...inIt, m.id] : inIt.filter((id) => id !== m.id) })} />
          </View>
        ))}
        {!enough && <Text style={styles.small}>Pick at least two people.</Text>}
      </Card>
      {preview && enough && (
        <Card>
          <Text style={styles.h2}>Chances</Text>
          {preview.entries.map((e, i) => (
            <Text key={e.memberId} style={styles.body}>{ticketsLabel({ displayName: nameOf(e.memberId), tickets: e.tickets }, shares[i]!)}</Text>
          ))}
        </Card>
      )}
      {notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
      <ErrorBanner message={error ?? previewError} />
      <Button title="Spin" onPress={() => void spin()} busy={busy} disabled={!online || !enough || !preview || locked} />
      {!online && <Text style={styles.muted}>Needs a connection</Text>}
      {result && winner && (
        <Card>
          <Text accessibilityLiveRegion="polite" style={styles.result}>{winner === "You" ? "You pay." : `${winner} pays.`}</Text>
          <Link href={`/groups/${group.id}/expenses/new?payer=${result.winnerMemberId}`} asChild>
            <Button title={`Add the bill, paid by ${winner === "You" ? "you" : winner}`} variant="secondary" onPress={() => {}} />
          </Link>
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  modes: { flexDirection: "row", gap: space.xs, backgroundColor: colors.border, borderRadius: radius.field, padding: space.xs },
  mode: { flex: 1, alignItems: "center", paddingVertical: space.sm, borderRadius: radius.field },
  modeOn: { backgroundColor: colors.card },
  person: { borderRadius: radius.field, paddingHorizontal: space.xs },
  lit: { backgroundColor: colors.brand100 },
  h2: { fontSize: font.lg, fontWeight: "600", color: colors.text },
  body: { fontSize: font.sm, color: colors.text },
  small: { fontSize: 12, color: colors.muted },
  muted: { fontSize: font.sm, color: colors.muted },
  notice: { fontSize: font.sm, color: colors.text, backgroundColor: "#fef3c7", padding: space.md, borderRadius: radius.field },
  result: { fontSize: 24, fontWeight: "700", color: colors.text, textAlign: "center" },
});
