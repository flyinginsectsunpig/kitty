import AsyncStorage from "@react-native-async-storage/async-storage";
import type { BillLineDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { Link, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { OfflineNote } from "../../../components/OfflineNote";
import { Card, LoadState, Screen } from "../../../components/Screen";
import { usePullToRefresh } from "../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { dayMonth } from "../../../lib/day-month";
import { CatArt } from "../../../mascot/CatArt";
import { useOffline } from "../../../offline/OfflineProvider";
import { BillRow } from "../../../personal/BillRow";
import { personalTotals } from "../../../personal/totals";
import { ordinal } from "../../../personal/payday";
import { usePersonal } from "../../../personal/usePersonal";
import { font, makeStyles, space } from "../../../theme";

const promptKey = (userKey: string) => `kitty.personal.payPromptDismissed.${userKey}`;

/**
 * The Personal tab: this pay period's bills (rent, electricity, subscriptions) with a tick for paid, and your pay. Private
 * to you. Opens offline from the last copy; changes need a connection.
 */
export default function PersonalScreen() {
  const styles = useStyles();
  const router = useRouter();
  const ledger = useLedger();
  const { online, userKey, syncNow } = useOffline();
  const { personal, groups, main, ready } = usePersonal();
  const pull = usePullToRefresh(() => syncNow().finally(() => Promise.all([personal.reload(), groups.reload()])));
  useReloadOnReturn(personal.reload); // back from adding, editing or paying a bill, or setting pay
  const [promptOff, setPromptOff] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(new Set<string>()); // bills with a tick on its way: a second tap waits for the first
  const [, setSavingVersion] = useState(0);

  useEffect(() => {
    if (userKey) void AsyncStorage.getItem(promptKey(userKey)).then((v) => setPromptOff(v === "true"));
  }, [userKey]);

  async function toggle(b: BillLineDto) {
    if (!b.paid && b.varies) {
      router.push({ pathname: "/bills/paid", params: { id: b.id, dueOn: b.dueOn, name: b.name, expected: String(b.expectedMinor), currency: b.currency } });
      return;
    }
    if (saving.current.has(b.id)) return;
    saving.current.add(b.id);
    setSavingVersion((v) => v + 1);
    // Untick under the date the tick is stored at: it differs from dueOn after the bill's day was changed.
    const path = { params: { path: { billId: b.id, dueOn: b.paid ? (b.paidDueOn ?? b.dueOn) : b.dueOn } }, headers: { "Idempotency-Key": randomUUID() } };
    setError(null);
    try {
      const r = b.paid
        ? await ledger.DELETE("/me/bills/{billId}/payments/{dueOn}", path)
        : await ledger.PUT("/me/bills/{billId}/payments/{dueOn}", { ...path, body: { actualMinor: b.expectedMinor } });
      if (!r.response.ok) setError("Couldn't save that. Try again.");
    } catch {
      setError("Couldn't reach Kitty. Check your connection and try again.");
    }
    await personal.reload();
    saving.current.delete(b.id);
    setSavingVersion((v) => v + 1);
  }

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      {personal.offlineSince !== null && <OfflineNote since={personal.offlineSince} />}
      <ErrorBanner message={error} />
      <LoadState state={personal}>
        {(p) => {
          if (p.bills.length === 0 && p.later.length === 0) {
            return (
              <View style={styles.empty}>
                <View testID="empty-cat" style={styles.cat}>
                  <CatArt layer="asleep" width={140} crop />
                </View>
                <Text style={styles.title}>Add your first bill</Text>
                <Text style={styles.lead}>Rent, electricity, subscriptions: what you pay each month, so Kitty can show what's left of your pay.</Text>
                <AddBill online={online} />
              </View>
            );
          }
          const t = personalTotals(p, main);
          return (
            <>
              <Text style={styles.period}>{`${dayMonth(p.period.start)} – ${dayMonth(p.period.end)}`}</Text>
              {!p.pay && !promptOff && (
                <Card>
                  <Text style={styles.heading}>Add your monthly pay to see what's left</Text>
                  <Link href="/pay" asChild>
                    <Button title="Add your pay" onPress={() => {}} disabled={!online} />
                  </Link>
                  <Button
                    title="Not now"
                    variant="secondary"
                    onPress={() => {
                      setPromptOff(true);
                      if (userKey) void AsyncStorage.setItem(promptKey(userKey), "true");
                    }}
                  />
                </Card>
              )}
              <Link href="/pay" asChild>
                <Pressable accessibilityRole="link" accessibilityLabel={p.pay ? "Edit your pay" : "Add your pay"}>
                  <Card>
                    <View style={styles.between}>
                      <View>
                        <Text style={styles.body}>Your pay</Text>
                        {p.pay && ready && p.pay.currency !== main && <Text style={styles.muted}>{`Not counted: ${p.pay.currency}`}</Text>}
                      </View>
                      <Text style={styles.muted}>{p.pay ? `${formatMoney(p.pay.payMinor, p.pay.currency)} on the ${ordinal(p.pay.payday)}` : "Not set"}</Text>
                    </View>
                  </Card>
                </Pressable>
              </Link>
              {p.bills.map((b) => (
                <BillRow key={b.id} bill={b} counted={b.currency === main} disabled={!online || saving.current.has(b.id)} onToggle={() => void toggle(b)} />
              ))}
              <Text style={styles.totals}>{`Bills this period ${formatMoney(t.committed, main)} · still to pay ${formatMoney(t.unpaid, main)}`}</Text>
              {p.later.length > 0 && (
                <>
                  <Text style={styles.heading}>Later</Text>
                  {p.later.map((b) => (
                    <BillRow key={b.id} bill={b} counted={b.currency === main} later />
                  ))}
                </>
              )}
              <AddBill online={online} />
            </>
          );
        }}
      </LoadState>
    </Screen>
  );
}

function AddBill({ online }: { online: boolean }) {
  const styles = useStyles();
  return (
    <>
      <Link href="/bills/new" asChild>
        <Button title="Add a bill" disabled={!online} onPress={() => {}} />
      </Link>
      {!online && <Text style={styles.muted}>Needs a connection</Text>}
    </>
  );
}

const useStyles = makeStyles((c) => ({
  empty: { alignItems: "stretch", gap: space.md },
  cat: { alignItems: "center", marginVertical: space.md },
  title: { fontSize: font.xl, fontWeight: "700", color: c.text, textAlign: "center" },
  lead: { fontSize: font.base, color: c.muted, textAlign: "center", marginBottom: space.sm },
  period: { fontSize: font.sm, color: c.muted },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  between: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  body: { fontSize: font.base, color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  totals: { fontSize: font.sm, color: c.muted, textAlign: "center" },
}));
