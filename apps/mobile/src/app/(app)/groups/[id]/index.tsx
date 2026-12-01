import type { BalancesDto, ExpenseDto } from "@kitty/api-client";
import { describeSchedule, errorMessage, expenseAmounts } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ActionTile } from "../../../../components/ActionTile";
import { BalanceSummary } from "../../../../components/BalanceSummary";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { GroupNav } from "../../../../components/GroupNav";
import { PlainEntry } from "../../../../components/PlainEntry";
import { Card, LoadState, Screen } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { problemMessage } from "../../../../hooks/useAction";
import { useCachedLoad } from "../../../../hooks/useCachedLoad";
import { OfflineNote } from "../../../../components/OfflineNote";
import { WaitingToSync } from "../../../../components/WaitingToSync";
import { useOffline } from "../../../../offline/OfflineProvider";
import { useReloadOnReturn } from "../../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../../ledger";
import { friendlyDay, localToday } from "../../../../lib/day-month";
import { font, makeStyles, space } from "../../../../theme";

const PAGE = 30;

const pageKey = (items: ExpenseDto[]) => items.map((e) => `${e.id}:${e.version}`).join(",");

export default function GroupOverview() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const groupId = group.id;
  const { online, pendingFor, syncNow } = useOffline();
  const path = { params: { path: { groupId } } };
  const state = useCachedLoad(`group-home:${groupId}`, async () => {
    const [balances, tables, first, recurring] = await Promise.all([
      ledger.GET("/groups/{groupId}/balances", path),
      ledger.GET("/groups/{groupId}/table-sessions", path),
      ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { limit: PAGE } } }),
      ledger.GET("/groups/{groupId}/recurring", path),
    ]);
    for (const r of [balances, tables, first, recurring]) if (r.data === undefined) return { ...r, data: undefined };
    return { ...balances, data: { balances: balances.data!, tables: tables.data!, first: first.data!, recurring: recurring.data! } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, groupId]);

  useReloadOnReturn(state.reload); // back from adding or editing an expense: show the change

  return (
    <Screen onRefresh={() => void syncNow().finally(() => void state.reload())} refreshing={state.loading && state.data !== null}>
      <GroupNav groupId={groupId} active="" />
      {state.offlineSince !== null && <OfflineNote since={state.offlineSince} />}
      {state.data && <BalanceSummary balances={state.data.balances} meId={me.id} />}
      <View style={styles.actions}>
        <Link href={`/groups/${groupId}/expenses/new`} asChild>
          <Button title="Add an expense" onPress={() => {}} />
        </Link>
        <View style={styles.tiles}>
          <Link href={`/groups/${groupId}/table/new`} asChild>
            <ActionTile glyph="🧾" label="At the table" accessibilityLabel="Split a bill at the table" disabled={!online} />
          </Link>
          <Link href={`/groups/${groupId}/roulette`} asChild>
            <ActionTile glyph="🎲" label="Who pays?" accessibilityLabel="Who pays?" disabled={!online} />
          </Link>
          <Link href={`/groups/${groupId}/wrapped`} asChild>
            <ActionTile glyph="🎁" label="Wrapped" accessibilityLabel="Kitty Wrapped" disabled={!online} />
          </Link>
        </View>
        {!online && <Text style={styles.muted}>Needs a connection</Text>}
      </View>
      <PlainEntry groupId={groupId} offline={!online} onChanged={() => void state.reload()} />
      <WaitingToSync items={pendingFor(groupId)} />
      <LoadState state={state}>
        {({ balances, tables, first, recurring }) => (
          <>
            {tables.length > 0 && (
              <View style={styles.section}>
                <Text style={styles.h2}>Bills being split</Text>
                {tables.map((t) => (
                  <Link key={t.id} href={`/groups/${groupId}/table/${t.id}`} asChild>
                    <Pressable accessibilityRole="link">
                      <Card>
                        <Text style={styles.name}>{t.title}</Text>
                        <Text style={styles.muted}>
                          {t.status === "locked" ? "locked" : "open"} · {t.hostedByMe ? "you're hosting" : "tap what you had"}
                        </Text>
                      </Card>
                    </Pressable>
                  </Link>
                ))}
              </View>
            )}
            <Balances balances={balances} groupId={groupId} />
            {recurring.length > 0 && (
              <View style={styles.section}>
                <Text style={styles.h2}>Repeating</Text>
                {recurring.map((r) => (
                  <Link key={r.id} href={`/groups/${groupId}/recurring/${r.id}`} asChild>
                    <Pressable accessibilityRole="link">
                      <Card>
                        <Text style={styles.name}>{r.description}</Text>
                        <Text style={styles.small}>{describeSchedule(r)}</Text>
                      </Card>
                    </Pressable>
                  </Link>
                ))}
              </View>
            )}
            {/* A reload that changed the first page (an edit, a new expense) starts the list over from it. */}
            <Expenses key={pageKey(first.items)} groupId={groupId} first={first} />
          </>
        )}
      </LoadState>
    </Screen>
  );
}

