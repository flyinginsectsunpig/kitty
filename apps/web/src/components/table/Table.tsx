"use client";

import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { grownBy, scaleOf, seatSpots, tableSize, wordSpace, type Spot, type TableSize } from "@/lib/table-size";
import { FOLD, FoldSeat, Seat, type Fold, type SeatView } from "./Seat";
import { TableCat, type CatPose } from "./TableCat";

/**
 * For what moves over the table. There's none until the table knows its size, and a new one whenever its size or who sits at it changes.
 * Points are in px from the top left of `layer`, which covers the stage, is hidden from a screen reader and lets presses through.
 */
export type TableHandle = {
  /** Empty, for you to fill. What's in it can go under or over the rest: the table is at z-index 2, the middle and the paws at 3, the seats at 4. */
  layer: HTMLElement;
  size: TableSize;
  /** The middle of someone's circle, or of the place they share with others when they have no seat. "cat": the table just before its paws. */
  at(memberId: string | "cat"): Spot;
};

/**
 * The table, with the cat at its head and everyone round it: `seats[0]` is you, at the bottom, and the rest follow clockwise, with `fold`
 * last. It fills the space it's given: on a wide screen the height left over in a flex column, on a phone 320 px. `middle` is made of what's
 * in Middle.tsx. `lookAt` is whose seat the cat looks at.
 */
export function Table({ seats, fold, middle, cat, lookAt, ref }: {
  seats: SeatView[];
  fold: Fold | null;
  middle: ReactNode;
  cat: CatPose;
  lookAt: string | null;
  ref?: Ref<TableHandle>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const space = useSpace(root);

  const order = [...seats.map((s) => s.id), ...(fold ? [FOLD] : [])].join(" ");
  const table = useMemo(() => {
    const ids = order.split(" ");
    const size = tableSize(space?.width ?? 560, space?.height ?? 560, ids.length);
    const spots = seatSpots(ids.length, size);
    const words = wordSpace(spots, size);
    const inFront = { x: size.cx, y: size.oy + 0.84 * size.u };
    const at = (id: string) => (id === "cat" ? inFront : (spots[ids.indexOf(id)] ?? spots[ids.indexOf(FOLD)] ?? inFront));
    return { ids, size, spots, words, at };
  }, [space, order]);
  const { size, spots, words, at } = table;

  useImperativeHandle<TableHandle | null, TableHandle | null>(ref, () => (space && layer.current ? { layer: layer.current, size, at } : null), [space, size, at]);
  useGlide(stage, space, table);

  const where = (i: number) => ({ spot: spots[i]!, size, width: words.tags[i]! });
  const scales = { "--k": scaleOf(size), "--t": grownBy(scaleOf(size)) } as CSSProperties;
  return (
    <div ref={root} className="mx-auto flex h-[320px] w-full max-w-[460px] items-center justify-center wide:h-auto wide:min-h-0 wide:max-w-none wide:flex-1">
      {/* Until its size is known it takes no space: at a guessed size it would stick out on a phone. */}
      <div
        ref={stage}
        className={`relative isolate flex-none ${space ? "" : "invisible overflow-hidden"}`}
        style={{ ...scales, width: space ? size.w : 0, height: space ? size.h : 0 }}
      >
        <TableCat pose={cat} size={size} lookAt={lookAt === null ? null : at(lookAt)} />
        <div className="absolute z-[2] rounded-full bg-(--table) shadow-[inset_0_-11px_0_rgba(0,0,0,.07)] transition-colors duration-200" style={{ left: size.ox, top: size.oy, width: size.ow, height: size.oh }}>
          <div className="absolute inset-x-3 top-3 bottom-[23px] rounded-full border-2 border-dashed border-(--accent) opacity-32" />
        </div>
        <div
          className="on-table @container absolute z-[3] -translate-x-1/2 -translate-y-1/2 text-center text-[length:calc(15px*var(--t))] leading-[1.35] font-semibold text-(--muted) [&_.go]:mt-[calc(10px*var(--k))] [&_.go]:min-h-11 [&_.go]:max-w-full [&_.go]:whitespace-normal"
          style={{ left: size.cx, top: words.middle.y, width: words.middle.width }}
        >
          {middle}
        </div>
        {seats.map((person, i) => (
          <Seat key={person.id} person={person} you={i === 0} {...where(i)} />
        ))}
        {fold && <FoldSeat key={FOLD} fold={fold} {...where(seats.length)} />}
        <div ref={layer} aria-hidden="true" className="pointer-events-none absolute inset-0" />
      </div>
    </div>
  );
}

type Space = { width: number; height: number };

/** The space an element has, in whole px, kept up to date. Null until it's known, which the server can't, and while it isn't shown. */
function useSpace(of: { current: HTMLElement | null }): Space | null {
  const [space, setSpace] = useState<Space | null>(null);
  useLayoutEffect(() => {
    const element = of.current!;
    const measure = () => {
      const [width, height] = [element.clientWidth, element.clientHeight];
      setSpace((was) => (width === 0 || height === 0 ? null : was?.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [of]);
  return space;
}

/**
 * When who sits where changes, they glide there, and new ones come out of the place they shared. Not when the table itself changes size, nor
 * when that changes how many have a seat, which is the same moment to whoever is looking: so only from a table that has been on screen.
 */
function useGlide(stage: { current: HTMLElement | null }, space: Space | null, table: { ids: string[]; spots: Spot[] }) {
  const still = useReducedMotion();
  const last = useRef(table);
  const seen = useRef(false);

  useLayoutEffect(() => {
    seen.current = false;
    const frame = requestAnimationFrame(() => (seen.current = space !== null));
    return () => cancelAnimationFrame(frame);
  }, [space]);

  useLayoutEffect(() => {
    const was = last.current;
    last.current = table;
    if (still || !seen.current || was === table) return;
    const before = new Map(was.ids.map((id, i) => [id, was.spots[i]!]));
    table.ids.forEach((id, i) => {
      const from = before.get(id) ?? before.get(FOLD);
      const to = table.spots[i]!;
      if (!from || Math.hypot(from.x - to.x, from.y - to.y) < 4) return;
      stage.current?.querySelector(`[data-seat="${id}"]`)?.animate(
        [{ translate: `${from.x - to.x}px ${from.y - to.y}px`, opacity: before.has(id) ? 1 : 0 }, { translate: "0 0", opacity: 1 }],
        { duration: 320, easing: "cubic-bezier(.3,.9,.3,1)" },
      );
    });
  }, [stage, table, still]);
}
