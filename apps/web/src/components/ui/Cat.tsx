import { art, type ArtPath, type CatLayer } from "@kitty/core/art";

type Tint = Record<string, string>;

/** Part of a drawing, to go in an `<svg>` with its layer's viewBox: for when one part of it moves. */
export function ArtPaths({ paths, tint = {} }: { paths: ArtPath[]; tint?: Tint }) {
  const ink = (colour?: string) => colour && (tint[colour] ?? colour);
  return paths.map((p, i) =>
    p.stroke ? (
      <path key={i} d={p.d} fill="none" stroke={ink(p.stroke)} strokeWidth={p.width} strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <path key={i} d={p.d} fill={ink(p.fill)} />
    ),
  );
}

/**
 * One layer of the cat, as wide as its class says, in the layer's own proportions. Layers of the same pose share a frame,
 * so laid over each other they line up. `tint` swaps colours: what's drawn in a key comes out in its value.
 * Decoration: whatever it sits on says what it means.
 */
export function Cat({ layer, tint, className }: { layer: CatLayer; tint?: Tint; className?: string }) {
  const { viewBox, paths } = art[layer];
  return (
    <svg aria-hidden="true" viewBox={viewBox} className={className}>
      <ArtPaths paths={paths} tint={tint} />
    </svg>
  );
}
