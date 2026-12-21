import type { GroupDto } from "@kitty/api-client";
import type { ListCheckout, PlanFailure, PlanResourceDetail, PlanResourceList, PlanWrite } from "@kitty/core";

/**
 * Phase 4: finishing a shop from a list, as one checkout request to the ledger. Type-only imports and money passed in,
 * so plain Node can load this file as is.
 *
 * Only what is ticked on the ledger goes, for the total the shopper typed or read off the slip and confirmed, paid one of
 * three ways: split with the group by its default (everyone, equal weights), from a pot the shopper holds, or in a
 * household as the shopper's own. The ledger makes the expense, counts it against budgets and takes the ticked items off
 * in one transaction; nothing here adds up prices or budgets, and nothing is queued for later.
 *
 * A request whose answer never came may have landed. It stays frozen with its operation ID and is only ever sent again
 * as it was, so the ledger records it at most once; a new request is made only after a definite answer.
 */

/** @kitty/money, passed in: parse what was typed, show an amount, and write one in a box. */
export type CheckoutMoney = {
  parse(text: string, currency: string): number | null;
  format(minor: number, currency: string): string;
  box(minor: number, currency: string): string;
};

export type CheckoutItem = { id: string; label: string };
export type CheckoutPerson = { id: string; name: string };
/** A pot the shopper holds, with what it holds now. */
export type CheckoutPot = { id: string; title: string; heldMinor: number };

/** What the shop is checked against: the list, its group and its pots, as the ledger showed them at `version`. */
export type CheckoutContext = {
  version: number;
  title: string;
  currency: string;
  meId: string;
  household: boolean;
  /** Ticked on the ledger, in list order: exactly what leaves the list. */
  items: CheckoutItem[];
  /** Unticked items, which stay. */
  keeping: number;
  members: CheckoutPerson[];
  pots: CheckoutPot[];
};

export type Destination = { kind: "split" } | { kind: "household" } | { kind: "pot"; potId: string };

/** The form as typed. `scannedMinor` is a total read off the slip: it must be `reviewed` before it can be used. */
export type CheckoutDraft = { amount: string; scannedMinor: number | null; reviewed: boolean; destination: Destination; date: string };

/** The checkout body as it will be sent, less the operation ID the write adds. */
export type CheckoutRequest = Omit<ListCheckout, "id">;

/** Everything the shopper confirms before anything is sent, and the request it becomes. */
export type CheckoutReview = {
  request: CheckoutRequest;
  amountText: string;
  items: CheckoutItem[];
  keeping: number;
  destination: string;
  /** Who pays whom: never a debt for a pot or a household shop. */
  owing: string;
};

export const MESSAGES = {
  offline: "Finishing a shop needs a connection.",
  waiting: "Wait for your ticks to sync before finishing the shop.",
  nothing: "Tick what you bought before finishing the shop.",
  stale: "The list changed. Check what's ticked and confirm again.",
  currency: "This group's currency changed. Close this and open it again.",
  amount: "Enter the total you paid.",
  review: "Check the total read from the slip, then tick that you have.",
  household: "Only a household can record a shop as yours alone.",
  pot: "Choose a pot you hold.",
  uncertain: "Kitty didn't confirm the shop. It may already be recorded: try again to send the very same shop (never recorded twice), or check the list.",
  busy: "Still recording the shop. Try again in a moment.",
} as const;

const label = (text: string, quantity: number | null) => (quantity !== null && quantity > 1 ? `${text} × ${quantity}` : text);
const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);

/**
 * The shop's context from fresh reads of the list, the group and its plans, or why there is none: `gone` when the list
 * or the shopper's place in the group is gone, `currency` when the list and the group disagree on it.
 */
export function checkoutContext(detail: PlanResourceDetail, group: GroupDto, plans: PlanResourceList): CheckoutContext | { problem: "gone" | "currency" } {
  if (detail.plan.kind !== "list" || detail.plan.closed) return { problem: "gone" };
  const meId = detail.meId;
  if (!group.members.some((m) => m.id === meId)) return { problem: "gone" };
  if (detail.currency.trim() !== group.baseCurrency.trim()) return { problem: "currency" };
  const items = [...(detail.items ?? [])].sort((a, b) => a.position - b.position);
  return {
    version: detail.version,
    title: detail.plan.title,
    currency: group.baseCurrency.trim(),
    meId,
    household: group.kind === "household",
    items: items.filter((i) => i.ticked).map((i) => ({ id: i.id, label: label(i.text, i.quantity) })),
    keeping: items.filter((i) => !i.ticked).length,
    members: group.members.map((m) => ({ id: m.id, name: m.id === meId ? "you" : m.displayName })),
    // The ledger's rule for paying from a pot: its holder, up to what it holds. Savings each member holds aren't offered.
    pots: plans.plans
      .filter((p) => p.kind === "pot" && !p.closed && p.custody === "holder" && p.holderId === meId && p.usedMinor > 0)
      .map((p) => ({ id: p.id, title: p.title, heldMinor: p.usedMinor })),
  };
}

/** What the list screen knows before the shop opens or goes: null when it may, or why not. */
export function blocked(gate: { connected: boolean; waitingTicks: number; ticked: number }): string | null {
  if (!gate.connected) return MESSAGES.offline;
  if (gate.waitingTicks > 0) return MESSAGES.waiting;
  if (gate.ticked === 0) return MESSAGES.nothing;
  return null;
}

/** A new form: no amount yet, split by the group's default, dated `today`. */
export function newDraft(today: string): CheckoutDraft {
  return { amount: "", scannedMinor: null, reviewed: false, destination: { kind: "split" }, date: today };
}

