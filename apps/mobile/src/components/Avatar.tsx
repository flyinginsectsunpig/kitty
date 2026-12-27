import { Text, useColorScheme, View } from "react-native";
import { faceLetter, faceTint } from "@kitty/core";
import { makeStyles, useColors } from "../theme";

/** A name's first letter in a coloured circle. Decorative: the name is always written next to it. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const styles = useStyles();
  const c = useColors();
  const tints = faceTint(name);
  const tint = useColorScheme() === "dark" ? { bg: c.subtle, fg: tints.dark.fg } : tints.light;
  return (
    <View
      testID="avatar"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.circle, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint.bg }]}
    >
      <Text allowFontScaling={false} style={[styles.letter, { color: tint.fg, fontSize: size * 0.42 }]}>{faceLetter(name)}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  circle: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: c.border },
  letter: { fontWeight: "700" },
}));
