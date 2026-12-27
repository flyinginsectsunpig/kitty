import type { GroupDto } from "@kitty/api-client";
import { groupDefaults, isUuid, type PlanContribution, type PlanPayment, type PlanPledge, type PlanResource, type PlanResourceDetail, type PlanSpend } from "@kitty/core";
import { formatMoney, parseMoney, previewSplit } from "@kitty/money";
import { potProgress } from "./plan-feed";
import { isDay } from "./start-plan";

/**
 * A pot's or bill's money actions on the web, as the app takes them (apps/mobile/src/plans/planActions.ts): adding money
 * to a pot, pledging to one, its holder spending from it, and paying a bill, partly or in full, as the payer's own, split
 * with the group or from household money. Every figure is the ledger's, in the group's own currency: nothing is converted
 * or guessed. Each action is checked against the ledger's rules before it's offered, reviewed with its exact amount, each
 * person's exact part and what it does to who owes whom, and sent once, only when confirmed, with an operation ID made at
 * review as its Idempotency-Key. One that went without an answer is only ever sent again as it was.
 *
 * The browser checks a draft to say what's wrong at once; the server reads the plan and its group again and checks it
 * again before anything is shown to confirm or sent. Pure, so both can load it.
 */

/** The most shares the ledger takes for one person, and the most any amount can be. */
export const MAX_SHARES = 1000;
export const MAX_MINOR = 10_000_000_000;

export const ACTION_MESSAGES = {
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  failed: "Couldn't check the plan just now. Try again in a moment.",
  gone: "You can't change this plan any more. It may be gone, or you may have left its group.",
  currency: "This group's currency changed. Go back to Plans and open it again.",
  amount: "Enter an amount more than zero.",
  big: "That amount is more than Kitty can keep.",
  closed: "This plan is closed: nothing more can be added or paid.",
  unavailable: "That can't be done on this plan now.",
  household: "Only a household can pay from household money.",
  shares: `Give everyone a whole number of shares, from 1 to ${MAX_SHARES}.`,
  stale: "The plan changed. Check the new figures and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (it's never saved twice), or check Latest first.",
  busy: "Still saving that. Try again in a moment.",
  refused: "Kitty couldn't save that. Check the figures, then try again.",
  invalid: "Something in the form wasn't right. Check it, then review again.",
} as const;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);

// The plan and its people ------------------------------------------------------------------------------------------------

export type ActionPerson = { id: string; name: string };

/**
 * One pot or bill as the ledger showed it at `version`, with its group's people (the caller as "you") and whether it's a
 * household. Only what the actions need: no user IDs, emails or payment details.
 */
export type ActionContext = {
  groupId: string;
  planId: string;
  version: number;
  currency: string;
  meId: string;
  household: boolean;
  members: ActionPerson[];
  plan: PlanResource;
  /** The caller's own pledge to this pot as it stands, which a new one replaces. */
  myPledgeMinor: number | null;
};

export type ContextProblem = "gone" | "currency" | "unsupported" | "failed";

/**
 * The plan's context from fresh reads of it and of its group, or why there is none: `gone` when the group isn't the one
 * asked for or the caller isn't in it; `unsupported` for a budget or a list, which take no money actions here; `currency`
 * when the plan and the group disagree on it; `failed` when the reply can't be the ledger's.
 */
export function actionContext(
  groupId: string,
  detail: PlanResourceDetail,
  group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members">,
): ActionContext | { problem: ContextProblem } {
  if (!isUuid(groupId) || typeof group?.id !== "string" || group.id.toLowerCase() !== groupId.toLowerCase() || !Array.isArray(group.members)) return { problem: "gone" };
  const plan = detail?.plan;
  if (typeof plan !== "object" || plan === null || !isUuid(plan.id)) return { problem: "failed" };
  if (plan.kind !== "pot" && plan.kind !== "bill") return { problem: "unsupported" };
  if (!minor(detail.version) || detail.version < 0 || typeof detail.currency !== "string" || typeof group.baseCurrency !== "string") return { problem: "failed" };
  const meId = detail.meId;
  if (typeof meId !== "string" || !group.members.some((m) => m.id === meId)) return { problem: "gone" };
  if (detail.currency.trim() !== group.baseCurrency.trim()) return { problem: "currency" };
  const mine = (Array.isArray(detail.activity) ? detail.activity : []).find((e) => e.action === "pledge" && e.actorId === meId && !e.reversed);
  return {
    groupId: group.id,
    planId: plan.id,
    version: detail.version,
    currency: detail.currency.trim(),
    meId,
    household: group.kind === "household",
    members: group.members.map((m) => ({ id: m.id, name: m.id === meId ? "you" : m.displayName.trim() || "Someone" })),
    plan,
    myPledgeMinor: mine && minor(mine.amountMinor) ? mine.amountMinor : null,
  };
}

