import { formatMoney } from "@kitty/money";
import type { Amount, CoinTotals } from "./totals";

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
 * Both sides of the coin. It opens on "You owe" unless I owe nothing and am owed something; with nothing either way
 * it's "All square" and has no back. A limit only counts in the main currency: other currencies are never compared.
 */
export function coinFaces(t: CoinTotals, limit: Amount | null): { front: Face; back: Face | null } {
  const owesAny = t.owe > 0 || t.oweExtras.length > 0;
  const owedAny = t.owed > 0 || t.owedExtras.length > 0;
  if (!owesAny && !owedAny) {
    return { front: { label: "All square", amount: formatMoney(0, t.main), line: null, lineTone: "muted", setLimit: false, ring: null }, back: null };
  }
  const owe = oweFace(t, limit && limit.currency === t.main ? limit.minor : null);
  const owed: Face = {
    label: "You're owed",
    amount: formatMoney(t.owed, t.main),
    line: joined([extrasText(t.owedExtras), t.owedGroups > 0 ? `across ${t.owedGroups} ${t.owedGroups === 1 ? "group" : "groups"}` : null]),
    lineTone: "muted",
    setLimit: false,
    ring: owedAny ? { tone: "owed", fraction: 1 } : null,
  };
  return owesAny ? { front: owe, back: owed } : { front: owed, back: owe };
}

function oweFace(t: CoinTotals, limit: number | null): Face {
  const base = { label: "You owe" as const, amount: formatMoney(t.owe, t.main) };
  const extras = extrasText(t.oweExtras);
  if (limit === null) return { ...base, line: joined([extras]), lineTone: "muted", setLimit: true, ring: null };
  if (t.owe > limit) {
    return { ...base, line: joined([extras, `${formatMoney(t.owe - limit, t.main)} over your limit`]), lineTone: "owes", setLimit: false, ring: { tone: "owes", fraction: 1 } };
  }
  return { ...base, line: joined([extras, `of your ${formatMoney(limit, t.main)} limit`]), lineTone: "muted", setLimit: false, ring: { tone: "owes", fraction: t.owe / limit } };
}
