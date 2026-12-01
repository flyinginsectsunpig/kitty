import { Pressable, Text, View } from "react-native";
import { font, makeStyles, space } from "../theme";

/** `accessibilityLabel` is for a screen reader when the visible label alone doesn't say enough (a grid's column name). */
export function Checkbox({
  label,
  checked,
  onChange,
  disabled = false,
  accessibilityLabel = label,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={[styles.row, disabled && styles.disabled]}
      hitSlop={6}
    >
      <View style={[styles.box, checked && styles.on]}>{checked && <Text style={styles.tick}>✓</Text>}</View>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44, flex: 1 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: c.fieldBorder, alignItems: "center", justifyContent: "center", backgroundColor: c.card },
  on: { backgroundColor: c.brand600, borderColor: c.brand600 },
  tick: { color: c.onBrand, fontSize: 14, fontWeight: "700" },
  label: { fontSize: font.base, color: c.text },
  disabled: { opacity: 0.4 },
}));