/** What a plan's details offer: its money actions, why they can't be taken, or nothing for a plan that takes none. */
export type DetailActions = { ctx: ActionContext; today: string } | { notice: string } | null;

export function detailActions(groupId: string, detail: PlanResourceDetail, group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members">, today: string): DetailActions {
  const ctx = actionContext(groupId, detail, group);
  if (!("problem" in ctx)) return { ctx, today };
  return ctx.problem === "currency" ? { notice: ACTION_MESSAGES.currency } : null;
}

const who = (ctx: ActionContext, id: string | null | undefined) => (id === ctx.meId ? "You" : ctx.members.find((m) => m.id === id)?.name ?? "A former member");

/** An amount in the plan's currency; one Kitty can't show is said as its code and minor units, never guessed at. */
export function showIn(currency: string) {
  return (amount: number) => {
    try {
      return formatMoney(amount, currency);
    } catch {
      return `${amount} ${currency} minor units`;
    }
  };
}

// What's offered ---------------------------------------------------------------------------------------------------------

export type ActionKind = "contribute" | "pledge" | "spend" | "pay";
/**
 * How a bill payment is recorded: an expense for the payer alone, one split with the group (a casual group equally; a
 * household by whole shares each person is given, 1 each to start), or household money with no expense.
 */
export type PaidAs = "mine" | "split" | "household";

export const ACTION_KINDS: readonly ActionKind[] = ["contribute", "pledge", "spend", "pay"];
export const ACTION_NAMES: Record<ActionKind, string> = { contribute: "Add money", pledge: "Pledge", spend: "Spend from the pot", pay: "Record a payment" };

/** A way to pay as this group offers it: a household's split is by shares. */
export const paidAsName = (household: boolean, paidAs: PaidAs) =>
  paidAs === "mine" ? "Just me" : paidAs === "household" ? "Household money" : household ? "Split by shares" : "Split equally";

/** Room left in a pot with a goal; null for one with none. */
function roomOf(p: PlanResource): number | null {
  if (!minor(p.targetMinor) || p.targetMinor <= 0) return null;
  return Math.max(0, minor(p.remainingMinor) ? p.remainingMinor : p.targetMinor - p.usedMinor);
}

/**
 * Money the caller holds for an open pot and may spend: only a pot one holder keeps, only when that's the caller, and only
 * what the ledger says is in it (pledges never are). Null for anyone else and for a pot each person keeps their own part of.
 */
export function heldByMe(ctx: ActionContext): number | null {
  const p = ctx.plan;
  if (p.kind !== "pot" || p.closed || p.custody !== "holder" || typeof p.holderId !== "string" || p.holderId !== ctx.meId) return null;
  return minor(p.usedMinor) && p.usedMinor >= 0 ? p.usedMinor : null;
}

/** What the caller may do on this plan, by the ledger's rules: nothing on a closed plan, a paid bill or anything else. */
export function actionsFor(ctx: ActionContext): ActionKind[] {
  const p = ctx.plan;
  if (p.closed) return [];
  if (p.kind === "pot") {
    const room = roomOf(p);
    const held = heldByMe(ctx);
    return [...(room === null || room > 0 ? ["contribute" as const] : []), "pledge", ...(held !== null && held > 0 ? ["spend" as const] : [])];
  }
  if (p.kind === "bill") return p.estimated || (minor(p.remainingMinor) && p.remainingMinor > 0) ? ["pay"] : [];
  return [];
}

/** How a payment may be recorded here: household money only in a household. */
export const paidAsOptions = (ctx: Pick<ActionContext, "household">): PaidAs[] => (ctx.household ? ["mine", "split", "household"] : ["mine", "split"]);

/**
 * How a new payment starts, by the group's approved split default: split with everyone whenever someone else is in it (a
 * household by shares, previewed; a casual group equally), the payer's own when they're alone. Only where the form starts:
 * every part and who owes whom are on the review, and nothing is sent until it's confirmed.
 */
