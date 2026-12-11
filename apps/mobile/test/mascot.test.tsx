import { render } from "@testing-library/react-native";
import { art } from "../src/mascot/art.generated";
import { CatArt } from "../src/mascot/CatArt";

const layers = ["peekHead", "peekPaws", "asleep"] as const;

test.each(layers)("%s has a viewBox, a coin and real paths", (name) => {
  const layer = art[name];
  expect(layer.viewBox.split(" ").map(Number).every(Number.isFinite)).toBe(true);
  expect(layer.coin.r).toBeGreaterThan(0);
  expect(layer.paths.length).toBeGreaterThanOrEqual(5);
  for (const p of layer.paths) {
    expect(p.d).toMatch(/^M[-0-9., MCZ]+$/);
    expect(p.fill ?? p.stroke).toMatch(/^#[0-9a-f]{6}$/);
  }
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

test("CatArt draws a layer", async () => {
  await render(<CatArt layer="asleep" width={200} />);
});
