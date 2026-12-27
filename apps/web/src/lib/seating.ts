import type { BalancesDto } from "@kitty/api-client";
import { sortedTransfers } from "@kitty/core";
import { formatMoney } from "@kitty/money";

/**
 * Who has a seat, me first. The other `folded` people share one place: "everyone" opens into seats for them, "more" means there isn't
 * room for that. With nobody folded away there's no such place.
 */
export type Seating = { seats: string[]; folded: number; label: "everyone" | "more" | null };

/** Square with everyone, nobody goes first, so this many have a seat before the rest share one. */
const UP_TO = 7;

/**
 * `room` is how many places the table has, the shared one included. `open`: the shared place was clicked. `all`: everyone's needed, as
 * while an expense is being added.
 */
export function seating({ memberIds, meId, balances, baseCurrency, room, open, all }: {
  memberIds: string[];
  meId: string;
  balances: BalancesDto;
  baseCurrency: string;
  room: number;
  open: boolean;
  all: boolean;
}): Seating {
  const others = memberIds.filter((id) => id !== meId);
  const near = settlingWith(balances, meId, baseCurrency).filter((id) => others.includes(id));
  const order = [meId, ...near, ...others.filter((id) => !near.includes(id))];
  const count = order.length;

  let wanted = open || all ? count : near.length > 0 ? 1 + near.length : count <= UP_TO ? count : UP_TO - 1;
  if (count - wanted < 2) wanted = count; // a place for "+1" may as well be that person's
  if (wanted === count && count <= room) return { seats: order, folded: 0, label: null };

  const most = Math.max(1, room - 1);
  const shown = Math.min(wanted, most);
  const opened = count <= room ? count : most;
  return { seats: order.slice(0, shown), folded: count - shown, label: opened > shown ? "everyone" : "more" };
}

/** The people I have a payment with, biggest first: those in the group's own currency, then each other currency's. Amounts in two are never compared. */
function settlingWith(balances: BalancesDto, meId: string, baseCurrency: string): string[] {
  const mine = sortedTransfers(balances, meId).filter((t) => t.fromMemberId === meId || t.toMemberId === meId);
  const currencies = [baseCurrency, ...balances.currencies.map((c) => c.currency).filter((c) => c !== baseCurrency)];
  mine.sort((a, b) => currencies.indexOf(a.currency) - currencies.indexOf(b.currency) || b.amountMinor - a.amountMinor);
  return [...new Set(mine.map((t) => (t.fromMemberId === meId ? t.toMemberId : t.fromMemberId)))];
}

/** The words under a name at the table, and whether they say owing or owed. "plain" is neither, or both. */
export type SeatTag = { text: string; tone: "owes" | "owed" | "plain" };

/** What someone owes or is owed in all, the group's own currency first; nothing when they're square. */
export function balanceTag({ balances, memberId, meId, baseCurrency }: { balances: BalancesDto; memberId: string; meId: string; baseCurrency: string }): SeatTag | undefined {
  const nets = balances.currencies
    .map((c) => ({ currency: c.currency, net: c.members.find((m) => m.memberId === memberId)?.netMinor ?? 0 }))
    .filter((n) => n.net !== 0)
    .sort((a, b) => Number(b.currency === baseCurrency) - Number(a.currency === baseCurrency));
  const part = (tone: "owes" | "owed") => {
    const amounts = nets.filter((n) => n.net > 0 === (tone === "owed")).map((n) => formatMoney(Math.abs(n.net), n.currency));
    if (amounts.length === 0) return null;
    const verb = memberId === meId ? { owes: "owe", owed: "are owed" } : { owes: "owes", owed: "is owed" };
    return { text: `${verb[tone]} ${amounts.join(" and ")}`, tone };
  };
  const first = nets[0];
  if (!first) return undefined;
  const parts = (first.net > 0 ? (["owed", "owes"] as const) : (["owes", "owed"] as const)).map(part).filter((p) => p !== null);
  return parts.length === 1 ? parts[0] : { text: parts.map((p) => p.text).join(", "), tone: "plain" };
}
