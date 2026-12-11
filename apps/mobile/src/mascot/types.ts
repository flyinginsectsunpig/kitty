/** One Blender curve as SVG: a filled shape, or a stroked line (round caps) of `width`. */
export type ArtPath = { d: string; fill?: string; stroke?: string; width?: number };

/** A pose layer in SVG units, with the coin it sits on (the app draws the coin itself, here). */
export type ArtLayer = { viewBox: string; coin: { cx: number; cy: number; r: number }; paths: ArtPath[] };
