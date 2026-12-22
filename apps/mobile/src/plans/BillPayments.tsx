import { Text, View } from "react-native";
import { Card } from "../components/Screen";
import { font, makeStyles, space } from "../theme";
import { BILL_PAYMENT_MESSAGES, type BillPaymentsView } from "./billPaymentModel";

/**
 * Who paid what toward a bill, on its details (phase 5): the total, what's paid and what's left, then each person's
 * payments by date with reversed ones not counted, from the plan the screen already read (billPaymentModel). Nothing is
 * read or sent from here, and proof stays with the history. Withheld, and said so, when the bill's history doesn't account
 * for its figures.
 */
export function BillPayments({ view }: { view: BillPaymentsView }) {
  const styles = useStyles();
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>{BILL_PAYMENT_MESSAGES.heading}</Text>
      {view.kind === "withheld" ? (
        <Text style={styles.small}>{view.message}</Text>
      ) : (
        <>
          {view.summary.map((f, i) => (
            <View key={f.label} style={[styles.fact, i > 0 && styles.line]} accessible accessibilityLabel={`${f.label}: ${f.value}`}>
              <Text style={[styles.small, styles.grow]}>{f.label}</Text>
              <Text style={styles.body}>{f.value}</Text>
            </View>
          ))}
          {view.notes.map((n) => (
            <Text key={n} style={styles.small}>{n}</Text>
          ))}
          {view.payers.map((payer) => (
            <View key={payer.id} testID="bill-payer" style={[styles.person, styles.line]} accessible accessibilityLabel={payer.label}>
              <Text style={styles.name}>{payer.name}</Text>
              {payer.lines.map((l, i) => (
                <Text key={i} style={styles.small}>{l}</Text>
              ))}
            </View>
          ))}
        </>
      )}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  grow: { flexShrink: 1 },
  fact: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md, minHeight: 40, flexWrap: "wrap" },
  person: { gap: 2, paddingVertical: space.sm },
  line: { borderTopWidth: 1, borderColor: c.border },
}));
