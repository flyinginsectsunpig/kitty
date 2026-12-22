import { Text, View } from "react-native";
import { Card } from "../components/Screen";
import { font, makeStyles, space } from "../theme";
import { BILL_PAYMENT_MESSAGES, type BillPaymentsView } from "./billPaymentModel";
import { FactRow, fit, type Room } from "./PotPeople";

/**
 * Who paid what toward a bill, on its details (phase 5): the total, what's paid and what's left, then each person's
 * payments by date with reversed ones not counted, from the plan the screen already read (billPaymentModel). Nothing is
 * read or sent from here, and proof stays with the history. Withheld, and said so, when the bill's history doesn't account
 * for its figures. Every figure stays whole in `room` (FactRow, fit).
 */
export function BillPayments({ view, room }: { view: BillPaymentsView; room: Room }) {
  const styles = useStyles();
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>{BILL_PAYMENT_MESSAGES.heading}</Text>
      {view.kind === "withheld" ? (
        <Text style={styles.small}>{view.message}</Text>
      ) : (
        <>
          {view.summary.map((f, i) => (
            <FactRow key={f.label} label={f.label} value={f.value} room={room} line={i > 0} />
          ))}
          {view.notes.map((n) => (
            <Text key={n} style={styles.small} {...fit(n, font.sm, room)}>{n}</Text>
          ))}
          {view.payers.map((payer) => (
            <View key={payer.id} testID="bill-payer" style={[styles.person, styles.line]} accessible accessibilityLabel={payer.label}>
              <Text style={styles.name}>{payer.name}</Text>
              {payer.lines.map((l, i) => (
                <Text key={i} style={styles.small} {...fit(l, font.sm, room)}>{l}</Text>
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
  small: { fontSize: font.sm, color: c.muted },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  person: { gap: 2, paddingVertical: space.sm },
  line: { borderTopWidth: 1, borderColor: c.border },
}));
