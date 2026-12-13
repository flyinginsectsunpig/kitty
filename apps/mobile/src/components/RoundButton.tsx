import { Pressable, Text, View } from "react-native";
import { makeStyles, SNUG, space, useColors } from "../theme";
import { Icon, type IconName } from "./Icon";

/** A round button with its name under it. `lit` makes it orange: it's the next thing to do. */
export function RoundButton({ icon, label, spoken = label, lit = false, disabled = false, onPress }: {
  icon: IconName;
  label: string;
  /** What a screen reader says, when the short label alone isn't clear. */
  spoken?: string;
  lit?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.off]}
    >
      <View testID={`round-${icon}`} style={[styles.circle, lit && styles.lit]}>
        <Icon name={icon} color={lit ? c.onBrand : c.brand700} size={24} />
      </View>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={SNUG}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  button: { flex: 1, alignItems: "center", gap: space.sm },
  pressed: { opacity: 0.7 },
  off: { opacity: 0.5 },
  circle: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center", backgroundColor: c.card, borderWidth: 1, borderColor: c.border },
  lit: { backgroundColor: c.brand600, borderColor: c.brand600 },
  label: { fontSize: 13, fontWeight: "600", color: c.text },
}));
