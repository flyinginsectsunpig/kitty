import type { GroupDto, Schemas } from "@kitty/api-client";
import { isUuid, type PlanResourceDetail } from "@kitty/core";
import { parseMoney } from "@kitty/money";
import { ACTION_MESSAGES, MAX_MINOR, actionContext, showIn, type ActionContext, type ContextProblem } from "./plan-actions";

/**
 * A household's monthly bill on the web, past paying it: saying you'll handle it, letting go of that claim, and confirming
 * an estimated bill's total, as the app takes them (apps/mobile/src/plans/billClaims.ts and billFinalise.ts). The typed plan
 * routes take none of these, so each goes as the ledger's own PlanCommand to POST /groups/{groupId}/planning, against the
 * version and month the plan was read at. None moves money: nothing is paid or recorded, and nobody owes anything.
 *
 * Each is offered only where the ledger would take it, from what's proven: a claim on an open bill nobody has claimed that's
 * still unpaid or an estimate; a release or a confirmed total only for whoever holds the claim, or the household's
 * coordinator as the group read names them. (The ledger also lets a bill's creator do both; that's never guessed at here.)
 * A total is never less than what's paid already. On a bill that repeats monthly it confirms that one month's bill alone,
 * the one its own due date names: one whose details don't say that clearly isn't offered, and says why.
 *
 * The browser checks it to say what's wrong at once; the server reads the bill and its group again and checks it again
 * before anything is shown to confirm or sent. Each is sent once, only when confirmed, with an operation ID made at review
 * as its Idempotency-Key; one that went without an answer is only ever sent again as it was. Pure, so both can load it.
 */

export type BillKind = "claim" | "release" | "finalise";

export const BILL_KINDS: readonly BillKind[] = ["claim", "release", "finalise"];
export const BILL_NAMES: Record<BillKind, string> = { claim: "I'll handle it", release: "Release the claim", finalise: "Confirm the total" };

export const BILL_MESSAGES = {
  offline: ACTION_MESSAGES.offline,
  failed: "Couldn't check the bill just now. Try again in a moment.",
  gone: ACTION_MESSAGES.gone,
  currency: ACTION_MESSAGES.currency,
  closed: "This bill is closed: it can't be claimed, released or have its total confirmed.",
  unavailable: "That can't be done on this bill now.",
  amount: "Enter the bill's total, more than zero.",
  big: ACTION_MESSAGES.big,
  monthly: "This bill repeats every month, but its details don't say clearly which month's bill it is, so its total can't be confirmed here. Refresh to check.",
  stale: "The bill changed. Check it and confirm again.",
  uncertain: ACTION_MESSAGES.uncertain,
  busy: ACTION_MESSAGES.busy,
  refused: "Kitty couldn't save that. Check the bill, then try again.",
  unconfirmed: "Kitty answered, but the bill doesn't show that change. Check its figures above.",
  invalid: ACTION_MESSAGES.invalid,
} as const;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The years the ledger takes a date or month in. */
const year = (y: number) => y >= 1900 && y <= 9998;

/** "15 Jan 2028" for a real calendar date YYYY-MM-DD the ledger could hold, or null: never a guess at one that isn't. */
export function dueDay(date: unknown): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!year(y) || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return `${d} ${MONTHS[mo - 1]} ${y}`;
}

