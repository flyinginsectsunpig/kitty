import { Link } from "expo-router";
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
  const ledger = useLedger();
  const { queue, syncNow, online } = useOffline();
  const { groups } = useGroupBalances();
  const plans = usePlanFeed();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  const { limit } = useOwingLimit();
  const reload = () => Promise.all([groups.reload(), plans.reload()]).then(() => {});
  const pull = usePullToRefresh(() => syncNow().finally(reload));
  useReloadOnReturn(reload); // back from a group, a plan, a new group or the limit setting
  const offlineSince = groups.offlineSince;

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <View style={{ paddingTop: insets.top }}>
        <Text style={styles.greeting}>{me.data ? greeting(new Date(), me.data.displayName) : " "}</Text>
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

const useStyles = makeStyles((c) => ({
  greeting: { fontSize: font.xl, fontWeight: "700", color: c.text },
  coin: { alignItems: "center", gap: space.sm, marginVertical: space.sm },
  link: { fontSize: font.sm, fontWeight: "600", color: c.brand600 },
}));
