import { hashOf } from "./group/hash";

export type FaceTint = { light: { bg: string; fg: string }; dark: { fg: string } };

// Warm tints that sit with the orange brand; a name always gets the same one. Dark mode: the letter keeps its colour
// (Tailwind 300s) on the same neutral circle, since dark orange and amber fills read as brown.
const TINTS: readonly FaceTint[] = [
  { light: { bg: "#ffedd5", fg: "#c2410c" }, dark: { fg: "#fdba74" } }, // orange
  { light: { bg: "#fef3c7", fg: "#b45309" }, dark: { fg: "#fcd34d" } }, // amber
  { light: { bg: "#dcfce7", fg: "#15803d" }, dark: { fg: "#86efac" } }, // green
  { light: { bg: "#e0f2fe", fg: "#0369a1" }, dark: { fg: "#7dd3fc" } }, // sky
  { light: { bg: "#f3e8ff", fg: "#7e22ce" }, dark: { fg: "#d8b4fe" } }, // purple
  { light: { bg: "#ffe4e6", fg: "#be123c" }, dark: { fg: "#fda4af" } }, // rose
];

/** The colours of a person's circle, the same in the app and on the website. */
export function faceTint(name: string): FaceTint {
  return TINTS[hashOf(name) % TINTS.length]!;
}

/** The letter in a person's circle. */
export function faceLetter(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
}
