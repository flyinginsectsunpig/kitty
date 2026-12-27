import { formatMoney } from "@kitty/money";
import { Alert, Text, View } from "react-native";
import { Lit } from "../groups/Lit";
import { QUEUED_LINE } from "../groups/useSavedMoment";
import { useOffline } from "../offline/OfflineProvider";
import type { QueueItem } from "../offline/queue";
import { font, makeStyles, space } from "../theme";
import { Button } from "./Button";
import { Card } from "./Screen";

/**
 * Expenses saved on this phone that the ledger hasn't got yet (phase 6a). Never part of the balances: those only show
 * what the ledger accepted. `showGroup` on the groups list, where items for every group (even one you can no longer
 * open) appear. `litId`: the one that was just saved lights up, and says what happens to it.
 */
export function WaitingToSync({ items, group, showGroup = false, litId = null }: {
  items: QueueItem[];
  /** The group these belong to, when they all do: its saved colour is the glow. Without it (the groups list) nothing glows. */
  group?: { id: string; colour?: string | null };
  showGroup?: boolean;
  litId?: string | null;
}) {
  const styles = useStyles();
  const { discard } = useOffline();
  if (items.length === 0) return null;

  const confirmDiscard = (item: QueueItem) =>
    Alert.alert(`Discard "${item.body.description}"?`, "This removes it from your phone only. If your first try reached Kitty before the connection dropped, it's already in the group.", [
      { text: "Keep", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => void discard(item.id) },
    ]);

  return (
    <View testID="waiting-to-sync">
      <Card>
        <Text style={styles.h2}>
          {showGroup ? `${items.length} ${items.length === 1 ? "expense" : "expenses"} waiting to sync` : "Waiting to sync"}
        </Text>
        {items.map((item) => (
          <Lit key={item.id} on={item.id === litId} group={group ?? { id: item.groupId }}>
            <View style={styles.row}>
              <View style={styles.what}>
                <Text style={styles.name}>{item.body.description}</Text>
                <Text style={styles.small}>
                  {`${formatMoney(item.body.amountMinor, item.body.currency)} · ${item.body.occurredOn}`}
                </Text>
                {showGroup && <Text style={styles.small}>{item.groupName}</Text>}
                <Text style={item.state === "failed" ? styles.failed : styles.small}>
                  {item.state === "failed" ? `Couldn't sync: ${item.lastError ?? "the ledger refused it."}` : item.id === litId ? QUEUED_LINE : "Waiting"}
                </Text>
              </View>
              <Button title="Discard" variant="secondary" accessibilityLabel={`Discard ${item.body.description}`} onPress={() => confirmDiscard(item)} />
            </View>
          </Lit>
        ))}
      </Card>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  h2: { fontSize: font.lg, fontWeight: "600", color: c.text },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm },
  what: { flex: 1, gap: 2 },
  name: { fontSize: font.base, color: c.text, fontWeight: "500" },
  small: { fontSize: font.sm, color: c.muted },
  failed: { fontSize: font.sm, color: c.owes },
}));
