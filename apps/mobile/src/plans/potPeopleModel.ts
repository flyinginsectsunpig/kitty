import type { DetailContext, Fact } from "./planActions";

/**
 * Phase 5 §8.4: who put what into a pot, read back from the very plan details the screen already holds. Type-only imports
 * and money passed in, so plain Node can load this file as is. Nothing is read or sent for it.
 *
 * The ledger keeps every entry of a pot with the action it was recorded with, reversed ones flagged, and its figures are
 * those entries summed (PlanningEndpoints.Amounts, PlanWriter.HeldBy and Credited):
 * - A pot one holder keeps (a collection): each `deposit` is its actor's money, taken in by the holder (its member). A
 *   `refund` is the holder giving money back to its member, which lowers what that member has in, never the holder's. A
 *   `spend` is only ever the holder's. What's in is held by the holder: deposits less refunds and spending.
 * - A pot each person keeps their own part of (savings): each `contribute`, `withdraw` and `spend` is its actor's own, and
 *   each person holds what they put in less what they took out or spent.
 * - A `pledge` is a promise, never money: a newer one replaces (reverses) the last. A `reverse` entry carries no amount;
 *   the entry it undoes is flagged reversed and counts for nothing.
 *
 * The ledger's own figures stay the headline. A breakdown is only shown when the entries add up to exactly those figures
 * (what's in, what's pledged, what's to go, and the caller's part of an ask); anything unknown, missing or contradictory
 * withholds it, and says so, rather than show a split that can't be backed. The same figures, person by person (potFunds),
 * are what money given back or taken out is held to (potReturnModel.ts), so nothing is offered against a history that doesn't add up.
 */

/** @kitty/money's formatter, passed in. */
export type PotMoney = { format(minor: number, currency: string): string };

export const POT_PEOPLE_MESSAGES = {
  heading: "Who put in what",
  withheld: "Who put in what can't be shown: this pot's history doesn't add up to its figures. The figures above are Kitty's own.",
  unknown: "Who put in what can't be shown for this pot. The figures above are Kitty's own.",
  empty: "Nothing put in yet.",
  former: "A former member",
} as const;

export type PotPerson = {
  id: string;
  /** "You", their name, or a former member. */
  name: string;
  former: boolean;
  lines: string[];
  /** The name and every line, read out as one. */
  label: string;
};

export type PotPeopleView =
  | {
      kind: "breakdown";
      custody: "holder" | "members";
      /** Everyone's money in, back out and spent, down to what's held now and by whom. Empty when nothing was ever put in. */
      summary: Fact[];
      /** The group's people now, in its order, then anyone no longer in it whose money is in the history. */
      people: PotPerson[];
      /** Said when there's nothing to break down. */
      note: string | null;
    }
  | { kind: "withheld"; message: string };

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

/** Whether someone in the history has left the group: listed as former (DetailContext.formerIds), or not listed at all. */
const formerIn = (ctx: DetailContext) => {
  const gone = new Set(ctx.formerIds ?? []);
  const listed = new Set(ctx.members.map((m) => m.id));
  return (id: string) => gone.has(id) || !listed.has(id);
};

/** Money entries each kind of pot takes, by the ledger's rules; any other kind of entry there is one this can't account for. */
const MONEY = {
  holder: ["deposit", "refund", "spend", "pledge"],
  members: ["contribute", "withdraw", "spend", "pledge"],
} as const;
/** Entries on a pot that move no money: making it, renaming, closing, stopping, and reversing (its entry has no amount). */
const QUIET = new Set(["collection", "goal", "rename", "cancel", "stop", "reverse"]);

type Tally = { in: number; back: number; out: number; spent: number; pledged: number };

/**
 * One person's entries in a pot, summed, and what the ledger makes of them: `credited` is money they have in a pot one
 * holder keeps (PlanWriter.Credited: put in less refunded, what an ask and a refund are held to), `holds` what they hold
 * of a pot each person keeps (PlanWriter.HeldBy: put in less taken out and spent). Each is 0 in the other kind of pot.
 */
export type PotShare = Readonly<Tally & { credited: number; holds: number }>;

/** A pot's money as its history accounts for it, at the version it was read: only ever made when it matches the ledger's figures exactly. */
export type PotFunds = {
  planId: string;
  version: number;
  custody: "holder" | "members";
  holderId: string | null;
  /** What's in the pot: the ledger's own figure, which the history adds up to. */
  held: number;
  /** What each person is asked to put in, in a pot one holder keeps; otherwise null. */
  ask: number | null;
  totals: Readonly<Tally>;
  /** Everyone with an entry, in the order they first appear. */
  people: ReadonlyMap<string, PotShare>;
};

