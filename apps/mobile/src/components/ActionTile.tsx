import { Pressable, Text } from "react-native";
import { font, makeStyles, radius, space } from "../theme";

type Props = {
  /** Short visible text ("Wrapped"); `accessibilityLabel` carries the full name for screen readers. */
  label: string;
  accessibilityLabel: string;
  glyph: string;
  disabled?: boolean;
  /** Optional: an `expo-router` `<Link asChild>` passes its own. */
  onPress?: () => void;
};

/** A compact square action for a row of secondary things to do. */
export function ActionTile({ label, accessibilityLabel, glyph, disabled = false, onPress }: Props) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && !disabled && styles.pressed, disabled && styles.off]}
    >
      <Text style={styles.glyph} importantForAccessibility="no">
        {glyph}
      </Text>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  tile: {
    flex: 1,
    minHeight: 76,
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    paddingHorizontal: space.xs,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.card,
  },
  pressed: { backgroundColor: c.brand50 },
  off: { opacity: 0.5 },
  glyph: { fontSize: font.xl },
  label: { fontSize: font.sm, fontWeight: "600", color: c.text },
}));
