import type { LedgerClient, Schemas } from "@kitty/api-client";
import type { ActionMoney, ActionRequest, ActionReview, DetailContext, PlanPerson } from "./planActions";
import type { PotFunds } from "./potPeopleModel";

/**
 * Phase 5: counting a purchase already in the group's expenses towards a bill (a linked payment) or as spent from a pot's
 * money the caller holds (a linked spend), through the typed plan routes' `expenseId`. Type-only imports, and money and the
 * pot's funds (potPeopleModel's potFunds, for the same details) passed in, so plain Node can load this file as is.
 *
 * The purchases are the group's own expenses, read only when asked for, a page at a time, newest first. One is offered by
 * PlanWriter.LinkAsync's rules, and anything that can't be read for certain isn't:
 * - in the group's currency, for its full amount, with the caller among its payers, and not already counted by an entry on
 *   this plan (any other plan's is the ledger's to know: it refuses those, and its word stands);
 * - towards a bill: up to what's left to pay, or any amount while its total is an estimate; who owes whom stays as the
 *   purchase already has it;
 * - from a pot: paid by the caller alone and for the caller alone, since money held for a pot can't also put anyone in
 *   debt, and up to what the caller holds (the ledger's figure for a pot one holder keeps, the history's for one each
 *   person keeps their own part of, only when it adds up).
 * No new expense is made. The review is an ActionReview naming the purchase as it was read, sent by planActions'
 * submitter, so it's one write at a time with every other money action, and one without an answer only ever goes again as
 * it was. Before a new one goes, the purchase is read again: if it changed since, it's checked again first.
 */

export type Purchase = Schemas["ExpenseDto"];
export type PurchasePage = { items: Purchase[]; nextCursor: string | null };
export type LinkKind = "pay" | "spend";

/** How many of the group's expenses each read asks for: the ledger's default page. */
export const PURCHASE_PAGE = 30;

export const LINK_NAMES: Record<LinkKind, string> = { pay: "Link a recorded purchase", spend: "Spend on a recorded purchase" };

export const LINK_MESSAGES = {
  intro: {
    pay: "Count a purchase you paid, already in the group's expenses, towards this bill, for its full amount. No new expense is recorded.",
    spend: "Count a purchase you paid for yourself alone, already in the group's expenses, as spent from the money you hold, for its full amount. No new expense is recorded.",
  },
  checked: "Kitty checks it again when it saves: a purchase already counted by another plan is refused.",
  purchases: "Purchases you can link",
  loading: "Reading the group's purchases",
  none: "None of these can be linked.",
  more: "Show older purchases",
  network: "Couldn't read the group's purchases. Check your connection, then try again.",
  unreadable: "Kitty's list of purchases couldn't be read. Try again.",
  pick: "Pick a purchase first.",
  missing: "That purchase is no longer in the group's expenses.",
  changed: "That purchase changed since you picked it. Check it and confirm again.",
  unavailable: "That purchase can't be linked here.",
  closed: "This plan is closed: nothing more can be added or paid.",
  withheld: "Linking a purchase isn't offered: this pot's history doesn't add up to its figures.",
} as const;

/** Why one of the group's purchases isn't offered. */
export type SkipReason = "unreadable" | "currency" | "payer" | "linked" | "refused" | "shared" | "amount";

const SKIP_ORDER: SkipReason[] = ["payer", "currency", "linked", "refused", "shared", "amount", "unreadable"];

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);

/** "24 Dec 2026", or null when it isn't a real YYYY-MM-DD date (planActions' dayText, kept here so Node loads this as is). */
function dayOf(date: unknown): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  const real = m !== null && Number(m[3]) >= 1 && Number(m[3]) <= new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return m && month && real ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

function shower(ctx: DetailContext, money: Pick<ActionMoney, "format">) {
  return (amount: number) => {
    try {
      return money.format(amount, ctx.currency);
    } catch {
      return `${amount} ${ctx.currency} minor units`;
    }
  };
}

