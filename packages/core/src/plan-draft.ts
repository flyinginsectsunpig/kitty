import type { GroupDto, LedgerClient, Schemas } from "@kitty/api-client";
import { exponent, MAX_TOTAL_MINOR } from "@kitty/money";
import { isUuid } from "./ids";
import { draftMoney, type PlainDraft } from "./plain-entry";
import { planHints } from "./plan-form";
import { planResources, type PlanResourceDetail, type PlanResourceList, type PlanWrite } from "./plan-resources";

/**
 * A planning card from the ai service (/parse, /resolve, or an assistant's /d/{id} link), checked and confirmed in either
 * app. Nothing is written until the person reviews it against the group as it is now and taps Confirm: one request, with
 * one operation ID as its ID and Idempotency-Key, at the board version the review read.
 */

/** The card's `plan`, as services/ai/README.md describes it. Money is integer minor units of `currency`. */
export type PlanCard =
  | { kind: "bill"; action: "create"; planId: null; title: string; currency: string; amountMinor: number; dueOn: string | null; custody: null; item: null }
  | { kind: "pot"; action: "contribute"; planId: string; title: string; currency: string; amountMinor: number; dueOn: null; custody: "members" | "holder"; item: null }
  | { kind: "list"; action: "add_item"; planId: string; title: string; currency: null; amountMinor: null; dueOn: null; custody: null; item: { text: string; quantity: number | null } };

export const PLAN_TITLE_MAX = 120;
export const PLAN_ITEM_MAX = 120;
export const PLAN_QUANTITY_MAX = 9999;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function isoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function money(currency: unknown, amountMinor: unknown): boolean {
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return false;
  try {
    exponent(currency);
  } catch {
    return false; // a currency Kitty doesn't keep
  }
  return typeof amountMinor === "number" && Number.isSafeInteger(amountMinor) && amountMinor > 0 && amountMinor <= MAX_TOTAL_MINOR;
}

/** The card's `plan`, or null for anything else: an unknown shape, a wrong pairing, a bad ID, amount, date or text. */
export function parsePlanCard(raw: unknown): PlanCard | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (!text(p.title, PLAN_TITLE_MAX)) return null;
  const title = p.title;
  if (p.kind === "bill" && p.action === "create") {
    if (p.planId !== null || p.custody !== null || p.item !== null || !money(p.currency, p.amountMinor)) return null;
    if (p.dueOn !== null && !isoDate(p.dueOn)) return null;
    return { kind: "bill", action: "create", planId: null, title, currency: p.currency as string, amountMinor: p.amountMinor as number, dueOn: p.dueOn, custody: null, item: null };
  }
  if (p.kind === "pot" && p.action === "contribute") {
    if (!isUuid(p.planId) || p.dueOn !== null || p.item !== null || !money(p.currency, p.amountMinor)) return null;
    if (p.custody !== "members" && p.custody !== "holder") return null;
    return {
      kind: "pot", action: "contribute", planId: p.planId.toLowerCase(), title, currency: p.currency as string, amountMinor: p.amountMinor as number, dueOn: null,
      custody: p.custody, item: null,
    };
  }
  if (p.kind === "list" && p.action === "add_item") {
    if (!isUuid(p.planId) || p.currency !== null || p.amountMinor !== null || p.dueOn !== null || p.custody !== null) return null;
    const item = p.item as Record<string, unknown> | null;
    if (typeof item !== "object" || item === null || Array.isArray(item) || !text(item.text, PLAN_ITEM_MAX)) return null;
    const q = item.quantity;
    if (q !== null && !(typeof q === "number" && Number.isSafeInteger(q) && q >= 1 && q <= PLAN_QUANTITY_MAX)) return null;
    return {
      kind: "list", action: "add_item", planId: p.planId.toLowerCase(), title, currency: null, amountMinor: null, dueOn: null, custody: null,
      item: { text: item.text.trim(), quantity: q },
    };
  }
  return null;
}

