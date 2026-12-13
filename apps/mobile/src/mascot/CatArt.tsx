import Svg, { G, Path } from "react-native-svg";
import { art } from "./art.generated";
import type { ArtLayer } from "./types";

export type CatLayer = keyof typeof art;

/** The drawn fish's own colours, for `tint` to swap. */
export const FISH = "#fed7aa";
export const FISH_LINE = "#c2410c";

/**
 * A layer's paths, for drawing inside an Svg that uses the layer's viewBox (the coin draws its own Svg this way). `tint`
 * swaps colours: what's drawn in a key comes out in its value.
 */
export function ArtPaths({ layer, tint = {} }: { layer: ArtLayer; tint?: Record<string, string> }) {
  const ink = (colour?: string) => colour && (tint[colour] ?? colour);
  return (
    <G>
      {layer.paths.map((p, i) =>
        p.stroke ? (
          <Path key={i} d={p.d} fill="none" stroke={ink(p.stroke)} strokeWidth={p.width} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <Path key={i} d={p.d} fill={ink(p.fill)} />
        ),
      )}
    </G>
  );
}

/** The height a viewBox takes at `width`, keeping its proportions. */
export function boxHeight(viewBox: string, width: number): number {
  const [, , w, h] = viewBox.split(" ").map(Number);
  return (width * h!) / w!;
}

/** The height a layer takes at `width`, keeping its proportions. */
export function artHeight(layer: ArtLayer, width: number): number {
  return boxHeight(layer.viewBox, width);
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

/**
 * One pose layer of the cat, on its own. Decorative: whatever it sits on carries the label. `crop` frames just the cat,
 * leaving out the empty space where the coin would be.
 */
export function CatArt({ layer, width, crop = false }: { layer: CatLayer; width: number; crop?: boolean }) {
  const l = art[layer];
  const viewBox = crop ? drawnViewBox(l) : l.viewBox;
  return (
    <Svg width={width} height={boxHeight(viewBox, width)} viewBox={viewBox} accessible={false}>
      <ArtPaths layer={l} />
    </Svg>
  );
}
