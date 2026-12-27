// The cat's drawings, one copy for the app and the website. Its own entry (`@kitty/core/art`): they're big, and most code doesn't draw.
import { art } from "./art.generated";
import type { ArtLayer } from "./types";

export { art };
export type { ArtLayer, ArtPath, CoinLayer } from "./types";
export type CatLayer = keyof typeof art;

/** The height a viewBox takes at `width`, keeping its proportions. */
export function boxHeight(viewBox: string, width: number): number {
  const [, , w, h] = viewBox.split(" ").map(Number);
  return (width * h!) / w!;
}

/**
 * A viewBox around just what a layer draws, padded by half its widest stroke. A layer's own viewBox is the whole
 * coin scene (the asleep cat's is mostly the coin below it), which is too tall for the cat on its own. The paths are
 * absolute M/C/Z only, so their numbers are x,y pairs, and a curve stays inside its control points.
 */
export function drawnViewBox(layer: ArtLayer): string {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of layer.paths) {
    const n = p.d.match(/-?\d*\.?\d+/g)!.map(Number);
    for (let i = 0; i + 1 < n.length; i += 2) {
      xs.push(n[i]!);
      ys.push(n[i + 1]!);
    }
  }
  const pad = Math.max(0, ...layer.paths.map((p) => p.width ?? 0)) / 2;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return `${x} ${y} ${Math.max(...xs) + pad - x} ${Math.max(...ys) + pad - y}`;
}
