import Svg, { G, Path } from "react-native-svg";
import { art } from "./art.generated";
import type { ArtLayer } from "./types";

export type CatLayer = keyof typeof art;

/** A layer's paths, for drawing inside an Svg that uses the layer's viewBox (the coin draws its own Svg this way). */
export function ArtPaths({ layer }: { layer: ArtLayer }) {
  return (
    <G>
      {layer.paths.map((p, i) =>
        p.stroke ? (
          <Path key={i} d={p.d} fill="none" stroke={p.stroke} strokeWidth={p.width} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <Path key={i} d={p.d} fill={p.fill} />
        ),
      )}
    </G>
  );
}

/** The height a layer takes at `width`, keeping its proportions. */
export function artHeight(layer: ArtLayer, width: number): number {
  const [, , w, h] = layer.viewBox.split(" ").map(Number);
  return (width * h!) / w!;
}

/** One pose layer of the cat, on its own. Decorative: whatever it sits on carries the label. */
export function CatArt({ layer, width }: { layer: CatLayer; width: number }) {
  const l = art[layer];
  return (
    <Svg width={width} height={artHeight(l, width)} viewBox={l.viewBox} accessible={false}>
      <ArtPaths layer={l} />
    </Svg>
  );
}
