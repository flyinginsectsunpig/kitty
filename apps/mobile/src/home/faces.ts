import { formatMoney } from "@kitty/money";
import type { Amount, CoinTotals } from "@kitty/core";

/** One side of the home coin: the words and the ring round its edge. */
export type Face = {
  label: "You owe" | "You're owed" | "All square";
  amount: string;
  line: string | null; // the quiet line under the amount
  lineTone: "muted" | "owes";
  setLimit: boolean; // offer "Set a limit"
  ring: { tone: "owes" | "owed"; fraction: number } | null;
};

const extrasText = (extras: Amount[]) => (extras.length ? `and ${extras.map((e) => formatMoney(e.minor, e.currency)).join(", ")}` : null);
const joined = (parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;

/**
 * Both sides of the coin, between friends only. Being owed anything opens on "You're owed", with "You owe" on the back
 * if I owe too; owing only opens on "You owe". Either on its own has no back, and with nothing either way it's
 * "All square". A limit only counts in the main currency (nothing is ever converted).
 */
export function coinFaces(t: CoinTotals, limit: Amount | null): { front: Face; back: Face | null } {
  const fmt = (minor: number) => formatMoney(minor, t.main);
  const owesAny = t.owe > 0 || t.oweExtras.length > 0;
  const owedAny = t.owed > 0 || t.owedExtras.length > 0;
  const limitMinor = limit && limit.currency === t.main ? limit.minor : null;
  const owe = oweFace(t, limitMinor);

  if (!owesAny && !owedAny) {
    return { front: { label: "All square", amount: fmt(0), line: null, lineTone: "muted", setLimit: false, ring: null }, back: null };
  }
  if (!owedAny) return { front: owe, back: null };
  const owed: Face = {
    label: "You're owed",
    amount: fmt(t.owed),
    line: joined([extrasText(t.owedExtras), t.owedGroups > 0 ? `across ${t.owedGroups} ${t.owedGroups === 1 ? "group" : "groups"}` : null]),
    lineTone: "muted",
    setLimit: false,
    ring: { tone: "owed", fraction: 1 },
  };
  return { front: owed, back: owesAny ? owe : null };
}

function oweFace(t: CoinTotals, limit: number | null): Face {
  const fmt = (minor: number) => formatMoney(minor, t.main);
  const base = { label: "You owe" as const, amount: fmt(t.owe) };
  const extras = extrasText(t.oweExtras);
  if (limit === null) return { ...base, line: extras, lineTone: "muted", setLimit: true, ring: null };
  const { over, fraction } = against(limit, t.owe);
  const ring = { tone: "owes" as const, fraction };
  if (over > 0) return { ...base, line: joined([extras, `${fmt(over)} over your limit`]), lineTone: "owes", setLimit: false, ring };
  return { ...base, line: joined([extras, `of your ${fmt(limit)} limit`]), lineTone: "muted", setLimit: false, ring };
}

/** How what counts toward a limit compares with it: how much over, how full the ring is, and the percentage, rounded down. */
function against(limit: number, counted: number): { over: number; fraction: number; percent: number } {
  return { over: Math.max(0, counted - limit), fraction: Math.min(1, counted / limit), percent: Math.floor((counted * 100) / limit) };
}

/** The limit screen's coin: Home's "You owe" and ring, with how much of the limit it is in the line. */
export function owingFace(t: CoinTotals, limit: Amount | null): { amount: string; line: string | null; over: boolean; fraction: number } {
  const limitMinor = limit && limit.currency === t.main ? limit.minor : null;
  const { amount } = oweFace(t, limitMinor);
  if (limitMinor === null) return { amount, line: null, over: false, fraction: 0 };
  const { over, fraction, percent } = against(limitMinor, t.owe);
  return { amount, line: over > 0 ? `${formatMoney(over, t.main)} over your limit` : `${percent}% of your limit`, over: over > 0, fraction };
}