export function payDefault(ctx: ActionContext): PaidAs {
  if (ctx.plan.kind !== "bill") return "mine";
  const split = groupDefaults(ctx.household ? "household" : "casual").split;
  const fits = ctx.household ? split.method === "shares" && split.previewBeforeConfirm : split.method === "equal";
  return fits && ctx.members.some((m) => m.id !== ctx.meId) ? "split" : "mine";
}

// The form ---------------------------------------------------------------------------------------------------------------

/** The form as typed. `shares` holds a household's split by member; anyone missing has 1. */
export type ActionDraft = { kind: ActionKind; amount: string; paidAs: PaidAs; shares: Record<string, string> };

export const newDraft = (kind: ActionKind, paidAs: PaidAs = "mine"): ActionDraft => ({ kind, amount: "", paidAs, shares: {} });

export const sharesText = (draft: ActionDraft, memberId: string) => draft.shares[memberId] ?? "1";

const KINDS = new Set<unknown>(ACTION_KINDS);
const PAID_AS = new Set<unknown>(["mine", "split", "household"]);
const typed = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** A draft from the browser, as this page sends it, or null: the server takes nothing else. */
export function parseDraft(raw: unknown): ActionDraft | null {
  const d = raw as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
  if (!KINDS.has(d.kind) || !typed(d.amount, 40) || !PAID_AS.has(d.paidAs)) return null;
  const s = d.shares;
  if (typeof s !== "object" || s === null || Array.isArray(s)) return null;
  const entries = Object.entries(s);
  if (entries.length > 500 || !entries.every(([k, v]) => typed(k, 64) && typed(v, 8))) return null;
  return { kind: d.kind as ActionKind, amount: d.amount, paidAs: d.paidAs as PaidAs, shares: Object.fromEntries(entries) as Record<string, string> };
}

// Reviewing --------------------------------------------------------------------------------------------------------------

/** A request body as it's sent, less the operation ID the write adds. */
export type ActionRequest =
  | { kind: "contribute"; body: Omit<PlanContribution, "id"> }
  | { kind: "pledge"; body: Omit<PlanPledge, "id"> }
  | { kind: "spend"; body: Omit<PlanSpend, "id"> }
  | { kind: "pay"; body: Omit<PlanPayment, "id"> };

/** One person's exact part of a split payment, as the ledger will round it, and their shares in a household (null: equal). */
export type ShareLine = { id: string; name: string; weight: number | null; minor: number; amountText: string };

/** Everything the person sees and confirms before anything is sent. */
export type ActionShown = {
  kind: ActionKind;
  amountText: string;
  currency: string;
  /** "Add R 500,00 to Cape Town trip". */
  heading: string;
  /** What it does, to the plan and to who owes whom. */
  consequences: string[];
  shares: ShareLine[] | null;
  /** All of it, read out as one. */
  summary: string;
};

export type ActionField = "amount" | "shares";
export type Reviewed = { ok: true; shown: ActionShown; request: ActionRequest } | { ok: false; error: string; field: ActionField | null };

/** Each person's whole shares as typed, in member order, or null when any isn't from 1 to MAX_SHARES. */
function weightsOf(ctx: ActionContext, draft: ActionDraft): number[] | null {
  const weights = ctx.members.map((m) => {
    const text = sharesText(draft, m.id).trim();
    return /^\d{1,4}$/.test(text) ? Number(text) : 0;
  });
  return weights.some((w) => w < 1 || w > MAX_SHARES) ? null : weights;
}

/**
 * Each person's exact part, as the ledger will round it, in member order: by `weights` (a household's shares), or equally
 * when there are none. The parts always add up to the payment; anything else is never offered.
 */
function shareLines(ctx: ActionContext, amountMinor: number, weights: number[] | null): ShareLine[] | null {
  const show = showIn(ctx.currency);
  const split = previewSplit(amountMinor, "shares", ctx.members.map((m, i) => ({ memberId: m.id, value: weights?.[i] ?? 1 })));
  if (!Array.isArray(split)) return null;
  const lines = ctx.members.map((m, i) => {
    const part = split.find((s) => s.memberId === m.id)?.minor ?? -1;
    return { id: m.id, name: m.name, weight: weights?.[i] ?? null, minor: part, amountText: part < 0 ? "" : show(part) };
  });
  if (split.length !== lines.length || lines.some((l) => !minor(l.minor) || l.minor < 0) || lines.reduce((t, l) => t + l.minor, 0) !== amountMinor) return null;
  return lines;
}