/**
 * `ctx`'s pot's money, person by person, from its history; null for anything but a pot. Withheld, with why, when the
 * plan's entries don't account for its figures exactly: what's in, what's pledged, what's to go, and the caller's part of an ask.
 */
export function potFunds(ctx: DetailContext): PotFunds | { withheld: string } | null {
  const p = ctx.plan;
  if (p.kind !== "pot") return null;
  const custody = p.custody === "holder" || p.custody === "members" ? p.custody : null;
  if (custody === null) return { withheld: POT_PEOPLE_MESSAGES.unknown };
  const holderId = custody === "holder" && typeof p.holderId === "string" && p.holderId !== "" ? p.holderId : null;
  if (custody === "holder" && holderId === null) return { withheld: POT_PEOPLE_MESSAGES.unknown };
  const withheld = { withheld: POT_PEOPLE_MESSAGES.withheld };
  const former = formerIn(ctx);

  // Oldest first (the ledger lists newest first), so anyone no longer in the group is listed as they first appear.
  const tallies = new Map<string, Tally>();
  const tally = (id: string) => {
    const t = tallies.get(id) ?? { in: 0, back: 0, out: 0, spent: 0, pledged: 0 };
    tallies.set(id, t);
    return t;
  };
  for (const e of [...ctx.activity].reverse()) {
    if (e.itemId !== p.id) continue; // another plan's: not this one's history
    if (typeof e.action !== "string" || typeof e.actorId !== "string" || e.actorId === "") return withheld;
    if (QUIET.has(e.action)) continue;
    if (!(MONEY[custody] as readonly string[]).includes(e.action)) return withheld;
    if (typeof e.reversed !== "boolean") return withheld;
    if (e.reversed) continue;
    if (!minor(e.amountMinor) || e.amountMinor <= 0) return withheld;
    const amount = e.amountMinor;
    switch (e.action) {
      case "deposit":
        // The payer's money, taken in by the holder.
        if (e.memberId != null && e.memberId !== holderId) return withheld;
        tally(e.actorId).in += amount;
        break;
      case "contribute":
        tally(e.actorId).in += amount;
        break;
      case "refund":
        // The holder pays it; it comes off what its recipient has in.
        if (e.actorId !== holderId || typeof e.memberId !== "string" || e.memberId === "") return withheld;
        tally(e.memberId).back += amount;
        break;
      case "withdraw":
        tally(e.actorId).out += amount;
        break;
      case "spend":
        if (custody === "holder" && e.actorId !== holderId) return withheld;
        tally(e.actorId).spent += amount;
        break;
      case "pledge":
        // A former member's promise no longer counts, as the ledger's pledged figure leaves it out.
        if (!former(e.actorId)) tally(e.actorId).pledged += amount;
        break;
    }
  }

  const all = [...tallies.values()];
  const sum = (f: (t: Tally) => number) => all.reduce((total, t) => total + f(t), 0);
  const [putIn, back, out, spent, pledged] = [sum((t) => t.in), sum((t) => t.back), sum((t) => t.out), sum((t) => t.spent), sum((t) => t.pledged)];
  if (![putIn, back, out, spent, pledged].every(minor)) return withheld;
  const counted = (t: Tally) => (custody === "holder" ? t.in - t.back : t.in - t.out);
  const holds = (t: Tally) => counted(t) - t.spent;
  if (all.some((t) => counted(t) < 0 || (custody === "members" && holds(t) < 0))) return withheld;

  // The ledger's figures, exactly: what's in, what's pledged, what's to go.
  const held = custody === "holder" ? putIn - back - spent : putIn - out - spent;
  if (!minor(p.usedMinor) || held !== p.usedMinor || held < 0) return withheld;
  if (!minor(p.pledgedMinor) || pledged !== p.pledgedMinor) return withheld;
  const target = minor(p.targetMinor) && p.targetMinor > 0 ? p.targetMinor : null;
  if (target !== null && p.remainingMinor !== target - (custody === "holder" ? putIn - back : held)) return withheld;

  // An ask is met only by money a member has in (Credited), so only a pot one holder keeps has one to break down; the
  // caller's own part left is the ledger's, and has to agree.
  const ask = custody === "holder" && minor(p.askPerMemberMinor) && p.askPerMemberMinor > 0 ? p.askPerMemberMinor : null;
  const credited = (id: string) => {
    const t = tallies.get(id);
    return t ? t.in - t.back : 0;
  };
  if (ask !== null && p.askLeftMinor !== Math.max(0, ask - credited(ctx.meId))) return withheld;

  const people = new Map<string, PotShare>();
  for (const [id, t] of tallies) {
    people.set(id, Object.freeze({ ...t, credited: custody === "holder" ? counted(t) : 0, holds: custody === "members" ? holds(t) : 0 }));
  }
  return {
    planId: p.id, version: ctx.version, custody, holderId, held, ask,
    totals: Object.freeze({ in: putIn, back, out, spent, pledged }), people,
  };
}