type Funds = PotFunds | { withheld: string } | null;

/** The funds when they're this plan's, at the version on screen, and add up; otherwise null. */
function fundsOf(ctx: DetailContext, funds: Funds): PotFunds | null {
  if (funds === null || "withheld" in funds) return null;
  return funds.planId === ctx.plan.id && funds.version === ctx.version ? funds : null;
}

/** What may be linked here and up to what: `limit` is null for an estimated bill, which any amount can go towards. */
export type LinkScope = { kind: LinkKind; limit: number | null };

/**
 * What the caller may link on this plan, by the ledger's rules, or null: a payment towards an open bill with something
 * left to pay (or an estimate), or a spend from an open pot the caller holds money of. Nothing on a budget or a list.
 */
export function linkScope(ctx: DetailContext, funds: Funds): LinkScope | null {
  const p = ctx.plan;
  if (p.closed) return null;
  if (p.kind === "bill") {
    if (p.estimated) return { kind: "pay", limit: null };
    return minor(p.remainingMinor) && p.remainingMinor > 0 ? { kind: "pay", limit: p.remainingMinor } : null;
  }
  if (p.kind !== "pot") return null;
  if (p.custody === "holder") {
    // The ledger's own figure: only its holder spends, up to what's in it.
    if (p.holderId !== ctx.meId || !minor(p.usedMinor) || p.usedMinor <= 0) return null;
    return { kind: "spend", limit: p.usedMinor };
  }
  if (p.custody !== "members") return null;
  // Only what the history says the caller holds, matched to the ledger's figures exactly (PlanWriter.HeldBy).
  const f = fundsOf(ctx, funds);
  const holds = f === null || f.custody !== "members" ? 0 : f.people.get(ctx.meId)?.holds ?? 0;
  return holds > 0 ? { kind: "spend", limit: holds } : null;
}

/** Whether linking is held back only because the pot's history doesn't add up: said so, rather than leave it missing. */
export function linkWithheld(ctx: DetailContext, funds: Funds): boolean {
  const p = ctx.plan;
  return p.kind === "pot" && !p.closed && p.custody === "members" && minor(p.usedMinor) && p.usedMinor > 0 && fundsOf(ctx, funds) === null;
}

/** Purchases an entry on this plan already counts: a payment's own expense, or one linked by a payment or spend. */
function countedHere(ctx: DetailContext): Set<string> {
  return new Set(
    ctx.activity
      .filter((e) => e.itemId === ctx.plan.id && e.reversed === false && (e.action === "pay" || e.action === "link" || e.action === "spend") && text(e.sourceId))
      .map((e) => e.sourceId!),
  );
}

/** Each part is a member's, of a whole amount, and the parts are the purchase's amount exactly. */
function parts(list: unknown, amount: number): list is { memberId: string; amountMinor: number }[] {
  if (!Array.isArray(list) || list.length === 0) return false;
  let total = 0;
  for (const part of list as { memberId?: unknown; amountMinor?: unknown }[]) {
    if (typeof part !== "object" || part === null || !text(part.memberId) || !minor(part.amountMinor) || part.amountMinor < 0) return false;
    total += part.amountMinor;
  }
  return total === amount;
}

/** Whether every field a link is checked and confirmed by is there and adds up: anything less is never offered. */
function readable(e: unknown): e is Purchase {
  if (typeof e !== "object" || e === null) return false;
  const x = e as Partial<Purchase>;
  return text(x.id) && minor(x.amountMinor) && x.amountMinor > 0 && typeof x.currency === "string" && dayOf(x.occurredOn) !== null &&
    typeof x.description === "string" && minor(x.version) && parts(x.payers, x.amountMinor) && parts(x.shares, x.amountMinor);
}

