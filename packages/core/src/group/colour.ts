import { hashOf } from "./hash";

export type ColourName = "sky" | "violet" | "pink" | "indigo" | "teal";
export type Tint = { band: string; accent: string };
export type GroupColour = { name: ColourName; light: Tint; dark: Tint };

/** No red, green or orange: those already mean owing, owed and "press me". */
export const GROUP_COLOURS: readonly GroupColour[] = [
  { name: "sky", light: { band: "#e0f2fe", accent: "#0369a1" }, dark: { band: "#0c2d44", accent: "#7dd3fc" } },
  { name: "violet", light: { band: "#ede9fe", accent: "#6d28d9" }, dark: { band: "#2c1f57", accent: "#c4b5fd" } },
  { name: "pink", light: { band: "#fce7f3", accent: "#be185d" }, dark: { band: "#451a36", accent: "#f9a8d4" } },
  { name: "indigo", light: { band: "#e0e7ff", accent: "#4338ca" }, dark: { band: "#1f2960", accent: "#a5b4fc" } },
  { name: "teal", light: { band: "#d3f4f1", accent: "#0f766e" }, dark: { band: "#0b3a3a", accent: "#5eead4" } },
];

/** The saved colour; none, or a word this version doesn't know: worked out from the id, as before. */
export function groupColour(group: { id: string; colour?: string | null }): GroupColour {
  const saved = GROUP_COLOURS.find((c) => c.name === group.colour);
  return saved ?? GROUP_COLOURS[hashOf(group.id.toLowerCase()) % GROUP_COLOURS.length]!;
}
