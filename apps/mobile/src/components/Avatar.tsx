import { Text, useColorScheme, View } from "react-native";
import { makeStyles, useColors } from "../theme";

// Warm tints that sit with the orange brand; a name always gets the same one. Dark mode: the letter keeps its colour
// (Tailwind 300s) on the same neutral circle, since dark orange and amber fills read as brown.
const TINTS = [
  { light: { bg: "#ffedd5", fg: "#c2410c" }, dark: { fg: "#fdba74" } }, // orange
  { light: { bg: "#fef3c7", fg: "#b45309" }, dark: { fg: "#fcd34d" } }, // amber
  { light: { bg: "#dcfce7", fg: "#15803d" }, dark: { fg: "#86efac" } }, // green
  { light: { bg: "#e0f2fe", fg: "#0369a1" }, dark: { fg: "#7dd3fc" } }, // sky
  { light: { bg: "#f3e8ff", fg: "#7e22ce" }, dark: { fg: "#d8b4fe" } }, // purple
  { light: { bg: "#ffe4e6", fg: "#be123c" }, dark: { fg: "#fda4af" } }, // rose
] as const;

function tintFor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TINTS[h % TINTS.length]!;
}

/** A name's first letter in a coloured circle. Decorative: the name is always written next to it. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const styles = useStyles();
  const c = useColors();
  const tints = tintFor(name);
  const tint = useColorScheme() === "dark" ? { bg: c.subtle, fg: tints.dark.fg } : tints.light;
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <View
      testID="avatar"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.circle, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint.bg }]}
    >
      <Text style={[styles.letter, { color: tint.fg, fontSize: size * 0.42 }]}>{letter}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  circle: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: c.border },
  letter: { fontWeight: "700" },
}));
