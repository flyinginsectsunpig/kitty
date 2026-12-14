import { formatMoney } from "@kitty/money";
import { dayMonth } from "../lib/day-month";
import type { PersonalTotals } from "../personal/totals";
import type { Amount, CoinTotals } from "./totals";

/** One side of the home coin: the words and the ring round its edge. */
export type Face = {
  label: "You owe" | "You're owed" | "All square" | "Left of your pay";
  amount: string;
  line: string | null; // the quiet line under the amount
  lineTone: "muted" | "owes";
  setLimit: boolean; // offer "Set a limit"
  ring: { tone: "owes" | "owed" | "left"; fraction: number } | null;
};

const extrasText = (extras: Amount[]) => (extras.length ? `and ${extras.map((e) => formatMoney(e.minor, e.currency)).join(", ")}` : null);
const joined = (parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;

/**
 * Both sides of the coin. "You owe" counts friends and this period's unpaid bills. Without pay it opens on "You owe"
 * unless only others owe me; with nothing either way it's "All square" and has no back. With pay set, the front is
 * what's left of it and the back breaks down what I owe. A limit only counts in the main currency (nothing is ever
 * converted), and counts bills unless `countBills` is off.
 */
export function coinFaces(
  t: CoinTotals,
  limit: Amount | null,
  personal: PersonalTotals | null = null,
  countBills = true,
): { front: Face; back: Face | null } {
  const bills = personal?.unpaid ?? 0;
  const fmt = (minor: number) => formatMoney(minor, t.main);
  const owesAny = t.owe > 0 || bills > 0 || t.oweExtras.length > 0;
  const owedAny = t.owed > 0 || t.owedExtras.length > 0;
  const limitMinor = limit && limit.currency === t.main ? limit.minor : null;
  const owe = oweFace(t, bills, limitMinor, countBills);

  if (personal?.pay != null) {
    const left = personal.pay - personal.committed - t.owe;
    const front: Face =
      left >= 0
        ? {
            label: "Left of your pay",
            amount: fmt(left),
            line: `of ${fmt(personal.pay)} · until ${dayMonth(personal.periodEnd)}`,
            lineTone: "muted",
            setLimit: false,
            ring: { tone: "left", fraction: left / personal.pay },
          }
        : { label: "Left of your pay", amount: fmt(0), line: `${fmt(-left)} over your pay`, lineTone: "owes", setLimit: false, ring: { tone: "owes", fraction: 1 } };
    const back: Face = { ...owe, setLimit: false, line: `${fmt(t.owe)} friends · ${fmt(bills)} bills · you're owed ${fmt(t.owed)}` };
    return { front, back };
  }

  if (!owesAny && !owedAny) {
    return { front: { label: "All square", amount: fmt(0), line: null, lineTone: "muted", setLimit: false, ring: null }, back: null };
  }
  const owed: Face = {
    label: "You're owed",
    amount: fmt(t.owed),
    line: joined([extrasText(t.owedExtras), t.owedGroups > 0 ? `across ${t.owedGroups} ${t.owedGroups === 1 ? "group" : "groups"}` : null]),
    lineTone: "muted",
    setLimit: false,
    ring: owedAny ? { tone: "owed", fraction: 1 } : null,
  };
  return owesAny ? { front: owe, back: owed } : { front: owed, back: owe };
}

function oweFace(t: CoinTotals, bills: number, limit: number | null, countBills: boolean): Face {
  const fmt = (minor: number) => formatMoney(minor, t.main);
  const base = { label: "You owe" as const, amount: fmt(t.owe + bills) };
  const split = bills > 0 ? (t.owe > 0 ? `${fmt(t.owe)} friends · ${fmt(bills)} bills` : `${fmt(bills)} in bills`) : null;
  const extras = extrasText(t.oweExtras);
  if (limit === null) return { ...base, line: joined([split, extras]), lineTone: "muted", setLimit: true, ring: null };
  const { over, fraction } = against(limit, t.owe + (countBills ? bills : 0));
  const ring = { tone: "owes" as const, fraction };
  if (over > 0) return { ...base, line: joined([split, extras, `${fmt(over)} over your limit`]), lineTone: "owes", setLimit: false, ring };
  return { ...base, line: joined([split, extras, `of your ${fmt(limit)} limit`]), lineTone: "muted", setLimit: false, ring };
}

/** How what counts toward a limit compares with it: how much over, how full the ring is, and the percentage, rounded down. */
function against(limit: number, counted: number): { over: number; fraction: number; percent: number } {
  return { over: Math.max(0, counted - limit), fraction: Math.min(1, counted / limit), percent: Math.floor((counted * 100) / limit) };
}

/** The limit screen's coin: Home's "You owe" and ring, with how much of the limit it is in the line. */
export function owingFace(t: CoinTotals, limit: Amount | null, personal: PersonalTotals | null, countBills: boolean): { amount: string; line: string | null; over: boolean; fraction: number } {
  const bills = personal?.unpaid ?? 0;
  const limitMinor = limit && limit.currency === t.main ? limit.minor : null;
  const { amount } = oweFace(t, bills, limitMinor, countBills);
  if (limitMinor === null) return { amount, line: null, over: false, fraction: 0 };
  const { over, fraction, percent } = against(limitMinor, t.owe + (countBills ? bills : 0));
  return { amount, line: over > 0 ? `${formatMoney(over, t.main)} over your limit` : `${percent}% of your limit`, over: over > 0, fraction };
}
