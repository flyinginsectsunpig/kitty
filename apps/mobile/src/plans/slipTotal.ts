/**
 * Phase 5: the total on a photo of a grocery slip, read on the phone. Type-only imports and the currency's exponent passed
 * in, so plain Node can load this file as is.
 *
 * The reader (modules/kitty-slip) gives back pieces of text with their boxes; they're put back into the slip's rows, and
 * one total is proposed only when the slip says it plainly: a row labelled as the total, holding one amount in the
 * group's currency, to the currency's exact minor units. A subtotal, change, cash, savings or tax row is never one; two
 * different totals, a total row that can't be read as one amount, or any sign of another currency proposes nothing.
 * Whatever is proposed still goes in the box to be checked and corrected, and is recorded only by the usual checkout.
 */

/** A piece of text the reader found: its words, and its box as fractions of the upright photo from the top left. */
export type SlipFragment = { text: string; x: number; y: number; w: number; h: number };

export type SlipSource = "camera" | "library";

/** What the slip says: one total in minor units, or why none is proposed. */
export type SlipTotal =
  | { kind: "total"; minor: number }
  /** No row labelled as the total. */
  | { kind: "none" }
  /** More than one total, or a total row that isn't one clear amount. */
  | { kind: "conflict" }
  /** Another currency on the slip. */
  | { kind: "currency" };

/** A read from start to end: the slip's answer, or how it stopped before there was one. */
export type SlipRead = SlipTotal | { kind: "cancelled" } | { kind: "denied" } | { kind: "unsupported" };

/** More pieces than any slip has: read as nothing rather than in part, so a total further down is never missed unseen. */
export const MAX_SLIP_FRAGMENTS = 1000;
const MAX_ROW_CHARS = 200;
/** Up to 999 999 999 999 in whole units, well inside what a number holds exactly. */
const MAX_WHOLE_DIGITS = 12;

export const SLIP_MESSAGES = {
  privacy: "Kitty reads the total on this phone. The photo isn't uploaded or kept, and nothing is recorded until you confirm the shop.",
  check: "Read from the slip. Check it against the slip and correct it if it's wrong.",
  none: "Couldn't find a total on the slip. Type the total instead.",
  conflict: "The slip doesn't show one clear total. Type the total instead.",
  denied: "Allow camera access in Settings, or choose a photo instead.",
  unsupported: "This version of Kitty can't read slips. Type the total instead.",
  failed: "Couldn't read the slip. Type the total instead.",
} as const;

/** What to tell the shopper after a read that proposed nothing; null when there's nothing to say. */
export function slipMessage(read: SlipRead, currency: string): string | null {
  switch (read.kind) {
    case "total":
    case "cancelled":
      return null;
    case "currency":
      return `The slip's total isn't in ${currency}. Type the total in ${currency} instead.`;
    default:
      return SLIP_MESSAGES[read.kind];
  }
}

const isFragment = (f: unknown): f is SlipFragment => {
  const p = f as Partial<SlipFragment> | null;
  return typeof p === "object" && p !== null && typeof p.text === "string"
    && [p.x, p.y, p.w, p.h].every((n) => typeof n === "number" && Number.isFinite(n)) && p.h! > 0 && p.w! >= 0;
};

/**
 * The slip's rows, top to bottom: pieces whose middles sit within half a line of each other are one row, read left to
 * right. A label and its amount at opposite edges of the slip come back as one row this way.
 */
export function slipRows(fragments: unknown): string[] {
  if (!Array.isArray(fragments) || fragments.length > MAX_SLIP_FRAGMENTS) return [];
  const pieces = fragments
    .filter(isFragment)
    .map((f) => ({ text: f.text.replace(/\s+/g, " ").trim().slice(0, MAX_ROW_CHARS), x: f.x, mid: f.y + f.h / 2, h: f.h }))
    .filter((p) => p.text !== "")
    .sort((a, b) => a.mid - b.mid || a.x - b.x);
  const rows: { mid: number; h: number; pieces: typeof pieces }[] = [];
  for (const p of pieces) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(p.mid - row.mid) <= Math.min(p.h, row.h) / 2) row.pieces.push(p);
    else rows.push({ mid: p.mid, h: p.h, pieces: [p] });
  }
  return rows.map((r) => r.pieces.sort((a, b) => a.x - b.x).map((p) => p.text).join(" "));
}

const TOTAL = /\b(?:TOTAL|TOTAAL|AMOUNT\s+DUE|BALANCE\s+DUE|TO\s+PAY)\b/;
const SUBTOTAL = /\bSUB\s*-?\s*TOTA/;
/** Tax included in the total is still the total; tax on its own row isn't. */
const TAX_INCLUDED = /\b(?:INCL(?:UDING|USIVE)?|INC)\.?\s+(?:OF\s+)?(?:VAT|TAX|GST)\b|\b(?:VAT|TAX|GST)\s+INCL(?:UDED|USIVE)?\b/g;
const NOT_TOTAL = new RegExp(
  "\\b(?:CHANGE|CASH|TENDER(?:ED)?|SAVE[DS]?|SAVINGS?|DISCOUNTS?|ITEMS?|QTY|QUANTITY|UNITS?|POINTS?|ROUNDING|TIPS?|"
    + "EXCL(?:UDING)?|NET|VAT|TAX|GST|VATABLE|BEFORE|PREVIOUS|REFUND)\\b",
);

