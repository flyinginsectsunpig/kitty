import type { GroupDto } from "@kitty/api-client";
import { isUuid, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import { parseMoney, previewSplit } from "@kitty/money";
import { MAX_MINOR, MAX_SHARES, shareLine, showIn, type ActionPerson, type ShareLine } from "./plan-actions";
import { moneyText, thingsOf, type ListThing } from "./plan-feed";
import { isDay } from "./start-plan";

/**
 * A shared list's shopping on the web, as the app does it (apps/mobile/src/plans/ListScreen.tsx, listItemModel.ts and
 * listCheckoutModel.ts): adding items, ticking and unticking them, and Done shopping. A shop records the total the shopper
 * confirms as one expense, split by shares (a casual group equally) or, in a household, as the shopper's own with nobody
 * owing, counted against one budget only when the shopper picks it, and takes only the ticked items off: unticked ones
 * stay. Every figure is the ledger's, in the group's own currency; an item's rough price is only ever a guess beside it,
 * never added up or paid.
 *
 * A tick or an add carries an operation ID made in the browser before it's first sent, kept until it has an answer, so
 * one whose answer never came is only ever sent again as itself and saved at most once. A shop is reviewed on the server,
 * which makes its ticket, and sent only as reviewed. Pure, so the browser and the server can both load it.
 */

/** The ledger's limits on an item (PlanWriter.ChangeItems). */
export const MAX_ITEM_TEXT = 120;
export const MAX_QUANTITY = 9999;
/** How many list changes back a retry looks for its own earlier tries: further back, it can't still be on its way. */
export const RETRY_WINDOW = 200;

export const LIST_MESSAGES = {
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  failed: "Couldn't check the list just now. Try again in a moment.",
  gone: "You can't change this list any more. It may be gone, or you may have left its group.",
  currency: "This group's currency changed. Go back to Plans and open it again.",
  closed: "This list is closed: nothing more can be added, ticked or bought.",
  text: `Enter an item up to ${MAX_ITEM_TEXT} characters.`,
  quantity: `Enter a quantity from 1 to ${MAX_QUANTITY}, or leave it empty.`,
  price: "Enter a rough price of zero or more, or leave it empty.",
  itemGone: "That item isn't on the list any more.",
  changed: "Someone changed that item since. Check the list, then tick it again.",
  listChanged: "Someone changed the list first. Check it, then try again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (it's never saved twice), or leave it and check the list.",
  busy: "Still saving that. Try again in a moment.",
  refused: "Kitty couldn't save that. Check it, then try again.",
  invalid: "Something in the form wasn't right. Check it, then try again.",
  waiting: "Wait for your ticks to save before finishing the shop.",
  nothing: "Tick what you bought before finishing the shop.",
  held: "Finish the shop first: send it again, or leave it.",
  stale: "The list changed. Check what's ticked and confirm again.",
  amount: "Enter the total you paid, more than zero.",
  big: "That amount is more than Kitty can keep.",
  household: "Only a household can record a shop as yours alone.",
  shares: `Give everyone a whole number of shares, from 1 to ${MAX_SHARES}.`,
  budget: "That budget doesn't cover today any more. Choose another, or no budget.",
  shopUncertain: "Kitty didn't confirm the shop. It may already be recorded: send the very same shop again (it's never recorded twice), or leave it and check the list.",
} as const;

const M = LIST_MESSAGES;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const typed = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);
const sameSet = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a.map((s) => s.toLowerCase()));
  const y = new Set(b.map((s) => s.toLowerCase()));
  return x.size === a.length && y.size === b.length && x.size === y.size && [...x].every((s) => y.has(s));
};

// The list as shown ------------------------------------------------------------------------------------------------------

/** A list's items as the ledger showed them at `version`, in its order. */
export type ListSnapshot = { version: number; closed: boolean; items: ListThing[] };

/** The list in a ledger answer, or null when the answer isn't a list's. */
export function snapshotOf(detail: unknown): ListSnapshot | null {
  const d = detail as PlanResourceDetail | null;
  if (typeof d !== "object" || d === null || !minor(d.version) || d.version < 0) return null;
  if (typeof d.plan !== "object" || d.plan === null || d.plan.kind !== "list") return null;
  const items = Array.isArray(d.items) ? d.items.filter((i) => isUuid(i?.id) && typeof i.text === "string" && minor(i.position)) : [];
  return { version: d.version, closed: d.plan.closed === true, items: thingsOf(items, typeof d.currency === "string" ? d.currency.trim() : "") };
}

/** An item as a shop names it: "Milk × 2". */
export const itemLabel = (t: Pick<ListThing, "text" | "quantity">) => (t.quantity !== null ? `${t.text} × ${t.quantity}` : t.text);

// The list's context -----------------------------------------------------------------------------------------------------

