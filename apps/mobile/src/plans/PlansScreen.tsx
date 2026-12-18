import { Link } from "expo-router";
import { Pressable, Text } from "react-native";
import { OfflineNote } from "../components/OfflineNote";
import { Card, LoadState, Screen } from "../components/Screen";
import { useGroupBalances } from "../home/useGroupBalances";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../hooks/useReloadOnReturn";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space } from "../theme";

/**
 * The Plans tab: each of my groups opens its planning board. Plans across groups wait for the cross-group endpoint
 * (phase 3); until then this is only the way in, with no balances.
 */
export default function PlansScreen() {
  const styles = useStyles();
  const { syncNow, online } = useOffline();
  const { groups } = useGroupBalances();
  const pull = usePullToRefresh(() => syncNow().finally(() => groups.reload()));
  useReloadOnReturn(groups.reload); // back from a planning board or a new group

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      {groups.offlineSince !== null && <OfflineNote since={groups.offlineSince} />}
      {!online && <Text style={styles.muted}>Planning needs a connection</Text>}
      <LoadState state={groups}>
        {(list) =>
          list.length === 0 ? (
            <Card>
              <Text style={styles.muted}>No groups to plan with yet. Start one for your flat, a trip or a dinner.</Text>
              <Link href="/groups/new" asChild disabled={!online}>
                <Pressable accessibilityRole="button" accessibilityLabel="New group" accessibilityState={{ disabled: !online }} disabled={!online} hitSlop={12}>
                  <Text style={[styles.link, !online && styles.off]}>New group</Text>
                </Pressable>
              </Link>
            </Card>
          ) : (
            list.map((g) => (
              <Link key={g.id} href={`/groups/${g.id}/planning`} asChild disabled={!online}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Plan with ${g.name}`}
                  accessibilityState={{ disabled: !online }}
                  disabled={!online}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <Text style={[styles.name, !online && styles.off]}>{g.name}</Text>
                  <Text style={styles.muted}>Open the planning board</Text>
                </Pressable>
              </Link>
            ))
          )
        }
      </LoadState>
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  muted: { fontSize: font.sm, color: c.muted },
  link: { color: c.brand600, fontSize: font.base, fontWeight: "600" },
  off: { color: c.faint },
  row: { backgroundColor: c.card, borderRadius: radius.card, borderWidth: 1, borderColor: c.border, padding: space.lg, gap: space.xs },
  pressed: { backgroundColor: c.brand50 },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
}));