/** A YYYY-MM month the ledger takes. */
export function isMonth(month: unknown): month is string {
  const m = typeof month === "string" ? /^(\d{4})-(\d{2})$/.exec(month) : null;
  return m !== null && year(Number(m[1])) && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

// The bill and its people -------------------------------------------------------------------------------------------------

/** A bill's context for its money actions, with the month it was read for and the household's coordinator as the group names them. */
export type BillContext = ActionContext & { month: string; coordinatorId: string | null };

/**
 * The bill's context from fresh reads of it and of its group, or why there is none: as actionContext says, `unsupported` for
 * anything but a bill, and `failed` when the month it was read for isn't one the ledger takes.
 */
export function billContext(
  groupId: string,
  detail: PlanResourceDetail,
  group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members" | "coordinatorMemberId">,
): BillContext | { problem: ContextProblem } {
  const ctx = actionContext(groupId, detail, group);
  if ("problem" in ctx) return ctx;
  if (ctx.plan.kind !== "bill") return { problem: "unsupported" };
  if (!isMonth(detail.month)) return { problem: "failed" };
  return { ...ctx, month: detail.month, coordinatorId: typeof group.coordinatorMemberId === "string" ? group.coordinatorMemberId : null };
}

/** What a bill's details offer past paying it, or nothing for any other plan or one that can't be acted on. */
export type DetailBill = { ctx: BillContext } | null;

export function detailBill(groupId: string, detail: PlanResourceDetail, group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members" | "coordinatorMemberId">): DetailBill {
  const ctx = billContext(groupId, detail, group);
  return "problem" in ctx ? null : { ctx };
}

/** Whoever a member ID is, as a sentence has them mid-way: their name, or a former member. */
const nameOf = (ctx: BillContext, memberId: string | null) => ctx.members.find((m) => m.id === memberId)?.name ?? "a former member";

/** Whether the caller is the household's coordinator, by the group as just read: never assumed. */
function coordinates(ctx: BillContext): boolean {
  return ctx.household && typeof ctx.coordinatorId === "string" && ctx.coordinatorId === ctx.meId;
}

/** The ledger's own, as far as it's proven: the bill's claimant, or the coordinator. */
function entitled(ctx: BillContext): boolean {
  return (typeof ctx.plan.claimedBy === "string" && ctx.plan.claimedBy === ctx.meId) || coordinates(ctx);
}

/** Whether it's clear which bill this is: a one-off is itself; one that repeats is the month's bill its own real due date names. */
function identified(ctx: BillContext): boolean {
  const p = ctx.plan;
  if (p.monthly === false) return true;
  return p.monthly === true && dueDay(p.dueOn) !== null;
}

/** The claim change the caller may make on this bill, by the ledger's rules: none on anything but an open bill. */
export function claimFor(ctx: BillContext): "claim" | "release" | null {
  const p = ctx.plan;
  if (p.kind !== "bill" || p.closed) return null;
  if (p.claimedBy == null) return p.estimated || (minor(p.remainingMinor) && p.remainingMinor > 0) ? "claim" : null;
  return p.claimedBy === ctx.meId || coordinates(ctx) ? "release" : null;
}

/** Whether the caller may confirm this bill's total: an open estimate, clearly itself, with whole figures, for its claimant or the coordinator. */
export function finaliseFor(ctx: BillContext): boolean {
  const p = ctx.plan;
  return p.kind === "bill" && !p.closed && p.estimated === true && identified(ctx) && minor(p.targetMinor) && p.targetMinor > 0 &&
    minor(p.usedMinor) && p.usedMinor >= 0 && entitled(ctx);
}

/** A repeating estimate the caller would otherwise be offered, but whose month isn't clear: said why not, rather than left out unexplained. */
export function finaliseWithheld(ctx: BillContext): boolean {
  const p = ctx.plan;
  return p.kind === "bill" && !p.closed && p.estimated === true && !identified(ctx) && entitled(ctx);
}

/** Everything the caller may do on this bill past paying it, in order. */
export function billOffers(ctx: BillContext): BillKind[] {
  const claim = claimFor(ctx);
  return [...(claim ? [claim] : []), ...(finaliseFor(ctx) ? ["finalise" as const] : [])];
}

/** On the total's form: the estimate and what's paid, and for a monthly bill which month's bill it is and that the others stay. */
export function finaliseWords(ctx: BillContext): string[] {
  if (!finaliseFor(ctx)) return [];
  const show = showIn(ctx.currency);
  const p = ctx.plan;
  return [
    `Estimated at ${show(p.targetMinor!)}, with ${show(p.usedMinor)} paid so far: the total can't be less than that.`,
    ...(p.monthly ? [`This is the bill due ${dueDay(p.dueOn)}. Only its total is confirmed: the other months stay as they are.`] : []),
  ];
}

// The form ---------------------------------------------------------------------------------------------------------------

/** What's asked for: a claim or release as it stands, or a total as typed. */
export type BillDraft = { kind: BillKind; total: string };

export const newBillDraft = (kind: BillKind): BillDraft => ({ kind, total: "" });

const KINDS = new Set<unknown>(BILL_KINDS);

/** A draft from the browser, as this page sends it, or null: the server takes nothing else. */
export function parseBillDraft(raw: unknown): BillDraft | null {
  const d = raw as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
  if (!KINDS.has(d.kind) || typeof d.total !== "string" || d.total.length > 40) return null;
  if (d.kind !== "finalise" && d.total !== "") return null;
  return { kind: d.kind as BillKind, total: d.total };
}

// Reviewing --------------------------------------------------------------------------------------------------------------

/**
 * What's sent, less the operation ID: the action, the bill's version and month as read, the total (0 for a claim or a
 * release), and whose claim a release lets go of, which is checked and never sent.
 */
export type BillRequest = { action: BillKind; version: number; month: string; amountMinor: number; claimant: string | null };

/** Everything the person sees and confirms before anything is sent. */
export type BillShown = {
  kind: BillKind;
  currency: string;
  /** "You'll handle Electricity", "Electricity's total is R 1 312,40". */
  heading: string;
  /** A total's figures, as shown: a monthly bill's due date, then estimate, total, paid and left. None for a claim. */
  figures: { label: string; value: string }[];
  consequences: string[];
  /** All of it, read out as one. */
  summary: string;
};

export type BillReviewed = { ok: true; shown: BillShown; request: BillRequest } | { ok: false; error: string; field: "total" | null };

function totalOf(ctx: BillContext, text: string): number | null {
  try {
    const parsed = parseMoney(text, ctx.currency);
    return parsed !== null && minor(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The review the person confirms and the request it becomes, or what to fix first. */
export function reviewBill(ctx: BillContext, draft: BillDraft): BillReviewed {
  const fail = (error: string, field: "total" | null = null): BillReviewed => ({ ok: false, error, field });
  const p = ctx.plan;
  const title = p.title.trim() || "this bill";
  const nothing = "Nothing is paid or recorded, and nobody owes anything.";
  const done = (request: Omit<BillRequest, "version" | "month">, heading: string, consequences: string[], figures: BillShown["figures"] = []): BillReviewed => ({
    ok: true,
    request: { action: request.action, version: ctx.version, month: ctx.month, amountMinor: request.amountMinor, claimant: request.claimant },
    shown: {
      kind: draft.kind, currency: ctx.currency, heading, figures, consequences,
      summary: [`Check before saving: ${heading}.`, ...figures.map((f) => `${f.label}: ${f.value}.`), ...consequences].join(" "),
    },
  });

  if (draft.kind !== "finalise") {
    if (claimFor(ctx) !== draft.kind) return fail(p.closed ? BILL_MESSAGES.closed : BILL_MESSAGES.unavailable);
    if (draft.kind === "claim") {
      return done({ action: "claim", amountMinor: 0, claimant: null }, `You'll handle ${title}`, [
        "Everyone in the group will see you're handling it.",
        `Claiming doesn't pay it. ${nothing}`,
        "Record a payment once it's paid.",
      ]);
    }
    const claimant = p.claimedBy!;
    if (claimant === ctx.meId) {
      return done({ action: "release", amountMinor: 0, claimant }, `Release your claim on ${title}`, [
        "Nobody will be shown as handling it until someone claims it.",
        `${nothing} Payments already recorded stay.`,
      ]);
    }
    const name = nameOf(ctx, claimant);
    return done({ action: "release", amountMinor: 0, claimant }, `Release ${name}'s claim on ${title}`, [
      `As the household's coordinator, you're letting go of ${name}'s claim: nobody will be shown as handling it until someone claims it.`,
      `${nothing} Payments already recorded stay.`,
    ]);
  }

  if (!finaliseFor(ctx)) return fail(p.closed ? BILL_MESSAGES.closed : finaliseWithheld(ctx) ? BILL_MESSAGES.monthly : BILL_MESSAGES.unavailable);
  const total = totalOf(ctx, draft.total);
  if (total === null || total <= 0) return fail(BILL_MESSAGES.amount, "total");
  if (total > MAX_MINOR) return fail(BILL_MESSAGES.big, "total");
  const show = showIn(ctx.currency);
  const paid = p.usedMinor;
  if (total < paid) return fail(`${show(paid)} is paid already. Confirm a total of at least that.`, "total");
  const left = total - paid;
  const totalText = show(total);
  const due = p.monthly ? dueDay(p.dueOn) : null;
  return done(
    { action: "finalise", amountMinor: total, claimant: null },
    due === null ? `${title}'s total is ${totalText}` : `The total of ${title} due ${due} is ${totalText}`,
    [
      left === 0 ? "That's all paid already, so the bill is marked paid." : `${show(left)} will be left to pay.`,
      ...(due === null ? [] : [
        `Only the bill due ${due} changes: the other months of ${title} keep their own figures.`,
        "Later months stay as they are, estimates included: this total isn't carried into them.",
      ]),
      "It stops being an estimate: payments can't go past the total after this.",
      `${nothing} Payments already recorded stay.`,
    ],
    [
      ...(due === null ? [] : [{ label: "Due", value: due }]),
      { label: "Estimated", value: show(p.targetMinor!) },
      { label: "Final total", value: totalText },
      { label: "Paid so far", value: show(paid) },
      { label: "Left to pay", value: show(left) },
    ],
  );
}

/** What was saved, in a sentence, by the bill as just read. */
export function billSavedWords(ctx: BillContext, request: BillRequest): string {
  const title = ctx.plan.title.trim() || "the bill";
  switch (request.action) {
    case "claim": return `Saved: you're handling ${title}.`;
    case "release": return request.claimant === ctx.meId ? `Saved: you've let go of ${title}.` : `Saved: you released ${nameOf(ctx, request.claimant)}'s claim on ${title}.`;
    case "finalise": return `Saved: ${title}'s total is ${showIn(ctx.currency)(request.amountMinor)}.`;
  }
}

// The ticket -------------------------------------------------------------------------------------------------------------

/**
 * What a confirm sends back with the draft: the operation ID made when it was reviewed, and the very request reviewed, its
 * version and month included. The same ticket is sent again to retry, so the ledger applies it at most once.
 */
export type BillTicket = { operationId: string; groupId: string; planId: string; request: BillRequest };

export type BillReview = BillShown & { ticket: BillTicket };

/** A server review: the summary to confirm, or what to fix, or that the bill isn't the caller's to change any more. */
export type BillCheck = { ok: true; review: BillReview } | { ok: false; message: string; field?: "total" | null; gone?: boolean };

export type BillOutcome =
  /** Saved, and the pages that show it are being read again. */
  | { kind: "done"; message: string }
  /** The ledger answered, but its plan doesn't show the change: nothing is called saved, and the pages are read again. */
  | { kind: "unconfirmed"; message: string }
  /** No definite answer: it may have landed. Only ever sent again as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the bill, the group's coordinator or the caller's place changed first. Reviewed again, to confirm again. */
  | { kind: "stale"; message: string }
  /** Not saved: the bill or the caller's place in its group is gone. */
  | { kind: "gone"; message: string }
  /** Not saved: the ledger refused it, or it wasn't what this page sends. */
  | { kind: "refused"; message: string }
  /** Not sent: nothing changed, and the same confirm can be pressed again. */
  | { kind: "unsent"; message: string };

/** A request from the browser, rebuilt field by field, or null: only what this page makes. */
export function parseBillRequest(raw: unknown): BillRequest | null {
  const r = raw as Record<string, unknown> | null;
  if (typeof r !== "object" || r === null || Array.isArray(r)) return null;
  if (Object.keys(r).sort().join(",") !== "action,amountMinor,claimant,month,version") return null;
  if (!KINDS.has(r.action) || !minor(r.version) || r.version < 0 || !isMonth(r.month) || !minor(r.amountMinor)) return null;
  const action = r.action as BillKind;
  if (action === "finalise" ? r.amountMinor <= 0 || r.amountMinor > MAX_MINOR : r.amountMinor !== 0) return null;
  if (action === "release" ? !isUuid(r.claimant) : r.claimant !== null) return null;
  return { action, version: r.version, month: r.month, amountMinor: r.amountMinor, claimant: action === "release" ? (r.claimant as string).toLowerCase() : null };
}

/** A ticket from the browser, or null. */
export function parseBillTicket(raw: unknown): BillTicket | null {
  const t = raw as Record<string, unknown> | null;
  if (typeof t !== "object" || t === null || Array.isArray(t)) return null;
  if (!isUuid(t.operationId) || !isUuid(t.groupId) || !isUuid(t.planId)) return null;
  const request = parseBillRequest(t.request);
  if (request === null) return null;
  return { operationId: t.operationId.toLowerCase(), groupId: t.groupId.toLowerCase(), planId: t.planId.toLowerCase(), request };
}

/** Whether two requests are the same: the action, version, month, total and claimant. */
export function sameBillRequest(a: BillRequest, b: BillRequest): boolean {
  const ids = (v: string | null) => v?.toLowerCase() ?? null;
  return a.action === b.action && a.version === b.version && a.month === b.month && a.amountMinor === b.amountMinor && ids(a.claimant) === ids(b.claimant);
}

/** Whether a draft is the one a request was made from: its kind, and a total's exact amount. */
export function billDraftMatches(currency: string, draft: BillDraft, request: BillRequest): boolean {
  if (draft.kind !== request.action) return false;
  if (draft.kind !== "finalise") return true;
  try {
    return parseMoney(draft.total, currency) === request.amountMinor;
  } catch {
    return false;
  }
}

/**
 * The PlanCommand as it's sent: this bill's claim, release or total, against the version and month confirmed, and nothing
 * else. Monthly, estimated and pooled are the command's defaults, which none of these reads.
 */
export function billCommand(ticket: BillTicket): Schemas["PlanCommand"] {
  const r = ticket.request;
  return { id: ticket.operationId, version: r.version, month: r.month, action: r.action, itemId: ticket.planId, amountMinor: r.amountMinor, monthly: false, estimated: false, pooled: false };
}

/**
 * Whether the ledger's own plan after the write shows it: for the month sent, at a newer version, this bill claimed by the
 * caller, by nobody, or no longer an estimate at exactly the total confirmed.
 */
export function billSaved(data: unknown, ticket: BillTicket, meId: string): boolean {
  const plan = data as Partial<Schemas["PlanDto"]> | null;
  if (typeof plan !== "object" || plan === null || !Array.isArray(plan.items)) return false;
  if (!minor(plan.version) || plan.version <= ticket.request.version || plan.month !== ticket.request.month) return false;
  const bill = plan.items.find((i) => typeof i?.id === "string" && i.id.toLowerCase() === ticket.planId);
  if (bill === undefined || bill.kind !== "bill") return false;
  switch (ticket.request.action) {
    case "claim": return bill.claimedBy === meId;
    case "release": return bill.claimedBy == null;
    case "finalise": return bill.estimated === false && bill.amountMinor === ticket.request.amountMinor;
  }
}

// The section's state ----------------------------------------------------------------------------------------------------

/**
 * Everything the bill's section shows, as one value: the one in hand (`open`) and the total as typed, what's wrong with it,
 * the review being confirmed, whether it went without an answer (`pending`: then it's only ever sent again as it was), what's
 * on its way, what was just saved, and whether the bill is still the caller's to change.
 */
export type BillState = {
  open: BillKind | null;
  total: string;
  error: string | null;
  message: string | null;
  /** The review on show, and the very draft it was made from. */
  review: { view: BillReview; draft: BillDraft } | null;
  pending: boolean;
  busy: "checking" | "sending" | null;
  saved: string | null;
  gone: string | null;
};

export type BillEvent =
  | { type: "open"; kind: BillKind }
  | { type: "close" }
  | { type: "total"; text: string }
  | { type: "check" }
  | { type: "checked"; draft: BillDraft; result: BillCheck | Extract<BillReviewed, { ok: false }>; note?: string | null }
  | { type: "edit" }
  | { type: "send" }
  | { type: "sent"; result: BillOutcome }
  | { type: "leave" };

export const idleBill = (): BillState => ({ open: null, total: "", error: null, message: null, review: null, pending: false, busy: null, saved: null, gone: null });

/** The next state. Nothing changes under something on its way, and one that went unanswered can't be edited away. */
export function billReducer(state: BillState, event: BillEvent): BillState {
  const locked = state.busy !== null || state.gone !== null;
  switch (event.type) {
    case "open":
      if (locked) return state;
      if (state.pending) return { ...state, message: BILL_MESSAGES.uncertain };
      return { ...idleBill(), open: event.kind };
    case "close":
      if (locked || state.pending) return state;
      return idleBill();
    case "total":
      if (locked || state.review || state.open !== "finalise") return state;
      return { ...state, total: event.text, error: null, message: null };
    case "check":
      if (locked || state.pending || state.open === null) return state;
      return { ...state, busy: "checking", error: null, message: null, saved: null };
    case "checked": {
      if (state.busy === "sending" || state.pending || state.gone !== null) return state;
      const r = event.result;
      const base = { ...state, busy: null, open: event.draft.kind, total: event.draft.total };
      if (r.ok) return { ...base, error: null, message: event.note ?? null, review: { view: r.review, draft: event.draft } };
      if ("gone" in r && r.gone) return { ...idleBill(), gone: r.message };
      const text = "error" in r ? r.error : r.message;
      // A claim or a release has no form to fix: what's wrong is said where its button is.
      if (event.draft.kind !== "finalise") return { ...idleBill(), message: text };
      return { ...base, review: null, error: r.field === "total" ? text : null, message: r.field === "total" ? null : text };
    }
    case "edit":
      if (locked || state.pending) return state;
      return state.open === "finalise" ? { ...state, review: null, message: null } : idleBill();
    case "send":
      if (locked || !state.review) return state;
      return { ...state, busy: "sending", message: null };
    case "leave":
      // Left unanswered once they've checked: like leaving the page, nothing more is sent.
      if (state.busy !== null || !state.pending) return state;
      return idleBill();
    case "sent": {
      const base = { ...state, busy: null };
      const r = event.result;
      switch (r.kind) {
        case "done": return { ...idleBill(), saved: r.message };
        case "unconfirmed": return { ...idleBill(), message: r.message };
        case "uncertain": return { ...base, pending: true, message: r.message };
        case "unsent": return { ...base, message: r.message };
        case "stale":
        case "refused": return { ...base, review: null, pending: false, message: r.message };
        case "gone": return { ...idleBill(), gone: r.message };
      }
    }
  }
}
