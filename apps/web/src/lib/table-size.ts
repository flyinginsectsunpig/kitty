/**
 * How big the table is and where everyone sits, in pixels of the stage: the box that holds the cat, the table and the seats.
 * `k` is the size of a seat next to the design's (a circle is 64·k across) and gets smaller with more people. `u` is one unit of the
 * cat's drawing, 31 px in the design: the cat and the table grow with the screen only. `room` is how many places fit without touching.
 */
export type TableSize = { w: number; h: number; k: number; u: number; ox: number; oy: number; ow: number; oh: number; cx: number; cy: number; room: number };
export type Spot = { x: number; y: number };

const MOST_WIDE = 960;
const MOST_HIGH = 900;
const MOST_SEATS = 12;
/** Between two things at the table that shouldn't touch. */
const GAP = 6;
/** The least for the middle: the same amount, still well bigger than at a seat. */
export const MIDDLE_LEAST = 112;

/** The table's own scale: 1 at the design's 560 × 560. */
export const scaleOf = (size: Pick<TableSize, "u">) => size.u / 31;

/** Seats get smaller as they get more. */
const seatScale = (seats: number) => (seats <= 5 ? 1 : seats <= 9 ? 0.72 : 0.6);

/** A width and height to fill, and how many places there are (people, and the one the others share). */
export function tableSize(width: number, height: number, seats: number): TableSize {
  const w = Math.min(width, MOST_WIDE);
  const high = Math.min(height, MOST_HIGH);
  const scale = Math.max(0.5, Math.min(w / 560, high / 560, 1.6));
  // Words don't shrink with a small table. So there it's rounder, which puts the seats further apart, with more space under it and beside it.
  const oy = 122 * scale;
  const foot = Math.max(66 * scale, 20 * scale + 46);
  const beside = Math.max(66, Math.min(w - 270, 88)); // less on the narrowest phones, where the middle needs it more
  const ow = w - Math.max(84 * scale, beside - 20 * scale);
  const oh = Math.max(120, Math.min(high - oy - foot, ow * Math.min(0.75, 0.56 / Math.min(1, scale))));
  const table = { w, h: oy + oh + foot, u: 31 * scale, ox: (w - ow) / 2, oy, ow, oh, cx: w / 2, cy: oy + oh / 2 - 5 };
  const of = (places: number, room: number): TableSize => ({ ...table, k: scale * seatScale(places), room });

  let room = 1;
  while (room < MOST_SEATS && fits(of(room + 1, 0), room + 1)) room++;
  return of(seats, room);
}

function fits(size: TableSize, places: number): boolean {
  const { tags, middle } = wordSpace(seatSpots(places, size), size);
  return middle.width >= MIDDLE_LEAST && tags.every((width) => width >= tagLeast(size));
}

/** The line the seats are on, from the bottom to the cat, whose place at the top is left out. */
function edge(size: TableSize) {
  const scale = scaleOf(size);
  const rx = size.ow / 2 - 10 * scale;
  const ry = size.oh / 2 - 12 * scale;
  return { rx, ry, flat: rx - ry, length: 2 * (rx - ry) + Math.PI * ry - Math.max(100 * scale, 112) };
}

/** Where each place is (the middle of its circle): the first at the bottom, then clockwise. */
export function seatSpots(seats: number, size: TableSize): Spot[] {
  const { rx, ry, flat, length } = edge(size);
  const left = Math.ceil((seats - 1) / 2);
  const right = seats - 1 - left;
  const places = Array.from({ length: seats }, (_, i) => i);

  // Many: along the edge, evenly, so they don't bunch up at the ends.
  if (seats > 5)
    return places.map((i) => {
      const onLeft = i <= left;
      const along = i === 0 ? 0 : onLeft ? (i * length) / (left + 0.15) : ((seats - i) * length) / (right + 0.15);
      const turn = (along - flat) / ry;
      const x = along <= flat ? along : turn < Math.PI ? flat + Math.sin(turn) * ry : flat - (along - flat - Math.PI * ry);
      const y = along <= flat ? ry : turn < Math.PI ? Math.cos(turn) * ry : -ry;
      return { x: size.cx + (onLeft ? -x : x), y: size.cy + y };
    });

  // Few: round it like the hours on a clock, pushed out a little to follow the table's ends.
  return places.map((i) => {
    const degrees = i === 0 ? 90 : i <= left ? 90 + (180 * i) / (left + 1) : 90 - (180 * (seats - i)) / (right + 1);
    const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    return { x: size.cx + Math.sign(cos) * Math.abs(cos) ** 0.8 * rx, y: size.cy + Math.sign(sin) * Math.abs(sin) ** 0.75 * ry };
  });
}