/** What a planning draft is for: its group, the member it was made for, and the checked card. */
export type PlanTarget = { groupId: string; memberId: string; card: PlanCard };

/** The draft's target, or null unless it's a planning card with a valid `plan`, group and member. */
export function planDraftOf(draft: PlainDraft | null | undefined): PlanTarget | null {
  if (!draft || draft.intent !== "planning" || !isUuid(draft.groupId) || !isUuid(draft.planningMemberId)) return null;
  const card = parsePlanCard(draft.plan);
  return card && { groupId: draft.groupId.toLowerCase(), memberId: draft.planningMemberId.toLowerCase(), card };
}

/**
 * How a planning draft is shown: "plan" reviewed and confirmed on the card; "legacy" an older service's card (no `plan`),
 * opened in the group's Planning editor as before; "invalid" refused outright. null for any other draft.
 */
export function planDraftKind(draft: PlainDraft): "plan" | "legacy" | "invalid" | null {
  if (draft.intent !== "planning") return null;
  if (draft.plan !== undefined) return planDraftOf(draft) ? "plan" : "invalid";
  return draft.planning ? "legacy" : "invalid";
}

/** The card in words, as both apps show it before and after the review. */
export function planCardLines(card: PlanCard): string[] {
  switch (card.kind) {
    case "bill":
      return [`Add bill · ${card.title} · ${draftMoney(card.amountMinor, card.currency)}${card.dueOn ? ` · due ${card.dueOn}` : ""}`, planHints.bill!];
    case "pot":
      return [`Add to pot · ${card.title} · ${draftMoney(card.amountMinor, card.currency)}`, card.custody === "holder" ? planHints.deposit! : planHints.contribute!];
    case "list":
      return [`Add to list · ${card.title} · ${itemWords(card.item)}`];
  }
}

const itemWords = (item: { text: string; quantity: number | null }) => (item.quantity ? `${item.text} ×${item.quantity}` : item.text);

// Requests -------------------------------------------------------------------------------------------------------------

/** Exactly what Confirm sends, built from the card and the version the review read: nothing else goes into it. */
export type PlanDraftRequest =
  | { kind: "create"; body: { kind: "bill"; title: string; targetMinor: number; dueOn: string | null; monthly: false; estimated: false; version: number } }
  | { kind: "contribute"; planId: string; body: { amountMinor: number; version: number } }
  | { kind: "add_item"; planId: string; body: { text: string; quantity: number | null; version: number } };

export function planDraftRequest(card: PlanCard, version: number): PlanDraftRequest {
  switch (card.kind) {
    case "bill":
      return { kind: "create", body: { kind: "bill", title: card.title.trim(), targetMinor: card.amountMinor, dueOn: card.dueOn, monthly: false, estimated: false, version } };
    case "pot":
      return { kind: "contribute", planId: card.planId, body: { amountMinor: card.amountMinor, version } };
    case "list":
      return { kind: "add_item", planId: card.planId, body: { text: card.item.text, quantity: card.item.quantity, version } };
  }
}

/**
 * A reviewed draft, ready to confirm: kept by the app and sent back as is, every retry with the same operation ID. The web
 * app sends it through the browser, so the server parses it again (parsePlanDraftTicket) before using it.
 */
export type PlanDraftTicket = { groupId: string; memberId: string; operationId: string; version: number; card: PlanCard };

export function parsePlanDraftTicket(raw: unknown): PlanDraftTicket | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const t = raw as Record<string, unknown>;
  if (!isUuid(t.groupId) || !isUuid(t.memberId) || !isUuid(t.operationId)) return null;
  if (typeof t.version !== "number" || !Number.isSafeInteger(t.version) || t.version < 0) return null;
  const card = parsePlanCard(t.card);
  if (!card) return null;
  return { groupId: t.groupId.toLowerCase(), memberId: t.memberId.toLowerCase(), operationId: t.operationId.toLowerCase(), version: t.version, card };
}

