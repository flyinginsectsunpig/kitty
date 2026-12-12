import { GROUP_COLOURS, bandColours, groupColour } from "../src/groups/colour";

// Distinct, valid ids without depending on the phone's random source.
const ids = Array.from({ length: 200 }, (_, i) => `${(i * 2654435761 >>> 0).toString(16).padStart(8, "0")}-1111-4111-8111-${(i * 40503).toString(16).padStart(12, "0")}`);

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test("a group always gets the same colour, whatever the case of its id", () => {
  const id = "AbCdEf12-1111-4111-8111-abcdefABCDEF";
  expect(groupColour(id)).toBe(groupColour(id));
  expect(groupColour(id.toUpperCase())).toBe(groupColour(id.toLowerCase()));
});

test("all five colours come up, none of them nearly always", () => {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(groupColour(id).name, (counts.get(groupColour(id).name) ?? 0) + 1);
  expect(counts.size).toBe(5);
  expect(Math.max(...counts.values())).toBeLessThanOrEqual(80);
});

test.each(GROUP_COLOURS.flatMap((c) => [[c.name, "light"] as const, [c.name, "dark"] as const]))("every text on the %s band is readable (%s)", (name, mode) => {
  const c = bandColours(GROUP_COLOURS.find((x) => x.name === name)!, mode);
  for (const key of ["accent", "text", "muted", "owes", "owed"] as const)
    expect({ key, readable: contrast(c[key], c.band) >= 4.5 }).toEqual({ key, readable: true });
});