/** Words grow less than the table does, and never shrink with it. */
export const grownBy = (scale: number) => Math.max(1, Math.min(1 + (scale - 1) * 0.45, 1.3));

/** How big the words at a seat are, in px: the name, the line under it, and the space at their sides. */
export function tagText(size: TableSize): { name: number; small: number; pad: number } {
  const scale = scaleOf(size);
  const crowd = size.k < 0.9 * scale;
  const name = crowd ? Math.max(12, 10.5 * grownBy(scale)) : 13 * grownBy(scale);
  return { name, small: Math.max(11.5, name - 1), pad: scale < 0.6 ? 6 : crowd ? 7 : scale < 0.9 ? 8 : 11 };
}

/** The least space for the words at a seat: enough for "R 1 234 567,89". */
export function tagLeast(size: TableSize): number {
  const { small, pad } = tagText(size);
  return 7 * small + 2 * pad;
}

type Span = [from: number, to: number];
const overlap = ([a, b]: Span, [c, d]: Span) => a < d && c < b;

/**
 * Where there's space for words: how wide each seat's may get, and the box in the middle, by the height of its centre and its width. Nothing
 * reaches another seat, the middle or the edge of the page, however long a name or an amount is. (Two amounts over a million, in two
 * currencies at one seat, can on a phone and in the smallest window.)
 */
export function wordSpace(spots: Spot[], size: TableSize): { tags: number[]; middle: { y: number; width: number } } {
  const scale = scaleOf(size);
  const circle = 32 * size.k;
  const { name, small } = tagText(size);
  // Under a circle: a name, then at most "is owed" and the amount under each other.
  const words = (s: Spot): Span => [s.y + circle + 4, s.y + circle + 10 + 1.3 * (name + 2 * small)];
  const face = (s: Spot): Span => [s.y - circle, s.y + circle];

  const tags = spots.map((s, i) => {
    // You have the whole bottom to yourself when there are few. There are at least 16 px of page beside the stage.
    const halves = [(i === 0 ? 260 : 11.5 * name) / 2, s.x + 16, size.w - s.x + 16];
    for (const other of spots) {
      const across = Math.abs(s.x - other.x);
      if (other === s) continue;
      if (overlap(words(s), words(other))) halves.push((across - GAP) / 2);
      if (overlap(words(s), face(other))) halves.push(across - circle - GAP);
    }
    return 2 * Math.min(...halves);
  });

  // The middle: at the design's height if that's as wide as anywhere, or a little lower, out of the way of the seats beside the cat.
  const high = 41 * grownBy(scale) + 56 * scale + 44; // two lines, a figure and a button
  const air = 5; // over the first line's letters
  const at = (y: number) => {
    const beside = spots.flatMap((s, i) => (Math.abs(s.x - size.cx) > 1 && overlap(words(s), [y - high / 2 + air, y + high / 2]) ? [{ i, away: Math.abs(s.x - size.cx) - GAP }] : []));
    const most = beside.map(({ i, away }) => ({ i, width: Math.min(tags[i]!, 2 * away - Math.max(MIDDLE_LEAST, 140 * scale)) }));
    return { y, most, width: 2 * Math.min(size.ow / 2 - 60 * scale, ...beside.map(({ away }, n) => away - most[n]!.width / 2)) };
  };
  const design = size.oy + 0.46 * size.oh;
  const lowest = Math.max(design, Math.min(size.oy + 0.6 * size.oh, spots[0]!.y - circle - high / 2)); // not under your own circle
  const heights = Array.from({ length: 11 }, (_, i) => design + ((lowest - design) * i) / 10);
  const best = heights.map(at).reduce((a, b) => (b.width > a.width + 1 ? b : a));
  for (const { i, width } of best.most) tags[i] = width;
  // With more seats than there's room for some would get less than none, which as a limit on their width is no limit.
  return { tags: tags.map((width) => Math.max(0, width)), middle: { y: best.y, width: best.width } };
}
