import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { Pressable, Text, View } from "react-native";
import { dayMonth, friendlyDay, localToday } from "../lib/day-month";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { Icon } from "./Icon";

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function toDate(iso: string): Date {
  const m = ISO.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
}

/** "Today, 30 Nov", "Yesterday, 29 Nov", "18 Nov", "18 Nov 2025". */
export function shownDate(iso: string): string {
  const day = friendlyDay(iso, localToday());
  return day === "Today" || day === "Yesterday" ? `${day}, ${dayMonth(iso)}` : day;
}

/** Android's calendar dialog, on `value` ("YYYY-MM-DD", or "" for today). */
export function openCalendar(value: string, onChange: (iso: string) => void) {
  DateTimePickerAndroid.open({
    mode: "date",
    value: toDate(value),
    onValueChange: (_event, date) => onChange(localToday(date)),
    onDismiss: () => {}, // closed without choosing: the date stays
  });
}

type Props = {
  label: string;
  /** "YYYY-MM-DD", or "" for no date (only when `optional`). */
  value: string;
  onChange: (iso: string) => void;
  disabled?: boolean;
  /** Can be left empty ("None"), with a Clear button once set. */
  optional?: boolean;
};

/** A date chosen from Android's calendar dialog, shown in words. */
export function DateField({ label, value, onChange, disabled = false, optional = false }: Props) {
  const styles = useStyles();
  const c = useColors();

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint="Opens a calendar"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => openCalendar(value, onChange)}
          style={({ pressed }) => [styles.field, pressed && styles.pressed, disabled && styles.off]}
        >
          <Text style={value ? styles.value : styles.empty}>{value ? shownDate(value) : "None"}</Text>
          <Icon name="calendar" color={c.muted} size={20} />
        </Pressable>
        {optional && value !== "" && !disabled && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${label}`} onPress={() => onChange("")} hitSlop={8} style={styles.clear}>
            <Text style={styles.clearText}>Clear</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: space.xs },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  field: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: c.fieldBorder,
    borderRadius: radius.field,
    paddingHorizontal: space.md,
    backgroundColor: c.card,
  },
  pressed: { backgroundColor: c.brand50 },
  off: { opacity: 0.5 },
  value: { fontSize: font.base, color: c.text },
  empty: { fontSize: font.base, color: c.faint },
  clear: { paddingHorizontal: space.sm, minHeight: 48, justifyContent: "center" },
  clearText: { fontSize: font.sm, fontWeight: "600", color: c.brand600 },
}));
