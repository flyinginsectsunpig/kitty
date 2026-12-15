import Svg, { G, Path } from "react-native-svg";
import { art, boxHeight, drawnViewBox, type ArtLayer, type CatLayer } from "@kitty/core/art";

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

/** The height a layer takes at `width`, keeping its proportions. */
export function artHeight(layer: ArtLayer, width: number): number {
  return boxHeight(layer.viewBox, width);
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
