import { readFileSync } from "node:fs";
import { GROUP_COLOURS } from "@kitty/core";
import { describe, expect, test } from "vitest";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const DARK = "@media (prefers-color-scheme: dark) {";

/** What's between the braces that open at or after `from`. */
function block(text: string, from: number): string {
  const open = text.indexOf("{", from);
  for (let i = open, depth = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("globals.css: a brace isn't closed");
}

const darkCss = block(css, css.indexOf(DARK));
const sheets = { light: css.slice(0, css.indexOf(DARK)), dark: darkCss };

/** The `--name: value` pairs a selector sets, in light or in dark. */
function vars(mode: "light" | "dark", selector: string): Record<string, string> {
  const at = sheets[mode].indexOf(`${selector} {`);
  if (at < 0) throw new Error(`globals.css has no ${selector} for ${mode}`);
  return Object.fromEntries([...block(sheets[mode], at).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** The pairs that are too faint, so a failure names them. */
const faint = (inks: Record<string, string>, grounds: Record<string, string>) =>
  Object.entries(inks).flatMap(([ink, a]) => Object.entries(grounds).flatMap(([ground, b]) => (contrast(a, b) >= 4.5 ? [] : [`${ink} on ${ground}: ${contrast(a, b).toFixed(2)}`])));

describe.each(["light", "dark"] as const)("in %s", (mode) => {
  const page = vars(mode, ":root");

  test.each(GROUP_COLOURS.map((c) => [c.name, c] as const))("%s is the app's colour, and everything written on it can be read", (name, colour) => {
    const own = vars(mode, `[data-colour="${name}"]`);
    expect({ band: own.band, accent: own.accent }).toEqual(colour[mode]);
    const { text, muted, owes, owed } = page as { text: string; muted: string; owes: string; owed: string };
    expect(faint({ text, muted, owes, owed, accent: own.accent! }, { band: own.band!, card: page.card!, page: page.bg! })).toEqual([]);
  });

  test.each(GROUP_COLOURS.map((c) => [c.name]))("the words in the middle of a %s table can be read", (name) => {
    const { table } = vars(mode, `[data-colour="${name}"]`);
    const on = { ...page, ...vars(mode, ".on-table") };
    expect(faint({ text: on.text!, muted: on.muted!, owes: on.owes!, owed: on.owed! }, { table: table! })).toEqual([]);
  });

  test("links and hints on a card or the page can be read", () => {
    expect(faint({ link: page.link!, faint: page.faint! }, { card: page.card!, page: page.bg! })).toEqual([]);
  });
});