export type PlanDraftReview = { ticket: PlanDraftTicket; groupName: string; lines: string[] };

export const PLAN_DRAFT_MESSAGES = {
  invalid: "This plan draft can't be used. Ask again, or add it in Plans.",
  gone: "This group or plan isn't available to you any more.",
  closed: "That plan is closed or has changed since this draft was made. Ask again.",
  currency: "This group's currency has changed since this draft was made. Ask again.",
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  failed: "Couldn't check this draft. Try again in a moment.",
  stale: "The group's plans changed. Check again before confirming.",
  busy: "Still saving. Try again in a moment.",
  uncertain: "Kitty didn't say whether that saved. Try again: it won't be saved twice.",
  refused: "Kitty couldn't save this. Check it in Plans.",
} as const;

export type PlanDraftReason = "invalid" | "gone" | "closed" | "currency" | "offline" | "failed";
export type PlanDraftCheck = { ok: true; review: PlanDraftReview } | { ok: false; reason: PlanDraftReason; message: string };

const refuse = (reason: PlanDraftReason): PlanDraftCheck => ({ ok: false, reason, message: PLAN_DRAFT_MESSAGES[reason] });

type Read<T> = { ok: true; value: T } | { ok: false; reason: "gone" | "offline" | "failed" };

type Failure = { kind?: unknown; code?: unknown; status?: unknown };
const failureOf = (e: unknown): Failure => (typeof e === "object" && e !== null ? (e as Failure) : {});

async function readPlain<T>(request: () => Promise<{ data?: T; response: Response }>): Promise<Read<T>> {
  try {
    const { data, response } = await request();
    if (response.status === 403 || response.status === 404) return { ok: false, reason: "gone" };
    return response.ok && data !== undefined ? { ok: true, value: data } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "offline" };
  }
}

async function readPlan<T>(request: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await request() };
  } catch (e) {
    const kind = failureOf(e).kind;
    return { ok: false, reason: kind === "forbidden" || kind === "not-found" ? "gone" : kind === "network" ? "offline" : "failed" };
  }
}

/** The caller's member ID in the group, read just now; a gone or failed read says why. */
async function memberNow(client: LedgerClient, groupId: string): Promise<Read<{ memberId: string; group: GroupDto }>> {
  const [me, group] = await Promise.all([
    readPlain<Schemas["MeDto"]>(() => client.GET("/me")),
    readPlain<GroupDto>(() => client.GET("/groups/{groupId}", { params: { path: { groupId } } })),
  ]);
  if (!group.ok && group.reason === "gone") return group;
  if (!me.ok) return me;
  if (!group.ok) return group;
  const members = Array.isArray(group.value.members) ? group.value.members : [];
  const member = members.find((m) => typeof m?.userId === "string" && m.userId === me.value.id);
  if (!member || !isUuid(member.id)) return { ok: false, reason: "gone" };
  return { ok: true, value: { memberId: member.id.toLowerCase(), group: group.value } };
}

/**
 * Checks a draft against the group as it is now, read as the signed-in person: they're still the member it was made for,
 * the group keeps the card's currency, and a pot or list is still open under the same ID, kind and title. Read only. The
 * operation ID is made here, once, and kept with the review for every try of Confirm.
 */
