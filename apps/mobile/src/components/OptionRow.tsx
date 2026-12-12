import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { font, makeStyles, space, useColors } from "../theme";
import { Icon, type IconName } from "./Icon";

/** A row saying what's chosen. Pressing it opens its choices: in place below it (`open`), or elsewhere (no `open`). */
export function OptionRow({ icon, label, value, open, disabled = false, onPress, children }: {
  icon: IconName;
  label: string;
  value: string;
  open?: boolean;
  disabled?: boolean;
  onPress: () => void;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open === undefined ? label : `${label}: ${value}`}
        accessibilityValue={open === undefined ? { text: value } : undefined}
        accessibilityState={{ disabled, expanded: open }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.off]}
      >
        <Icon name={icon} color={c.brand700} size={20} />
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
        <View style={open && styles.turned}>
          <Icon name="chevron" color={c.faint} size={18} />
        </View>
      </Pressable>
      {children && <View style={styles.below}>{children}</View>}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  row: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: 14 },
  pressed: { backgroundColor: c.brand50 },
  off: { opacity: 0.5 },
  label: { fontSize: font.base, color: c.muted },
  value: { flex: 1, textAlign: "right", fontSize: font.base, fontWeight: "600", color: c.text },
  turned: { transform: [{ rotate: "90deg" }] },
  below: { paddingHorizontal: 14, paddingBottom: 14, gap: space.sm },
}));
