import type { TableSession } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { Pressable, Text, View } from "react-native";
import { font, makeStyles, radius, space } from "../../theme";
import { Card } from "../Screen";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** The bill's lines with who claimed each. With `onToggle`, each row is a big tap target that claims or un-claims. */
export function ItemList({ session, meId, onToggle, busyItemId }: {
  session: TableSession;
  meId: string | null;
  onToggle?: (itemId: string, claim: boolean) => void;
  busyItemId?: string | null;
}) {
  const styles = useStyles();
  if (session.items.length === 0)
    return (
      <Card>
        <Text style={styles.muted}>No items yet. The host is adding them.</Text>
      </Card>
    );

  return (
    <View style={styles.list}>
      {session.items.map((item) => {
        const mine = item.claimants.some((c) => c.id === meId);
        const who = item.claimants.length === 0 ? "nobody yet" : item.claimants.map((c) => (c.id === meId ? "you" : c.displayName)).join(", ");
        const content = (
          <View style={styles.row}>
            <View style={styles.grow}>
              <Text style={styles.name} numberOfLines={1}>
                {item.quantity > 1 && <Text style={styles.muted}>{item.quantity}× </Text>}
                {item.description}
              </Text>
              <View style={styles.claimants}>
                {item.claimants.length === 0 ? (
                  <Text style={styles.small}>Nobody yet: shared by everyone</Text>
                ) : (
                  item.claimants.map((c) => (
                    <View key={c.id} style={[styles.dot, c.id === meId && styles.dotMine]}>
                      <Text style={[styles.dotText, c.id === meId && styles.dotTextMine]}>{initials(c.displayName)}</Text>
                    </View>
                  ))
                )}
              </View>
            </View>
            <Text style={styles.amount}>{formatMoney(item.lineTotalMinor, session.currency)}</Text>
          </View>
        );
        return onToggle ? (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={`${item.description}, ${formatMoney(item.lineTotalMinor, session.currency)}, ${who}`}
            accessibilityState={{ selected: mine, disabled: busyItemId === item.id }}
            disabled={busyItemId === item.id}
            onPress={() => onToggle(item.id, !mine)}
            style={({ pressed }) => [styles.item, mine && styles.itemMine, (pressed || busyItemId === item.id) && styles.pressed]}
          >
            {content}
          </Pressable>
        ) : (
          <View key={item.id} style={styles.item}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

/** Per-person totals from the server's preview (the same rule the confirmed expense uses). */
export function PreviewTotals({ session, meId }: { session: TableSession; meId: string | null }) {
  const styles = useStyles();
  if (session.preview.length === 0) return null;
  return (
    <Card>
      {session.preview.map((p) => (
        <View key={p.id} style={styles.row}>
          <Text style={styles.body}>
            {p.id === meId ? "You" : p.displayName}
            {p.kind === "guest" && <Text style={styles.small}> (guest)</Text>}
          </Text>
          <Text style={styles.body}>{formatMoney(p.amountMinor, session.currency)}</Text>
        </View>
      ))}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  list: { gap: space.sm },
  item: { backgroundColor: c.card, borderRadius: radius.card, borderWidth: 1, borderColor: c.border, padding: space.md, minHeight: 56 },
  itemMine: { borderColor: c.brand500, backgroundColor: c.brand50 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md },
  grow: { flex: 1, gap: space.xs },
  claimants: { flexDirection: "row", flexWrap: "wrap", gap: space.xs },
  dot: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.border },
  dotMine: { backgroundColor: c.brand600 },
  dotText: { fontSize: 10, fontWeight: "700", color: c.muted },
  dotTextMine: { color: c.onBrand },
  name: { fontSize: font.base, fontWeight: "500", color: c.text },
  amount: { fontSize: font.base, color: c.text, fontVariant: ["tabular-nums"] },
  body: { fontSize: font.sm, color: c.text },
  small: { fontSize: 12, color: c.muted },
  muted: { fontSize: font.sm, color: c.muted },
}));
