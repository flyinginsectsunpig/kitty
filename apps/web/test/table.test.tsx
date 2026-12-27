import { art } from "@kitty/core/art";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Figure, Line, Title } from "@/components/table/Middle";
import type { SeatView } from "@/components/table/Seat";
import { Table } from "@/components/table/Table";
import { eyesTowards } from "@/components/table/TableCat";

const LONG = "Wilhelmina-Alexandrina van der Westhuizen"; // 41 letters
const noop = () => {};
const seats: SeatView[] = [
  { id: "t", name: "Thandi", tag: { text: "owe R 2 240,00", tone: "owes" }, onClick: noop },
  { id: "s", name: "Sipho", tag: { text: "is owed R 4 680,00", tone: "owed" }, onClick: noop },
  { id: "w", name: LONG, tag: { text: "owes R 2 440,00", tone: "owes" }, onClick: noop },
  { id: "m", name: "Megan", onClick: noop },
];
const draw = (over: Partial<Parameters<typeof Table>[0]> = {}) => renderToStaticMarkup(<Table seats={seats} fold={null} middle={<p>You owe</p>} cat="awake" lookAt={null} {...over} />);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** The markup from a seat's element up to the next one's. */
const seat = (markup: string, id: string) => markup.split("data-seat=").find((part) => part.startsWith(`"${id}"`))!;

test("each person's name and what they owe or are owed, and only the name when square", () => {
  const markup = draw();
  expect(words(seat(markup, "w"))).toContain(`${LONG} owes R 2 440,00`);
  expect(words(seat(markup, "s"))).toContain("Sipho is owed R 4 680,00");
  expect(words(seat(markup, "m"))).toMatch(/ M Megan$/);
  expect(seat(markup, "w")).toContain("text-(--owes)");
  expect(seat(markup, "s")).toContain("text-(--owed)");
});

test("your own seat says You, with your own letter", () => {
  const mine = words(seat(draw(), "t"));
  expect(mine).toContain("T You owe R 2 240,00");
  expect(mine).not.toContain("Thandi");
});

test("a long name is cut, and is whole in the label", () => {
  const long = seat(draw(), "w");
  expect(long).toMatch(new RegExp(`class="[^"]*truncate[^"]*"[^>]*>${LONG}<`));
  expect(long).toContain(`aria-label="${LONG}, owes R 2 440,00"`);
  expect(long).toContain(`title="${LONG}"`);
});

