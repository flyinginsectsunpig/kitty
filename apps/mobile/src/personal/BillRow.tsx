import type { BillLineDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { Card } from "../components/Screen";
import { dayMonth } from "../lib/day-month";
import { font, makeStyles, space, useColors } from "../theme";

/**
 * One bill: a circle to tick it paid, its name and due date, and its amount ("~" while a varying bill's amount is still
 * an estimate). The row opens the bill to edit it. `counted` is false for a bill not in the main currency. A bill
 * deleted after it was paid this period is shown read-only: it still counts, but there's nothing left to change.
 */
export function BillRow({ bill: b, onToggle, disabled, counted = true, later = false }: {
  bill: BillLineDto;
  onToggle?: () => void;
  disabled?: boolean;
  counted?: boolean;
  later?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const readOnly = later || b.removed;
  const amount = b.paid ? formatMoney(b.actualMinor ?? b.expectedMinor, b.currency) : `${b.varies ? "~" : ""}${formatMoney(b.expectedMinor, b.currency)}`;
  return (
    <Card>
      <View style={styles.row}>
        {!readOnly && (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`${b.name}, ${b.paid ? "paid" : "unpaid"}`}
            accessibilityState={{ checked: b.paid, disabled }}
            disabled={disabled}
            onPress={onToggle}
            hitSlop={12}
            style={[styles.circle, b.paid && styles.circlePaid]}
          >
            {b.paid && (
              <View testID="tick" importantForAccessibility="no-hide-descendants">
                <Icon name="check" color={c.card} size={20} />
              </View>
            )}
          </Pressable>
        )}
        {b.removed ? (
          <View style={styles.grow}>
            <Text style={styles.name} numberOfLines={1}>
              {b.name}
            </Text>
            <Text style={styles.muted}>Removed</Text>
          </View>
        ) : (
          <Link href={{ pathname: "/bills/[id]", params: { id: b.id } }} asChild>
            <Pressable accessibilityRole="link" accessibilityLabel={`Edit ${b.name}`} style={styles.grow}>
              <Text style={styles.name} numberOfLines={1}>
                {b.name}
              </Text>
              <Text style={styles.muted}>{counted ? (b.paid ? "Paid" : `due ${dayMonth(b.dueOn)}`) : `Not counted: ${b.currency}`}</Text>
            </Pressable>
          </Link>
        )}
        <Text style={[styles.amount, b.paid && styles.muted]}>{amount}</Text>
      </View>
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space.md },
  grow: { flex: 1, gap: space.xs },
  circle: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: c.fieldBorder, alignItems: "center", justifyContent: "center" },
  circlePaid: { backgroundColor: c.owed, borderColor: c.owed },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  amount: { fontSize: font.base, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
}));
