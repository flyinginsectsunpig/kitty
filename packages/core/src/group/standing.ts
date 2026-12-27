import type { BalancesDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";

export type Tone = "owes" | "owed";
export type StandingKind = "owe" | "owed" | "mixed" | "square" | "allSquare" | "nothing";

/** Where I stand in a group, in the words and figures the Overview shows. */
export type Standing = {
  kind: StandingKind;
  /** The big line; two or more for "mixed"; none when square or nothing. */
  lines: { label: string; amount: string; tone: Tone }[];
  title: string | null;
  /** The quiet line under the amount: who it's from, and any other currency. */
  under: string | null;
  /** What the pinned bar shows once the big amount has scrolled away. */
  small: { text: string; tone: Tone | "square" } | null;
  spoken: string;
};

type Names = (memberId: string) => string;

export function standing({ balances, baseCurrency, meId, nameOf, hasExpenses }: { balances: BalancesDto; baseCurrency: string; meId: string; nameOf: Names; hasExpenses: boolean }): Standing {
  const nets = balances.currencies
    .map((c) => ({ currency: c.currency, net: c.members.find((m) => m.memberId === meId)?.netMinor ?? 0 }))
    .filter((n) => n.net !== 0)
    .sort((a, b) => Number(b.currency === baseCurrency) - Number(a.currency === baseCurrency));
  const money = (n: { currency: string; net: number }) => formatMoney(Math.abs(n.net), n.currency);

  if (nets.length === 0) {
    const othersOwe = balances.currencies.some((c) => c.members.some((m) => m.netMinor !== 0));
    if (!othersOwe && !hasExpenses && balances.currencies.length === 0)
      return { kind: "nothing", lines: [], title: "Nothing to split yet", under: null, small: null, spoken: "Your balance: nothing to split yet" };
    return {
      kind: othersOwe ? "square" : "allSquare",
      lines: [],
      title: othersOwe ? "You're square" : "Everyone's square",
      under: null,
      small: { text: "Square", tone: "square" },
      spoken: "Your balance: settled up",
    };
  }

  const owed = nets.filter((n) => n.net > 0);
  const owing = nets.filter((n) => n.net < 0);
  const big = nets[0]!;
  const tone = (n: { net: number }): Tone => (n.net > 0 ? "owed" : "owes");
  const small = { text: money(big), tone: tone(big) };

  if (owed.length > 0 && owing.length > 0)
    return {
      kind: "mixed",
      lines: nets.map((n) => ({ label: n.net > 0 ? "You're owed" : "You owe", amount: money(n), tone: tone(n) })),
      title: null,
      under: null,
      small,
      spoken: `Your balance: you're owed ${owed.map(money).join(" and ")}, you owe ${owing.map(money).join(" and ")}`,
    };

  const owe = owing.length > 0;
  const transfers = balances.currencies.flatMap((c) => c.transfers);
  const people = [...new Set(owe ? transfers.filter((t) => t.fromMemberId === meId).map((t) => t.toMemberId) : transfers.filter((t) => t.toMemberId === meId).map((t) => t.fromMemberId))];
  const from = owe || people.length === 0 ? null : people.length === 1 ? `from ${nameOf(people[0]!)}` : `from ${people.length} people`;
  const others = nets.length > 1 ? `and ${nets.slice(1).map(money).join(" and ")}` : null;
  return {
    kind: owe ? "owe" : "owed",
    lines: [{ label: owe ? (people.length === 1 ? `You owe ${nameOf(people[0]!)}` : "You owe") : "You're owed", amount: money(big), tone: tone(big) }],
    title: null,
    under: [from, others].filter(Boolean).join(" · ") || null,
    small,
    spoken: `Your balance: ${owe ? "you owe" : "you're owed"} ${nets.map(money).join(" and ")}`,
  };
}

/** `name` is whose face goes beside the row: whoever isn't me, or the one who owes. */
export type DebtRow = { key: string; name: string; text: string; amount: string };

/** Who owes whom, by the fewest payments: mine first, then what's owed to me, then the rest. My only payment is the headline already. */
export function debtRows({ balances, meId, nameOf, standing: s }: { balances: BalancesDto; meId: string; nameOf: Names; standing: Standing }): DebtRow[] {
  const all = balances.currencies.flatMap((c) => c.transfers.map((t) => ({ ...t, currency: c.currency })));
  const paying = all.filter((t) => t.fromMemberId === meId);
  const receiving = all.filter((t) => t.toMemberId === meId);
  const rest = all.filter((t) => t.fromMemberId !== meId && t.toMemberId !== meId);
  const mine = [...paying, ...receiving];
  const said = mine.length === 1 && (s.kind === "owe" || s.kind === "owed");
  return [...(said ? [] : mine), ...rest].map((t) => {
    const [from, to] = [nameOf(t.fromMemberId), nameOf(t.toMemberId)];
    return {
      key: `${t.currency}:${t.fromMemberId}:${t.toMemberId}`,
      name: t.fromMemberId === meId ? to : from,
      text: t.fromMemberId === meId ? `You owe ${to}` : t.toMemberId === meId ? `${from} owes you` : `${from} owes ${to}`,
      amount: formatMoney(t.amountMinor, t.currency),
    };
  });
}
