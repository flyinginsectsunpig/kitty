import { FISH_COLOURS, fishColour, fishLayout, fishSpots } from "../src/who-pays/fish";
import { drawTimeline } from "../src/who-pays/timeline";

test.each([2, 6, 13, 40])("%i fish are all in the bag within 1.3 s, and it's over in about 3", (n) => {
  const t = drawTimeline(n);
  expect(t.tossAt).toHaveLength(n);
  expect(Math.max(...t.tossAt) + t.toss).toBeLessThanOrEqual(1300);
  expect(t.shakeAt).toBeGreaterThanOrEqual(Math.max(...t.tossAt) + t.toss);
  expect(t.earsAt[0]).toBeGreaterThan(t.shakeAt);
  expect(t.earsAt[1]).toBeGreaterThan(t.earsAt[0]);
  expect(t.upAt).toBeGreaterThan(t.earsAt[1]);
  expect(t.flapAt).toBeGreaterThan(t.upAt);
  expect(t.doneAt).toBeGreaterThan(2500);
  expect(t.doneAt).toBeLessThanOrEqual(3200);
});

test("you are orange; the sixth other person gets the first colour again", () => {
  expect(fishColour(3, true)).toBe(FISH_COLOURS.you);
  expect(FISH_COLOURS.others).toHaveLength(5);
  expect(new Set(FISH_COLOURS.others.map((c) => c.fill)).size).toBe(5);
  expect(fishColour(0, false)).toBe(FISH_COLOURS.others[0]);
  expect(fishColour(5, false)).toBe(FISH_COLOURS.others[0]);
});

test.each([[2, 2, false, false], [6, 2, false, false], [7, 3, true, false], [12, 3, true, false], [13, 3, true, true]])("%i people", (n, perRow, small, scrolls) =>
  expect(fishLayout(n)).toEqual({ perRow, small, scrolls }));

test.each([[2, 360], [5, 320], [7, 320], [13, 411]])("%i fish on a %i wide phone are all on it, and none overlap", (n, width) => {
  const { spots, fish } = fishSpots(n, width);
  expect(spots).toHaveLength(n);
  for (const s of spots) {
    expect(s.x - fish.width / 2).toBeGreaterThanOrEqual(0);
    expect(s.x + fish.width / 2).toBeLessThanOrEqual(width);
  }
  spots.forEach((a, i) => spots.slice(i + 1).forEach((b) => expect(Math.abs(a.x - b.x) >= fish.width || Math.abs(a.y - b.y) >= fish.height).toBe(true)));
});
