import { exponent, parseMoney, toDecimalString } from "@kitty/money";
import { useState } from "react";
import { Switch, Text, View } from "react-native";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { DateField } from "../components/DateField";
import { ErrorBanner } from "../components/ErrorBanner";
import { TextField } from "../components/TextField";
import { font, makeStyles, space } from "../theme";

/** What a bill form produces: everything the ledger needs except the id, currency and today. */
export type BillFields = { name: string; expectedMinor: number; varies: boolean; repeat: "monthly" | "once"; dayOfMonth: number | null; onDate: string | null };

const REPEATS = ["monthly", "once"] as const;

/**
 * Adding or editing a bill: name, amount, whether it changes each month, and monthly on a day or just once on a date.
 * Save stays off until the form makes a bill (and until `ready`: the main currency is known).
 */
export function BillForm({ currency, initial, ready, offline = false, busy, error, onSave, onDelete }: {
  currency: string;
  offline?: boolean;
  initial?: BillFields;
  ready: boolean;
  busy: boolean;
  error: string | null;
  onSave: (fields: BillFields) => void;
  onDelete?: () => void;
}) {
  const styles = useStyles();
  const [name, setName] = useState(initial?.name ?? "");
  const [amount, setAmount] = useState(initial ? toDecimalString(initial.expectedMinor, exponent(currency)) : "");
  const [varies, setVaries] = useState(initial?.varies ?? false);
  const [repeat, setRepeat] = useState<"monthly" | "once">(initial?.repeat ?? "monthly");
  const [day, setDay] = useState(initial?.dayOfMonth ? String(initial.dayOfMonth) : "");
  const [date, setDate] = useState(initial?.onDate ?? "");

  const expectedMinor = parseMoney(amount, currency);
  const dayNumber = /^\d{1,2}$/.test(day.trim()) ? Number(day.trim()) : NaN;
  const fields: BillFields | null =
    name.trim() && expectedMinor && (repeat === "monthly" ? dayNumber >= 1 && dayNumber <= 31 : date !== "")
      ? { name: name.trim(), expectedMinor, varies, repeat, dayOfMonth: repeat === "monthly" ? dayNumber : null, onDate: repeat === "once" ? date : null }
      : null;

  return (
    <View style={styles.form}>
      <TextField label="Name" value={name} onChangeText={setName} placeholder="Rent" />
      <TextField label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="6000" />
      <View style={styles.row}>
        <Text style={styles.label}>Amount changes each month</Text>
        <Switch accessibilityLabel="Amount changes each month" value={varies} onValueChange={setVaries} />
      </View>
      <Chips label="Repeats" options={REPEATS} value={repeat} onChange={setRepeat} render={(o) => (o === "monthly" ? "Repeats monthly" : "Just once")} />
      {repeat === "monthly" ? (
        <TextField label="Day of the month" value={day} onChangeText={setDay} keyboardType="number-pad" placeholder="1" />
      ) : (
        <DateField label="Date" value={date} onChange={setDate} />
      )}
      <ErrorBanner message={error} />
      <Button title="Save" disabled={!fields || !ready || offline} busy={busy} onPress={() => fields && onSave(fields)} />
      {onDelete && <Button title="Delete bill" variant="danger" disabled={busy || offline} onPress={onDelete} />}
      {offline && <Text style={styles.note}>Needs a connection</Text>}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  form: { gap: space.md },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { fontSize: font.base, color: c.text, flex: 1 },
  note: { fontSize: font.sm, color: c.muted, textAlign: "center" },
}));
