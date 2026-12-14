import { useColorScheme } from "react-native";
import { hashOf } from "../lib/hash";
import { dark, light } from "../theme";

export type Tint = { band: string; accent: string };
export type GroupColour = { name: "sky" | "violet" | "pink" | "indigo" | "teal"; light: Tint; dark: Tint };

/** No red, green or orange: those already mean owing, owed and "press me". */
export const GROUP_COLOURS: readonly GroupColour[] = [
  { name: "sky", light: { band: "#e0f2fe", accent: "#0369a1" }, dark: { band: "#0c2d44", accent: "#7dd3fc" } },
  { name: "violet", light: { band: "#ede9fe", accent: "#6d28d9" }, dark: { band: "#2c1f57", accent: "#c4b5fd" } },
  { name: "pink", light: { band: "#fce7f3", accent: "#be185d" }, dark: { band: "#451a36", accent: "#f9a8d4" } },
  { name: "indigo", light: { band: "#e0e7ff", accent: "#4338ca" }, dark: { band: "#1f2960", accent: "#a5b4fc" } },
  { name: "teal", light: { band: "#d3f4f1", accent: "#0f766e" }, dark: { band: "#0b3a3a", accent: "#5eead4" } },
];

/** The group's colour: picked from its id, so everyone in it sees the same one and it never changes. */
export function groupColour(groupId: string): GroupColour {
  return GROUP_COLOURS[hashOf(groupId.toLowerCase()) % GROUP_COLOURS.length]!;
}

export type BandColours = Tint & { text: string; muted: string; owes: string; owed: string };

/** What's written on a band. The usual green is too faint on the light bands at small sizes, so they get a darker one. */
export function bandColours(colour: GroupColour, mode: "light" | "dark"): BandColours {
  const c = mode === "dark" ? dark : light;
  return { ...colour[mode], text: c.text, muted: c.muted, owes: c.owes, owed: mode === "dark" ? c.owed : "#166534" };
}

/** A group's band colours for the phone's light or dark setting. */
export function useBand(groupId: string): BandColours {
  return bandColours(groupColour(groupId), useColorScheme() === "dark" ? "dark" : "light");
}

/** The colour of the screens that belong to no group (your pay, invites, notifications). */
export const SKY = GROUP_COLOURS[0]!;

/** The sky band's colours for the phone's light or dark setting. */
export function useSky(): BandColours {
  return bandColours(SKY, useColorScheme() === "dark" ? "dark" : "light");
}
