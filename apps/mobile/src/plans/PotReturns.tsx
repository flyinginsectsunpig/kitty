import { Text, View } from "react-native";
import { AmountInput } from "../components/AmountInput";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { font, makeStyles, radius, space } from "../theme";
import { RETURN_MESSAGES, type ReturnDraft, type ReturnForm } from "./potReturnModel";
import { fit, type Room } from "./PotPeople";

/**
 * The form for money back out of a pot, on its details (phase 5): who it goes to for a refund, picked by the person and
 * never for them, what can go out, and the amount, its figures whole in `room` (fit). Nothing is sent from here: Review
 * hands it to the details screen, which checks it (potReturnModel) and confirms it like every other money action.
 */
export function PotReturns({ form, draft, currency, error, room, onChange, onReview, onCancel }: {
  form: ReturnForm;
  draft: ReturnDraft;
  currency: string;
  error: string | null;
  room: Room;
  onChange: (next: Partial<ReturnDraft>) => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const recipients = form.recipients;
  return (
    <>
      <Text accessibilityRole="header" style={styles.heading}>{form.heading}</Text>
      {form.limits.map((l) => (
        <Text key={l} style={styles.small} {...fit(l, font.sm, room)}>{l}</Text>
      ))}
      {recipients && (
        <Chips
          label={RETURN_MESSAGES.recipients}
          options={recipients.map((r) => r.id)}
          value={draft.memberId ?? ""}
          onChange={(memberId) => onChange({ memberId })}
          render={(id) => recipients.find((r) => r.id === id)?.label ?? ""}
        />
      )}
      <View style={styles.field}>
        <Text style={styles.small}>{`${form.amountLabel} (${currency})`}</Text>
        <AmountInput label={form.amountLabel} currency={currency} value={draft.amount} onChange={(amount) => onChange({ amount })} style={styles.input} />
      </View>
      <ErrorBanner message={error} />
      <Button title="Review" onPress={onReview} />
      <Button title="Cancel" variant="secondary" onPress={onCancel} />
    </>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  field: { gap: space.xs },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: c.fieldBorder,
    borderRadius: radius.field,
    paddingHorizontal: space.md,
    fontSize: font.base,
    color: c.text,
    backgroundColor: c.card,
  },
}));