/**
 * An open budget in the group: a monthly one starts on the first of its month, an until one runs to `endsOn`, inclusive.
 * `category` is what a shop counted against it is filed under; `leftText` is the ledger's figure for it now.
 */
export type ShopBudget = { id: string; title: string; category: string; period: "monthly" | "until"; startsOn: string; endsOn: string | null; leftText: string | null };

/** The group's open budgets, from the ledger's own figures, in its order. */
export function budgetsOf(plans: readonly PlanResource[], currency: string): ShopBudget[] {
  return plans
    .filter((p) => p?.kind === "budget" && !p.closed && isUuid(p.id) && typeof p.title === "string" && isDay(p.dueOn))
    .map((p) => {
      const limit = moneyText(p.targetMinor, currency);
      const left = minor(p.remainingMinor) ? moneyText(Math.abs(p.remainingMinor), currency) : null;
      const leftText = left === null || limit === null ? null : p.remainingMinor! < 0 ? `${left} over ${limit}` : `${left} left of ${limit}`;
      return {
        id: p.id.toLowerCase(),
        title: p.title.trim() || "Untitled budget",
        category: typeof p.category === "string" && p.category.trim() !== "" ? p.category : "other",
        period: p.budgetPeriod === "until" ? "until" : "monthly",
        startsOn: p.dueOn!,
        endsOn: isDay(p.budgetEndsOn) ? p.budgetEndsOn : null,
        leftText,
      };
    });
}

/**
 * One list as the ledger showed it, with its group's people (the caller as "you"), whether it's a household and its open
 * budgets (null when they couldn't be read). Only what the shopping needs: no user IDs, emails or payment details.
 */
export type ListContext = {
  groupId: string;
  planId: string;
  title: string;
  /** The list's category: a shop counted against no budget is spending in it. */
  category: string;
  currency: string;
  meId: string;
  household: boolean;
  members: ActionPerson[];
  list: ListSnapshot;
  budgets: ShopBudget[] | null;
};

export type ListProblem = "gone" | "currency" | "unsupported" | "failed";

/**
 * The list's context from fresh reads of it, its group and the group's plans, or why there is none: `gone` when the group
 * isn't the one asked for or the caller isn't in it, `unsupported` for any plan but a list, `currency` when the list and the
 * group disagree on it, `failed` when the reply can't be the ledger's.
 */
export function listContext(
  groupId: string,
  detail: PlanResourceDetail,
  group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members">,
  plans: readonly PlanResource[] | null,
): ListContext | { problem: ListProblem } {
  if (!isUuid(groupId) || typeof group?.id !== "string" || group.id.toLowerCase() !== groupId.toLowerCase() || !Array.isArray(group.members)) return { problem: "gone" };
  const plan = detail?.plan;
  if (typeof plan !== "object" || plan === null || !isUuid(plan.id)) return { problem: "failed" };
  if (plan.kind !== "list") return { problem: "unsupported" };
  const list = snapshotOf(detail);
  if (list === null || typeof detail.currency !== "string" || typeof group.baseCurrency !== "string") return { problem: "failed" };
  const meId = detail.meId;
  if (typeof meId !== "string" || !group.members.some((m) => m.id === meId)) return { problem: "gone" };
  const currency = detail.currency.trim();
  if (currency !== group.baseCurrency.trim()) return { problem: "currency" };
  return {
    groupId: group.id.toLowerCase(),
    planId: plan.id.toLowerCase(),
    title: typeof plan.title === "string" ? plan.title.trim() || "the list" : "the list",
    category: typeof plan.category === "string" && plan.category.trim() !== "" ? plan.category : "other",
    currency,
    meId,
    household: group.kind === "household",
    members: group.members.map((m) => ({ id: m.id, name: m.id === meId ? "you" : m.displayName.trim() || "Someone" })),
    list,
    budgets: plans === null ? null : budgetsOf(plans, currency),
  };
}

/** What a list's details offer: its shopping, why it can't be done, or nothing (a closed list is only shown). */
export type ListActions = { ctx: ListContext; today: string } | { notice: string } | null;

export function detailList(
  groupId: string,
  detail: PlanResourceDetail,
  group: Pick<GroupDto, "id" | "kind" | "baseCurrency" | "members">,
  plans: readonly PlanResource[] | null,
  today: string,
): ListActions {
  const ctx = listContext(groupId, detail, group, plans);
  if ("problem" in ctx) return ctx.problem === "currency" ? { notice: M.currency } : null;
  return ctx.list.closed ? null : { ctx, today };
}

// Budgets ----------------------------------------------------------------------------------------------------------------

/** The ledger's rule (Shopping.cs): a monthly budget takes its own month's shops, an until one those from its start to its end. */
export function covers(budget: ShopBudget, date: string): boolean {
  if (budget.period === "until") return budget.endsOn !== null && budget.startsOn <= date && date <= budget.endsOn;
  return budget.startsOn === `${date.slice(0, 7)}-01`;
}

