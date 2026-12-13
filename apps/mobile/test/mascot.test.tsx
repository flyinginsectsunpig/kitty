import { render, screen } from "@testing-library/react-native";
import Svg from "react-native-svg";
import { art } from "../src/mascot/art.generated";
import { artHeight, ArtPaths, boxHeight, CatArt, drawnViewBox, FISH, FISH_LINE } from "../src/mascot/CatArt";

const coinLayers = ["peekHead", "peekPaws", "asleep"] as const;
const layers = [...coinLayers, "tail", "palm", "stampPaw", "boxBack", "boxHead", "boxFront", "asleepBack", "asleepEar", "asleepFront",
  "bagBack", "bagFront", "catchHead", "catchMouth", "fishTail", "fishBody", "iconBack", "iconFront", "collarCat", "bell", "bowl"] as const;

test.each(coinLayers)("%s knows the coin it sits on", (name) => expect(art[name].coin.r).toBeGreaterThan(0));

test.each(layers)("%s has a viewBox and real paths", (name) => {
  const layer = art[name];
  expect(layer.viewBox.split(" ").map(Number).every(Number.isFinite)).toBe(true);
  expect(layer.paths.length).toBeGreaterThanOrEqual(2);
  for (const p of layer.paths) {
    expect(p.d).toMatch(/^M[-0-9., MCZ]+$/);
    expect(p.fill ?? p.stroke).toMatch(/^#[0-9a-f]{6}$/);
  }
});

test("the box's three layers line up, so the head can rise between them", () => {
  expect(art.boxHead.viewBox).toBe(art.boxBack.viewBox);
  expect(art.boxFront.viewBox).toBe(art.boxBack.viewBox);
});

test("the sleeping cat in layers is the whole cat, with one ear on its own", () => {
  expect(art.asleepEar.viewBox).toBe(art.asleepBack.viewBox);
  expect(art.asleepFront.viewBox).toBe(art.asleepBack.viewBox);
  expect(art.asleepBack.paths.length + art.asleepEar.paths.length + art.asleepFront.paths.length).toBe(art.asleep.paths.length);
});

test("the peek head and paws line up: same viewBox and coin", () => {
  expect(art.peekPaws.viewBox).toBe(art.peekHead.viewBox);
  expect(art.peekPaws.coin).toEqual(art.peekHead.coin);
});

test("the art uses the cat's colours and no coin parts", () => {
  const colours = new Set(layers.flatMap((n) => art[n].paths.map((p) => p.fill ?? p.stroke)));
  expect(colours).toContain("#f97316");
  expect(colours).toContain("#c2410c");
  expect(colours).not.toContain("#e7e5e4"); // the render's coin rim
});

test.each([
  ["bagBack", "catchHead", "fishTail", "fishBody", "catchMouth", "bagFront"],
  ["iconBack", "iconFront"],
  ["collarCat", "bell"],
] as const)("%s and the parts drawn with it line up", (...parts) => {
  expect(new Set(parts.map((p) => art[p].viewBox)).size).toBe(1);
});

test("the icon cat knows the coin it hugs, and its paws go over it", () => {
  expect(art.iconBack.coin.r).toBeGreaterThan(0);
  expect(art.iconFront.coin).toEqual(art.iconBack.coin);
});

test("a fish can be recoloured, and keeps its eye", async () => {
  await render(
    <Svg>
      <ArtPaths layer={art.fishBody} tint={{ [FISH]: "#bae6fd", [FISH_LINE]: "#0369a1" }} />
    </Svg>,
  );
  const colours = art.fishBody.paths.map((p) => p.fill ?? p.stroke);
  expect(colours).toEqual(expect.arrayContaining([FISH, FISH_LINE, "#1c1917"]));
  const ink = (hex: string) => JSON.stringify(screen.toJSON()).includes(String(parseInt(`ff${hex.slice(1)}`, 16)));
  expect([FISH, FISH_LINE, "#bae6fd", "#0369a1", "#1c1917"].map(ink)).toEqual([false, false, true, true, true]);
});

test("CatArt draws a layer", async () => {
  await render(<CatArt layer="asleep" width={200} />);
});

test("a layer's drawn box holds every point of its paths, padded by the stroke, and drops the coin's empty frame", () => {
  const box = drawnViewBox(art.asleep).split(" ").map(Number);
  const [x, y, w, h] = box as [number, number, number, number];
  const pad = Math.max(...art.asleep.paths.map((p) => p.width ?? 0)) / 2;
  for (const p of art.asleep.paths) {
    const n = p.d.match(/-?\d*\.?\d+/g)!.map(Number);
    for (let i = 0; i < n.length; i += 2) {
      expect(n[i]!).toBeGreaterThanOrEqual(x + pad - 1e-9);
      expect(n[i]!).toBeLessThanOrEqual(x + w - pad + 1e-9);
      expect(n[i + 1]!).toBeGreaterThanOrEqual(y + pad - 1e-9);
      expect(n[i + 1]!).toBeLessThanOrEqual(y + h - pad + 1e-9);
    }
  }
  const frameHeight = Number(art.asleep.viewBox.split(" ")[3]);
  expect(h).toBeLessThan(frameHeight / 3); // the sleeping cat alone, not the coin it sleeps on in Home
});

test("CatArt with crop draws just the cat: its height follows the drawn box, not the frame", async () => {
  const [, , w, h] = drawnViewBox(art.asleep).split(" ").map(Number) as [number, number, number, number];
  expect(boxHeight(drawnViewBox(art.asleep), 140)).toBeCloseTo((140 * h) / w);
  expect(boxHeight(drawnViewBox(art.asleep), 140)).toBeLessThan(140); // a curled-up cat: wider than tall
  expect(artHeight(art.asleep, 140)).toBeGreaterThan(140); // the whole coin scene is taller than wide
  await render(<CatArt layer="asleep" width={140} crop />);
});
