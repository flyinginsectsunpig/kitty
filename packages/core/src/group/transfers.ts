import type { BalancesDto, Schemas } from "@kitty/api-client";

export type Transfer = Schemas["TransferDto"] & { currency: string };

/** The payments that settle the group: mine first, then ones I'm owed, then everyone else's. */
export function sortedTransfers(b: BalancesDto, meId: string): Transfer[] {
  const rank = (t: Transfer) => (t.fromMemberId === meId ? 0 : t.toMemberId === meId ? 1 : 2);
  return b.currencies.flatMap((c) => c.transfers.map((t) => ({ ...t, currency: c.currency }))).sort((x, y) => rank(x) - rank(y));
}

const same = (x: Transfer, y: Transfer) =>
  x.currency === y.currency && x.fromMemberId === y.fromMemberId && x.toMemberId === y.toMemberId && x.amountMinor === y.amountMinor;

/**
 * Names a payment's card. A card records one payment however often it's retried, so the same payment coming round again
 * after it was paid or refused needs a card of its own. Its suggestion version is left out: a card outlives a change that
 * leaves its payment as it was.
 */
export const transferKey = (t: Transfer, timesTried: number) => `${t.currency}-${t.fromMemberId}-${t.toMemberId}-${t.amountMinor}-${timesTried}`;

/** A payment recorded while the screen is open. Its card stays where it was, being stamped, until `done`. */
export type Paid = { transfer: Transfer; key: string; settlementId: string; at: number; seen: BalancesDto; done: boolean };
export type PayCard = { transfer: Transfer; key: string; stamped: boolean };
/** A payment the ledger wouldn't record because the balances on screen were out of date. */
export type Refused = Pick<Paid, "transfer" | "seen">;

/**
 * The cards to show: what's still to pay, with the ones being stamped kept in their places. `seen` is the balances that
 * were on screen when a payment was recorded or refused: they still list it, so it's left out until newer ones arrive.
 */
export function payCards(b: BalancesDto, meId: string, paid: Paid[], refused: Refused[] = []): PayCard[] {
  const tried = [...paid, ...refused];
  const cards = sortedTransfers(b, meId)
    .filter((t) => !tried.some((p) => p.seen === b && same(p.transfer, t)))
    .map((t): PayCard => ({ transfer: t, key: transferKey(t, tried.filter((p) => same(p.transfer, t)).length), stamped: false }));
  for (const p of paid.filter((x) => !x.done).sort((x, y) => x.at - y.at)) cards.splice(p.at, 0, { transfer: p.transfer, key: p.key, stamped: true });
  return cards;
}

/** A card's stamp is done and it's gone: the ones being stamped below it move up. */
export function finish(paid: Paid[], key: string): Paid[] {
  const gone = paid.find((p) => p.key === key);
  if (!gone) return paid;
  return paid.map((p) => (p === gone ? { ...p, done: true } : !p.done && p.at > gone.at ? { ...p, at: p.at - 1 } : p));
}