/** The budgets a shop on `date` may count against, for the shopper to pick from; none is ever picked for them. */
export const budgetsFor = (budgets: readonly ShopBudget[] | null, date: string) => (budgets ?? []).filter((b) => covers(b, date));

const categoryText = (category: string) => {
  const c = category.trim() || "other";
  return c.charAt(0).toUpperCase() + c.slice(1);
};

/**
 * Where a shop on `date` counts, as the ledger counts it: against a chosen budget, filed under its category and counted in
 * it alone; otherwise as spending in the list's category, which that month's monthly budget for the category counts.
 */
export function budgetScope(ctx: Pick<ListContext, "category" | "budgets">, budget: ShopBudget | null, date: string): string {
  if (budget) return `Counts against ${budget.title} only, as ${categoryText(budget.category)} spending.`;
  const name = categoryText(ctx.category);
  if (ctx.budgets === null) return `No budget chosen: it's ${name} spending.`;
  const monthly = ctx.budgets.find((b) => b.period === "monthly" && covers(b, date) && b.category === ctx.category);
  return monthly
    ? `No budget chosen: it's ${name} spending, so ${monthly.title}, this month's ${name} budget, counts it.`
    : `No budget chosen: it's ${name} spending, and no open monthly ${name} budget counts it this month.`;
}

// Adding an item ---------------------------------------------------------------------------------------------------------

/** The add form as typed; quantity and price empty when not given. */
export type ItemDraft = { text: string; quantity: string; price: string };
export type ItemField = "text" | "quantity" | "price";
/** What an add sends, less the version and operation ID: a quantity or rough price only when one was given. */
export type ItemAdd = { text: string; quantity?: number; estimatedPriceMinor?: number };

export const newItem = (): ItemDraft => ({ text: "", quantity: "", price: "" });

/** The add for a draft, checked against the ledger's limits, or what to fix first. */
export function itemAdd(draft: ItemDraft, currency: string): { ok: true; add: ItemAdd } | { ok: false; error: string; field: ItemField } {
  const text = draft.text.trim();
  if (text.length === 0 || text.length > MAX_ITEM_TEXT) return { ok: false, error: M.text, field: "text" };
  const typedQuantity = draft.quantity.trim();
  let quantity: number | null = null;
  if (typedQuantity !== "") {
    quantity = /^\d{1,4}$/.test(typedQuantity) ? Number(typedQuantity) : 0;
    if (quantity < 1 || quantity > MAX_QUANTITY) return { ok: false, error: M.quantity, field: "quantity" };
  }
  const typedPrice = draft.price.trim();
  let price: number | null = null;
  if (typedPrice !== "") {
    try {
      price = parseMoney(typedPrice, currency);
    } catch {
      price = null;
    }
    if (price === null || !minor(price) || price < 0 || price > MAX_MINOR) return { ok: false, error: M.price, field: "price" };
  }
  return { ok: true, add: { text, ...(quantity === null ? {} : { quantity }), ...(price === null ? {} : { estimatedPriceMinor: price }) } };
}

/** An add form from the browser, as this page sends it, or null. */
export function parseItemDraft(raw: unknown): ItemDraft | null {
  const d = raw as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
  if (!typed(d.text, 400) || !typed(d.quantity, 8) || !typed(d.price, 40)) return null;
  return { text: d.text, quantity: d.quantity, price: d.price };
}

// Ticks and adds ---------------------------------------------------------------------------------------------------------

/** A change to the list's items: an item added, or one ticked or unticked, always to the state wanted, never a toggle. */
export type ListWrite = { kind: "add"; add: ItemAdd } | { kind: "tick"; itemId: string; ticked: boolean };

/**
 * What a tick or an add goes with, made in the browser before it's first sent and kept until it has an answer: its
 * operation ID, and the list's version on screen then. Sent again, the server finds any earlier try of it in the list's
 * entries from that version on, so it's never saved twice.
 */
export type ListTicket = { operationId: string; seen: number };

export const newTicket = (seen: number, uuid: () => string): ListTicket => ({ operationId: uuid().toLowerCase(), seen });

/** A ticket from the browser, or null. */
export function parseListTicket(raw: unknown): ListTicket | null {
  const t = raw as Record<string, unknown> | null;
  if (typeof t === "object" && t !== null && isUuid(t.operationId) && minor(t.seen) && t.seen >= 0) return { operationId: t.operationId.toLowerCase(), seen: t.seen };
  return null;
}

/** What to do with a tick or an add on the list just read: it's already so, it can't be done as asked, or send it. */
export type ListStep = { kind: "done" } | { kind: "conflict"; message: string } | { kind: "send" };

