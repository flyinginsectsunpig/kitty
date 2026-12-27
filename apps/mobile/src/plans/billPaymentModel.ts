import type { DetailContext, Fact } from "./planActions";

/**
 * Phase 5: who paid what toward a bill, read back from the very plan details the screen already holds. Type-only imports
 * and money passed in, so plain Node can load this file as is. Nothing is read or sent for it.
 *
 * The ledger keeps every entry of a bill with the action it was recorded with, reversed ones flagged, and its figures are
 * those entries summed (PlanningEndpoints.Amounts):
 * - A `pay` is its actor's payment: recorded as a new expense they paid (the expense is the entry's source), or, with no
 *   source, from household money with no expense at all (PlanWriter). Whether that expense was the payer's alone or split
 *   isn't on the entry, so it's never said here: who owes whom for it is the group's balances', not the bill's.
 * - A `link` is its actor's payment through an expense already recorded, which is its source.
 * - Paid is every standing pay and link; what's left is the total less that, which an estimate's can go below. A reversed
 *   payment counts for nothing, and its `reverse` entry (no amount) names it.
 * - A claim says who means to pay and moves no money. Confirming an estimate's total (`finalise`) makes it final, once.
 *
 * Each plan's history is its own: a monthly bill's other months are other plans, never counted here. The ledger's figures
 * stay the headline. The breakdown is only shown when the entries add up to exactly those figures, to the minor unit;
 * anything unknown, missing or contradictory withholds it, and says so. Notes and proof stay with the history.
 */

/** @kitty/money's formatter, passed in. */
export type BillMoney = { format(minor: number, currency: string): string };

export const BILL_PAYMENT_MESSAGES = {
  heading: "Payments by recorder",
  withheld: "Payments by recorder can't be shown: this bill's history doesn't add up to its figures. The figures above are Kitty's own.",
  unknown: "Payments by recorder can't be shown for this bill. The figures above are Kitty's own.",
  empty: "No payments recorded yet.",
  former: "A former member",
  debts: "What's left is what the bill still needs, not what anyone owes. Shares of a payment recorded as an expense are in the group's balances.",
  claim: "Claimed this bill: a claim isn't a payment",
} as const;

/** How a payment reached the bill, as its entry says. */
export type BillPaymentHow = "expense" | "household" | "linked";
const HOW: Record<BillPaymentHow, string> = { expense: "recorded as an expense", household: "from household money", linked: "linked expense, all payers combined" };

export type BillPayer = {
  id: string;
  /** "You", their name, or a former member. */
  name: string;
  former: boolean;
  lines: string[];
  /** The name and every line, read out as one. */
  label: string;
};

export type BillPaymentsView =
  | {
      kind: "breakdown";
      /** The total, what's paid and what's left, as the history adds up to them. Empty when nothing was ever paid. */
      summary: Fact[];
      /** The group's people now, in its order, then anyone no longer in it: whoever paid, or claimed it. */
      payers: BillPayer[];
      notes: string[];
    }
  | { kind: "withheld"; message: string };

type Payment = { id: string; actorId: string; amount: number; date: string; how: BillPaymentHow; reversed: boolean; order: number };

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const text = (v: unknown): v is string => typeof v === "string" && v !== "";
/** Entries on a bill that move no money: making it (or a month of it), claiming, releasing, confirming its total, closing, stopping, renaming, reversing. */
const QUIET = new Set(["bill", "scheduled", "claim", "release", "finalise", "cancel", "stop", "rename", "reverse"]);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "24 Dec 2026", or null when it isn't a real YYYY-MM-DD date (planActions' dayText, kept here so Node loads this alone). */
function dayOf(date: unknown): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  const real = m !== null && Number(m[3]) >= 1 && Number(m[3]) <= new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return m && month && real ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

type Accounted = { target: number; paid: number; left: number; reversed: number; payments: Payment[]; final: { by: string; date: string | null } | null };

/** `ctx`'s bill's payments from its history, or why they can't be shown; null for anything but a bill. */
function accounted(ctx: DetailContext): Accounted | { withheld: string } | null {
  const p = ctx.plan;
  if (p.kind !== "bill") return null;
  const target = p.targetMinor;
  if (!minor(target) || target <= 0 || !minor(p.usedMinor) || !minor(p.remainingMinor) || typeof p.estimated !== "boolean") {
    return { withheld: BILL_PAYMENT_MESSAGES.unknown };
  }
  const withheld = { withheld: BILL_PAYMENT_MESSAGES.withheld };

  const payments: Payment[] = [];
  const named: string[] = []; // what each reversal names
  const finals: { by: string; date: string | null }[] = [];
  const ids = new Set<string>();
  let order = 0;
  for (const e of ctx.activity) {
    if (e.itemId !== p.id) continue; // another plan's, another month's included: not this one's history
    if (!text(e.id) || ids.has(e.id) || typeof e.action !== "string" || !text(e.actorId)) return withheld;
    ids.add(e.id);
    if (QUIET.has(e.action)) {
      if (e.action === "reverse") {
        if (!text(e.sourceId)) return withheld;
        named.push(e.sourceId);
      }
      if (e.action === "finalise") finals.push({ by: e.actorId, date: dayOf(e.date) });
      continue;
    }
    if (e.action !== "pay" && e.action !== "link") return withheld;
    if (typeof e.reversed !== "boolean" || !minor(e.amountMinor) || e.amountMinor <= 0 || dayOf(e.date) === null) return withheld;
    // A link's source is the expense it's linked to; a payment's is the expense it recorded, or none from household money.
    const how: BillPaymentHow | null = e.action === "link"
      ? text(e.sourceId) ? "linked" : null
      : text(e.sourceId) ? "expense" : e.sourceId === null ? "household" : null;
    if (how === null) return withheld;
    payments.push({ id: e.id, actorId: e.actorId, amount: e.amountMinor, date: e.date, how, reversed: e.reversed, order: order++ });
  }

  // Each reversed payment is named by one reversal, and each reversal names a reversed payment of this bill.
  const reversedIds = payments.filter((x) => x.reversed).map((x) => x.id);
  if (named.length !== reversedIds.length || new Set(named).size !== named.length || !named.every((n) => reversedIds.includes(n))) return withheld;

  const paid = payments.filter((x) => !x.reversed).reduce((t, x) => t + x.amount, 0);
  const reversed = payments.filter((x) => x.reversed).reduce((t, x) => t + x.amount, 0);
  if (!minor(paid) || !minor(reversed)) return withheld;
  // The ledger's figures, exactly: paid, and left against the total; an exact bill is never paid past, and closes once paid.
  if (paid !== p.usedMinor || p.remainingMinor !== target - paid) return withheld;
  if (!p.estimated && (paid > target || (p.remainingMinor === 0 && !p.closed))) return withheld;
  // A total is confirmed once, and then it's no longer an estimate.
  if (finals.length > 1 || (finals.length === 1 && p.estimated)) return withheld;

  return { target, paid, left: p.remainingMinor, reversed, payments, final: finals[0] ?? null };
}

