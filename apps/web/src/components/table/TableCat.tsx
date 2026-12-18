import { art, boxHeight, type ArtPath, type CatLayer } from "@kitty/core/art";
import type { CSSProperties } from "react";
import { ArtPaths, Cat } from "@/components/ui/Cat";
import type { Spot, TableSize } from "@/lib/table-size";

export type CatPose = "awake" | "asleep" | "box" | "bowl";

const { viewBox: HEAD, paths: head } = art.peekHead;
// The white eyes and dark pupils track the action together.
const isEye = (p: ArtPath) => p.fill === "#1c1917" || p.fill === "#ffffff";
// Keep the mischievous expression exclusive to the dealer.
const face = [...head.filter((p) => !isEye(p)), ...art.dealerBrows.paths];
const eyes = head.filter(isEye);

/** The poses that sit behind the table's edge: how big, next to the dealer, and how much of each is below the edge. In px at the design's size. */
const BEHIND = {
  asleep: { layers: ["asleepBack", "asleepEar", "asleepFront"], width: 195, below: 8.9 },
  box: { layers: ["boxBack", "boxHead", "boxFront"], width: 177, below: 42 },
  bowl: { layers: ["bowl"], width: 215, below: 75.4 },
} as const satisfies Record<Exclude<CatPose, "awake">, { layers: readonly CatLayer[]; width: number; below: number }>;

/** How far the eyes move towards something, in the drawing's units, from a cat whose head is at `from`. Nothing to look at: straight ahead. */
export function eyesTowards(to: Spot | null, from: Spot): Spot {
  const [x, y] = to ? [to.x - from.x, to.y - from.y] : [0, 0];
  const far = Math.hypot(x, y) || 1;
  return { x: (x / far) * 0.15, y: (y / far) * 0.11 };
}

/** The dealer at the head of the table. Only what it's awake for moves its eyes. `lookAt` is a spot on the stage. */
export function TableCat({ pose, size, lookAt }: { pose: CatPose; size: TableSize; lookAt: Spot | null }) {
  const { cx, oy, u } = size;
  if (pose !== "awake") {
    const { layers, width, below } = BEHIND[pose];
    const w = (width * u) / 31;
    const high = boxHeight(art[layers[0]].viewBox, w);
    return (
      <div aria-hidden="true" data-cat={pose} className="pointer-events-none absolute z-[1]" style={{ left: cx - w / 2, top: oy + (below * u) / 31 - high, width: w, height: high }}>
        {layers.map((layer) => (
          <Cat key={layer} layer={layer} className="absolute inset-0 size-full overflow-visible" />
        ))}
      </div>
    );
  }

  // The head is behind the table and the paws are on it: two boxes in the same place, one under the table and one over it.
  const place: CSSProperties = { left: cx - 4.55 * u, top: oy - 3.55 * u, width: 9.1 * u };
  const { x, y } = eyesTowards(lookAt, { x: cx, y: oy - u });
  return (
    <div aria-hidden="true" data-cat={pose} className="pointer-events-none">
      <div className="absolute z-[1] overflow-hidden" style={{ ...place, height: 3.75 * u }}>
        <svg viewBox={HEAD} className="block w-full">
          <ArtPaths paths={face} />
          <g className="transition-transform duration-200 ease-out motion-reduce:transform-none! motion-reduce:transition-none" style={{ transform: `translate(${x}px, ${y}px)` }}>
            <ArtPaths paths={eyes} />
          </g>
        </svg>
      </div>
      <div className="absolute z-[3]" style={place}>
        <Cat layer="peekPaws" className="block w-full" />
      </div>
    </div>
  );
}