function amountOf(ctx: ActionContext, text: string): number | null {
  try {
    const parsed = parseMoney(text, ctx.currency);
    return parsed !== null && minor(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A household's split by shares as it stands, while the form is filled in: null until the amount and every share are usable. */
export function sharePreview(ctx: ActionContext, draft: ActionDraft): ShareLine[] | null {
  if (!ctx.household || draft.kind !== "pay" || draft.paidAs !== "split") return null;
  const parsed = amountOf(ctx, draft.amount);
  if (parsed === null || parsed <= 0 || parsed > MAX_MINOR) return null;
  const weights = weightsOf(ctx, draft);
  return weights === null ? null : shareLines(ctx, parsed, weights);
}

/** One person's part, as shown and read out: "You: R 61,50", and in a household "You: R 61,50 · 1 share". */
export function shareLine(line: ShareLine): string {
  const part = `${line.name === "you" ? "You" : line.name}: ${line.amountText}`;
  return line.weight === null ? part : `${part} · ${line.weight === 1 ? "1 share" : `${line.weight} shares`}`;
}

/** The review the person confirms and the request it becomes, or what to fix first. `today` (YYYY-MM-DD) dates it. */
export function reviewAction(ctx: ActionContext, draft: ActionDraft, today: string): Reviewed {
  const fail = (error: string, field: ActionField | null = null): Reviewed => ({ ok: false, error, field });
  const p = ctx.plan;
  if (!actionsFor(ctx).includes(draft.kind)) return fail(p.closed ? ACTION_MESSAGES.closed : ACTION_MESSAGES.unavailable);
  if (draft.kind === "pay" && !paidAsOptions(ctx).includes(draft.paidAs)) return fail(ACTION_MESSAGES.household);
  if (!isDay(today)) return fail(ACTION_MESSAGES.invalid);
  const amountMinor = amountOf(ctx, draft.amount);
  if (amountMinor === null || amountMinor <= 0) return fail(ACTION_MESSAGES.amount, "amount");
  if (amountMinor > MAX_MINOR) return fail(ACTION_MESSAGES.big, "amount");
  const show = showIn(ctx.currency);
  const amountText = show(amountMinor);
  const title = p.title.trim() || "the plan";
  const done = (request: ActionRequest, heading: string, consequences: string[], shares: ShareLine[] | null = null): Reviewed => ({
    ok: true,
    request,
    shown: {
      kind: draft.kind, amountText, currency: ctx.currency, heading, consequences, shares,
      summary: [`Check before saving: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, ...consequences, ...(shares ?? []).map((l) => `${shareLine(l)}.`)].join(" "),
    },
  });

  switch (draft.kind) {
    case "contribute": {
      const room = roomOf(p);
      if (room !== null && amountMinor > room) return fail(`Only ${show(room)} is still to go. Add up to that.`, "amount");
      const goal = room === null ? null : potProgress(p);
      const after = p.usedMinor + amountMinor;
      const keeper = p.custody === "holder"
        ? p.holderId === ctx.meId ? "You hold this pot: this records money you've put in." : `${who(ctx, p.holderId)} holds this pot: record it once you've given them the money.`
        : "Each person keeps what they put in: this records it as yours, in the pot.";
      // Towards the goal it counts on top of what was put in, spent or not; in the pot, on top of what's held.
      const funded = goal === null ? after : goal.funded + amountMinor;
      const reach = goal === null ? `The pot will have ${show(after)}.`
        : funded >= goal.target ? `That reaches the goal of ${show(goal.target)}.`
        : funded === after ? `The pot will have ${show(after)} of ${show(goal.target)}.`
        : `That makes ${show(funded)} of ${show(goal.target)} put in, with ${show(after)} held.`;
      return done(
        { kind: "contribute", body: { version: ctx.version, amountMinor, date: today, note: null } },
        `Add ${amountText} to ${title}`,
        [keeper, reach, "No expense is recorded and nobody owes anything."],
      );
    }
    case "pledge": {
      const cap = roomOf(p) === null ? null : p.targetMinor!;
      if (cap !== null && amountMinor > cap) return fail(`Pledge up to the goal of ${show(cap)}.`, "amount");
      return done(
        { kind: "pledge", body: { version: ctx.version, amountMinor, note: null } },
        `Pledge ${amountText} to ${title}`,
        [
          "A promise, not money: nothing is paid and nobody owes anything.",
          ...(ctx.myPledgeMinor !== null ? [`It replaces your pledge of ${show(ctx.myPledgeMinor)}.`] : []),
        ],
      );
    }
    case "spend": {
      // Offered only to the pot's holder with money in it, so this is the ledger's held figure.
      const held = heldByMe(ctx)!;
      if (amountMinor > held) return fail(`You hold ${show(held)}. Spend up to that.`, "amount");
      const left = held - amountMinor;
      const target = roomOf(p) === null ? null : p.targetMinor!;
      return done(
        // A new purchase from the money held: never linked to an expense, so nobody is put in debt.
        { kind: "spend", body: { version: ctx.version, amountMinor, date: today, note: null, expenseId: null, pooled: true } },
        `Spend ${amountText} from ${title}`,
        [
          left === 0 ? `You hold ${show(held)}: this spends all of it, and nothing will be left in the pot.` : `You hold ${show(held)}: ${show(left)} will be left in the pot.`,
          "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
          ...(minor(p.pledgedMinor) && p.pledgedMinor > 0 ? [`Pledges (${show(p.pledgedMinor)}) aren't money in the pot, so they can't be spent.`] : []),
          ...(target === null ? [] : [`The goal stays ${show(target)}.`]),
        ],
      );
    }
    case "pay": {
      const left = minor(p.remainingMinor) ? p.remainingMinor : 0;
      if (!p.estimated && amountMinor > left) return fail(`Only ${show(left)} is left to pay.`, "amount");
      const after = p.estimated
        ? `Paid so far will be ${show(p.usedMinor + amountMinor)}${minor(p.targetMinor) ? ` of an estimated ${show(p.targetMinor)}` : ""}.`
        : amountMinor === left ? "That pays the bill in full." : `${show(left - amountMinor)} will be left to pay.`;
      const base = { version: ctx.version, amountMinor, date: today, note: null, expenseId: null };
      const heading = `Pay ${amountText} towards ${title}`;
      switch (draft.paidAs) {
        case "mine":
          return done({ kind: "pay", body: { ...base, pooled: false, weights: null } }, heading, [after, "Recorded as an expense you paid, for you alone. Nobody owes anything."]);
        case "household":
          return done({ kind: "pay", body: { ...base, pooled: true, weights: null } }, heading, [after, "Paid from household money: no expense is recorded and nobody owes anything."]);
        case "split": {
          // A household splits by the shares each person was given, never by anything inferred; a casual group equally.
          const weights = ctx.household ? weightsOf(ctx, draft) : null;
          if (ctx.household && weights === null) return fail(ACTION_MESSAGES.shares, "shares");
          const shares = shareLines(ctx, amountMinor, weights);
          if (shares === null) return fail(ACTION_MESSAGES.amount, "amount");
          const others = ctx.members.filter((m) => m.id !== ctx.meId).map((m) => m.name);
          const owing = others.length === 0 ? "Nobody else is in the group, so nobody owes anything."
            : others.length === 1 ? `${others[0]} will owe you their part.` : `${names(others)} will each owe you their part.`;
          return done(
            // Exactly the weights the shown parts came from.
            { kind: "pay", body: { ...base, pooled: false, weights: Object.fromEntries(shares.map((l) => [l.id, l.weight ?? 1])) } },
            heading,
            [after, `Recorded as an expense you paid, split ${ctx.household ? "by shares" : "equally"} between ${names(ctx.members.map((m) => m.name))}.`, owing],
            shares,
          );
        }
      }
    }
  }
}

// The ticket -------------------------------------------------------------------------------------------------------------

/**
 * What a confirm sends back with the draft: the operation ID made when it was reviewed, the version and day it was reviewed
 * at, and the very request reviewed. The same ticket is sent again to retry, so the ledger applies it at most once; a new
 * review makes a new ticket.
 */
export type ActionTicket = { operationId: string; groupId: string; planId: string; version: number; today: string; request: ActionRequest };

export type ActionReview = ActionShown & { ticket: ActionTicket };

/** A server review: the summary to confirm, or what to fix, or that the plan isn't the caller's to change any more. */
export type ActionCheck = { ok: true; review: ActionReview } | { ok: false; message: string; field?: ActionField | null; gone?: boolean };

export type ActionOutcome =
  /** Saved, and the pages that show it are being read again. */
  | { kind: "done"; message: string }
  /** No definite answer: it may have landed. Only ever sent again as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the plan or its people changed first. Reviewed again, to confirm again. */
  | { kind: "stale"; message: string }
  /** Not saved: the plan or the caller's place in its group is gone. */
  | { kind: "gone"; message: string }
  /** Not saved: the ledger refused it, or it wasn't what this page sends. */
  | { kind: "refused"; message: string }
  /** Not sent: nothing changed, and the same confirm can be pressed again. */
  | { kind: "unsent"; message: string };

const amount = (v: unknown): v is number => minor(v) && v > 0 && v <= MAX_MINOR;

/** Weights as a request takes them: member UUIDs to whole shares, or null. */
function weightsFrom(v: unknown): Record<string, number> | null | undefined {
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return undefined;
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 500 || !entries.every(([k, w]) => isUuid(k) && minor(w) && w >= 1 && w <= MAX_SHARES)) return undefined;
  return Object.fromEntries(entries) as Record<string, number>;
}

/**
 * A reviewed request from the browser, rebuilt field by field in the order it was made, or null. Only what this page makes:
 * a new contribution, pledge, holder's spend or payment, never linked to an expense and never with a note.
 */
export function parseRequest(raw: unknown, version: number): ActionRequest | null {
  const r = raw as { kind?: unknown; body?: Record<string, unknown> } | null;
  if (typeof r !== "object" || r === null || typeof r.body !== "object" || r.body === null || Array.isArray(r.body)) return null;
  const b = r.body;
  const keys = Object.keys(b).sort().join(",");
  if (b.version !== version || !amount(b.amountMinor) || b.note !== null) return null;
  switch (r.kind) {
    case "contribute":
      if (keys !== "amountMinor,date,note,version" || !isDay(b.date)) return null;
      return { kind: "contribute", body: { version, amountMinor: b.amountMinor, date: b.date, note: null } };
    case "pledge":
      if (keys !== "amountMinor,note,version") return null;
      return { kind: "pledge", body: { version, amountMinor: b.amountMinor, note: null } };
    case "spend":
      if (keys !== "amountMinor,date,expenseId,note,pooled,version" || !isDay(b.date) || b.expenseId !== null || b.pooled !== true) return null;
      return { kind: "spend", body: { version, amountMinor: b.amountMinor, date: b.date, note: null, expenseId: null, pooled: true } };
    case "pay": {
      const weights = weightsFrom(b.weights);
      if (keys !== "amountMinor,date,expenseId,note,pooled,version,weights" || !isDay(b.date) || b.expenseId !== null || typeof b.pooled !== "boolean") return null;
      if (weights === undefined || (b.pooled && weights !== null)) return null;
      return { kind: "pay", body: { version, amountMinor: b.amountMinor, date: b.date, note: null, expenseId: null, pooled: b.pooled, weights } };
    }
    default:
      return null;
  }
}

/** A ticket from the browser, or null. */
export function parseActionTicket(raw: unknown): ActionTicket | null {
  const t = raw as Record<string, unknown> | null;
  if (typeof t !== "object" || t === null) return null;
  if (!isUuid(t.operationId) || !isUuid(t.groupId) || !isUuid(t.planId) || !isDay(t.today) || !minor(t.version) || t.version < 0) return null;
  const request = parseRequest(t.request, t.version);
  if (request === null) return null;
  return { operationId: t.operationId.toLowerCase(), groupId: t.groupId.toLowerCase(), planId: t.planId.toLowerCase(), version: t.version, today: t.today, request };
}

/** Whether two requests are the same, whatever order a split's people were listed in. */
export function sameRequest(a: ActionRequest, b: ActionRequest): boolean {
  const canonical = (r: ActionRequest) => {
    const body = { ...r.body } as Record<string, unknown>;
    if (body.weights && typeof body.weights === "object") body.weights = Object.fromEntries(Object.entries(body.weights).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
    return JSON.stringify([r.kind, Object.keys(body).sort().map((k) => [k, body[k]])]);
  };
  return canonical(a) === canonical(b);
}

/** Whether a draft is the one a request was made from: its kind and amount, at least. */
export function draftMatches(ctx: Pick<ActionContext, "currency">, draft: ActionDraft, request: ActionRequest): boolean {
  if (draft.kind !== request.kind) return false;
  try {
    return parseMoney(draft.amount, ctx.currency) === request.body.amountMinor;
  } catch {
    return false;
  }
}

// The form's state -------------------------------------------------------------------------------------------------------

/**
 * Everything the actions show, as one value: the form being filled in and what's wrong with it, the review being
 * confirmed, whether it went without an answer (`pending`: then it's only ever sent again as it was), what's on its way,
 * what was just saved, and whether the plan is still the caller's to change.
 */
export type ActionState = {
  draft: ActionDraft | null;
  errors: Partial<Record<ActionField, string>>;
  message: string | null;
  /** The review on show, and the very draft it was made from. */
  review: { view: ActionReview; draft: ActionDraft } | null;
  pending: boolean;
  busy: "checking" | "sending" | null;
  saved: string | null;
  gone: string | null;
};

export type ActionEvent =
  | { type: "open"; draft: ActionDraft }
  | { type: "close" }
  | { type: "change"; patch: Partial<Pick<ActionDraft, "amount" | "paidAs">> }
  | { type: "share"; memberId: string; text: string }
  | { type: "check" }
  | { type: "checked"; draft: ActionDraft; result: ActionCheck | Extract<Reviewed, { ok: false }>; note?: string | null }
  | { type: "edit" }
  | { type: "send" }
  | { type: "sent"; result: ActionOutcome }
  | { type: "leave" };

export const idleActions = (): ActionState => ({ draft: null, errors: {}, message: null, review: null, pending: false, busy: null, saved: null, gone: null });

/** The next state. Nothing changes under something on its way, and an action that went unanswered can't be edited away. */
export function actionReducer(state: ActionState, event: ActionEvent): ActionState {
  const locked = state.busy !== null || state.gone !== null;
  switch (event.type) {
    case "open":
      if (locked) return state;
      if (state.pending) return { ...state, message: ACTION_MESSAGES.uncertain };
      return { ...idleActions(), draft: event.draft };
    case "close":
      if (locked || state.pending) return state;
      return idleActions();
    case "change":
      if (locked || state.review || !state.draft) return state;
      return { ...state, draft: { ...state.draft, ...event.patch }, errors: {}, message: null };
    case "share":
      if (locked || state.review || !state.draft) return state;
      return { ...state, draft: { ...state.draft, shares: { ...state.draft.shares, [event.memberId]: event.text } }, errors: {}, message: null };
    case "check":
      if (locked || state.pending || !state.draft) return state;
      return { ...state, busy: "checking", errors: {}, message: null, saved: null };
    case "checked": {
      if (state.busy === "sending" || state.pending || state.gone !== null) return state;
      const base = { ...state, busy: null, draft: event.draft };
      const r = event.result;
      if (r.ok) return { ...base, errors: {}, message: event.note ?? null, review: { view: r.review, draft: event.draft } };
      if ("gone" in r && r.gone) return { ...idleActions(), gone: r.message };
      const field = "field" in r ? r.field : null;
      const text = "error" in r ? r.error : r.message;
      return { ...base, review: null, errors: field ? { [field]: text } : {}, message: field ? null : text };
    }
    case "edit":
      if (locked || state.pending) return state;
      return { ...state, review: null, message: null };
    case "send":
      if (locked || !state.review) return state;
      return { ...state, busy: "sending", message: null };
    case "leave":
      // Left unanswered once they've checked Latest: like leaving the page, nothing more is sent.
      if (state.busy !== null || !state.pending) return state;
      return idleActions();
    case "sent": {
      const base = { ...state, busy: null };
      const r = event.result;
      switch (r.kind) {
        case "done": return { ...idleActions(), saved: r.message };
        case "uncertain": return { ...base, pending: true, message: r.message };
        case "unsent": return { ...base, message: r.message };
        case "stale": return { ...base, review: null, pending: false, message: r.message };
        case "gone": return { ...idleActions(), gone: r.message };
        case "refused": return { ...base, review: null, pending: false, message: r.message };
      }
    }
  }
}
