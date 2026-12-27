/**
 * Sizing words and figures to the room they're set in, for the plan feed, the fridge, details and reviews alike: pure
 * arithmetic on the text as it's shown, so nothing that sets text has to reach into another screen's drawing for it.
 */

/** The width a text has to fit in, and the phone's text scale (never under 1). */
export type Room = { width: number; scale: number };

/** A room `width` points across at the phone's text scale `fontScale`: never narrower than nothing, nor scaled under 1. */
export const roomFor = (width: number, fontScale: number): Room => ({ width: Math.max(0, width), scale: Math.max(1, fontScale) });

/**
 * About how wide `text` sets on one line at `size` points before the phone's text scale, on the generous side: capitals
 * 0.68em, digits 0.58em, spaces (a figure's no-break ones too) and thin marks 0.28em, anything else 0.54em. For choosing a
 * layout only: nothing is ever cut to it.
 */
export function setWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += /[\s.,:;'·|!ilj]/.test(ch) ? 0.28 : /[0-9]/.test(ch) ? 0.58 : /[A-Z]/.test(ch) ? 0.68 : 0.54;
  return em * size;
}

/** The widest stretch of `text` that can't wrap onto another line: a word, or a figure its no-break spaces hold together. */
export const unbroken = (text: string, size: number) => Math.max(0, ...text.split(/[ \n-]+/).map((w) => setWidth(w, size)));

/**
 * A figure kept on one line, shrinking rather than splitting its digits, for when even the widest place for it is too
 * narrow at the phone's text size (`fits` false). Otherwise it's left to set at full size.
 */
export const keepWhole = (fits: boolean) => (fits ? {} : { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.5 });

/**
 * How `text`, set at `size` points, keeps every figure's digits (held together by their no-break spaces) and every word whole
 * in `width` at the phone's text size: as it is while its widest stretch fits. Past that, a figure on its own is kept on one
 * line, smaller (keepWhole); words with figures among them grow only as far as that stretch still fits, wrapping between
 * words. Nothing is cut, and what's read out is the text as it is.
 */
export function fit(text: string, size: number, room: Room, width = room.width) {
  const widest = unbroken(text, size);
  if (widest * room.scale <= width) return {};
  if (text.split(/[ \n-]+/).filter(Boolean).length <= 1) return keepWhole(false);
  return { maxFontSizeMultiplier: Math.max(1, width / widest) };
}

/**
 * A button's title naming a figure: `lead` and the figure while the figure fits whole in `width` (inside the button's own
 * border and padding) at `size` and the phone's text size; past that, `lead` alone, the figure being the one shown above it
 * and the button's spoken name still saying it.
 */
export const figureTitle = (lead: string, figure: string, size: number, room: Room, width: number) =>
  setWidth(figure, size) * room.scale <= width ? `${lead} ${figure}` : lead;
