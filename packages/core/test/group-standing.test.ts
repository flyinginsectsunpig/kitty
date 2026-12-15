import type { BalancesDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { debtRows, standing } from "../src/group/standing";

const names: Record<string, string> = { me: "Zee", sipho: "Sipho", sam: "Sam", lerato: "Lerato" };
const nameOf = (id: string) => names[id]!;

/** `from>to` payments per currency; the nets follow from them, as the ledger's do. */
function balances(payments: Record<string, [from: string, to: string, amountMinor: number][]>): BalancesDto {
  return {
    converted: null,
    currencies: Object.entries(payments).map(([currency, list]) => ({
      currency,
      members: Object.keys(names).map((memberId) => ({
        memberId,
        netMinor: list.reduce((sum, [from, to, amount]) => sum + (to === memberId ? amount : 0) - (from === memberId ? amount : 0), 0),
      })),
      transfers: list.map(([fromMemberId, toMemberId, amountMinor]) => ({ fromMemberId, toMemberId, amountMinor })),
    })),
  };
}

const say = (payments: Parameters<typeof balances>[0], hasExpenses = true) => {
  const b = balances(payments);
  const s = standing({ balances: b, baseCurrency: "ZAR", meId: "me", nameOf, hasExpenses });
  return { s: plain(s), rows: plain(debtRows({ balances: b, meId: "me", nameOf, standing: s })).map((r) => `${r.text}: ${r.amount}`) };
};
/** Money is written with no-break spaces; compare with ordinary ones. */
const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v).replace(/[  ]/g, " ")) as T;

test("owing one person names them, and doesn't repeat it below", () => {
  const { s, rows } = say({ ZAR: [["me", "sipho", 51000], ["lerato", "sipho", 79000]] });
  expect(s).toMatchObject({ kind: "owe", lines: [{ label: "You owe Sipho", amount: "R 510,00", tone: "owes" }], title: null, under: null });
  expect(s.small).toEqual({ text: "R 510,00", tone: "owes" });
  expect(s.spoken).toBe("Your balance: you owe R 510,00");
  expect(rows).toEqual(["Lerato owes Sipho: R 790,00"]);
});

test("owing two people lists them both, before everyone else's", () => {
  const { s, rows } = say({ ZAR: [["lerato", "sipho", 100], ["me", "sipho", 51000], ["me", "sam", 2000]] });
  expect(s.lines).toEqual([{ label: "You owe", amount: "R 530,00", tone: "owes" }]);
  expect(rows).toEqual(["You owe Sipho: R 510,00", "You owe Sam: R 20,00", "Lerato owes Sipho: R 1,00"]);
});

test("being owed by one person says who", () => {
  const { s, rows } = say({ ZAR: [["sam", "me", 5000]] });
  expect(s).toMatchObject({ kind: "owed", lines: [{ label: "You're owed", amount: "R 50,00", tone: "owed" }], under: "from Sam" });
  expect(s.spoken).toBe("Your balance: you're owed R 50,00");
  expect(rows).toEqual([]);
});

test("being owed by several says how many, and lists them", () => {
  const { s, rows } = say({ ZAR: [["sam", "me", 5000], ["lerato", "me", 100], ["sipho", "me", 200]] });
  expect(s.under).toBe("from 3 people");
  expect(rows).toEqual(["Sam owes you: R 50,00", "Lerato owes you: R 1,00", "Sipho owes you: R 2,00"]);
});

test("a second currency goes on the quiet line, never added in", () => {
  const { s } = say({ EUR: [["me", "sipho", 2000]], ZAR: [["me", "sipho", 51000]] });
  expect(s.lines).toEqual([{ label: "You owe Sipho", amount: "R 510,00", tone: "owes" }]); // the group's own currency is the big one
  expect(s.under).toMatch(/^and € ?20,00$/);
  expect(s.spoken).toMatch(/^Your balance: you owe R 510,00 and € ?20,00$/);
});

test("with nothing in the group's currency, the first one is the big one", () => {
  expect(say({ EUR: [["me", "sipho", 2000]], ZAR: [["lerato", "sipho", 100]] }).s.lines[0]!.amount).toMatch(/^€ ?20,00$/);
});

test("being owed by two people in two currencies says both", () => {
  expect(say({ ZAR: [["sam", "me", 5000]], EUR: [["lerato", "me", 2000]] }).s.under).toMatch(/^from 2 people · and € ?20,00$/);
});

test("owing in one currency and owed in another is a line each", () => {
  const { s, rows } = say({ EUR: [["sam", "me", 2000]], ZAR: [["me", "sipho", 51000]] });
  expect(s.kind).toBe("mixed");
  expect(s.lines).toEqual([
    { label: "You owe", amount: "R 510,00", tone: "owes" },
    { label: "You're owed", amount: expect.stringMatching(/^€ ?20,00$/), tone: "owed" },
  ]);
  expect(s.small).toEqual({ text: "R 510,00", tone: "owes" });
  expect(s.spoken).toMatch(/^Your balance: you're owed € ?20,00, you owe R 510,00$/);
  expect(rows).toHaveLength(2);
});

test("square while others still owe each other", () => {
  const { s, rows } = say({ ZAR: [["lerato", "sipho", 79000]] });
  expect(s).toMatchObject({ kind: "square", lines: [], title: "You're square", small: { text: "Square", tone: "square" }, spoken: "Your balance: settled up" });
  expect(rows).toEqual(["Lerato owes Sipho: R 790,00"]);
});

test("everyone square", () => {
  const { s, rows } = say({ ZAR: [] });
  expect(s).toMatchObject({ kind: "allSquare", title: "Everyone's square", small: { text: "Square", tone: "square" }, spoken: "Your balance: settled up" });
  expect(rows).toEqual([]);
});

test("a group with nothing in it yet", () => {
  expect(say({}, false).s).toMatchObject({ kind: "nothing", title: "Nothing to split yet", small: null, spoken: "Your balance: nothing to split yet" });
});