function Balances({ balances, groupId }: { balances: BalancesDto; groupId: string }) {
  const styles = useStyles();
  const { me, nameOf } = useGroup();
  const converted = balances.converted;
  return (
    <Card>
      <Text style={styles.h2}>Balances</Text>
      {converted && (
        <View style={styles.total}>
          <Text style={styles.caps}>About {converted.currency} in total</Text>
          {converted.members.filter((m) => m.netMinor !== 0).map((m) => (
            <View key={m.memberId} style={styles.line}>
              <Text style={styles.body}>{m.memberId === me.id ? "You" : nameOf(m.memberId)}</Text>
              <Text style={m.netMinor > 0 ? styles.owed : styles.owes}>
                {`${m.netMinor > 0 ? "gets back about" : "owes about"} ${formatMoney(Math.abs(m.netMinor), converted.currency)}`}
              </Text>
            </View>
          ))}
          <Text style={styles.muted}>
            {`Uses each expense's saved exchange rate. Settle up in each currency below.${
              converted.excludedCount > 0
                ? ` ${converted.excludedCount} older ${converted.excludedCount === 1 ? "expense has" : "expenses have"} no rate yet.`
                : ""
            }`}
          </Text>
        </View>
      )}
      {balances.currencies.length === 0 ? (
        <Text style={styles.muted}>Nothing to settle yet.</Text>
      ) : (
        balances.currencies.map((c) => (
          <View key={c.currency} style={styles.section}>
            {balances.currencies.length > 1 && <Text style={styles.caps}>{c.currency}</Text>}
            {c.members.map((m) => (
              <View key={m.memberId} style={styles.line}>
                <Text style={styles.body}>{m.memberId === me.id ? "You" : nameOf(m.memberId)}</Text>
                <Text style={m.netMinor > 0 ? styles.owed : m.netMinor < 0 ? styles.owes : styles.muted}>
                  {m.netMinor === 0 ? "settled" : `${m.netMinor > 0 ? "gets back" : "owes"} ${formatMoney(Math.abs(m.netMinor), c.currency)}`}
                </Text>
              </View>
            ))}
          </View>
        ))
      )}
      {balances.currencies.some((c) => c.transfers.length > 0) && (
        <Link href={`/groups/${groupId}/settle`} asChild>
          <Button title="See the simplest way to settle up" variant="secondary" onPress={() => {}} />
        </Link>
      )}
    </Card>
  );
}

/** The first page comes with the screen; "Older expenses" appends the next. */
function Expenses({ groupId, first }: { groupId: string; first: { items: ExpenseDto[]; nextCursor: string | null } }) {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me, nameOf } = useGroup();
  const [items, setItems] = useState(first.items);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = localToday();

  async function more() {
    if (!cursor) return;
    setBusy(true);
    setError(null);
    try {
      const { data, error: problem } = await ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { cursor, limit: PAGE } } });
      if (!data) return setError(problemMessage(problem));
      setItems((list) => [...list, ...data.items.filter((e) => !list.some((x) => x.id === e.id))]);
      setCursor(data.nextCursor);
    } catch {
      setError(errorMessage("network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.section}>
      <Text style={styles.h2}>Expenses</Text>
      {items.length === 0 ? (
        <Card>
          <Text style={styles.muted}>No expenses yet. Add the first one above.</Text>
        </Card>
      ) : (
        items.map((e) => {
          const myShare = e.shares.find((s) => s.memberId === me.id)?.amountMinor ?? 0;
          const only = e.payers.length === 1 ? e.payers[0]!.memberId : null;
          const payer = only === null ? `${e.payers.length} people` : only === me.id ? "You" : nameOf(only);
          return (
            <Link key={e.id} href={`/groups/${groupId}/expenses/${e.id}`} asChild>
              <Pressable accessibilityRole="link">
                <Card>
                  <View style={styles.line}>
                    <View style={styles.grow}>
                      <Text style={styles.name} numberOfLines={1}>{e.description}</Text>
                      <Text style={styles.small}>
                        {friendlyDay(e.occurredOn, today)} · {payer} paid {expenseAmounts(e, group.baseCurrency)}
                      </Text>
                    </View>
                    <Text style={styles.muted}>{myShare > 0 ? `your share ${formatMoney(myShare, e.currency)}` : "not involved"}</Text>
                  </View>
                </Card>
              </Pressable>
            </Link>
          );
        })
      )}
      <ErrorBanner message={error} />
      {cursor && <Button title="Older expenses" variant="secondary" busy={busy} onPress={() => void more()} />}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  actions: { gap: space.sm },
  tiles: { flexDirection: "row", gap: space.sm },
  section: { gap: space.sm },
  line: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md },
  grow: { flex: 1, gap: 2 },
  h2: { fontSize: font.lg, fontWeight: "600", color: c.text },
  name: { fontSize: font.base, fontWeight: "500", color: c.text },
  body: { fontSize: font.sm, color: c.text },
  small: { fontSize: 12, color: c.muted },
  muted: { fontSize: font.sm, color: c.muted },
  total: { gap: space.xs, padding: space.sm, borderRadius: 12, backgroundColor: c.inset },
  caps: { fontSize: 12, fontWeight: "600", color: c.muted, textTransform: "uppercase" },
  owed: { fontSize: font.sm, color: c.owed },
  owes: { fontSize: font.sm, color: c.owes },
}));