/** Why `e` can't be linked under `scope`, or null when it can. `refused` are those the ledger already refused here. */
function skipOf(ctx: DetailContext, scope: LinkScope, e: unknown, counted: Set<string>, refused: ReadonlySet<string>): SkipReason | null {
  if (!readable(e)) return "unreadable";
  if (e.currency.trim() !== ctx.currency) return "currency";
  if (!e.payers.some((p) => p.memberId === ctx.meId)) return "payer";
  if (counted.has(e.id)) return "linked";
  if (refused.has(e.id)) return "refused";
  // Money held for a pot can't also put anyone in debt: the caller alone paid, and nobody else has a share.
  if (scope.kind === "spend" && (e.payers.length !== 1 || e.shares.some((s) => s.memberId !== ctx.meId && s.amountMinor !== 0))) return "shared";
  if (scope.limit !== null && e.amountMinor > scope.limit) return "amount";
  return null;
}

/** Someone by member ID: "you", their name as the group has it now, or a former member. */
function whom(ctx: DetailContext, memberId: string): string {
  if (memberId === ctx.meId) return "you";
  return ctx.members.find((m: PlanPerson) => m.id === memberId)?.name.trim() || "a former member";
}

/** "you", or "you (R 60,00) and Bob (R 40,00)" when more than one paid. */
function payersText(ctx: DetailContext, e: Purchase, show: (n: number) => string): string {
  if (e.payers.length === 1) return whom(ctx, e.payers[0]!.memberId);
  return names(e.payers.map((p) => `${whom(ctx, p.memberId)} (${show(p.amountMinor)})`));
}

const titleOf = (e: Purchase) => e.description.trim() || "Untitled purchase";

/** One purchase offered: picked by the person, never for them. */
export type PurchaseOption = { id: string; title: string; amountText: string; dateText: string; paidBy: string; label: string };

export type PurchaseList = {
  scope: LinkScope;
  options: PurchaseOption[];
  /** How many were read, and why each one not offered isn't, as a sentence; null when every one is offered. */
  read: number;
  notShown: string | null;
};

/**
 * What's offered from the purchases read so far (each once, in the ledger's newest-first order), against the plan as `ctx`
 * and `funds` show it; null when nothing can be linked here.
 */
export function purchaseList(ctx: DetailContext, funds: Funds, purchases: readonly unknown[], refused: ReadonlySet<string>, money: Pick<ActionMoney, "format">): PurchaseList | null {
  const scope = linkScope(ctx, funds);
  if (scope === null) return null;
  const show = shower(ctx, money);
  const counted = countedHere(ctx);
  const seen = new Set<string>();
  const skipped = new Map<SkipReason, number>();
  const options: PurchaseOption[] = [];
  for (const e of purchases) {
    const key = readable(e) ? e.id : null;
    if (key !== null && seen.has(key)) continue;
    if (key !== null) seen.add(key);
    const skip = skipOf(ctx, scope, e, counted, refused);
    if (skip !== null) {
      skipped.set(skip, (skipped.get(skip) ?? 0) + 1);
      continue;
    }
    const p = e as Purchase;
    const title = titleOf(p);
    const amountText = show(p.amountMinor);
    const dateText = dayOf(p.occurredOn)!;
    const paidBy = `Paid by ${payersText(ctx, p, show)}`;
    options.push({ id: p.id, title, amountText, dateText, paidBy, label: `${title}, ${amountText}, ${dateText}. ${paidBy}.` });
  }
  const limit = scope.limit === null ? "" : show(scope.limit);
  const say: Record<SkipReason, (n: number) => string> = {
    payer: (n) => `${n} you didn't pay`,
    currency: (n) => `${n} in another currency`,
    linked: (n) => `${n} already counted here`,
    refused: (n) => `${n} Kitty wouldn't link`,
    shared: (n) => `${n} paid with or for others`,
    amount: (n) => `${n} over ${scope.kind === "pay" ? `the ${limit} left to pay` : `the ${limit} you hold`}`,
    unreadable: (n) => `${n} that couldn't be checked`,
  };
  const reasons = SKIP_ORDER.filter((r) => skipped.has(r)).map((r) => say[r](skipped.get(r)!));
  return { scope, options, read: seen.size + (skipped.get("unreadable") ?? 0), notShown: reasons.length === 0 ? null : `Not shown: ${names(reasons)}.` };
}