/** A total read off the slip goes in the box, still to be checked: editing it afterwards keeps that so. */
export function withScan(draft: CheckoutDraft, totalMinor: number, currency: string, money: CheckoutMoney): CheckoutDraft {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) return draft;
  return { ...draft, amount: money.box(totalMinor, currency), scannedMinor: totalMinor, reviewed: false };
}

/** The review the shopper confirms, or what to fix first. */
export function review(ctx: CheckoutContext, draft: CheckoutDraft, money: CheckoutMoney): CheckoutReview | { error: string } {
  if (ctx.items.length === 0) return { error: MESSAGES.nothing };
  const amountMinor = money.parse(draft.amount, ctx.currency);
  if (amountMinor === null || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { error: MESSAGES.amount };
  if (draft.scannedMinor !== null && !draft.reviewed) return { error: MESSAGES.review };
  const amountText = money.format(amountMinor, ctx.currency);
  const base = { version: ctx.version, amountMinor, date: draft.date, tickedIds: ctx.items.map((i) => i.id), budgetId: null, note: null };
  const shown = { amountText, items: ctx.items, keeping: ctx.keeping };

  switch (draft.destination.kind) {
    case "split": {
      const weights = Object.fromEntries(ctx.members.map((m) => [m.id, 1]));
      const others = ctx.members.filter((m) => m.id !== ctx.meId);
      return {
        ...shown,
        request: { ...base, mode: "split", weights, potId: null },
        destination: `Split equally between ${names(ctx.members.map((m) => m.name))}`,
        owing: others.length === 0 ? "You paid. Nobody owes anything." : "You paid. Everyone else owes you an equal share.",
      };
    }
    case "household":
      if (!ctx.household) return { error: MESSAGES.household };
      return { ...shown, request: { ...base, mode: "household", weights: null, potId: null }, destination: "Household · I paid", owing: "Yours alone. Nobody owes anything." };
    case "pot": {
      const potId = draft.destination.potId;
      const pot = ctx.pots.find((p) => p.id === potId);
      if (!pot) return { error: MESSAGES.pot };
      if (amountMinor > pot.heldMinor) return { error: `${pot.title} holds ${money.format(pot.heldMinor, ctx.currency)}. Choose another way to pay.` };
      return { ...shown, request: { ...base, mode: "pot", weights: null, potId }, destination: `From ${pot.title}`, owing: "Paid from the pot. Nobody owes anything." };
    }
  }
}

/** A new shop is checked against the list on screen: if that moved on, the shopper confirms again. */
export function stale(shop: CheckoutReview, shownVersion: number): boolean {
  return shownVersion !== shop.request.version;
}

export type CheckoutOutcome =
  | { kind: "done"; detail: PlanResourceDetail; review: CheckoutReview }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not recorded: the list changed first. */
  | { kind: "stale"; message: string }
  /** Not recorded: the list or the group is gone for this user. */
  | { kind: "gone" }
  /** Not recorded: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string };

type Failure = { kind?: PlanFailure; status?: number; code?: string; message?: string };

function outcome(e: unknown): Exclude<CheckoutOutcome, { kind: "done" | "offline" }> {
  const f = (typeof e === "object" && e !== null ? e : {}) as Failure;
  switch (f.kind) {
    case "conflict":
      return f.code === "request_in_progress" ? { kind: "uncertain", message: MESSAGES.busy } : { kind: "stale", message: MESSAGES.stale };
    case "forbidden":
    case "not-found":
      return { kind: "gone" };
    case "http":
      // Only the ledger checking the shop and refusing it is definite. A 2xx without a body or the server failing may
      // have committed, and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
      if (f.status === 400 || f.status === 422) return { kind: "refused", message: f.message ?? "Kitty couldn't record the shop." };
      return { kind: "uncertain", message: MESSAGES.uncertain };
    default:
      return { kind: "uncertain", message: MESSAGES.uncertain };
  }
}

/**
 * Sends shops: one at a time, and a shop without a definite answer only ever again as it was. `start` builds the
 * write (planResources.checkout), `online` says whether to send at all.
 */
export function createCheckoutSubmitter(deps: { start(request: CheckoutRequest): PlanWrite; online(): boolean }) {
  if (typeof deps?.start !== "function" || typeof deps.online !== "function") throw new TypeError("A checkout needs a way to send and to know it's online.");
  let frozen: { write: PlanWrite; review: CheckoutReview } | null = null;
  let out: Promise<CheckoutOutcome> | null = null;

  function send(write: PlanWrite, shop: CheckoutReview): Promise<CheckoutOutcome> {
    const answer = write.send().then(
      (detail): CheckoutOutcome => {
        frozen = null;
        return { kind: "done", detail, review: shop };
      },
      (e): CheckoutOutcome => {
        const result = outcome(e);
        if (result.kind !== "uncertain") frozen = null;
        return result;
      },
    ).finally(() => {
      out = null;
    });
    out = answer;
    return answer;
  }

  return {
    /** The shop sent without a definite answer, if any: until it has one, nothing else can be sent. */
    get pending(): CheckoutReview | null {
      return frozen?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed shop. A second tap while it's out gets the same answer; with a shop pending it's refused. */
    submit(shop: CheckoutReview): Promise<CheckoutOutcome> {
      if (out) return out;
      if (frozen) throw new Error("A shop is still waiting for an answer: send it again as it was.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      const write = deps.start(shop.request);
      frozen = { write, review: shop }; // kept before it goes, so a lost answer can only be retried
      return send(write, shop);
    },
    /** Sends the pending shop again: the same body and operation ID. */
    retry(): Promise<CheckoutOutcome> {
      if (out) return out;
      if (!frozen) throw new Error("There's no shop waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      return send(frozen.write, frozen.review);
    },
  };
}

export type CheckoutSubmitter = ReturnType<typeof createCheckoutSubmitter>;
