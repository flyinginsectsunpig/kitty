import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { Icon } from "./Icon";

/** `icon` draws a small copy icon instead of the words, which a screen reader still hears. */
export function CopyButton({ text, label = "Copy", icon = false }: { text: string; label?: string; icon?: boolean }) {
  const styles = useStyles();
  const c = useColors();
  const [copied, setCopied] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? "Copied" : label}
      onPress={() =>
        void Clipboard.setStringAsync(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        })
      }
      style={icon ? styles.icon : styles.button}
    >
      {icon && !copied ? <Icon name="copy" color={c.brand700} size={20} /> : <Text style={styles.text}>{copied ? "Copied" : label}</Text>}
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  button: { minHeight: 40, paddingHorizontal: space.md, justifyContent: "center", borderRadius: radius.field, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.card },
  icon: { minWidth: 48, minHeight: 48, paddingHorizontal: space.sm, alignItems: "center", justifyContent: "center" },
  text: { fontSize: font.sm, fontWeight: "600", color: c.text },
}));