/**
 * `tries` are the operation IDs this tick or add may have gone with before. An add found among the list's entries landed. A
 * tick is done once the item is as wanted, whoever did it; one that landed and isn't as wanted any more was changed since,
 * by someone else, and isn't sent again over them.
 */
export function nextStep(detail: Pick<PlanResourceDetail, "activity" | "items">, write: ListWrite, tries: ReadonlySet<string>): ListStep {
  const landed = (Array.isArray(detail.activity) ? detail.activity : []).some((e) => typeof e?.id === "string" && tries.has(e.id.toLowerCase()));
  if (write.kind === "add") return landed ? { kind: "done" } : { kind: "send" };
  const item = (Array.isArray(detail.items) ? detail.items : []).find((i) => typeof i?.id === "string" && i.id.toLowerCase() === write.itemId);
  if (!item) return { kind: "conflict", message: M.itemGone };
  if (item.ticked === write.ticked) return { kind: "done" };
  return landed ? { kind: "conflict", message: M.changed } : { kind: "send" };
}

export type ListOutcome =
  /** Saved, or already so: the list as the ledger has it now. */
  | { kind: "done"; list: ListSnapshot | null }
  /** Not saved: someone changed the list or that item first. The list as it is now, to decide again. */
  | { kind: "conflict"; list: ListSnapshot | null; message: string }
  /** No definite answer: it may have landed. Only ever sent again with the same ticket. */
  | { kind: "uncertain"; message: string }
  /** Not sent this time; nothing changed. */
  | { kind: "unsent"; message: string }
  /** Not saved: the list or the caller's place in its group is gone. */
  | { kind: "gone"; message: string }
  /** Not saved: the ledger refused it, or it wasn't what this page sends. */
  | { kind: "refused"; message: string; list?: ListSnapshot | null; field?: ItemField | null };

/** A read of the list for staying in step with everyone else's changes. */
export type ListRead = { ok: true; list: ListSnapshot } | { ok: false; gone: boolean; message: string };

// The list's state -------------------------------------------------------------------------------------------------------

/** A tick on its way or without an answer: the state wanted, its ticket, and whether it may have gone before. */
export type TickWait = { ticked: boolean; ticket: ListTicket; sending: boolean; maybeSent: boolean; message: string | null };

export type ListState = { list: ListSnapshot; ticks: Record<string, TickWait>; message: string | null; gone: string | null };

export type ListEvent =
  /** The list read again: shown only when newer than what's on screen. */
  | { type: "synced"; list: ListSnapshot }
  | { type: "tick"; itemId: string; ticked: boolean; ticket: ListTicket }
  | { type: "retry"; itemId: string }
  | { type: "ticked"; itemId: string; result: ListOutcome }
  /** An unanswered tick left, once they've checked the list. */
  | { type: "leave"; itemId: string }
  /** An add's or a shop's answer: the list as it is now, or that it's gone. */
  | { type: "changed"; list: ListSnapshot | null; gone?: string | null };

export const listState = (list: ListSnapshot): ListState => ({ list, ticks: {}, message: null, gone: null });

/** A newer list, never an older one; ticks for items that have gone go too, unless one is on its way. */
function adopt(state: ListState, list: ListSnapshot | null | undefined): ListState {
  if (!list || list.version <= state.list.version) return state;
  const here = new Set(list.items.map((i) => i.id));
  return { ...state, list, ticks: Object.fromEntries(Object.entries(state.ticks).filter(([id, w]) => w.sending || here.has(id))) };
}

const without = (ticks: Record<string, TickWait>, id: string) => Object.fromEntries(Object.entries(ticks).filter(([k]) => k !== id));

/** The next state. One tick per item at a time; a tick that went unanswered stays as it was until it's sent again or left. */
export function listReducer(state: ListState, event: ListEvent): ListState {
  if (state.gone !== null) return state;
  switch (event.type) {
    case "synced":
      return adopt(state, event.list);
    case "tick":
      if (state.list.closed || state.ticks[event.itemId] || !state.list.items.some((i) => i.id === event.itemId)) return state;
      return { ...state, message: null, ticks: { ...state.ticks, [event.itemId]: { ticked: event.ticked, ticket: event.ticket, sending: true, maybeSent: false, message: null } } };
    case "retry": {
      const wait = state.ticks[event.itemId];
      if (!wait || wait.sending) return state;
      return { ...state, message: null, ticks: { ...state.ticks, [event.itemId]: { ...wait, sending: true, message: null } } };
    }
    case "leave": {
      const wait = state.ticks[event.itemId];
      if (!wait || wait.sending) return state;
      return { ...state, ticks: without(state.ticks, event.itemId) };
    }
    case "changed": {
      const next = adopt(state, event.list);
      return event.gone ? { ...next, ticks: {}, gone: event.gone } : next;
    }
    case "ticked": {
      const wait = state.ticks[event.itemId];
      if (!wait?.sending) return state;
      const r = event.result;
      const left = { ...state, ticks: without(state.ticks, event.itemId) };
      const kept = (message: string) => ({ ...state, ticks: { ...state.ticks, [event.itemId]: { ...wait, sending: false, maybeSent: true, message } } });
      switch (r.kind) {
        case "done": return adopt(left, r.list);
        case "conflict": return adopt({ ...left, message: r.message }, r.list);
        case "uncertain": return kept(r.message);
        // Nothing went this time; one that may have gone before still has no answer.
        case "unsent": return wait.maybeSent ? kept(M.uncertain) : { ...left, message: r.message };
        case "refused": return adopt({ ...left, message: r.message }, r.list);
        case "gone": return { ...state, ticks: {}, gone: r.message };
      }
    }
  }
}