/** Currency signs, and every currency each may stand for: a sign that can't be the group's is another currency. */
const SIGNS: readonly [string, readonly string[]][] = [
  ["R$", ["BRL"]],
  ["$", ["USD", "AUD", "CAD", "NZD", "SGD", "HKD", "MXN", "NAD", "TWD", "JMD", "TTD", "BSD", "BBD", "BZD", "BMD", "BND", "FJD", "GYD", "KYD", "LRD",
    "SBD", "SRD", "XCD", "ARS", "CLP", "COP", "CUP", "DOP", "UYU"]],
  ["€", ["EUR"]],
  ["£", ["GBP", "EGP", "GIP", "FKP", "SHP", "SSP", "SYP", "LBP"]],
  ["¥", ["JPY", "CNY"]],
  ["₹", ["INR"]],
  ["₦", ["NGN"]],
  ["₩", ["KRW"]],
  ["₱", ["PHP"]],
  ["₺", ["TRY"]],
  ["₪", ["ILS"]],
  ["₫", ["VND"]],
  ["฿", ["THB"]],
  ["₴", ["UAH"]],
  ["₵", ["GHS"]],
  ["₽", ["RUB"]],
  ["₸", ["KZT"]],
];

/** A sign anywhere on the row that can't be `code`. */
function foreignSign(row: string, code: string): boolean {
  let rest = row;
  for (const [sign, currencies] of SIGNS) {
    if (!rest.includes(sign)) continue;
    if (!currencies.includes(code)) return true;
    rest = rest.split(sign).join(" ");
  }
  return false;
}

/** A letter mark right against the amount ("R184,50", "184.50 USD") that isn't `code`. */
function foreignMark(before: string, after: string, code: string, known: readonly string[]): boolean {
  const lead = /(?:^|[^A-Z])([A-Z]{1,3})\s?$/.exec(before)?.[1];
  const tail = /^\s?([A-Z]{3})(?![A-Z])/.exec(after)?.[1];
  return [lead, tail].some((mark) => (mark === "R" ? code !== "ZAR" : mark !== undefined && mark !== code && known.includes(mark)));
}

/** A minus or bracket against the amount: a refund or discount, never the shop's total. */
const negative = (before: string, after: string) =>
  /[-−–(]\s*(?:R|[A-Z]{3})?\s*$/.test(before) || /^\s*(?:[A-Z]{3})?\s*[-−–)]/.test(after);

/**
 * An amount exactly as printed, in minor units: the currency's `digits` decimals after its last "." or ",", whole units
 * grouped in threes by the other mark. Anything else (a missing or extra decimal, mixed grouping) is null.
 */
export function slipAmount(run: string, digits: number): number | null {
  let whole = run;
  let fraction = "";
  if (digits > 0) {
    const mark = run.charAt(run.length - digits - 1);
    if (mark !== "." && mark !== ",") return null;
    whole = run.slice(0, run.length - digits - 1);
    fraction = run.slice(run.length - digits);
    if (whole.includes(mark)) return null;
  }
  const groups = whole.split(/[.,]/);
  if (groups.length > 1 && (new Set(whole.replace(/\d/g, "")).size > 1 || !groups.every((g, i) => (i === 0 ? /^\d{1,3}$/ : /^\d{3}$/).test(g)))) return null;
  const units = groups.join("");
  if (!/^\d+$/.test(units) || !/^\d*$/.test(fraction) || units.length > MAX_WHOLE_DIGITS) return null;
  const minor = Number(units + fraction);
  return Number.isSafeInteger(minor) ? minor : null;
}

/**
 * The one total the slip's `rows` show in `currency` (whose minor unit has `digits` decimals), or why there's none.
 * `known` is every currency code there is, to tell a code from a word.
 */
export function slipTotal(rows: readonly unknown[], currency: string, digits: number, known: readonly string[]): SlipTotal {
  const code = currency.trim().toUpperCase();
  if (!Array.isArray(rows) || !Number.isInteger(digits) || digits < 0 || digits > 4 || !/^[A-Z]{3}$/.test(code)) return { kind: "none" };
  const found = new Set<number>();
  let foreign = false;
  let unclear = false;
  for (const raw of rows) {
    if (typeof raw !== "string") continue;
    const row = raw.slice(0, MAX_ROW_CHARS).toUpperCase();
    if (foreignSign(row, code)) foreign = true;
    if (!TOTAL.test(row) || SUBTOTAL.test(row) || NOT_TOTAL.test(row.replace(TAX_INCLUDED, " "))) continue;
    const runs = [...row.matchAll(/\d(?:[\d.,]*\d)?/g)];
    if (runs.length === 0) continue; // a label alone: nothing to propose from it
    if (runs.length > 1) {
      unclear = true;
      continue;
    }
    const run = runs[0]!;
    const at = run.index ?? 0;
    const before = row.slice(0, at);
    const after = row.slice(at + run[0].length);
    if (foreignMark(before, after, code, known)) {
      foreign = true;
      continue;
    }
    const minor = negative(before, after) ? null : slipAmount(run[0], digits);
    if (minor === null) unclear = true;
    else if (minor > 0) found.add(minor); // a balance of nothing left to pay is never the shop's total
  }
  if (foreign) return { kind: "currency" };
  if (unclear || found.size > 1) return { kind: "conflict" };
  const [minor] = [...found];
  return minor === undefined ? { kind: "none" } : { kind: "total", minor };
}
