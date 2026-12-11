import { formatMoney } from "@kitty/money";
import { Link, Stack } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Avatar } from "../../../components/Avatar";
import { Button } from "../../../components/Button";
import { Card, LoadState, Screen } from "../../../components/Screen";
import { useOwingLimit } from "../../../home/limit";
import { coinTotals } from "../../../home/totals";
import { useCachedLoad } from "../../../hooks/useCachedLoad";
import { useLoad } from "../../../hooks/useLoad";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { font, makeStyles, space } from "../../../theme";

/** The Me tab: who is signed in, their settings (the owing limit included), and signing out, which works even if their details didn't load. */
export default function AccountScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { signOutSafely } = useOffline();
  const me = useLoad(() => ledger.GET("/me"), [ledger]);
  const groups = useCachedLoad("groups", () => ledger.GET("/groups"), [ledger]);
  const { limit } = useOwingLimit();
  const main = coinTotals(groups.data ?? []).main;
  // Until groups load the main currency isn't known: show the saved limit as it is rather than "Off".
  const limitText = limit && (groups.data === null || limit.currency === main) ? formatMoney(limit.minor, limit.currency) : "Off";

  return (
    <Screen>
      <Stack.Screen options={{ title: "Me" }} />
      <LoadState state={me}>
        {(m) => (
          <Card>
            <View style={styles.who}>
              <Avatar name={m.displayName} size={56} />
              <View style={styles.grow}>
                <Text style={styles.name}>{m.displayName}</Text>
                {m.email && <Text style={styles.muted}>{m.email}</Text>}
              </View>
            </View>
          </Card>
        )}
      </LoadState>
      <Link href="/notifications" asChild>
        <Pressable accessibilityRole="link" accessibilityLabel="Notification settings">
          <Card>
            <View style={styles.row}>
              <Text style={styles.body}>Notification settings</Text>
              <Text style={styles.chevron}>›</Text>
            </View>
          </Card>
        </Pressable>
      </Link>
      <Link href="/limit" asChild>
        <Pressable accessibilityRole="link" accessibilityLabel={`Owing limit, ${limitText}`}>
          <Card>
            <View style={styles.row}>
              <Text style={styles.body}>Owing limit</Text>
              <View style={styles.value}>
                <Text style={styles.muted}>{limitText}</Text>
                <Text style={styles.chevron}>›</Text>
              </View>
            </View>
          </Card>
        </Pressable>
      </Link>
      <Button title="Sign out" variant="danger" onPress={() => void signOutSafely()} />
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  who: { flexDirection: "row", alignItems: "center", gap: space.lg },
  grow: { flex: 1, gap: space.xs },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  name: { fontSize: font.lg, fontWeight: "600", color: c.text },
  body: { fontSize: font.base, color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  value: { flexDirection: "row", alignItems: "center", gap: space.sm },
  chevron: { fontSize: font.xl, color: c.faint },
}));