export async function reviewPlanDraft(client: LedgerClient, draft: PlainDraft, uuid: () => string): Promise<PlanDraftCheck> {
  const target = planDraftOf(draft);
  if (!target) return refuse("invalid");
  const { groupId, card } = target;
  const plans = planResources(client, groupId, uuid);

  const [member, board] = await Promise.all([
    memberNow(client, groupId),
    card.kind === "bill" ? readPlan<PlanResourceList | PlanResourceDetail>(() => plans.list()) : readPlan<PlanResourceList | PlanResourceDetail>(() => plans.get(card.planId)),
  ]);
  if (!member.ok && member.reason === "gone") return refuse("gone");
  if (!board.ok && board.reason === "gone") return refuse(card.kind === "bill" ? "gone" : "closed");
  if (!member.ok) return refuse(member.reason);
  if (!board.ok) return refuse(board.reason);
  const { memberId, group } = member.value;
  // Made for someone else, or the person's membership was replaced: never acted on as theirs.
  if (memberId !== target.memberId || String(board.value.meId).toLowerCase() !== memberId) return refuse("gone");

  if (card.currency !== null && (group.baseCurrency !== card.currency || board.value.currency !== card.currency)) return refuse("currency");
  if (card.kind !== "bill") {
    const plan = (board.value as PlanResourceDetail).plan;
    const same = typeof plan?.id === "string" && plan.id.toLowerCase() === card.planId && plan.kind === card.kind && plan.title === card.title && !plan.closed;
    if (!same || (card.kind === "pot" && plan.custody !== card.custody)) return refuse("closed");
  }
  const version = board.value.version;
  if (!Number.isSafeInteger(version) || version < 0) return refuse("failed");

  const operationId = uuid().toLowerCase();
  if (!isUuid(operationId)) return refuse("failed");
  const ticket: PlanDraftTicket = { groupId, memberId, operationId, version, card };
  return { ok: true, review: { ticket, groupName: typeof group.name === "string" ? group.name : "", lines: planCardLines(card) } };
}

// Confirm --------------------------------------------------------------------------------------------------------------

export type PlanDraftOutcome =
  /** Saved: the plan it went to, to open. */
  | { kind: "done"; groupId: string; planId: string; message: string }
  /** Not saved: the board moved on since the review. Check again (a new review, a new operation ID). */
  | { kind: "stale"; message: string }
  /** No definite answer: it may have landed. Only ever tried again with the same ticket. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the group, the plan or the caller's place in the group is gone. */
  | { kind: "gone"; message: string }
  /**
   * Not saved as this card: the ledger refused it, the group's currency changed, the ticket isn't one this app makes, or
   * what the ledger holds under its operation ID isn't this card.
   */
  | { kind: "refused"; message: string };

const M = PLAN_DRAFT_MESSAGES;

export function planDraftSavedWords(card: PlanCard): string {
  switch (card.kind) {
    case "bill": return `Saved: the bill ${card.title.trim()} for ${draftMoney(card.amountMinor, card.currency)}.`;
    case "pot": return `Saved: you added ${draftMoney(card.amountMinor, card.currency)} to ${card.title.trim()}.`;
    case "list": return `Saved: ${itemWords(card.item)} is on ${card.title.trim()}.`;
  }
}

function writeOf(client: LedgerClient, ticket: PlanDraftTicket): PlanWrite {
  const id = ticket.operationId;
  const plans = planResources(client, ticket.groupId, () => id);
  const request = planDraftRequest(ticket.card, ticket.version);
  switch (request.kind) {
    case "create": return plans.create({ ...request.body, id });
    case "contribute": return plans.contribute(request.planId, { ...request.body, id });
    case "add_item": return plans.addItem(request.planId, { ...request.body, id });
  }
}

/** The plan a confirmed card is in: a new bill is the plan made with the operation ID; anything else the card's plan. */
const planIdOf = (ticket: PlanDraftTicket) => (ticket.card.kind === "bill" ? ticket.operationId : ticket.card.planId);

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : null);

/**
 * The ledger's reply is about this ticket: read as its member, in its plan of its kind and currency; a new bill exactly as
 * sent. Anything else is never reported as this card saved.
 */
function about(detail: PlanResourceDetail | undefined, ticket: PlanDraftTicket): boolean {
  const { card } = ticket;
  const plan = detail?.plan;
  if (!detail || !plan || lower(detail.meId) !== ticket.memberId || lower(plan.id) !== planIdOf(ticket) || plan.kind !== card.kind) return false;
  if (card.currency !== null && detail.currency !== card.currency) return false;
  return card.kind !== "bill" || (plan.title === card.title.trim() && plan.targetMinor === card.amountMinor && plan.dueOn === card.dueOn);
}

