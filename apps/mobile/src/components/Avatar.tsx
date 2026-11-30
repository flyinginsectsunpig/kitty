import { StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

// Warm tints that sit with the orange brand; a name always gets the same one.
const TINTS = [
  { bg: "#ffedd5", fg: "#c2410c" }, // orange
  { bg: "#fef3c7", fg: "#b45309" }, // amber
  { bg: "#dcfce7", fg: "#15803d" }, // green
  { bg: "#e0f2fe", fg: "#0369a1" }, // sky
  { bg: "#f3e8ff", fg: "#7e22ce" }, // purple
  { bg: "#ffe4e6", fg: "#be123c" }, // rose
] as const;

function tintFor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TINTS[h % TINTS.length]!;
}

/** A name's first letter in a coloured circle. Decorative: the name is always written next to it. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const tint = tintFor(name);
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.circle, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint.bg }]}
    >
      <Text style={[styles.letter, { color: tint.fg, fontSize: size * 0.42 }]}>{letter}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border },
  letter: { fontWeight: "700" },
});
