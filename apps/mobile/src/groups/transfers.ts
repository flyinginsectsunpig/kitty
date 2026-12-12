import type { BalancesDto, Schemas } from "@kitty/api-client";

export type Transfer = Schemas["TransferDto"] & { currency: string };

/** The payments that settle the group: mine first, then ones I'm owed, then everyone else's. */
export function sortedTransfers(b: BalancesDto, meId: string): Transfer[] {
  const rank = (t: Transfer) => (t.fromMemberId === meId ? 0 : t.toMemberId === meId ? 1 : 2);
  return b.currencies.flatMap((c) => c.transfers.map((t) => ({ ...t, currency: c.currency }))).sort((x, y) => rank(x) - rank(y));
}

const same = (t: Transfer) => `${t.currency}-${t.fromMemberId}-${t.toMemberId}-${t.amountMinor}`;

/**
 * Names a payment's card. A card records one payment however often it's retried, so the same payment coming round again
 * after it was paid needs a new card: `paidBefore` counts, by key, how often each was paid while this screen is open.
 */
export function transferKey(t: Transfer, paidBefore: Readonly<Record<string, number>>): string {
  const first = `${same(t)}-0`;
  return `${same(t)}-${paidBefore[first] ?? 0}`;
}