/** The ticket as text. parsePlanDraftTicket builds every field in one order, so two tickets read alike only if they are. */
const canonical = (ticket: PlanDraftTicket) => JSON.stringify(ticket);

// Confirms still waiting for an answer, per ledger client (one signed-in person) and then by operation ID. Only the same
// client sending the very same ticket again (a second tap) waits for the first instead of sending. Another client never
// sees it: each request checks its own caller. The same operation ID with anything else changed is refused.
const inFlight = new WeakMap<LedgerClient, Map<string, { key: string; outcome: Promise<PlanDraftOutcome> }>>();

/**
 * Sends a reviewed draft, once. The caller must still be the member it was reviewed for, and the group must keep the card's
 * currency. The board version is the one the review read, so a board changed since is refused (stale), never written over.
 * `retry`: it went before without an answer, so a conflict may be this very request having landed; the plan is read back
 * for its operation ID, on an entry matching the card and made by this member, before calling it stale.
 */
export function confirmPlanDraft(client: LedgerClient, raw: unknown, retry: boolean): Promise<PlanDraftOutcome> {
  const ticket = parsePlanDraftTicket(raw);
  if (!ticket) return Promise.resolve({ kind: "refused", message: M.invalid });
  const key = canonical(ticket);
  const mine = inFlight.get(client) ?? new Map<string, { key: string; outcome: Promise<PlanDraftOutcome> }>();
  inFlight.set(client, mine);
  const running = mine.get(ticket.operationId);
  if (running) return running.key === key ? running.outcome : Promise.resolve({ kind: "refused", message: M.invalid });
  const outcome = send(client, ticket, retry).finally(() => {
    if (mine.get(ticket.operationId)?.outcome === outcome) mine.delete(ticket.operationId);
  });
  mine.set(ticket.operationId, { key, outcome });
  return outcome;
}

async function send(client: LedgerClient, ticket: PlanDraftTicket, retry: boolean): Promise<PlanDraftOutcome> {
  const member = await memberNow(client, ticket.groupId);
  if (!member.ok) {
    if (member.reason === "gone") return { kind: "gone", message: M.gone };
    // Not sent this time: the same ticket can go again. One that went before without an answer still has none.
    return { kind: "uncertain", message: retry ? M.uncertain : member.reason === "offline" ? M.offline : M.failed };
  }
  if (member.value.memberId !== ticket.memberId) return { kind: "gone", message: M.gone };
  // The amount is in the card's currency: never sent to a group that keeps another one now.
  if (ticket.card.currency !== null && member.value.group.baseCurrency !== ticket.card.currency) return { kind: "refused", message: M.currency };

  const done: PlanDraftOutcome = { kind: "done", groupId: ticket.groupId, planId: planIdOf(ticket), message: planDraftSavedWords(ticket.card) };
  let write: PlanWrite;
  try {
    write = writeOf(client, ticket);
  } catch {
    return { kind: "refused", message: M.invalid }; // built from a parsed ticket, so never: nothing was sent
  }
  try {
    // A reply about something else (another plan, person or bill under this key) is never this card saved.
    return about(await write.send(), ticket) ? done : { kind: "refused", message: M.refused };
  } catch (e) {
    const x = failureOf(e);
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: M.busy };
        return retry ? landed(client, ticket, done) : { kind: "stale", message: M.stale };
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: M.gone };
      case "http":
        // Only the ledger checking it and refusing it is definite; a 2xx without a body, a 5xx, 401, 408 or 429 isn't.
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: M.refused };
        return { kind: "uncertain", message: M.uncertain };
      default:
        return { kind: "uncertain", message: M.uncertain };
    }
  }
}

/**
 * A retry's conflict may be this very request having landed: the ledger keeps the operation ID as the plan's or entry's ID.
 * Only an entry under that ID made by this member, matching the card, is this one; a bill with that ID is checked as sent
 * (one edited since is left for Plans to show, never called saved here).
 */
