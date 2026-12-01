import { StyleSheet, useColorScheme } from "react-native";

/**
 * The web app's look (apps/web/src/app/globals.css and the Tailwind stone palette), for native components, in the
 * phone's light or dark setting. Dark mode matches web's `dark:` classes (stone-950 page, stone-900 cards).
 */
export type Palette = {
  brand50: string; // tinted surfaces (the balance summary, pressed rows); a neutral grey in dark mode, never brown
  brand100: string; // their borders
  brand500: string;
  brand600: string; // buttons and links
  brand700: string;
  owed: string;
  owes: string;
  bg: string; // the page
  card: string;
  border: string;
  fieldBorder: string;
  text: string;
  muted: string;
  faint: string; // placeholders and hints, never body text
  errorBg: string;
  errorBorder: string;
  onBrand: string; // text on brand600
  brandDisabled: string; // a disabled orange button's fill (drawn at half opacity)
  subtle: string; // quiet fills: unclaimed rows, the QR panel's frame
  inset: string; // a box inside a card
  track: string; // the segmented control's background
  successBg: string;
  warnBg: string;
};

export const light: Palette = {
  brand50: "#fff7ed",
  brand100: "#ffedd5",
  brand500: "#f97316",
  brand600: "#ea580c",
  brand700: "#c2410c",
  owed: "#15803d",
  owes: "#b91c1c",
  bg: "#fafaf9", // stone-50
  card: "#ffffff",
  border: "#e7e5e4", // stone-200
  fieldBorder: "#d6d3d1", // stone-300
  text: "#1c1917", // stone-900
  muted: "#57534e", // stone-600
  faint: "#a8a29e", // stone-400
  errorBg: "#fef2f2",
  errorBorder: "#fecaca",
  onBrand: "#ffffff",
  brandDisabled: "#ea580c",
  subtle: "#f5f5f4", // stone-100
  inset: "#fafaf9",
  track: "#ecebea",
  successBg: "#f0fdf4",
  warnBg: "#fffbeb",
};

export const dark: Palette = {
  // Darkened orange reads as brown: tinted surfaces are neutral, and orange stays an accent (borders, buttons).
  brand50: "#292524", // stone-800
  brand100: "#c2410c", // orange-700
  brand500: "#f97316",
  brand600: "#ea580c",
  brand700: "#fb923c", // orange-400: readable as text on dark
  owed: "#4ade80", // green-400
  owes: "#f87171", // red-400
  bg: "#0c0a09", // stone-950
  card: "#1c1917", // stone-900
  border: "#292524", // stone-800
  fieldBorder: "#44403c", // stone-700
  text: "#f5f5f4", // stone-100
  muted: "#a8a29e", // stone-400
  faint: "#78716c", // stone-500
  errorBg: "#450a0a", // red-950
  errorBorder: "#7f1d1d", // red-900
  onBrand: "#ffffff",
  brandDisabled: "#57534e", // stone-600
  subtle: "#292524", // stone-800
  inset: "#0c0a09",
  track: "#292524",
  successBg: "#052e16", // green-950
  warnBg: "#292524", // stone-800
};

/** What `StyleSheet.create` accepts (React Native 0.88 doesn't export the type by name). */
type Styles = Parameters<typeof StyleSheet.create>[0];

/** The palette for the phone's light or dark setting. */
export function useColors(): Palette {
  return useColorScheme() === "dark" ? dark : light;
}

/**
 * Styles built from the palette, made once for each setting: `const useStyles = makeStyles((c) => ({ … }))` beside
 * the component, then `const styles = useStyles()` inside it.
 */
export function makeStyles<S extends Styles>(build: (c: Palette) => S & Styles): () => Readonly<S> {
  const sheets = { light: StyleSheet.create(build(light)), dark: StyleSheet.create(build(dark)) };
  return function useStyles() {
    return useColorScheme() === "dark" ? sheets.dark : sheets.light;
  };
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { field: 12, card: 16 } as const;
export const font = { sm: 14, base: 16, lg: 18, xl: 22, title: 32 } as const;
