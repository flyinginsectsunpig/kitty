import type { Ref } from "react";
import { Text, TextInput, View, type TextInputInstance, type TextInputProps } from "react-native";
import { font, makeStyles, radius, space, useColors } from "../theme";

/** A labelled text input; the label is also its accessibility label. */
export function TextField({ label, ...input }: { label: string; ref?: Ref<TextInputInstance> } & TextInputProps) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={c.faint} style={styles.field} {...input} />
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: space.xs },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  field: {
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