/** Whether an item shows as got: as its tick on its way or unanswered wants it, else as the ledger has it. */
export const tickedNow = (state: ListState, item: ListThing) => state.ticks[item.id]?.ticked ?? item.ticked;

/** Why Done shopping can't start yet, or null when it can. */
export function shopBlocked(state: ListState): string | null {
  if (state.list.closed) return M.closed;
  if (Object.keys(state.ticks).length > 0) return M.waiting;
  return state.list.items.some((i) => i.ticked) ? null : M.nothing;
}

// The add form's state ---------------------------------------------------------------------------------------------------

export type AddState = {
  draft: ItemDraft;
  errors: Partial<Record<ItemField, string>>;
  message: string | null;
  /** The ticket of the add on its way or without an answer. */
  ticket: ListTicket | null;
  busy: boolean;
  /** Sent without an answer: then it's only ever sent again as it was, or left. */
  pending: boolean;
  saved: string | null;
};

export type AddEvent =
  | { type: "change"; patch: Partial<ItemDraft> }
  | { type: "invalid"; error: string; field: ItemField | null }
  | { type: "send"; ticket: ListTicket }
  | { type: "sent"; result: ListOutcome }
  | { type: "leave" };

export const idleAdd = (): AddState => ({ draft: newItem(), errors: {}, message: null, ticket: null, busy: false, pending: false, saved: null });

/** The next state. Nothing changes under an add on its way, and one without an answer keeps its words and its ticket. */
export function addReducer(state: AddState, event: AddEvent): AddState {
  switch (event.type) {
    case "change":
      if (state.busy || state.pending) return state;
      return { ...state, draft: { ...state.draft, ...event.patch }, errors: {}, message: null, saved: null };
    case "invalid":
      if (state.busy || state.pending) return state;
      return { ...state, errors: event.field ? { [event.field]: event.error } : {}, message: event.field ? null : event.error, saved: null };
    case "send":
      if (state.busy) return state;
      // Sent again, it's the very ticket it went with.
      return { ...state, busy: true, ticket: state.pending && state.ticket ? state.ticket : event.ticket, errors: {}, message: null, saved: null };
    case "leave":
      if (state.busy || !state.pending) return state;
      return idleAdd();
    case "sent": {
      if (!state.busy) return state;
      const base = { ...state, busy: false };
      const r = event.result;
      switch (r.kind) {
        case "done": return { ...idleAdd(), saved: `Added ${state.draft.text.trim()}.` };
        case "uncertain": return { ...base, pending: true, message: r.message };
        case "unsent": return state.pending ? { ...base, message: M.uncertain } : { ...base, ticket: null, message: r.message };
        case "conflict":
        case "gone": return { ...base, ticket: null, pending: false, message: r.message };
        case "refused": {
          const field = r.field ?? null;
          return { ...base, ticket: null, pending: false, errors: field ? { [field]: r.message } : {}, message: field ? null : r.message };
        }
      }
    }
  }
}

// Done shopping ----------------------------------------------------------------------------------------------------------

/** How a shop is paid: split with the group (a household by shares, a casual group equally), or a household's shopper's own. */
export type ShopPaidAs = "split" | "household";
export type ShopField = "amount" | "shares" | "budget";

/** The form as typed, and exactly the items the shopper saw ticked. `shares` holds a household's split; anyone missing has 1. */
export type ShopDraft = { amount: string; paidAs: ShopPaidAs; budgetId: string | null; shares: Record<string, string>; tickedIds: string[] };

export const newShop = (): ShopDraft => ({ amount: "", paidAs: "split", budgetId: null, shares: {}, tickedIds: [] });
export const shopSharesText = (draft: ShopDraft, memberId: string) => draft.shares[memberId] ?? "1";
export const shopPaidAsOptions = (ctx: Pick<ListContext, "household">): ShopPaidAs[] => (ctx.household ? ["split", "household"] : ["split"]);
export const shopPaidAsName = (household: boolean, paidAs: ShopPaidAs) =>
  paidAs === "household" ? "Household: I paid" : household ? "Split by shares" : "Split equally";

