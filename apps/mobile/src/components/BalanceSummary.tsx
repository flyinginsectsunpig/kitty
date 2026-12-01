import type { BalancesDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { font, makeStyles, radius, space } from "../theme";

type Line = { currency: string; netMinor: number };

/** The signed-in person's own position in the group, first thing on the page: owed, owing, or settled. */
export function BalanceSummary({ balances, meId, children }: { balances: BalancesDto; meId: string; children?: ReactNode }) {
  const styles = useStyles();
  const lines: Line[] = balances.currencies
    .map((c) => ({ currency: c.currency, netMinor: c.members.find((m) => m.memberId === meId)?.netMinor ?? 0 }))
    .filter((l) => l.netMinor !== 0);
  const money = (l: Line) => formatMoney(Math.abs(l.netMinor), l.currency);
  const owed = lines.filter((l) => l.netMinor > 0);
  const owing = lines.filter((l) => l.netMinor < 0);
  const mixed = owed.length > 0 && owing.length > 0;

  const spoken =
    lines.length === 0
      ? "settled up"
      : mixed
        ? `you're owed ${owed.map(money).join(" and ")}, you owe ${owing.map(money).join(" and ")}`
        : `${owed.length > 0 ? "you're owed" : "you owe"} ${lines.map(money).join(" and ")}`;

  return (
    <View style={styles.card} accessible accessibilityLabel={`Your balance: ${spoken}`}>
      {lines.length === 0 ? (
        <Text style={styles.settled}>You're all settled up</Text>
      ) : mixed ? (
        lines.map((l) => (
          <Text key={l.currency} style={[styles.mixed, l.netMinor > 0 ? styles.owed : styles.owes]}>
            {`${l.netMinor > 0 ? "You're owed" : "You owe"} ${money(l)}`}
          </Text>
        ))
      ) : (
        <>
          <Text style={styles.label}>{owed.length > 0 ? "You're owed" : "You owe"}</Text>
          {lines.map((l) => (
            <Text key={l.currency} style={[styles.amount, l.netMinor > 0 ? styles.owed : styles.owes]}>
              {money(l)}
            </Text>
          ))}
        </>
      )}
      {children}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.brand50, borderColor: c.brand100, borderWidth: 1, borderRadius: radius.card, padding: space.lg, gap: space.xs },
  label: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  amount: { fontSize: font.title, fontWeight: "700", fontVariant: ["tabular-nums"] },
  mixed: { fontSize: font.xl, fontWeight: "700", fontVariant: ["tabular-nums"] },
  settled: { fontSize: font.xl, fontWeight: "700", color: c.text },
  owed: { color: c.owed },
  owes: { color: c.owes },
}));
