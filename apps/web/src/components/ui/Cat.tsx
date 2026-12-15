import { art, type CatLayer } from "@kitty/core/art";

/**
 * One layer of the cat, as wide as its class says, in the layer's own proportions. Layers of the same pose share a frame,
 * so laid over each other they line up. `tint` swaps colours: what's drawn in a key comes out in its value.
 * Decoration: whatever it sits on says what it means.
 */
export function Cat({ layer, tint = {}, className }: { layer: CatLayer; tint?: Record<string, string>; className?: string }) {
  const { viewBox, paths } = art[layer];
  const ink = (colour?: string) => colour && (tint[colour] ?? colour);
  return (
    <svg aria-hidden="true" viewBox={viewBox} className={className}>
      {paths.map((p, i) =>
        p.stroke ? (
          <path key={i} d={p.d} fill="none" stroke={ink(p.stroke)} strokeWidth={p.width} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path key={i} d={p.d} fill={ink(p.fill)} />
        ),
      )}
    </svg>
  );
}
