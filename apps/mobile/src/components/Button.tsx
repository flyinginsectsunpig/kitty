import { ActivityIndicator, Pressable, Text } from "react-native";
import { font, makeStyles, radius, space, useColors } from "../theme";

type Props = {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  /** When the visible title alone is ambiguous ("Invite" on every row). */
  accessibilityLabel?: string;
};

export function Button({ title, onPress, variant = "primary", disabled = false, busy = false, accessibilityLabel }: Props) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.base, styles[variant], pressed && !off && styles.pressed, off && styles.off]}
    >
      {busy ? <ActivityIndicator color={variant === "primary" ? c.onBrand : c.text} /> : <Text style={[styles.text, variant === "primary" ? styles.onPrimary : variant === "danger" ? styles.onDanger : null]}>{title}</Text>}
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  base: { minHeight: 48, borderRadius: radius.field, paddingHorizontal: space.lg, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: c.brand600 },
  secondary: { backgroundColor: c.card, borderWidth: 1, borderColor: c.fieldBorder },
  danger: { backgroundColor: c.card, borderWidth: 1, borderColor: c.owes },
  pressed: { opacity: 0.85 },
  off: { opacity: 0.5 },
  text: { fontSize: font.base, fontWeight: "600", color: c.text },
  onPrimary: { color: c.onBrand },
  onDanger: { color: c.owes },
}));
