import type { WrappedDto } from "@kitty/api-client";

/** Kitty Wrapped's moments, in the order they're shown (phase 6c design). */
export const MOMENTS = ["title", "total", "bigOne", "banker", "where", "busiest", "you"] as const;
export type Moment = (typeof MOMENTS)[number];
type LineKey = Exclude<Moment, "title">;

/** The words for a Wrapped: a title and a line per moment (any may be missing). */
export type WrappedWords = { title: string; lines: Partial<Record<string, string>> };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-30" → "30 Nov 2026" (the AI service writes dates the same way). */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
}

/** "12 Mar 2026 – 30 Nov 2026", or one day; "" when there's nothing. */
export function datesLabel(firstOn?: string | null, lastOn?: string | null): string {
  if (!firstOn || !lastOn) return "";
  return firstOn === lastOn ? formatDay(firstOn) : `${formatDay(firstOn)} – ${formatDay(lastOn)}`;
}

/**
 * Kitty's own lines for every moment with something to say, for when the AI isn't there. The wording matches
 * contracts/fixtures/wrapped-lines.json, which the AI service's fallback is tested against too. `you` is only ever ours.
 */
export function builtinWrapped(facts: WrappedDto): { title: string; lines: Partial<Record<LineKey, string>> } {
  const g = facts.group;
  const lines: Partial<Record<LineKey, string>> = {};
  if (g.count > 0) {
    lines.total = `${g.count} ${g.count === 1 ? "expense" : "expenses"}, ${g.total.text} in all.`;
    if (g.memberCount > 1 && g.perPerson) lines.total += ` That's about ${g.perPerson.text} each.`;
  }
  if (g.bigOne) lines.bigOne = `The big one: ${g.bigOne.description}, ${g.bigOne.amount.text}, paid by ${g.bigOne.paidBy}.`;
  if (g.banker) lines.banker = `${g.banker.name} covered ${g.banker.percent}% of everything. Legend.`;
  if (g.topCategory) lines.where = `Most of it went on ${g.topCategory.category}: ${g.topCategory.total.text}.`;
  if (g.busiestDay) lines.busiest = `${formatDay(g.busiestDay.date)} was the busiest day, with ${g.busiestDay.count} expenses.`;
  if (g.count > 0) {
    lines.you = facts.you.count === 0 ? "You sat this one out." : `You were in ${facts.you.count} of them. Your share: ${facts.you.share.text}.`;
  }
  return { title: `${facts.groupName} Wrapped`, lines };
}

/** Each moment's one big fact, straight from the ledger: shown above the line, whatever the words say. */
function figureOf(facts: WrappedDto, key: Moment): string | undefined {
  const g = facts.group;
  switch (key) {
    case "total":
      return g.total.text;
    case "bigOne":
      return g.bigOne?.amount.text;
    case "banker":
      return g.banker ? `${g.banker.percent}%` : undefined;
    case "where":
      return g.topCategory?.total.text;
    case "busiest":
      return g.busiestDay ? formatDay(g.busiestDay.date) : undefined;
    case "you":
      return facts.you.share.text;
    default:
      return undefined;
  }
}

/**
 * What to show, in order: each moment's big fact from the ledger, with the AI's line where it gave one and Kitty's
 * own otherwise; always Kitty's own for `you` (the AI never sees it). A moment with nothing to say is left out.
 */
export function moments(facts: WrappedDto, words: WrappedWords): { key: Moment; line: string; figure?: string }[] {
  const own = builtinWrapped(facts);
  const shown: { key: Moment; line: string; figure?: string }[] = [{ key: "title", line: words.title.trim() || own.title }];
  for (const key of MOMENTS.slice(1) as readonly LineKey[]) {
    const fallback = own.lines[key];
    if (!fallback) continue;
    const ai = key === "you" ? undefined : words.lines[key]?.trim();
    shown.push({ key, line: ai || fallback, figure: figureOf(facts, key) });
  }
  return shown;
}

/** The share card's three facts: Kitty's own lines for the total, the big one and the banker, so each has its number. */
export function cardFacts(facts: WrappedDto): string[] {
  const own = builtinWrapped(facts).lines;
  return [own.total, own.bigOne, own.banker].filter((l): l is string => !!l);
}

export type WrappedPreset = "thisMonth" | "lastMonth" | "thisYear" | "everything";

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based

/** The dates a preset covers, from today ("YYYY-MM-DD"); everything is no dates at all. */
export function wrappedRange(preset: WrappedPreset, today: string): { from?: string; to?: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  switch (preset) {
    case "thisMonth":
      return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
    case "lastMonth": {
      const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1];
      return { from: `${ly}-${pad(lm)}-01`, to: `${ly}-${pad(lm)}-${pad(lastDay(ly, lm))}` };
    }
    case "thisYear":
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "everything":
      return {};
  }
}
