import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { OfflineNote } from "../../../components/OfflineNote";
import { LoadState, Screen } from "../../../components/Screen";
import { WaitingToSync } from "../../../components/WaitingToSync";
import { Coin } from "../../../home/Coin";
import { coinFaces } from "../../../home/faces";
import { greeting } from "../../../home/greeting";
import { TellKitty, TopGroups, Welcome } from "../../../home/HomeParts";
import { useOwingLimit } from "../../../home/limit";
import { coinTotals } from "../../../home/totals";
import { useCachedLoad } from "../../../hooks/useCachedLoad";
import { useLoad } from "../../../hooks/useLoad";
import { usePullToRefresh } from "../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { localToday } from "../../../lib/day-month";
import { personalTotals } from "../../../personal/totals";
import { font, makeStyles, space } from "../../../theme";

/**
 * Home: a greeting, the coin with what I owe and am owed across every group, the AI box, and my top groups. With no
 * groups yet it welcomes me instead. Works offline from the last copy of my groups, like the Groups tab.
 */
export default function HomeScreen() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const ledger = useLedger();
  const { queue, syncNow, online } = useOffline();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  const { limit, countBills } = useOwingLimit();
  // Bills and pay (piece 2). If they can't load, the coin still shows what you owe friends, as before.
  const personal = useCachedLoad("personal", () => ledger.GET("/me/personal", { params: { query: { today: localToday() } } }), [ledger]);
  const pull = usePullToRefresh(() => syncNow().finally(() => Promise.all([groups.reload(), personal.reload()])));
  useReloadOnReturn(groups.reload); // back from a group, a new group or the limit setting
  useReloadOnReturn(personal.reload); // back from the Personal tab
  // Either copy may be the offline one: say so, from the older of the two, so a stale "Left of your pay" never looks current.
  const stale = [groups.offlineSince, personal.offlineSince].filter((t): t is number => t !== null);
  const offlineSince = stale.length ? Math.min(...stale) : null;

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
          const mine = personal.data ? personalTotals(personal.data, totals.main) : null;
          if (list.length === 0) return <Welcome online={online} personal={mine} countBills={countBills} />;
          const { front } = coinFaces(totals, limit, mine, countBills);
          return (
            <>
              <View style={styles.coin}>
                <Coin totals={totals} limit={limit} personal={mine} countBills={countBills} />
                {front.setLimit && (
                  <Link href="/limit" asChild>
                    <Pressable accessibilityRole="link" accessibilityLabel="Set a limit" hitSlop={12}>
                      <Text style={styles.link}>Set a limit</Text>
                    </Pressable>
                  </Link>
                )}
              </View>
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
