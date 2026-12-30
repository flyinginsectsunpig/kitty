import { Link } from "expo-router";
import { useRef } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { coinTotals } from "@kitty/core";
import { OfflineNote } from "../../../components/OfflineNote";
import { LoadState, Screen } from "../../../components/Screen";
import { WaitingToSync } from "../../../components/WaitingToSync";
import { Coin } from "../../../home/Coin";
import { coinFaces } from "../../../home/faces";
import { greeting } from "../../../home/greeting";
import { TellKitty, TopGroups, Welcome } from "../../../home/HomeParts";
import { useOwingLimit } from "../../../home/limit";
import { HomeNextUp } from "../../../home/NextUp";
import { useGroupBalances } from "../../../home/useGroupBalances";
import { useRetryWhileStale } from "../../../hooks/useCachedLoad";
import { useLoad } from "../../../hooks/useLoad";
import { usePullToRefresh } from "../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { usePlanFeed } from "../../../plans/PlansScreen";
import { font, makeStyles, space } from "../../../theme";

/**
 * Home: a greeting, the coin with what I owe and am owed across every group, what needs me next from my plans, the AI
 * box, and my top groups. With no groups yet it welcomes me instead. Works offline from the last copies of my groups and
 * my plans, each kept for the signed-in account only.
 */
export default function HomeScreen() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { queue, syncNow, online, userKey } = useOffline();
  const { groups } = useGroupBalances();
  const plans = usePlanFeed();
  const { limit } = useOwingLimit();
  const reload = () => Promise.all([groups.reload(), plans.reload()]).then(() => {});
  const pull = usePullToRefresh(() => syncNow().finally(reload));
  useReloadOnReturn(reload); // back from a group, a plan, a new group or the limit setting
  useRetryWhileStale(plans.savedAt !== null, plans.reload); // my groups do so themselves
  const offlineSince = groups.offlineSince;

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <View style={{ paddingTop: insets.top }}>
        <Greeting key={userKey} />
      </View>
      {offlineSince !== null && <OfflineNote since={offlineSince} />}
      <WaitingToSync items={queue} showGroup />
      <LoadState state={groups}>
        {(list) => {
          const totals = coinTotals(list);
          if (list.length === 0) return <Welcome online={online} />;
          const { front } = coinFaces(totals, limit);
          return (
            <>
              <View style={styles.coin}>
                <Coin totals={totals} limit={limit} />
                {front.setLimit && (
                  <Link href="/limit" asChild>
                    <Pressable accessibilityRole="link" accessibilityLabel="Set a limit" hitSlop={12}>
                      <Text style={styles.link}>Set a limit</Text>
                    </Pressable>
                  </Link>
                )}
              </View>
              <HomeNextUp feed={plans} />
              <TellKitty offline={!online} onChanged={() => void groups.reload()} />
              <TopGroups groups={list} />
            </>
          );
        }}
      </LoadState>
    </Screen>
  );
}

/** Greets me by name, blank until the ledger gives it: no copy is kept on the phone. Keyed by account, so it never shows the last one's. */
function Greeting() {
  const styles = useStyles();
  const ledger = useLedger();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  // How the last finished try went. `error` clears as each try starts, which would begin the waits between tries again.
  const failed = useRef(false);
  if (!me.loading) failed.current = me.error !== null;
  useRetryWhileStale(failed.current, me.reload);
  return <Text style={styles.greeting}>{me.data ? greeting(new Date(), me.data.displayName) : " "}</Text>;
}

const useStyles = makeStyles((c) => ({
  greeting: { fontSize: font.xl, fontWeight: "700", color: c.text },
  coin: { alignItems: "center", gap: space.sm, marginVertical: space.sm },
  link: { fontSize: font.sm, fontWeight: "600", color: c.brand600 },
}));
