import { Link, Tabs } from "expo-router";
import { Pressable, Text } from "react-native";
import { GroupRow } from "../../../components/GroupRow";
import { OfflineNote } from "../../../components/OfflineNote";
import { Card, LoadState, Screen } from "../../../components/Screen";
import { useCachedLoad } from "../../../hooks/useCachedLoad";
import { usePullToRefresh } from "../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { font, makeStyles, space } from "../../../theme";

/** The Groups tab: every group I'm in. "New group" sits in the header; the AI box and the sync list live on Home. */
export default function GroupsScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { syncNow, online } = useOffline();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const pull = usePullToRefresh(() => syncNow().finally(() => groups.reload()));
  useReloadOnReturn(groups.reload); // back from creating or joining a group

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <Tabs.Screen
        options={{
          headerRight: () => (
            <Link href="/groups/new" asChild disabled={!online}>
              <Pressable accessibilityRole="button" accessibilityLabel="New group" accessibilityState={{ disabled: !online }} disabled={!online} hitSlop={12}>
                <Text style={[styles.headerLink, !online && styles.headerOff]}>New group</Text>
              </Pressable>
            </Link>
          ),
        }}
      />
      {groups.offlineSince !== null && <OfflineNote since={groups.offlineSince} />}
      {!online && <Text style={styles.muted}>Needs a connection</Text>}
      <LoadState state={groups}>
        {(list) =>
          list.length === 0 ? (
            <Card>
              <Text style={styles.muted}>No groups yet. Start one for your flat, a trip or a dinner.</Text>
            </Card>
          ) : (
            list.map((g) => <GroupRow key={g.id} group={g} />)
          )
        }
      </LoadState>
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  muted: { fontSize: font.sm, color: c.muted },
  headerLink: { color: c.brand600, fontSize: font.base, fontWeight: "600", paddingHorizontal: space.lg },
  headerOff: { color: c.faint },
}));
