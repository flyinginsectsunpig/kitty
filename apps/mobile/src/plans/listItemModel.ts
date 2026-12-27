import type { ListItemAdd, PlanResourceDetail } from "@kitty/core";

/**
 * Phase 5: what goes with an item on a shared list besides its words: an optional quantity and rough price when it's
 * added, and who added it and that price when the ledger shows the list. Type-only imports and money passed in, so plain
 * Node can load this file as is.
 *
 * A rough price is only ever a guess shown beside an item: it's never a payment, never counted in a shop (a shop's total
 * is what was paid, typed at checkout) and never kept on the phone. Who added an item and its price are only shown from
 * the ledger's own answer, online: the phone's copy of a list keeps neither (ListScreen), and nothing here is stored.
 */

/** @kitty/money, passed in. Either may throw for a currency it doesn't know. */
export type ItemMoney = { parse(text: string, currency: string): number | null; format(minor: number, currency: string): string };

/** The ledger's limits on an added item (PlanWriter.ChangeItems): its words, its quantity and its rough price. */
export const MAX_ITEM_TEXT = 120;
export const MAX_QUANTITY = 9999;
/** The ledger's expense limit (SplitCalculator.MaxTotalMinor), which a rough price is held to. */
export const MAX_PRICE_MINOR = 10_000_000_000;

export const ITEM_MESSAGES = {
  text: `Enter an item up to ${MAX_ITEM_TEXT} characters.`,
  quantity: `Enter a quantity from 1 to ${MAX_QUANTITY}, or leave it empty.`,
  price: "Enter a rough price of zero or more within the expense limit, or leave it empty.",
  estimate: "A rough price is only a guess to plan with: nothing is paid or owed for it.",
} as const;

/** The add form as typed; quantity and price empty when not given. */
export type ItemDraft = { text: string; quantity: string; price: string };

/** What an add sends, less the list's version and the operation ID: a quantity or price only when one was given. */
export type ItemAdd = Pick<ListItemAdd, "text" | "quantity" | "estimatedPriceMinor">;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

/**
 * The add to send for `draft`, or what to fix first. `key` is the same for the same words, quantity and price, so a retry
 * of what was typed resends the very write that went before, and anything changed is a new one.
 */
export function itemAdd(draft: ItemDraft, currency: string, money: ItemMoney): { add: ItemAdd; key: string } | { error: string } {
  const text = draft.text.trim();
  if (text.length === 0 || text.length > MAX_ITEM_TEXT) return { error: ITEM_MESSAGES.text };

  const typedQuantity = draft.quantity.trim();
  let quantity: number | null = null;
  if (typedQuantity !== "") {
    quantity = /^\d{1,4}$/.test(typedQuantity) ? Number(typedQuantity) : 0;
    if (quantity < 1 || quantity > MAX_QUANTITY) return { error: ITEM_MESSAGES.quantity };
  }

  const typedPrice = draft.price.trim();
  let price: number | null = null;
  if (typedPrice !== "") {
    try {
      price = money.parse(typedPrice, currency);
    } catch {
      price = null;
    }
    if (price === null || !minor(price) || price < 0 || price > MAX_PRICE_MINOR) return { error: ITEM_MESSAGES.price };
  }

  // Only what was given goes: a plain add is just its words, as it always was.
  const add: ItemAdd = { text, ...(quantity === null ? {} : { quantity }), ...(price === null ? {} : { estimatedPriceMinor: price }) };
  return { add, key: JSON.stringify([text, quantity, price]) };
}

/** One item's rough price and who added it, as the ledger said; null where it said nothing usable. */
export type ItemFacts = { priceMinor: number | null; addedById: string | null };

/** What the ledger said about a list's items beyond their words, at one read: kept in memory only, never on the phone. */
export type ListFacts = { currency: string; meId: string; items: ReadonlyMap<string, ItemFacts> };

/** The facts from the ledger's answer for a list. */
export function listFacts(detail: PlanResourceDetail): ListFacts {
  const items = new Map<string, ItemFacts>();
  for (const i of detail.items ?? []) {
    const price = i.estimatedPriceMinor;
    items.set(i.id, {
      priceMinor: minor(price) && price >= 0 ? price : null,
      addedById: typeof i.addedById === "string" && i.addedById.trim() !== "" ? i.addedById : null,
    });
  }
  return { currency: typeof detail.currency === "string" ? detail.currency.trim() : "", meId: detail.meId, items };
}

/** Whether saying who added the items needs the group's names: only when someone other than the caller added one. */
export function needsNames(facts: ListFacts | null): boolean {
  return facts !== null && [...facts.items.values()].some((f) => f.addedById !== null && f.addedById !== facts.meId);
}

/**
 * What's said under an item: "About R 29,99 · Added by Bob". `names` is the group's members by ID, or null while it isn't
 * known: then only the caller's own items say who added them. Someone no longer in the group is a former member. Null
 * when there's nothing to say.
 */
export function factsLine(facts: ListFacts | null, itemId: string, names: ReadonlyMap<string, string> | null, money: ItemMoney): string | null {
  const f = facts?.items.get(itemId);
  if (!facts || !f) return null;
  let price: string | null = null;
  if (f.priceMinor !== null) {
    try {
      price = `About ${money.format(f.priceMinor, facts.currency)}`;
    } catch {
      price = null; // a currency the app can't show: no price rather than a guess
    }
  }
  const by = f.addedById === null ? null
    : f.addedById === facts.meId ? "Added by you"
    : names === null ? null
    : `Added by ${names.get(f.addedById)?.trim() || "a former member"}`;
  const line = [price, by].filter(Boolean).join(" · ");
  return line === "" ? null : line;
}
