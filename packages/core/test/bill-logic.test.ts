import { formatMoney } from "@kitty/money";
import { afterEach, describe, expect, test } from "vitest";
import { mealName } from "../src/bill/name";
import { scanNote, scanQuestion } from "../src/bill/scan";
import { hostStage } from "../src/bill/stage";
import { billTotal, tipBehind, tipMemory, tipMinor, tipOn, withTip } from "../src/bill/tip";
import { SLOW_SCAN_MS } from "../src/receipt-upload";
import type { TableSession } from "../src/table-state";

// The same bill the app's tests use (apps/mobile/test/support/table.ts): Sam hosts, Zee is the viewer.
const ME = "22222222-2222-4222-8222-222222222222";
const SAM = "33333333-3333-4333-8333-333333333333";
const S = "66666666-6666-4666-8666-666666666666";
const I1 = "77777777-7777-4777-8777-777777777771";
const I2 = "77777777-7777-4777-8777-777777777772";

function bill(version: number, over: Partial<TableSession> = {}): TableSession {
  return {
    id: S,
    title: "Friday dinner",
    currency: "ZAR",
    status: "open",
    version,
    payerMemberId: SAM,
    payerDisplayName: "Sam",
    expenseId: null,
    viewer: { kind: "member", id: ME },
    items: [
      { id: I1, description: "Burger", quantity: 1, lineTotalMinor: 9000, claimants: [] },
      { id: I2, description: "Chips", quantity: 2, lineTotalMinor: 6000, claimants: [] },
    ],
    charges: [],
    guests: [],
    preview: [],
    scan: null,
    ...over,
  };
}

const still = { uploading: false, waitedMs: 0, codeShown: false };
const zar = (minor: number) => formatMoney(minor, "ZAR");
const scan = (over: Partial<NonNullable<TableSession["scan"]>> = {}) => ({ id: "scan-1", status: "parsing", failureReason: null, suggestedItems: null, suggestedCharges: null, ...over });
const suggested = (n: number, each = 11750) => Array.from({ length: n }, (_, i) => ({ id: `item-${i}`, description: `Item ${i}`, quantity: 1, lineTotalMinor: each }));
const sam = { kind: "member", id: SAM, displayName: "Sam" };
const [burger, chips] = bill(1).items as [TableSession["items"][number], TableSession["items"][number]];
const taken = (...who: TableSession["items"]) => bill(1, { items: who });

afterEach(() => tipMemory.forget(S));

describe("the made-up name", () => {
  test.each([
    ["2026-12-13T10:59", "Sunday breakfast"],
    ["2026-12-13T11:00", "Sunday lunch"],
    ["2026-12-13T15:59", "Sunday lunch"],
    ["2026-12-13T16:00", "Sunday dinner"],
    ["2026-12-13T00:00", "Saturday dinner"],
    ["2026-12-13T03:59", "Saturday dinner"],
    ["2026-12-13T04:00", "Sunday breakfast"],
    ["2026-12-01T01:00", "Monday dinner"], // the day before is in another month
  ])("%s is %s", (at, name) => expect(mealName(new Date(at))).toBe(name));
});

describe("the tip", () => {
  test("a percentage is of the items, rounded down; an amount is itself", () => {
    expect(tipMinor({ kind: "percent", basisPoints: 1000 }, 70_500)).toBe(7_050);
    expect(tipMinor({ kind: "percent", basisPoints: 1250 }, 999)).toBe(124);
    expect(tipMinor({ kind: "percent", basisPoints: 1000 }, 1_005)).toBe(100);
    expect(tipMinor({ kind: "amount", minor: 5_000 }, 70_500)).toBe(5_000);
  });

  const service = { id: "service-1", kind: "service", amountMinor: 2_000 };
  const tip = { id: "tip-1", kind: "tip", amountMinor: 1_000 };

  test("setting a tip keeps every other charge as it is", () => {
    expect(withTip([tip, service], 1_500, "tip-2")).toEqual([service, { id: "tip-2", kind: "tip", amountMinor: 1_500 }]);
    expect(withTip([tip, service], 0, "tip-2")).toEqual([service]);
    expect(withTip([], 0, "tip-2")).toEqual([]);
  });

  test("what's on the bill", () => {
    expect(tipOn(bill(1))).toBe(0);
    const s = bill(1, { charges: [service, tip] });
    expect(tipOn(s)).toBe(1_000);
    expect(billTotal(s)).toBe(18_000);
  });

  test("the saved tip is behind when the remembered choice comes to something else", () => {
    const s = bill(1, { charges: [{ ...tip, amountMinor: 1_500 }] });
    expect(tipBehind(s)).toBe(false); // nothing remembered
    tipMemory.set(S, { kind: "percent", basisPoints: 1000 });
    expect(tipBehind(s)).toBe(false);
    expect(tipBehind({ ...s, items: [...s.items, { ...burger, id: "another" }] })).toBe(true);
    tipMemory.set(S, { kind: "amount", minor: 1_500 });
    expect(tipBehind({ ...s, items: [burger] })).toBe(false);
  });
});