test("the cat comes before the seats, hidden from a screen reader; then you, then the others clockwise, then the fold", () => {
  const markup = draw({ fold: { count: 2, label: "everyone", onClick: noop } });
  expect(markup).toMatch(/<div aria-hidden="true"[^>]*data-cat="awake"/);
  expect(markup.indexOf("data-cat")).toBeLessThan(markup.indexOf("data-seat"));
  expect([...markup.matchAll(/data-seat="([^"]*)"/g)].map((m) => m[1])).toEqual(["t", "s", "w", "m", "fold"]);
});

test("the place the others share", () => {
  const fold = (label: "everyone" | "more" | "fewer", count: number) => seat(draw({ fold: { count, label, onClick: noop } }), "fold");
  expect(fold("everyone", 2)).toContain('aria-label="+2 Everyone"');
  expect(words(fold("everyone", 2))).toContain("+2 Everyone");
  expect(words(fold("more", 3))).toContain("+3 More");
  expect(words(fold("fewer", 0))).toMatch(/Fewer$/);
  expect(draw()).not.toContain('data-seat="fold"');
});

test("a seat is a button only when it does something", () => {
  expect(draw().match(/<button/g)).toHaveLength(4);
  expect(draw({ seats: seats.map(({ onClick: _, ...rest }) => rest) })).not.toContain("<button");
});

test("a seat with a menu says so, and whether it's open, with the menu beside it", () => {
  expect(seat(draw(), "s")).not.toContain("aria-haspopup");
  const closed = seat(draw({ seats: seats.map((s) => ({ ...s, menu: null })) }), "s");
  expect(closed).toContain('aria-haspopup="menu"');
  expect(closed).toContain('aria-expanded="false"');
  const open = seat(draw({ seats: seats.map((s) => (s.id === "s" ? { ...s, menu: <div role="menu">Remind</div> } : s)) }), "s");
  expect(open).toContain('aria-expanded="true"');
  expect(open.indexOf("</button>")).toBeLessThan(open.indexOf('role="menu"')); // not inside the button
});

test("someone left out looks it, and a seat that takes them in and out says which", () => {
  const some = draw({ seats: seats.map((s) => ({ ...s, off: s.id === "m" })) });
  expect(seat(some, "m")).toContain('aria-pressed="false"');
  expect(seat(some, "m")).toContain("opacity-");
  expect(seat(some, "s")).toContain('aria-pressed="true"');
  expect(seat(some, "s")).not.toContain("opacity-");
  expect(draw()).not.toContain("aria-pressed");
});

test("the cat's poses are the app's drawings", () => {
  const layers = { awake: ["peekHead", "dealerBrows", "peekPaws"], asleep: ["asleepBack", "asleepEar", "asleepFront"], box: ["boxBack", "boxHead", "boxFront"], bowl: ["bowl"] } as const;
  for (const pose of ["awake", "asleep", "box", "bowl"] as const) {
    const cat = draw({ cat: pose }).split("data-seat=")[0]!;
    expect(cat).toContain(`data-cat="${pose}"`);
    expect(cat.match(/<path/g)).toHaveLength(layers[pose].reduce((n, layer) => n + art[layer].paths.length, 0));
  }
});

test("the eyes turn to where it looks, a little and never further", () => {
  expect(eyesTowards(null, { x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
  expect(eyesTowards({ x: 900, y: 50 }, { x: 100, y: 50 })).toEqual({ x: 0.15, y: 0 });
  expect(eyesTowards({ x: 100, y: 800 }, { x: 100, y: 50 })).toEqual({ x: 0, y: 0.11 });
  expect(eyesTowards({ x: 100, y: 50 }, { x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
  expect(draw({ lookAt: "s" })).toMatch(/translate\(-?0\.\d+px, ?-?0\.\d+px\)/);
  expect(draw({ lookAt: "s" })).toContain("motion-reduce:transform-none!");
});

test("the middle has what it's given; a figure never breaks, and shrinks as it gets longer", () => {
  const figure = (text: string) => renderToStaticMarkup(<Figure tone="owes">{text}</Figure>);
  expect(draw({ middle: <Figure tone="owes">R 1 120,00</Figure> })).toContain("R 1 120,00");
  expect(figure("R 1 234 567,89")).toContain("whitespace-nowrap");
  expect(figure("R 1 234 567,89")).toContain("text-(--owes)");
  const share = (text: string) => Number(/100cqw \/ ([\d.]+)/.exec(figure(text))![1]);
  expect(share("R 1 234 567,89")).toBeGreaterThan(share("R 120,00"));
});

test("with two currencies in the middle each figure is smaller; a long line is cut, and a title isn't", () => {
  const size = (of: number) => Number(/calc\((\d+)px/.exec(renderToStaticMarkup(<Figure of={of}>R 120,00</Figure>))![1]);
  expect([size(1), size(2), size(3)]).toEqual([42, 30, 22]);
  expect(renderToStaticMarkup(<Line>You owe {LONG}</Line>)).toContain("truncate");
  expect(renderToStaticMarkup(<Title>{LONG}</Title>)).not.toContain("truncate");
});

test("it can't be seen until it knows its size, and takes no space, or a narrow phone could scroll sideways", () => {
  const stage = /<div class="([^"]*\binvisible\b[^"]*)" style="([^"]*)"/.exec(draw())!;
  expect(stage[1]).toContain("overflow-hidden");
  expect(stage[2]).toMatch(/(^|;)width:0(;|$)/);
  expect(stage[2]).toMatch(/(^|;)height:0(;|$)/);
});
