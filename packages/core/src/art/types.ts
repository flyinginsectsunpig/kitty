/** One Blender curve as SVG: a filled shape, or a stroked line (round caps) of `width`. */
export type ArtPath = { d: string; fill?: string; stroke?: string; width?: number };

/** A pose, or one moving part of it, in SVG units. Parts of the same pose share a viewBox, so they line up. */
export type ArtLayer = { viewBox: string; paths: ArtPath[] };

/** A layer that sits on a coin (the app draws the coin itself, here). */
export type CoinLayer = ArtLayer & { coin: { cx: number; cy: number; r: number } };
