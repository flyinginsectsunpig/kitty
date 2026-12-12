import { describeSchedule } from "@kitty/core";
import { Link } from "expo-router";
import { Text, View } from "react-native";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { OfflineNote } from "../../../../components/OfflineNote";
import { LoadState } from "../../../../components/Screen";
import { WaitingToSync } from "../../../../components/WaitingToSync";
import { useGroup } from "../../../../group/GroupContext";
import { BottomBar } from "../../../../groups/BottomBar";
import { useBand } from "../../../../groups/colour";
import { ConvertedTotal } from "../../../../groups/ConvertedTotal";
import { byDay } from "../../../../groups/days";
import { DebtCard } from "../../../../groups/DebtCard";
import { ExpenseRow } from "../../../../groups/ExpenseRow";
import { GroupPage } from "../../../../groups/GroupPage";
import { Hero } from "../../../../groups/Hero";
import { LinkRow, ListCard, SectionTitle } from "../../../../groups/ListCard";
import { RoundActions } from "../../../../groups/RoundActions";
import { debtRows, standing } from "../../../../groups/standing";
import { useTellKitty } from "../../../../groups/TellKitty";
import { EXPENSE_PAGE, useExpensePages } from "../../../../groups/useExpensePages";
import { useCachedLoad } from "../../../../hooks/useCachedLoad";
import { useReloadOnReturn } from "../../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../../ledger";
import { localToday } from "../../../../lib/day-month";
import { useOffline } from "../../../../offline/OfflineProvider";
import { font, makeStyles, space } from "../../../../theme";

export default function GroupOverview() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me, nameOf } = useGroup();
  const groupId = group.id;
  const band = useBand(groupId);
  const { online, pendingFor, syncNow } = useOffline();
  const path = { params: { path: { groupId } } };
  const state = useCachedLoad(`group-home:${groupId}`, async () => {
    const [balances, tables, first, recurring] = await Promise.all([
      ledger.GET("/groups/{groupId}/balances", path),
      ledger.GET("/groups/{groupId}/table-sessions", path),
      ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { limit: EXPENSE_PAGE } } }),
      ledger.GET("/groups/{groupId}/recurring", path),
    ]);
    for (const r of [balances, tables, first, recurring]) if (r.data === undefined) return { ...r, data: undefined };
    return { ...balances, data: { balances: balances.data!, tables: tables.data!, first: first.data!, recurring: recurring.data! } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, groupId]);

  useReloadOnReturn(state.reload); // back from adding or editing an expense: show the change

  const reload = () => void state.reload();
  const tellKitty = useTellKitty({ onChanged: reload, onSaved: reload });

  const data = state.data;
  const pages = useExpensePages(groupId, data?.first ?? null);
  const mine = data && standing({ balances: data.balances, baseCurrency: group.baseCurrency, meId: me.id, nameOf, hasExpenses: data.first.items.length > 0 });

  return (
    <GroupPage
      tab=""
      onRefresh={() => void syncNow().finally(() => void state.reload())}
      refreshing={state.loading && data !== null}
      footer={(folded) => <BottomBar groupId={groupId} online={online} onTell={tellKitty} folded={folded} />}
      hero={mine && ((scroll) => <Hero standing={mine} band={band} {...scroll} />)}
      small={mine?.small}
      days={byDay(pages.items, (e) => e.occurredOn, localToday()).map((d) => ({
        key: d.day,
        title: d.title,
        node: (
          <ListCard>
            {d.items.map((e) => (
              <ExpenseRow key={e.id} expense={e} />
            ))}
          </ListCard>
        ),
      }))}
      after={
        data && (
          <>
            {pages.items.length === 0 && mine?.kind !== "nothing" && <Text style={styles.muted}>No expenses yet.</Text>}
            <ErrorBanner message={pages.error} />
            {pages.more && <Button title="Older expenses" variant="secondary" busy={pages.busy} onPress={pages.more} />}
          </>
        )
      }
    >
      {data && mine && <DebtCard standing={mine} rows={debtRows({ balances: data.balances, meId: me.id, nameOf, standing: mine })} groupId={groupId} online={online} />}
      {state.offlineSince !== null && <OfflineNote since={state.offlineSince} />}
      <WaitingToSync items={pendingFor(groupId)} />
      <RoundActions groupId={groupId} online={online} />
      <LoadState state={state}>
        {({ balances, tables, recurring }) => (
          <>
            {balances.converted && <ConvertedTotal converted={balances.converted} />}
            {tables.length > 0 && (
              <View style={styles.section}>
                <SectionTitle>Bills being split</SectionTitle>
                <ListCard>
                  {tables.map((t) => (
                    <Link key={t.id} href={`/groups/${groupId}/table/${t.id}`} asChild>
                      <LinkRow title={t.title} under={`${t.status === "locked" ? "locked" : "open"} · ${t.hostedByMe ? "you're hosting" : "tap what you had"}`} />
                    </Link>
                  ))}
                </ListCard>
              </View>
            )}
            {recurring.length > 0 && (
              <View style={styles.section}>
                <SectionTitle>Repeating</SectionTitle>
                <ListCard>
                  {recurring.map((r) => (
                    <Link key={r.id} href={`/groups/${groupId}/recurring/${r.id}`} asChild>
                      <LinkRow title={r.description} under={describeSchedule(r)} />
                    </Link>
                  ))}
                </ListCard>
              </View>
            )}
          </>
        )}
      </LoadState>
    </GroupPage>
  );
}

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  muted: { fontSize: font.sm, color: c.muted },
}));
