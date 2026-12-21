import { describeSchedule, byDay, debtRows, standing, localToday } from "@kitty/core";
import { Link, useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { OfflineNote } from "../../../../components/OfflineNote";
import { LoadState } from "../../../../components/Screen";
import { WaitingToSync } from "../../../../components/WaitingToSync";
import { useGroup } from "../../../../group/GroupContext";
import { BottomBar } from "../../../../groups/BottomBar";
import { useBand } from "../../../../groups/colour";
import { DebtCard } from "../../../../groups/DebtCard";
import { ExpenseRow } from "../../../../groups/ExpenseRow";
import { GroupPage } from "../../../../groups/GroupPage";
import { GroupPlans } from "../../../../groups/GroupPlans";
import { Hero } from "../../../../groups/Hero";
import { LinkRow, ListCard, SectionTitle } from "../../../../groups/ListCard";
import { RoundActions } from "../../../../groups/RoundActions";
import { useTellKitty } from "../../../../groups/TellKitty";
import { EXPENSE_PAGE, useExpensePages } from "../../../../groups/useExpensePages";
import { useSavedMoment } from "../../../../groups/useSavedMoment";
import { useCachedLoad } from "../../../../hooks/useCachedLoad";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useReduceMotion } from "../../../../hooks/useReduceMotion";
import { useReloadOnReturn } from "../../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { usePlanFeed } from "../../../../plans/PlansScreen";
import { font, makeStyles, space } from "../../../../theme";

export default function GroupOverview() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me, nameOf } = useGroup();
  const groupId = group.id;
  const household = group.kind === "household"; // its plans come first, on the fridge; a casual group's after the balances
  const band = useBand(group);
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

  const moment = useSavedMoment({ groupId, data: state.data, reduceMotion: useReduceMotion() });
  const { check, cancel } = moment;
  useFocusEffect(
    useCallback(() => {
      check();
      return cancel;
    }, [check, cancel]),
  );

  // The group's plans, from the account's feed the Plans tab reads: its offline copy, and read again on return or a pull.
  const plans = usePlanFeed();
  useReloadOnReturn(plans.reload);

  const reload = () => void state.reload();
  const pull = usePullToRefresh(() => syncNow().finally(() => Promise.all([state.reload(), plans.reload()])));
  const tellKitty = useTellKitty({
    onChanged: reload,
    onSaved: () => {
      check();
      reload();
    },
  });

  const data = moment.shown;
  const pages = useExpensePages(groupId, data?.first ?? null);
  const mine = data && standing({ balances: data.balances, baseCurrency: group.baseCurrency, meId: me.id, nameOf, hasExpenses: data.first.items.length > 0 });

  // After "Saved.": the balance it left. One that's waiting to sync hasn't changed it.
  const waiting = pendingFor(groupId);
  const spoken = moment.litId && !waiting.some((i) => i.id === moment.litId) ? mine?.spoken : undefined;
  useEffect(() => {
    if (spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);

  return (
    <GroupPage
      tab=""
      {...pull}
      coin={moment.coin}
      onLanded={moment.landed}
      footer={(folded) => <BottomBar groupId={groupId} online={online} onTell={tellKitty} folded={folded} />}
      hero={mine && ((stage) => <Hero standing={mine} band={band} fade={moment.litId !== null && stage.scrollY !== null} {...stage} />)}
      small={mine?.small}
      days={byDay(pages.items, (e) => e.occurredOn, localToday()).map((d) => ({
        key: d.day,
        title: d.title,
        node: (
          <ListCard>
            {d.items.map((e) => (
              <ExpenseRow key={e.id} expense={e} lit={e.id === moment.litId} />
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
      {household && <GroupPlans feed={plans} online={online} />}
      {data && mine && <DebtCard standing={mine} rows={debtRows({ balances: data.balances, meId: me.id, nameOf, standing: mine })} groupId={groupId} online={online} />}
      {state.offlineSince !== null && <OfflineNote since={state.offlineSince} />}
      <WaitingToSync items={waiting} group={group} litId={moment.litId} />
      <RoundActions groupId={groupId} online={online} />
      {!household && <GroupPlans feed={plans} online={online} />}
      <LoadState state={{ ...state, data }}>
        {({ tables, recurring }) => (
          <>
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