/** The checkout body as it's sent, less the operation ID the write adds. Never from a pot here, and never with a note. */
export type ShopRequest = {
  version: number;
  mode: ShopPaidAs;
  amountMinor: number;
  date: string;
  tickedIds: string[];
  budgetId: string | null;
  potId: null;
  weights: Record<string, number> | null;
  note: null;
};

/** Everything the shopper sees and confirms before anything is sent. */
export type ShopShown = {
  amountText: string;
  currency: string;
  /** "Record R 412,50 for Weekly shop". */
  heading: string;
  /** What's bought: exactly what's ticked, and only that leaves the list. */
  items: string[];
  /** How many unticked items stay. */
  keeping: number;
  keepingText: string;
  destination: string;
  shares: ShareLine[] | null;
  budget: string | null;
  scope: string;
  owing: string;
  summary: string;
};

export type ShopReviewed = { ok: true; shown: ShopShown; request: ShopRequest } | { ok: false; error: string; field: ShopField | null; stale?: boolean };

function weightsOf(ctx: ListContext, draft: ShopDraft): number[] | null {
  const weights = ctx.members.map((m) => {
    const text = shopSharesText(draft, m.id).trim();
    return /^\d{1,4}$/.test(text) ? Number(text) : 0;
  });
  return weights.some((w) => w < 1 || w > MAX_SHARES) ? null : weights;
}

