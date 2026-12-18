import { useState } from "react";
import { Pressable, Text, TextInput, View, type TextInputProps } from "react-native";
import { font, makeStyles, radius, space, useColors } from "../theme";

/** A labelled password box with a Show/Hide toggle. */
export function PasswordField({ label, ...input }: { label: string } & Omit<TextInputProps, "secureTextEntry">) {
  const styles = useStyles();
  const c = useColors();
  const [visible, setVisible] = useState(false);
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.field}>
        <TextInput accessibilityLabel={label} placeholderTextColor={c.faint} secureTextEntry={!visible} style={styles.input} {...input} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={visible ? "Hide password" : "Show password"}
          onPress={() => setVisible((v) => !v)}
          hitSlop={space.sm}
        >
          <Text style={styles.toggle}>{visible ? "Hide" : "Show"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: space.xs },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  field: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    borderWidth: 1,
    borderColor: c.fieldBorder,
    borderRadius: radius.field,
    paddingHorizontal: space.md,
    backgroundColor: c.card,
    gap: space.sm,
  },
  input: { flex: 1, fontSize: font.base, color: c.text, paddingVertical: space.sm },
  toggle: { fontSize: font.sm, fontWeight: "600", color: c.brand700 },
}));
