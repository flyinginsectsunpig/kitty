import { render, screen } from "@testing-library/react-native";
import * as RN from "react-native";
import { Text } from "react-native";
import { dark, fontFamily, light, makeStyles, useColors, type Palette } from "../src/theme";

/** WCAG relative luminance contrast of two "#rrggbb" colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const scheme = (value: "light" | "dark") => jest.spyOn(RN, "useColorScheme").mockReturnValue(value);
afterEach(() => jest.restoreAllMocks());

test("the dark palette names the same colours as the light one", () => {
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
});

test.each([
  ["light", light],
  ["dark", dark],
] as const)("%s text is readable (WCAG AA) on the page, cards and tinted surfaces", (_name, c: Palette) => {
  for (const surface of [c.bg, c.card]) {
    expect(contrast(c.text, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.muted, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.owed, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.owes, surface)).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrast(c.text, c.brand50)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.owed, c.brand50)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.owes, c.brand50)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.onBrand, c.brand600)).toBeGreaterThanOrEqual(3); // bold button text (large-text rule)
  expect(contrast(c.text, c.errorBg)).toBeGreaterThanOrEqual(4.5);
});

function Probe() {
  const c = useColors();
  const styles = useStyles();
  return <Text style={styles.box}>{c === dark ? "dark" : "light"}</Text>;
}
const useStyles = makeStyles((c) => ({ box: { backgroundColor: c.card, color: c.text } }));

test("useColors and makeStyles follow the phone's light setting", async () => {
  scheme("light");
  await render(<Probe />);
  expect(screen.getByText("light")).toHaveStyle({ backgroundColor: light.card, color: light.text });
});

test("useColors and makeStyles follow the phone's dark setting", async () => {
  scheme("dark");
  await render(<Probe />);
  expect(screen.getByText("dark")).toHaveStyle({ backgroundColor: dark.card, color: dark.text });
});

/** HSL saturation (0–1) of "#rrggbb": brown is a dark, saturated orange. */
function saturation(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
}

test("dark mode's tinted surfaces are neutral greys, not brown", () => {
  for (const surface of [dark.brand50, dark.warnBg, dark.brandDisabled]) expect(saturation(surface)).toBeLessThan(0.15);
});

test("a disabled orange button keeps its orange in light mode", () => {
  expect(light.brandDisabled).toBe(light.brand600);
});

test.each([
  [undefined, "PlusJakartaSans-Regular"],
  ["400", "PlusJakartaSans-Regular"],
  ["normal", "PlusJakartaSans-Regular"],
  ["500", "PlusJakartaSans-SemiBold"],
  ["600", "PlusJakartaSans-SemiBold"],
  ["700", "PlusJakartaSans-Bold"],
  ["bold", "PlusJakartaSans-Bold"],
  ["800", "PlusJakartaSans-Bold"],
] as const)("weight %s uses %s", (weight, family) => {
  expect(fontFamily(weight)).toBe(family);
});

test("makeStyles gives text styles the font for their weight and leaves others alone", async () => {
  const useS = makeStyles(() => ({ title: { fontSize: 22, fontWeight: "700" }, box: { padding: 4 }, own: { fontSize: 12, fontFamily: "monospace" } }));
  let s: any;
  function Probe() {
    s = useS();
    return null;
  }
  await render(<Probe />);
  expect(s.title.fontFamily).toBe("PlusJakartaSans-Bold");
  expect(s.box.fontFamily).toBeUndefined();
  expect(s.own.fontFamily).toBe("monospace");
});

test("a style that only sets a weight gets that weight's font too", async () => {
  const useS = makeStyles(() => ({ strong: { fontWeight: "600" }, plain: { color: "#000" } }));
  let s: any;
  function Probe() {
    s = useS();
    return null;
  }
  await render(<Probe />);
  expect(s.strong.fontFamily).toBe("PlusJakartaSans-SemiBold");
  expect(s.plain.fontFamily).toBeUndefined();
});

test("a mapped style drops its fontWeight: on Android a custom font plus a weight falls back to the system font", async () => {
  const useS = makeStyles(() => ({ title: { fontSize: 22, fontWeight: "700" }, strong: { fontWeight: "600" } }));
  let s: any;
  function Probe() {
    s = useS();
    return null;
  }
  await render(<Probe />);
  expect(s.title.fontWeight).toBe("normal");
  expect(s.strong.fontWeight).toBe("normal");
  expect(s.title.fontFamily).toBe("PlusJakartaSans-Bold");
});
