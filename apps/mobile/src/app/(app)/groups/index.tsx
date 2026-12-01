import type { GroupSummaryDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { Link, Stack } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useOffline } from "../../../offline/OfflineProvider";
import { Avatar } from "../../../components/Avatar";
import { Button } from "../../../components/Button";
import { PlainEntry } from "../../../components/PlainEntry";
import { Card, LoadState, Screen } from "../../../components/Screen";
import { useCachedLoad } from "../../../hooks/useCachedLoad";
import { OfflineNote } from "../../../components/OfflineNote";
import { WaitingToSync } from "../../../components/WaitingToSync";
import { useReloadOnReturn } from "../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../ledger";
import { font, makeStyles, space } from "../../../theme";

export default function GroupsScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { queue, syncNow, online } = useOffline();
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  useReloadOnReturn(groups.reload); // back from creating or joining a group

  return (
    <Screen onRefresh={() => void syncNow().finally(() => void groups.reload())} refreshing={groups.loading && groups.data !== null}>
      <Stack.Screen
        options={{
          title: "Your groups",
          headerRight: () => (
            <Link href="/account" asChild>
              <Pressable accessibilityRole="link" accessibilityLabel="Account" hitSlop={12}>
                <Text style={styles.headerLink}>Account</Text>
              </Pressable>
            </Link>
          ),
        }}
      />
      {groups.offlineSince !== null && <OfflineNote since={groups.offlineSince} />}
      <WaitingToSync items={queue} showGroup />
      <Link href="/groups/new" asChild>
        <Button title="New group" disabled={!online} onPress={() => {}} />
      </Link>
      {!online && <Text style={styles.muted}>Needs a connection</Text>}
      {(groups.data?.length ?? 0) > 0 && <PlainEntry offline={!online} onChanged={() => void groups.reload()} />}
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

function GroupRow({ group: g }: { group: GroupSummaryDto }) {
  const styles = useStyles();
  const people = `${g.memberCount} ${g.memberCount === 1 ? "person" : "people"}`;
  const balances =
    g.myNet.length === 0
      ? ["Settled up"]
      : g.myNet.map((n) => `${n.netMinor > 0 ? "You're owed" : "You owe"} ${formatMoney(Math.abs(n.netMinor), n.currency)}`);
  return (
    <Link href={{ pathname: "/groups/[id]", params: { id: g.id } }} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={[g.name, people, ...balances].join(", ")}>
        {({ pressed }) => (
          <Card>
            <View style={[styles.row, pressed && styles.pressed]}>
              <Avatar name={g.name} />
              <View style={styles.grow}>
                <Text style={styles.name} numberOfLines={1}>
                  {g.name}
                </Text>
                <Text style={styles.muted}>{people}</Text>
              </View>
              <View style={styles.right}>
                {g.myNet.length === 0 ? (
                  <Text style={styles.muted}>Settled up</Text>
                ) : (
                  g.myNet.map((n, i) => (
                    <Text key={n.currency} style={n.netMinor > 0 ? styles.owed : styles.owes}>
                      {balances[i]}
                    </Text>
                  ))
                )}
              </View>
            </View>
          </Card>
        )}
      </Pressable>
    </Link>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space.md },
  grow: { flex: 1, gap: space.xs },
  right: { alignItems: "flex-end", gap: space.xs },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  owed: { fontSize: font.sm, fontWeight: "600", color: c.owed },
  owes: { fontSize: font.sm, fontWeight: "600", color: c.owes },
  pressed: { opacity: 0.7 },
  headerLink: { color: c.brand600, fontSize: font.base, fontWeight: "600" },
}));
