import { GROUP_COLOURS } from "@kitty/core";
import { bandColours } from "../src/groups/colour";

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test.each(GROUP_COLOURS.flatMap((c) => [[c.name, "light"] as const, [c.name, "dark"] as const]))("every text on the %s band is readable (%s)", (name, mode) => {
  const c = bandColours(GROUP_COLOURS.find((x) => x.name === name)!, mode);
  for (const key of ["accent", "text", "muted", "owes", "owed"] as const)
    expect({ key, readable: contrast(c[key], c.band) >= 4.5 }).toEqual({ key, readable: true });
});
