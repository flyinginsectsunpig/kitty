import { expect, test } from "vitest";
import { MIDDLE_LEAST, seatSpots, tableSize, tagLeast, wordSpace } from "@/lib/table-size";

const STAGES = [[420, 560], [640, 640], [960, 900]] as const;
const COUNTS = Array.from({ length: 12 }, (_, i) => i + 1);
const pairs = <T,>(all: T[]) => all.flatMap((a, i) => all.slice(i + 1).map((b) => [a, b] as const));

test("at the mockup's own size the table has the mockup's measures", () => {
  expect(tableSize(560, 560, 4)).toMatchObject({ w: 560, k: 1, u: 31, ox: 42, oy: 122, ow: 476, cx: 280 });
  expect(tableSize(560, 560, 4).oh).toBeCloseTo(476 * 0.56);
  expect(tableSize(560, 560, 4).h).toBeCloseTo(122 + 476 * 0.56 + 66);
});

test("it grows with the screen up to 960 × 900, then stays as it is", () => {
  expect(tableSize(1600, 1500, 4)).toEqual(tableSize(960, 900, 4));
  expect(tableSize(960, 900, 4).u).toBeCloseTo(31 * 1.6);
});

test("more people make the seats smaller, not the table or the cat", () => {
  const [few, many] = [tableSize(640, 640, 5), tableSize(640, 640, 12)];
  expect(many.k).toBeLessThan(few.k);
  expect({ ...many, k: 0 }).toEqual({ ...few, k: 0 });
});

test("you sit at the bottom, and the others go round clockwise, away from the cat", () => {
  const size = tableSize(640, 640, 5);
  const [me, ...rest] = seatSpots(5, size);
  expect(me!.x).toBeCloseTo(size.cx);
  expect(me!.y).toBeGreaterThan(size.cy);
  expect(rest.map((s) => (s.x < size.cx ? "left" : "right"))).toEqual(["left", "left", "right", "right"]);
  expect(rest[0]!.y).toBeGreaterThan(rest[1]!.y);
  expect(rest[2]!.y).toBeLessThan(rest[3]!.y);
});

for (const [w, h] of STAGES)
  test(`${w} × ${h}: from 1 to 12 seats, no two are too close and all are on the stage`, () => {
    for (const n of COUNTS) {
      const size = tableSize(w, h, n);
      const spots = seatSpots(n, size);
      expect(spots).toHaveLength(n);
      for (const [a, b] of pairs(spots)) {
        const apart = Math.abs(a.x - b.x) >= 104 * size.k || Math.abs(a.y - b.y) >= 92 * size.k;
        expect(apart, `${n} seats: ${JSON.stringify([a, b])}`).toBe(true);
      }
      for (const s of spots) {
        expect(s.x - 32 * size.k).toBeGreaterThanOrEqual(0);
        expect(s.x + 32 * size.k).toBeLessThanOrEqual(size.w);
        expect(s.y - 32 * size.k).toBeGreaterThanOrEqual(0);
        expect(s.y + 32 * size.k).toBeLessThanOrEqual(size.h);
      }
    }
  });

// 288, 328 and 358 × 320 are phones of 320, 360 and 390, 374 × 367 is the smallest window with two halves.
for (const [w, h, least] of [...STAGES.map((s) => [...s, 5] as const), [288, 320, 3], [328, 320, 3], [358, 320, 5], [374, 367, 5], [374, 600, 5], [584, 367, 5], [584, 610, 5]] as const)
  test(`${w} × ${h}: any number of people up to its room has space for a name and an amount at every seat`, () => {
    const { room } = tableSize(w, h, 1);
    expect(room).toBeGreaterThanOrEqual(least); // three is you, someone and the others
    expect(room).toBeLessThanOrEqual(12);
    for (let n = 1; n <= room; n++) {
      const size = tableSize(w, h, n);
      expect(size.room).toBe(room); // or who sits where would change the room, and that who sits where
      const spots = seatSpots(n, size);
      const { tags, middle } = wordSpace(spots, size);
      for (const width of tags) expect(width, `${n} seats`).toBeGreaterThanOrEqual(tagLeast(size));
      expect(middle.width).toBeGreaterThanOrEqual(MIDDLE_LEAST);
    }
  });

test("with more seats than there's room for, the space for words is never less than none", () => {
  const size = tableSize(288, 320, 12);
  expect(size.room).toBeLessThan(12);
  for (const width of wordSpace(seatSpots(12, size), size).tags) expect(width).toBeGreaterThanOrEqual(0);
});
