import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { Icon, type IconName } from "./Icon";

type Props = {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  /** Drawn before the title. */
  icon?: IconName;
  /** When the visible title alone is ambiguous ("Invite" on every row). */
  accessibilityLabel?: string;
};

export function Button({ title, onPress, variant = "primary", disabled = false, busy = false, icon, accessibilityLabel }: Props) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  const ink = { primary: c.onBrand, secondary: c.text, danger: c.owes }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.base, styles[variant], pressed && !off && styles.pressed, off && styles.off, off && variant === "primary" && styles.offPrimary]}
    >
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <View style={styles.words}>
          {icon && <Icon name={icon} color={ink} size={20} />}
          <Text style={[styles.text, { color: ink }]}>{title}</Text>
        </View>
      )}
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
  offPrimary: { backgroundColor: c.brandDisabled }, // half-opacity orange is brown on a dark page
  text: { fontSize: font.base, fontWeight: "600", textAlign: "center", flexShrink: 1 },
  words: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm },
}));