/**
 * Payments by recorder toward `ctx`'s bill, each person's payments by date with reversed ones apart, and who claimed it; null for
 * anything but a bill. Withheld, with why, when the bill's entries don't account for its figures exactly.
 */
export function billPayments(ctx: DetailContext, money: BillMoney): BillPaymentsView | null {
  const found = accounted(ctx);
  if (found === null) return null;
  if ("withheld" in found) return { kind: "withheld", message: found.withheld };
  const p = ctx.plan;
  const { target, paid, left, reversed, payments, final } = found;

  const show = (amount: number) => {
    try {
      return money.format(amount, ctx.currency);
    } catch {
      return `${amount} ${ctx.currency} minor units`;
    }
  };

  const current = new Set(ctx.members.map((m) => m.id));
  const nameOf = (id: string) => (id === ctx.meId ? "You" : ctx.members.find((m) => m.id === id)?.name.trim() || (current.has(id) ? "A member" : BILL_PAYMENT_MESSAGES.former));
  const claimant = text(p.claimedBy) ? p.claimedBy : null;
  // Oldest first, so anyone no longer in the group is listed as they first appear.
  const oldest = [...payments].reverse();
  const listed = [
    ...ctx.members.map((m) => m.id).filter((id) => id === claimant || payments.some((x) => x.actorId === id)),
    ...[...oldest.map((x) => x.actorId), ...(claimant === null ? [] : [claimant])].filter((id, i, all) => !current.has(id) && all.indexOf(id) === i),
  ];
  // Newest first by the date each was paid; on the same day, as the ledger lists them.
  const byDate = [...payments].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.order - b.order));

  const payers = listed.map((id): BillPayer => {
    const theirs = byDate.filter((x) => x.actorId === id);
    const standing = theirs.filter((x) => !x.reversed);
    const total = standing.reduce((t, x) => t + x.amount, 0);
    const lines = [
      standing.length > 0
        ? `Recorded ${show(total)} in ${standing.length === 1 ? "1 payment" : `${standing.length} payments`}`
        : theirs.length > 0 ? "No payment that counts" : "No payments recorded yet",
      ...(id === claimant ? [BILL_PAYMENT_MESSAGES.claim] : []),
      ...theirs.map((x) => `${show(x.amount)} on ${dayOf(x.date)}, ${x.reversed ? "reversed: not counted" : HOW[x.how]}`),
    ];
    const name = nameOf(id);
    return { id, name, former: !current.has(id), lines, label: `${name}: ${lines.join(". ")}.` };
  });

  const notes: string[] = [];
  const due = dayOf(p.dueOn);
  if (p.monthly && due !== null) notes.push(`Only payments toward the one due ${due}.`);
  if (payments.length === 0) {
    notes.push(BILL_PAYMENT_MESSAGES.empty);
    return { kind: "breakdown", summary: [], payers, notes };
  }
  if (final !== null) {
    const by = final.by === ctx.meId ? "you" : current.has(final.by) ? nameOf(final.by) : "a former member";
    notes.push(final.date === null ? `Total confirmed as final by ${by}.` : `Total confirmed as final by ${by} on ${final.date}.`);
  }
  if (paid > 0) notes.push(BILL_PAYMENT_MESSAGES.debts);

  const summary: Fact[] = [
    { label: p.estimated ? "Estimated total" : final !== null ? "Final total" : "Bill total", value: show(target) },
    { label: "Total paid", value: show(paid) },
    p.estimated
      ? left >= 0 ? { label: "Left against the estimate", value: show(left) } : { label: "Paid past the estimate", value: show(-left) }
      : left === 0 ? { label: "Still to pay", value: "Nothing: paid in full" } : { label: p.closed ? "Unpaid when it closed" : "Still to pay", value: show(left) },
    ...(reversed > 0 ? [{ label: "Reversed, not counted", value: show(reversed) }] : []),
  ];
  return { kind: "breakdown", summary, payers, notes };
}
