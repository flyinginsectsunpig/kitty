import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { play } from "@/components/table/moments";
import { notes, steps, type Moment } from "@/lib/moments";

const expense = (n = 3): Moment => ({
  kind: "expense",
  payerId: "p0",
  shares: Array.from({ length: n }, (_, i) => ({ memberId: `p${i}`, minor: 1000 * (i + 1) })),
  currency: "ZAR",
});
const payment: Moment = { kind: "payment", fromId: "a", toId: "b", minor: 5000, currency: "ZAR" };

test("what an expense plays depends on whether the group was empty", () => {
  expect(steps(expense(), "owe", "owe")).toEqual(["coin-in", "deal"]);
  expect(steps(expense(), "nothing", "owe")).toEqual(["box", "coin-in", "deal"]);
});

test("a payment stamps, and the last one puts the cat to sleep", () => {
  expect(steps(payment, "owe", "owe")).toEqual(["slip", "stamp", "coin-across"]);
  expect(steps(payment, "owe", "allSquare")).toEqual(["slip", "stamp", "coin-across", "slips-back", "sleep"]);
  expect(steps({ kind: "reminder", memberId: "x" }, "owed", "owed")).toEqual(["bell"]);
});

test("a note is given once, and waits for a page that isn't open yet", () => {
  const note = { moment: payment, message: "Paid" };
  notes.leave("g1", note);
  expect(notes.take("g1")).toBe(note);
  expect(notes.take("g1")).toBeNull();
  expect(notes.take("other")).toBeNull();
  const seen = vi.fn();
  const stop = notes.subscribe(seen);
  notes.leave("g2", note);
  expect(seen).toHaveBeenCalledTimes(1);
  stop();
  notes.leave("g2", note);
  expect(seen).toHaveBeenCalledTimes(1);
});

// A table that animates for as long as it's told to, on a clock the test moves.
type Fake = { children: Fake[]; style: Record<string, string>; textContent: string; append(...c: Fake[]): void; remove(): void; animate(k: unknown, o: { duration: number; delay?: number }): unknown; setAttribute(): void; querySelector(): Fake | null };
let added: number;
let hang: boolean;
const element = (): Fake => ({
  children: [],
  style: {},
  textContent: "",
  append(...c) { this.children.push(...c); added += c.length; },
  remove() {},
  animate: (_k, o) => ({ finished: hang ? new Promise(() => {}) : new Promise((r) => setTimeout(r, o.duration + (o.delay ?? 0))), cancel() {} }),
  setAttribute() {},
  querySelector: () => null,
});
const table = () => {
  const layer = Object.assign(element(), { ownerDocument: { createElement: element, createElementNS: element } });
  return { layer, size: { k: 1, u: 31 }, at: () => ({ x: 100, y: 100 }) } as never;
};
const reduced = (on: boolean) => vi.stubGlobal("matchMedia", () => ({ matches: on }));
const settled = async (p: Promise<void>, ms: number) => {
  let done = false;
  void p.then(() => (done = true));
  await vi.advanceTimersByTimeAsync(ms);
  return done;
};

beforeEach(() => {
  vi.useFakeTimers();
  added = 0;
  hang = false;
  reduced(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("an expense for 12 people plays in no more than 2400 ms, and not much less than it should", async () => {
  const m = expense(12);
  const p = play(table(), steps(m, "nothing", "owe"), m, new AbortController().signal);
  expect(await settled(p, 2399)).toBe(true);
  expect(added).toBeGreaterThan(12);
});

test("a payment that settles everything also fits", async () => {
  const p = play(table(), steps(payment, "owe", "allSquare"), payment, new AbortController().signal);
  expect(await settled(p, 2400)).toBe(true);
});

test("aborting ends it straight away", async () => {
  const stop = new AbortController();
  const p = play(table(), steps(payment, "owe", "owe"), payment, stop.signal);
  await vi.advanceTimersByTimeAsync(100);
  stop.abort();
  expect(await settled(p, 0)).toBe(true);
});

test("an animation that never reports finishing still ends within 3 seconds", async () => {
  hang = true;
  const p = play(table(), steps(payment, "owe", "owe"), payment, new AbortController().signal);
  expect(await settled(p, 3000)).toBe(true);
});

test("with reduced motion it ends at once and adds nothing", async () => {
  reduced(true);
  const p = play(table(), steps(payment, "owe", "allSquare"), payment, new AbortController().signal);
  expect(await settled(p, 0)).toBe(true);
  expect(added).toBe(0);
});
