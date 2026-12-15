import { GROUP_COLOURS, type GroupColour, groupColour, type Tint } from "@kitty/core";
import { useColorScheme } from "react-native";
import { dark, light } from "../theme";

export type BandColours = Tint & { text: string; muted: string; owes: string; owed: string };

/** What's written on a band. The usual green is too faint on the light bands at small sizes, so they get a darker one. */
export function bandColours(colour: GroupColour, mode: "light" | "dark"): BandColours {
  const c = mode === "dark" ? dark : light;
  return { ...colour[mode], text: c.text, muted: c.muted, owes: c.owes, owed: mode === "dark" ? c.owed : "#166534" };
}

/** A group's band colours (its saved colour, else the one its id gives) for the phone's light or dark setting. */
export function useBand(group: { id: string; colour?: string | null }): BandColours {
  return bandColours(groupColour(group), useColorScheme() === "dark" ? "dark" : "light");
}

/** The colour of the screens that belong to no group (your pay, invites, notifications). */
export const SKY = GROUP_COLOURS[0]!;

/** The sky band's colours for the phone's light or dark setting. */
export function useSky(): BandColours {
  return bandColours(SKY, useColorScheme() === "dark" ? "dark" : "light");
}