/**
 * The review the person confirms for linking `purchase`, as just read, or what to fix first: its exact amount and currency,
 * who paid it, its date, what it does to the plan, and that who owes whom doesn't change.
 */
export function linkReview(ctx: DetailContext, funds: Funds, purchase: unknown, money: Pick<ActionMoney, "format">): ActionReview | { error: string } {
  const p = ctx.plan;
  const scope = linkScope(ctx, funds);
  if (scope === null) return { error: p.closed ? LINK_MESSAGES.closed : LINK_MESSAGES.unavailable };
  const show = shower(ctx, money);
  const skip = skipOf(ctx, scope, purchase, countedHere(ctx), new Set());
  if (skip === "amount") {
    return { error: scope.kind === "pay" ? `Only ${show(scope.limit!)} is left to pay. Pick a purchase up to that.` : `You hold ${show(scope.limit!)}. Pick a purchase up to that.` };
  }
  if (skip !== null) return { error: LINK_MESSAGES.unavailable };
  const e = purchase as Purchase;
  const amountMinor = e.amountMinor;
  const amountText = show(amountMinor);
  const title = p.title.trim() || (scope.kind === "pay" ? "the bill" : "the pot");
  const what = `"${titleOf(e)}", ${dayOf(e.occurredOn)}: paid by ${payersText(ctx, e, show)}.`;
  const done = (request: ActionRequest, heading: string, consequences: string[]): ActionReview => ({
    planId: p.id, request, currency: ctx.currency, amountMinor, amountText, heading, consequences, shares: null,
    purchase: { id: e.id, version: e.version },
    summary: [`Check before saving: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, ...consequences].join(" "),
  });

  if (scope.kind === "pay") {
    const left = scope.limit;
    const after = left === null
      ? `Paid so far will be ${show(p.usedMinor + amountMinor)}${minor(p.targetMinor) ? ` of an estimated ${show(p.targetMinor)}` : ""}.`
      : amountMinor === left ? "That pays the bill in full." : `${show(left - amountMinor)} will be left to pay.`;
    const owed = e.shares.filter((s) => s.amountMinor > 0);
    const split = owed.every((s) => s.memberId === ctx.meId)
      ? "It was for you alone: nobody owes anything for it."
      : `Who owes whom stays as the purchase has it: ${owed.map((s) => `${whom(ctx, s.memberId)} ${show(s.amountMinor)}`).join(", ")}.`;
    return done(
      // The purchase's own date: the ledger records the link on it.
      { kind: "pay", body: { version: ctx.version, amountMinor, date: e.occurredOn, note: null, expenseId: e.id, pooled: false, weights: null } },
      `Link ${amountText} to ${title}`,
      [what, after, "No new expense is recorded: the purchase already in the group's expenses counts towards the bill.", split],
    );
  }

  const held = scope.limit!;
  const each = p.custody === "members";
  const left = held - amountMinor;
  const target = minor(p.targetMinor) && p.targetMinor > 0 ? p.targetMinor : null;
  const yours = each
    ? left === 0 ? `You hold ${show(held)} of the pot's money: this spends all of it.` : `You hold ${show(held)} of the pot's money: ${show(left)} of it will be left yours.`
    : left === 0 ? `You hold ${show(held)}: this spends all of it, and nothing will be left in the pot.` : `You hold ${show(held)}: ${show(left)} will be left in the pot.`;
  // Spending what each person keeps puts it back to go (potFunds only stands when what's to go is the ledger's); a holder's never does.
  const goal = target === null ? null : each
    ? minor(p.remainingMinor) ? `To go for the goal of ${show(target)} will be ${show(p.remainingMinor + amountMinor)}.` : null
    : `The goal stays ${show(target)}.`;
  return done(
    { kind: "spend", body: { version: ctx.version, amountMinor, date: e.occurredOn, note: null, expenseId: e.id, pooled: false } },
    `Spend ${amountText} from ${title}`,
    [
      what, yours, ...(goal ? [goal] : []),
      "No new expense is recorded: the purchase already in the group's expenses is paid from the money you hold. It was yours alone, so nobody owes anything for it.",
      ...(minor(p.pledgedMinor) && p.pledgedMinor > 0 ? [`Pledges (${show(p.pledgedMinor)}) aren't money in the pot, so they can't be spent.`] : []),
    ],
  );
}

// Reading ---------------------------------------------------------------------------------------------------------------

/** A read of the group's purchases: what came back, the group gone for the caller, the purchase gone, or why it failed. */
export type PurchaseRead<T> = { kind: "ok"; value: T } | { kind: "gone" } | { kind: "missing" } | { kind: "failed"; message: string };

type Reader = Pick<LedgerClient, "GET">;

/** One page of the group's expenses, newest first: the first with no `cursor`, then each after the last page's. */
export async function readPurchasePage(client: Reader, groupId: string, cursor: string | null): Promise<PurchaseRead<PurchasePage>> {
  if (!text(groupId)) throw new TypeError("Reading purchases needs a group ID.");
  let reply;
  try {
    const query = cursor === null ? { limit: PURCHASE_PAGE } : { cursor, limit: PURCHASE_PAGE };
    reply = await client.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query } });
  } catch {
    return { kind: "failed", message: LINK_MESSAGES.network };
  }
  const status = reply.response.status;
  if (status === 403 || status === 404) return { kind: "gone" };
  const data = reply.data as Partial<PurchasePage> | undefined;
  const next = data?.nextCursor;
  if (!reply.response.ok || !data || !Array.isArray(data.items) || !(next === null || text(next))) return { kind: "failed", message: LINK_MESSAGES.unreadable };
  return { kind: "ok", value: { items: data.items, nextCursor: next } };
}

/** One of the group's expenses, read again as it is now. */
export async function readPurchase(client: Reader, groupId: string, expenseId: string): Promise<PurchaseRead<Purchase>> {
  if (!text(groupId) || !text(expenseId)) throw new TypeError("Reading a purchase needs its group and expense IDs.");
  let reply;
  try {
    reply = await client.GET("/groups/{groupId}/expenses/{expenseId}", { params: { path: { groupId, expenseId } } });
  } catch {
    return { kind: "failed", message: LINK_MESSAGES.network };
  }
  const status = reply.response.status;
  if (status === 404) return { kind: "missing" };
  if (status === 403) return { kind: "gone" };
  const data = reply.data as Purchase | undefined;
  // Only the very purchase asked for: anything else is never taken for it.
  if (!reply.response.ok || !data || data.id !== expenseId) return { kind: "failed", message: LINK_MESSAGES.unreadable };
  return { kind: "ok", value: data };
}

/**
 * Why a reviewed link can't go as it is, given the purchase read again just before sending, or null when it's unchanged.
 * `changed` and `missing` need a new pick or review; `gone` the plan read again; `failed` nothing sent, to try again.
 */
export function purchaseCheck(action: ActionReview, fresh: PurchaseRead<Purchase>): { kind: "changed" | "missing" | "gone" | "failed"; message: string } | null {
  const kept = action.purchase;
  if (kept === undefined) return null;
  switch (fresh.kind) {
    case "ok":
      return fresh.value.id === kept.id && fresh.value.version === kept.version ? null : { kind: "changed", message: LINK_MESSAGES.changed };
    case "missing":
      return { kind: "missing", message: LINK_MESSAGES.missing };
    case "gone":
      return { kind: "gone", message: LINK_MESSAGES.missing };
    case "failed":
      return { kind: "failed", message: fresh.message };
  }
}