describe("what the slip says next", () => {
  const empty = (over: Partial<TableSession> = {}) => bill(1, { items: [], ...over });

  test("an empty slip", () => {
    expect(hostStage(empty(), still)).toEqual({ line: null, button: { label: "Scan the slip", action: "scan", off: false }, scanAgain: false, lit: "scan", editing: true });
  });

  test.each([
    ["being sent", empty(), true],
    ["being read", empty({ scan: scan() }), false],
  ])("a photo %s", (_, s, uploading) => {
    expect(hostStage(s, { ...still, uploading })).toMatchObject({ line: "Reading the slip…", button: { label: "Scan the slip", off: true }, scanAgain: false, lit: "scan" });
  });

  test("a slow photo offers typing", () => {
    expect(hostStage(empty({ scan: scan() }), { ...still, waitedMs: SLOW_SCAN_MS - 1 }).button.label).toBe("Scan the slip");
    expect(hostStage(empty({ scan: scan() }), { ...still, waitedMs: SLOW_SCAN_MS })).toMatchObject({
      line: "Still reading. You can type the items meanwhile.",
      button: { label: "Type it in", action: "type", off: false },
      scanAgain: false,
      lit: "add",
    });
  });

  test("a photo that can't be read says why, and offers both ways on", () => {
    expect(hostStage(empty({ scan: scan({ status: "failed", failureReason: "no_items" }) }), still)).toMatchObject({
      line: "Couldn't find any items on that receipt — type them instead.",
      button: { label: "Type it in", action: "type", off: false },
      scanAgain: true,
      lit: "add",
    });
  });

  test("a new photo after a failed one is read like the first", () => {
    expect(hostStage(empty({ scan: scan({ status: "failed", failureReason: "no_items" }) }), { ...still, uploading: true }).line).toBe("Reading the slip…");
  });

  test("items, and nobody else yet", () => {
    expect(hostStage(bill(1), still)).toEqual({
      line: "Does it match the paper slip? Tap a line to fix it.",
      button: { label: "Looks right, show the code", action: "code", off: false },
      scanAgain: false,
      lit: "code",
      editing: true,
    });
  });

  test("the code has been shown, and nobody has tapped", () => {
    expect(hostStage(bill(1), { ...still, codeShown: true })).toEqual({
      line: "Nobody has tapped anything yet.",
      button: { label: `Split ${zar(15_000)}`, action: "split", off: true },
      scanAgain: false,
      lit: null,
      editing: false,
    });
  });

  test("a bill opened again with a guest on it is past the code", () => {
    const s = bill(1, { guests: [{ id: "g", displayName: "Thabo", mappedMemberId: null }] });
    expect(hostStage(s, still)).toMatchObject({ editing: false, line: "Nobody has tapped anything yet." });
  });

  test("how many lines are taken", () => {
    const one = taken({ ...burger, claimants: [sam] }, chips);
    expect(hostStage(one, still)).toMatchObject({ line: "1 of 2 items taken", button: { label: `Split ${zar(15_000)}`, off: false }, editing: false });
    expect(hostStage(taken({ ...burger, claimants: [sam] }, { ...chips, claimants: [sam] }), still).line).toBe("Everything has been taken");
  });

  test("Split has every charge in it, and waits for a tip that's behind", () => {
    const s = { ...taken({ ...burger, claimants: [sam] }, chips), charges: [{ id: "c", kind: "service", amountMinor: 500 }] };
    expect(hostStage(s, still).button).toEqual({ label: `Split ${zar(15_500)}`, action: "split", off: false });
    tipMemory.set(S, { kind: "percent", basisPoints: 1000 });
    expect(hostStage(s, still).button.off).toBe(true);
  });

  test("once there are items the latest photo changes nothing but a note", () => {
    const failed = bill(1, { scan: scan({ status: "failed", failureReason: "unreadable" }) });
    expect(hostStage(failed, still)).toEqual(hostStage(bill(1), still));
    expect(scanNote(failed, false)).toBeNull();
    const reading = bill(1, { scan: scan() });
    expect(hostStage(reading, { ...still, waitedMs: SLOW_SCAN_MS })).toEqual(hostStage(bill(1), still));
    expect(scanNote(reading, false)).toBe("Reading the new photo…");
    expect(scanNote(bill(1), true)).toBe("Reading the new photo…");
    expect(scanNote(empty({ scan: scan() }), true)).toBeNull(); // the stage's own line says it
  });
});

describe("a second photo's question", () => {
  const read = (over = {}) => scan({ status: "parsed", suggestedItems: suggested(6), suggestedCharges: [], ...over });

  test("says what was read", () => {
    expect(scanQuestion(bill(1, { scan: read() }), null)).toBe(`Kitty read 6 items (${zar(70_500)}). Use them instead?`);
    const tipped = read({ suggestedItems: suggested(1, 9_000), suggestedCharges: [{ id: "t", kind: "tip", amountMinor: 1_000 }] });
    expect(scanQuestion(bill(1, { scan: tipped }), null)).toBe(`Kitty read 1 item (${zar(10_000)}). Use them instead?`);
  });

  test("warns once somebody has tapped", () => {
    expect(scanQuestion({ ...taken({ ...burger, claimants: [sam] }, chips), scan: read() }, "another-scan")).toMatch(/Use them instead\? Everyone will have to tap again\.$/);
  });

  test("isn't asked when it's answered, failed, or filled the bill by itself", () => {
    expect(scanQuestion(bill(1, { scan: read() }), "scan-1")).toBeNull();
    expect(scanQuestion(bill(1, { scan: scan({ status: "failed" }) }), null)).toBeNull();
    expect(scanQuestion(bill(1, { scan: scan({ status: "parsed" }) }), null)).toBeNull();
    expect(scanQuestion(bill(1), null)).toBeNull();
  });
});