/**
 * Who put what into `ctx`'s pot, and who holds what's in it now; null for anything but a pot. Withheld, with why, when the
 * plan's entries don't account for its figures exactly (potFunds).
 */
export function potPeople(ctx: DetailContext, money: PotMoney): PotPeopleView | null {
  const funds = potFunds(ctx);
  if (funds === null) return null;
  if ("withheld" in funds) return { kind: "withheld", message: funds.withheld };
  const p = ctx.plan;
  const { custody, holderId, held, ask, people: tallies } = funds;
  const { in: putIn, back, out, spent, pledged } = funds.totals;
  const counted = (t: Tally) => (custody === "holder" ? t.in - t.back : t.in - t.out);
  const holds = (t: Tally) => counted(t) - t.spent;

  const show = (amount: number) => {
    try {
      return money.format(amount, ctx.currency);
    } catch {
      return `${amount} ${ctx.currency} minor units`;
    }
  };

  const former = formerIn(ctx);
  const nameOf = (id: string, name: string) => (id === ctx.meId ? "You" : name.trim() || "A member");
  const listed = [
    ...ctx.members.filter((m) => !former(m.id)).map((m) => ({ id: m.id, name: nameOf(m.id, m.name), former: false })),
    ...[...tallies.keys(), ...(holderId === null ? [] : [holderId])]
      .filter((id, i, ids) => former(id) && ids.indexOf(id) === i)
      .map((id) => ({ id, name: POT_PEOPLE_MESSAGES.former, former: true })),
  ];
  // A closed pot asks nothing more of anyone.
  const asking = p.closed ? null : ask;

  const linesOf = (id: string, former: boolean): string[] => {
    const t = tallies.get(id) ?? { in: 0, back: 0, out: 0, spent: 0, pledged: 0 };
    const lines: string[] = [];
    if (custody === "holder") {
      if (t.back > 0) lines.push(`Put in ${show(t.in)}, ${show(t.back)} refunded: ${show(counted(t))} net`);
      else if (t.in > 0) lines.push(`Put in ${show(t.in)}`);
      if (id === holderId) {
        if (t.spent > 0) lines.push(`Spent ${show(t.spent)} from it`);
        lines.push(held > 0 ? `Holds the ${show(held)} in the pot` : "Holds the pot's money: none in it now");
      }
    } else {
      if (t.out > 0) lines.push(`Put in ${show(t.in)}, took out ${show(t.out)}: ${show(counted(t))} net`);
      else if (t.in > 0) lines.push(`Put in ${show(t.in)}`);
      if (t.spent > 0) lines.push(`Spent ${show(t.spent)} from it`);
      if (t.in > 0) lines.push(holds(t) > 0 ? `Holds ${show(holds(t))} of the pot's money` : "Holds none of the pot's money now");
    }
    if (t.pledged > 0) lines.push(`Pledged ${show(t.pledged)}: a promise, not money in the pot`);
    if (asking !== null && !former) {
      const left = Math.max(0, asking - counted(t));
      lines.push(left > 0 ? `${show(left)} of the ${show(asking)} asked still to put in` : `All of the ${show(asking)} asked is in`);
    }
    return lines.length > 0 ? lines : ["Nothing put in yet"];
  };

  // Money only ever leaves once it's in, so nothing in means nothing moved: no sums to show, and nobody to list unless
  // there's a pledge or an ask to say.
  const empty = putIn === 0;
  const people = empty && pledged === 0 && asking === null
    ? []
    : listed.map(({ id, name, former }) => {
        const lines = linesOf(id, former);
        return { id, name, former, lines, label: `${name}: ${lines.join(". ")}.` };
      });

  const keeper = holderId === null ? null : holderId === ctx.meId ? "you"
    : (!former(holderId) && ctx.members.find((m) => m.id === holderId)?.name.trim()) || "a former member";
  const summary: Fact[] = empty
    ? []
    : [
        { label: "Put in by everyone", value: show(putIn) },
        ...(back > 0 ? [{ label: "Refunded", value: show(back) }] : []),
        ...(out > 0 ? [{ label: "Taken out", value: show(out) }] : []),
        ...(spent > 0 ? [{ label: "Spent from it", value: show(spent) }] : []),
        custody === "holder"
          ? { label: `Held now, by ${keeper}`, value: show(held) }
          : { label: "Held now, by whoever put it in", value: show(held) },
      ];

  return { kind: "breakdown", custody, summary, people, note: empty ? POT_PEOPLE_MESSAGES.empty : null };
}