async function landed(client: LedgerClient, ticket: PlanDraftTicket, done: PlanDraftOutcome): Promise<PlanDraftOutcome> {
  const read = await readPlan(() => planResources(client, ticket.groupId, () => ticket.operationId).get(planIdOf(ticket)));
  if (!read.ok) {
    if (read.reason !== "gone") return { kind: "uncertain", message: M.uncertain };
    return ticket.card.kind === "bill" ? { kind: "stale", message: M.stale } : { kind: "gone", message: M.gone };
  }
  if (!about(read.value, ticket)) return { kind: "refused", message: M.refused };
  const { card, operationId: id, memberId: me } = ticket;
  if (card.kind === "bill") return done;
  const activity = Array.isArray(read.value.activity) ? read.value.activity : [];
  const items = Array.isArray(read.value.items) ? read.value.items : [];
  const event = activity.find((e) => lower(e?.id) === id);
  if (event && lower(event.actorId) !== me) return { kind: "refused", message: M.refused };
  if (card.kind === "pot") {
    if (!event) return { kind: "stale", message: M.stale };
    return event.amountMinor === card.amountMinor ? done : { kind: "refused", message: M.refused };
  }
  const item = items.find((i) => lower(i?.id) === id);
  if (!item) return event ? done : { kind: "stale", message: M.stale }; // added by this member, since ticked off or cleared
  const same = lower(item.addedById) === me && item.text === card.item.text && item.quantity === card.item.quantity;
  return same ? done : { kind: "refused", message: M.refused };
}

// The card's steps, the same in both apps --------------------------------------------------------------------------------

export type PlanDraftState =
  /** The card as drafted: nothing read yet. */
  | { step: "draft" }
  | { step: "checking" }
  /** Checked against the group just now: Confirm sends exactly this. */
  | { step: "review"; review: PlanDraftReview }
  | { step: "sending"; review: PlanDraftReview; retry: boolean }
  /** Sent without a definite answer: Try again resends the same ticket; nothing else is offered. */
  | { step: "uncertain"; review: PlanDraftReview; message: string }
  | { step: "done"; groupId: string; planId: string; message: string }
  /** final: nothing more to do with this card. Otherwise Check again starts a new review. */
  | { step: "problem"; message: string; final: boolean };

export type PlanDraftEvent =
  | { type: "check" }
  | { type: "checked"; result: PlanDraftCheck }
  | { type: "confirm" }
  | { type: "sent"; outcome: PlanDraftOutcome };

export const planDraftStart: PlanDraftState = { step: "draft" };

/** Each step allows only its own next steps: a second Confirm while one is sending, or after it's done, does nothing. */
export function planDraftReducer(state: PlanDraftState, event: PlanDraftEvent): PlanDraftState {
  switch (event.type) {
    case "check":
      return state.step === "draft" || (state.step === "problem" && !state.final) ? { step: "checking" } : state;
    case "checked": {
      if (state.step !== "checking") return state;
      const r = event.result;
      if (r.ok) return { step: "review", review: r.review };
      return { step: "problem", message: r.message, final: r.reason !== "offline" && r.reason !== "failed" };
    }
    case "confirm":
      if (state.step === "review") return { step: "sending", review: state.review, retry: false };
      if (state.step === "uncertain") return { step: "sending", review: state.review, retry: true };
      return state;
    case "sent": {
      if (state.step !== "sending") return state;
      const o = event.outcome;
      switch (o.kind) {
        case "done": return { step: "done", groupId: o.groupId, planId: o.planId, message: o.message };
        case "uncertain": return { step: "uncertain", review: state.review, message: o.message };
        // A retry that hears "stale" or "gone" heard it about a request that may never have landed: either way it's settled.
        case "stale": return { step: "problem", message: o.message, final: false };
        case "gone":
        case "refused": return { step: "problem", message: o.message, final: true };
      }
    }
  }
}