/** Each person's exact part, as the ledger rounds it, in member order: by a household's shares, or equally. Always adds up. */
function shareLines(ctx: ListContext, amountMinor: number, weights: number[] | null): ShareLine[] | null {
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

function amountOf(currency: string, text: string): number | null {
  try {
    const parsed = parseMoney(text, currency);
    return parsed !== null && minor(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A household's split by shares as it stands, while the form is filled in: null until the total and every share are usable. */
export function shopSharePreview(ctx: ListContext, draft: ShopDraft): ShareLine[] | null {
  if (!ctx.household || draft.paidAs !== "split") return null;
  const amountMinor = amountOf(ctx.currency, draft.amount);
  if (amountMinor === null || amountMinor <= 0 || amountMinor > MAX_MINOR) return null;
  const weights = weightsOf(ctx, draft);
  return weights === null ? null : shareLines(ctx, amountMinor, weights);
}

export const keepingText = (n: number) => (n === 0 ? "Nothing unticked is left on the list." : n === 1 ? "1 item not ticked stays on the list." : `${n} items not ticked stay on the list.`);

/**
 * The shop the shopper confirms and the request it becomes, or what to fix first. The items ticked on the list read must be
 * exactly those the shopper saw ticked (`draft.tickedIds`), or it's `stale`: they check the list again. `today` dates it.
 */
export function reviewShop(ctx: ListContext, draft: ShopDraft, today: string): ShopReviewed {
  const fail = (error: string, field: ShopField | null = null): ShopReviewed => ({ ok: false, error, field });
  if (ctx.list.closed) return fail(M.closed);
  if (!isDay(today)) return fail(M.invalid);
  const ticked = ctx.list.items.filter((i) => i.ticked);
  if (!sameSet(ticked.map((i) => i.id), draft.tickedIds)) return { ok: false, error: M.stale, field: null, stale: true };
  if (ticked.length === 0) return fail(M.nothing);
  const amountMinor = amountOf(ctx.currency, draft.amount);
  if (amountMinor === null || amountMinor <= 0) return fail(M.amount, "amount");
  if (amountMinor > MAX_MINOR) return fail(M.big, "amount");
  if (!shopPaidAsOptions(ctx).includes(draft.paidAs)) return fail(M.household);
  // Only the budget the shopper picked, and only while it's open and covers the day: never swapped or dropped for them.
  const budget = draft.budgetId === null ? null : budgetsFor(ctx.budgets, today).find((b) => b.id === draft.budgetId);
  if (budget === undefined) return fail(M.budget, "budget");

  const amountText = showIn(ctx.currency)(amountMinor);
  const others = ctx.members.filter((m) => m.id !== ctx.meId).map((m) => m.name);
  let shares: ShareLine[] | null = null;
  let weights: Record<string, number> | null = null;
  let destination: string;
  let owing: string;
  if (draft.paidAs === "split") {
    // A household splits by the shares each person was given, never by anything inferred; a casual group equally.
    const given = ctx.household ? weightsOf(ctx, draft) : null;
    if (ctx.household && given === null) return fail(M.shares, "shares");
    shares = shareLines(ctx, amountMinor, given);
    if (shares === null) return fail(M.amount, "amount");
    weights = Object.fromEntries(shares.map((l) => [l.id, l.weight ?? 1]));
    destination = `Split ${ctx.household ? "by shares" : "equally"} between ${names(ctx.members.map((m) => m.name))}`;
    owing = others.length === 0 ? "You paid, and nobody else is in the group, so nobody owes anything."
      : others.length === 1 ? `You paid: ${others[0]} will owe you their part.` : `You paid: ${names(others)} will each owe you their part.`;
  } else {
    destination = "Household: you paid, as your own";
    owing = "Recorded as your own household spending: nobody owes anything.";
  }

  const items = ticked.map(itemLabel);
  const keeping = ctx.list.items.length - ticked.length;
  const heading = `Record ${amountText} for ${ctx.title}`;
  const scope = budgetScope(ctx, budget, today);
  const shown: ShopShown = {
    amountText, currency: ctx.currency, heading, items, keeping, keepingText: keepingText(keeping), destination, shares, budget: budget?.title ?? null, scope, owing,
    summary: [
      `Check before recording: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, `Bought: ${items.join(", ")}.`, `${destination}.`,
      ...(shares ?? []).map((l) => `${shareLine(l)}.`), ...(budget ? [`Budget: ${budget.title}.`] : []), scope, owing, keepingText(keeping),
    ].join(" "),
  };
  const request: ShopRequest = {
    version: ctx.list.version, mode: draft.paidAs, amountMinor, date: today, tickedIds: ticked.map((i) => i.id.toLowerCase()), budgetId: budget?.id ?? null, potId: null, weights, note: null,
  };
  return { ok: true, shown, request };
}

/** A shop form from the browser, as this page sends it, or null: the server takes nothing else. */
export function parseShopDraft(raw: unknown): ShopDraft | null {
  const d = raw as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
  const paidAs = d.paidAs === "split" || d.paidAs === "household" ? d.paidAs : null;
  const budgetId = d.budgetId === null ? null : isUuid(d.budgetId) ? d.budgetId.toLowerCase() : undefined;
  if (!typed(d.amount, 40) || paidAs === null || budgetId === undefined) return null;
  const s = d.shares;
  if (typeof s !== "object" || s === null || Array.isArray(s)) return null;
  const entries = Object.entries(s);
  if (entries.length > 500 || !entries.every(([k, v]) => typed(k, 64) && typed(v, 8))) return null;
  const ids = d.tickedIds;
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every(isUuid) || !sameSet(ids, ids)) return null;
  return { amount: d.amount, paidAs, budgetId, shares: Object.fromEntries(entries) as Record<string, string>, tickedIds: ids.map((i: string) => i.toLowerCase()) };
}

/**
 * What a confirm sends back with the draft: the operation ID made when it was reviewed, the version and day it was reviewed
 * at, and the very request reviewed. The same ticket is sent again to retry; a new review makes a new one.
 */
export type ShopTicket = { operationId: string; groupId: string; planId: string; version: number; today: string; request: ShopRequest };
export type ShopReview = ShopShown & { ticket: ShopTicket };

/** A server review, with the list as it read it: the summary to confirm, what to fix, or that the list isn't theirs to change. */
export type ShopCheck =
  | { ok: true; review: ShopReview; list: ListSnapshot }
  | { ok: false; message: string; field?: ShopField | null; gone?: boolean; list?: ListSnapshot | null };

export type ShopOutcome =
  /** Recorded: the list as the ledger has it now, the ticked items gone. */
  | { kind: "done"; message: string; list: ListSnapshot | null }
  /** No definite answer: it may have landed. Only ever sent again as it was. */
  | { kind: "uncertain"; message: string }
  /** Not recorded: the list changed first. Checked again, to confirm again. */
  | { kind: "stale"; message: string; list: ListSnapshot | null }
  | { kind: "gone"; message: string }
  | { kind: "refused"; message: string }
  /** Not sent: nothing changed, and the same confirm can be pressed again. */
  | { kind: "unsent"; message: string };

const SHOP_KEYS = "amountMinor,budgetId,date,mode,note,potId,tickedIds,version,weights";

/** A reviewed checkout from the browser, rebuilt field by field, or null: only what this page makes. */
export function parseShopRequest(raw: unknown, version: number): ShopRequest | null {
  const b = raw as Record<string, unknown> | null;
  if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).sort().join(",") !== SHOP_KEYS) return null;
  const amountMinor = b.amountMinor;
  const date = b.date;
  if (b.version !== version || !minor(amountMinor) || amountMinor <= 0 || amountMinor > MAX_MINOR || !isDay(date) || b.note !== null || b.potId !== null) return null;
  const budgetId = b.budgetId === null ? null : isUuid(b.budgetId) ? b.budgetId.toLowerCase() : undefined;
  const ids = b.tickedIds;
  if (budgetId === undefined || !Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every(isUuid) || !sameSet(ids, ids)) return null;
  let weights: Record<string, number> | null = null;
  if (b.mode === "split") {
    const w = b.weights as Record<string, unknown> | null;
    if (typeof w !== "object" || w === null || Array.isArray(w)) return null;
    const entries = Object.entries(w);
    if (entries.length === 0 || entries.length > 500 || !entries.every(([k, v]) => isUuid(k) && minor(v) && v >= 1 && v <= MAX_SHARES)) return null;
    weights = Object.fromEntries(entries) as Record<string, number>;
  } else if (b.mode !== "household" || b.weights !== null) {
    return null;
  }
  const mode: ShopPaidAs = b.mode === "split" ? "split" : "household";
  return { version, mode, amountMinor, date, tickedIds: ids.map((i: string) => i.toLowerCase()), budgetId, potId: null, weights, note: null };
}

/** A shop ticket from the browser, or null. */
export function parseShopTicket(raw: unknown): ShopTicket | null {
  const t = raw as Record<string, unknown> | null;
  if (typeof t !== "object" || t === null) return null;
  if (!isUuid(t.operationId) || !isUuid(t.groupId) || !isUuid(t.planId) || !isDay(t.today) || !minor(t.version) || t.version < 0) return null;
  const request = parseShopRequest(t.request, t.version);
  if (request === null) return null;
  return { operationId: t.operationId.toLowerCase(), groupId: t.groupId.toLowerCase(), planId: t.planId.toLowerCase(), version: t.version, today: t.today, request };
}

/** Whether two checkouts are the same, whatever order their items or people were listed in. */
export function sameShop(a: ShopRequest, b: ShopRequest): boolean {
  const canonical = (r: ShopRequest) => JSON.stringify({
    ...r,
    tickedIds: [...r.tickedIds].map((i) => i.toLowerCase()).sort(),
    weights: r.weights && Object.entries(r.weights).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
  }, Object.keys(r).sort());
  return canonical(a) === canonical(b);
}

/** Whether a draft is the one a checkout was made from: its total, how it's paid, its budget and its items. */
export function shopDraftMatches(currency: string, draft: ShopDraft, request: ShopRequest): boolean {
  return amountOf(currency, draft.amount) === request.amountMinor && draft.paidAs === request.mode && draft.budgetId === request.budgetId && sameSet(draft.tickedIds, request.tickedIds);
}

// The shop's state -------------------------------------------------------------------------------------------------------

/**
 * Everything Done shopping shows, as one value: the form and what's wrong with it, the review being confirmed, whether it
 * went without an answer (`pending`: then it's only ever sent again as it was), what's on its way and what was recorded.
 */
export type ShopState = {
  draft: ShopDraft | null;
  errors: Partial<Record<ShopField, string>>;
  message: string | null;
  review: { view: ShopReview; draft: ShopDraft } | null;
  pending: boolean;
  busy: "checking" | "sending" | null;
  saved: string | null;
};

export type ShopEvent =
  | { type: "open" }
  | { type: "close" }
  | { type: "change"; patch: Partial<Pick<ShopDraft, "amount" | "paidAs" | "budgetId">> }
  | { type: "share"; memberId: string; text: string }
  | { type: "check" }
  | { type: "checked"; draft: ShopDraft; result: ShopCheck | Extract<ShopReviewed, { ok: false }> }
  | { type: "edit" }
  | { type: "send" }
  | { type: "sent"; result: ShopOutcome }
  | { type: "leave" };

export const idleShop = (): ShopState => ({ draft: null, errors: {}, message: null, review: null, pending: false, busy: null, saved: null });

/** The next state. Nothing changes under something on its way, and a shop that went unanswered can't be edited away. */
export function shopReducer(state: ShopState, event: ShopEvent): ShopState {
  const locked = state.busy !== null;
  switch (event.type) {
    case "open":
      if (locked || state.draft) return state;
      return { ...idleShop(), draft: newShop() };
    case "close":
      if (locked || state.pending) return state;
      return idleShop();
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
      if (state.busy === "sending" || state.pending || !state.draft) return state;
      const base = { ...state, busy: null, draft: event.draft };
      const r = event.result;
      if (r.ok) return { ...base, errors: {}, message: null, review: { view: r.review, draft: event.draft } };
      if ("gone" in r && r.gone) return idleShop();
      const field = r.field ?? null;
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
      // Left unanswered once they've checked the list: like leaving the page, nothing more is sent.
      if (locked || !state.pending) return state;
      return idleShop();
    case "sent": {
      if (state.busy !== "sending") return state;
      const base = { ...state, busy: null };
      const r = event.result;
      switch (r.kind) {
        case "done": return { ...idleShop(), saved: r.message };
        case "uncertain": return { ...base, pending: true, message: r.message };
        case "unsent": return { ...base, message: r.message };
        case "stale":
        case "refused": return { ...base, review: null, pending: false, message: r.message };
        case "gone": return idleShop();
      }
    }
  }
}
