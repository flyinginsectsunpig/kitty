import type { BalancesDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { balanceTag, seating } from "@/lib/seating";

type Pay = [from: string, to: string, minor: number];
/** Balances in which these are the payments that settle everyone. */
const owing = (by: Record<string, Pay[]>): BalancesDto => ({
  converted: null,
  currencies: Object.entries(by).map(([currency, pays]) => {
    const nets = new Map<string, number>();
    for (const [from, to, minor] of pays) {
      nets.set(from, (nets.get(from) ?? 0) - minor);
      nets.set(to, (nets.get(to) ?? 0) + minor);
    }
    return {
      currency,
      members: [...nets].map(([memberId, netMinor]) => ({ memberId, netMinor })),
      transfers: pays.map(([fromMemberId, toMemberId, amountMinor]) => ({ fromMemberId, toMemberId, amountMinor })),
    };
  }),
});

const people = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 ? "me" : `p${i}`));
const base = {
  memberIds: ["me", "a", "b", "c", "d"],
  meId: "me",
  balances: owing({ ZAR: [["me", "a", 10000], ["b", "me", 30000]] }),
  baseCurrency: "ZAR",
  room: 12,
  open: false,
  all: false,
};
const square = { ...base, balances: owing({}) };

test("the people you settle with come first, biggest first, and the others share a place", () => {
  expect(seating(base)).toEqual({ seats: ["me", "b", "a"], folded: 2, label: "everyone" });
});

test("opened, or while an expense is being added, everyone has a seat", () => {
  const everyone = { seats: ["me", "b", "a", "c", "d"], folded: 0, label: null };
  expect(seating({ ...base, open: true })).toEqual(everyone);
  expect(seating({ ...base, all: true })).toEqual(everyone);
});

test("when only one person would be folded away, they get a seat", () => {
  expect(seating({ ...base, memberIds: ["me", "a", "b", "c"] })).toEqual({ seats: ["me", "b", "a", "c"], folded: 0, label: null });
});

test("square: everyone has a seat up to seven, then it's six and the rest", () => {
  expect(seating({ ...square, memberIds: people(7) })).toEqual({ seats: people(7), folded: 0, label: null });
  expect(seating({ ...square, memberIds: people(9) })).toEqual({ seats: people(6), folded: 3, label: "everyone" });
});

test("other people's debts don't bring them to the front", () => {
  const balances = owing({ ZAR: [["d", "c", 90000], ["me", "a", 100]] });
  expect(seating({ ...base, balances })).toEqual({ seats: ["me", "a"], folded: 3, label: "everyone" });
});

test("never more places than there's room for; when opening wouldn't show more, it doesn't say so", () => {
  expect(seating({ ...square, memberIds: people(12), room: 8, open: true })).toEqual({ seats: people(7), folded: 5, label: "more" });
  expect(seating({ ...square, memberIds: people(12), room: 6 })).toEqual({ seats: people(5), folded: 7, label: "more" });
  expect(seating({ ...square, memberIds: people(12), room: 8 })).toEqual({ seats: people(6), folded: 6, label: "everyone" });
  // However little room there is, you have a seat.
  expect(seating({ ...square, memberIds: people(12), room: 1 })).toEqual({ seats: people(1), folded: 11, label: "more" });
});

test("more people to settle with than there's room for: the biggest first", () => {
  const balances = owing({ ZAR: people(10).slice(1).map((id, i): Pay => [id, "me", (i + 1) * 100]) });
  expect(seating({ ...base, balances, memberIds: people(10), room: 6 })).toEqual({ seats: ["me", "p9", "p8", "p7", "p6"], folded: 5, label: "more" });
});

test("two currencies: the group's own first by amount, then the other, never compared with each other", () => {
  const balances = owing({ EUR: [["me", "c", 99999], ["d", "me", 500], ["me", "a", 70000]], ZAR: [["me", "a", 100], ["b", "me", 300]] });
  expect(seating({ ...base, balances }).seats).toEqual(["me", "b", "a", "c", "d"]);
});

test("alone, there's only you", () => {
  expect(seating({ ...square, memberIds: ["me"] })).toEqual({ seats: ["me"], folded: 0, label: null });
});

const plain = (tag: ReturnType<typeof balanceTag>) => tag && { ...tag, text: tag.text.replace(/\u00a0/g, " ") };

test("what's said at a seat: what they owe or are owed, and nothing when square", () => {
  const balances = owing({ ZAR: [["me", "a", 224000], ["b", "a", 244000]] });
  const at = (memberId: string) => plain(balanceTag({ balances, memberId, meId: "me", baseCurrency: "ZAR" }));
  expect(at("b")).toEqual({ text: "owes R 2 440,00", tone: "owes" });
  expect(at("a")).toEqual({ text: "is owed R 4 680,00", tone: "owed" });
  expect(at("me")).toEqual({ text: "owe R 2 240,00", tone: "owes" });
  expect(at("c")).toBeUndefined();
});

test("two currencies at a seat are named one by one, never added up", () => {
  const both = owing({ EUR: [["a", "me", 2000]], ZAR: [["a", "me", 16000]] });
  expect(plain(balanceTag({ balances: both, memberId: "a", meId: "me", baseCurrency: "ZAR" }))).toEqual({ text: "owes R 160,00 and €20,00", tone: "owes" });
  expect(plain(balanceTag({ balances: both, memberId: "me", meId: "me", baseCurrency: "ZAR" }))).toEqual({ text: "are owed R 160,00 and €20,00", tone: "owed" });
  const across = owing({ EUR: [["me", "a", 2000]], ZAR: [["a", "me", 16000]] });
  expect(plain(balanceTag({ balances: across, memberId: "a", meId: "me", baseCurrency: "ZAR" }))).toEqual({ text: "owes R 160,00, is owed €20,00", tone: "plain" });
});
