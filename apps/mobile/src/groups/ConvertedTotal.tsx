import type { BalancesDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { Text, View } from "react-native";
import { Card } from "../components/Screen";
import { useGroup } from "../group/GroupContext";
import { font, makeStyles, space } from "../theme";

/** A group that spends in more than one currency: everyone's balance, roughly, in the group's own. */
export function ConvertedTotal({ converted }: { converted: NonNullable<BalancesDto["converted"]> }) {
  const styles = useStyles();
  const { me, nameOf } = useGroup();
  return (
    <Card>
      <Text style={styles.caps}>About {converted.currency} in total</Text>
      {converted.members
        .filter((m) => m.netMinor !== 0)
        .map((m) => (
          <View key={m.memberId} style={styles.line}>
            <Text style={styles.body}>{m.memberId === me.id ? "You" : nameOf(m.memberId)}</Text>
            <Text style={m.netMinor > 0 ? styles.owed : styles.owes}>
              {`${m.netMinor > 0 ? "gets back about" : "owes about"} ${formatMoney(Math.abs(m.netMinor), converted.currency)}`}
            </Text>
          </View>
        ))}
      <Text style={styles.muted}>
        {`Uses each expense's saved exchange rate. Settle up in each currency below.${
          converted.excludedCount > 0 ? ` ${converted.excludedCount} older ${converted.excludedCount === 1 ? "expense has" : "expenses have"} no rate yet.` : ""
        }`}
      </Text>
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  line: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md },
  body: { fontSize: font.sm, color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  caps: { fontSize: 12, fontWeight: "600", color: c.muted, textTransform: "uppercase" },
  owed: { fontSize: font.sm, color: c.owed },
  owes: { fontSize: font.sm, color: c.owes },
}));
