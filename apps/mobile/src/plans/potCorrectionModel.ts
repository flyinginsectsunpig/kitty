import type { ActionMoney, ActionReview, DetailContext, PlanEvent, PlanPerson } from "./planActions";
import type { PotFunds } from "./potPeopleModel";

/**
 * Phase 5: correcting a pot's history by reversing one entry, by PlanWriter's rules (ReverseAsync), from the very plan
 * details the screen already holds. Type-only imports, and money and the pot's funds (potPeopleModel's potFunds, for the
 * same details) passed in, so plain Node can load this file as is.
 *
 * Only the person who recorded an entry may reverse it, and only while it stands (not reversed already) and moved money:
 * - A pot one holder keeps: their own deposit, and, as its holder, a refund they gave or spending from it.
 * - A pot each person keeps their own part of: their own contribution, withdrawal or spending.
 * The reversal names the entry by its ID. The entry stays in the history, flagged reversed; Kitty moves no money, and an
 * expense a spend was linked to stays as it is. Pledges aren't offered: they're never money, and a new one replaces the last.
 *
 * Nothing is offered on a closed pot, or on one whose history doesn't add up to its figures. An entry something later
 * depends on (money since spent, given back or taken out of it, or a reversal that would take the pot past its goal) is
 * listed with what to reverse first, never offered. Anything this can't account for exactly (an entry seen twice, one
 * whose date isn't real, a refund to someone no longer in the group, a savings pot with no goal) isn't listed at all.
 * The review is an ActionReview, sent by planActions' submitter, so it's one write at a time with every other money action,
 * and one without an answer only ever goes again as it was.
 */

export const CORRECTION_NAME = "Correct an entry";

export const CORRECTION_MESSAGES = {
  intro: "Reverse an entry you recorded by mistake. It stays in the history, marked reversed, and Kitty moves no money.",
  entries: "Which entry?",
  pick: "Choose the entry to reverse.",
  withheld: "Correcting entries isn't offered: this pot's history doesn't add up to its figures.",
  closed: "This plan is closed: its history can't be corrected.",
  unavailable: "That entry can't be reversed now.",
  blockedHeading: "Can't be reversed yet",
  kept: "The entry stays in the history, marked reversed. Kitty moves no money: no expense is recorded and nobody owes anything.",
  linked: "It's linked to an expense, which stays as it is: reversing this doesn't change or delete it.",
} as const;

/** The ledger's limit on any amount (SplitCalculator.MaxTotalMinor): what a pot with no goal can take. */
const MAX_TOTAL = 10_000_000_000;

/** Entries each kind of pot lets their recorder reverse here. */
const KINDS = {
  holder: ["deposit", "refund", "spend"],
  members: ["contribute", "withdraw", "spend"],
} as const;
export type CorrectionKind = (typeof KINDS)[keyof typeof KINDS][number];

/** One of the caller's own entries, as the picker lists it. */
export type Correction = {
  id: string;
  kind: CorrectionKind;
  amountMinor: number;
  /** As recorded, YYYY-MM-DD. */
  date: string;
  /** "You added R 1000,00 · 5 Dec 2026": shown and read out. */
  label: string;
  /** What depends on it and has to be reversed first, or null when it can be reversed now. */
  blocked: string | null;
};

type Funds = PotFunds | { withheld: string } | null;
type Money = Pick<ActionMoney, "format">;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "5 Dec 2026", or null when it isn't a real YYYY-MM-DD date (planActions' dayText, kept here so this imports only types). */
function dayOf(date: unknown): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  const real = Number(m[3]) >= 1 && Number(m[3]) <= new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return month && real ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

/** The funds when they're this plan's, at the version on screen, and add up; otherwise null. */
function fundsOf(ctx: DetailContext, funds: Funds): PotFunds | null {
  if (funds === null || "withheld" in funds) return null;
  return funds.planId === ctx.plan.id && funds.version === ctx.version ? funds : null;
}

function shower(ctx: DetailContext, money: Money) {
  return (amount: number) => {
    try {
      return money.format(amount, ctx.currency);
    } catch {
      return `${amount} ${ctx.currency} minor units`;
    }
  };
}

/** An entry of the caller's that can be accounted for exactly, with who it names. */
type Found = { e: PlanEvent; kind: CorrectionKind; amount: number; date: string; day: string; linked: boolean; to: PlanPerson | null };

/** The caller's own standing money entries on this pot that this can account for exactly, newest first. */
function found(ctx: DetailContext, f: PotFunds): Found[] {
  const p = ctx.plan;
  if (p.kind !== "pot" || p.closed) return [];
  // A pot each keeps always has a goal; without one, what a reversal may put back can't be checked.
  if (f.custody === "members" && !(minor(p.targetMinor) && p.targetMinor > 0)) return [];
  const seen = new Map<unknown, number>();
  for (const e of ctx.activity) seen.set(e.id, (seen.get(e.id) ?? 0) + 1);
  const kinds = KINDS[f.custody] as readonly string[];
  return ctx.activity.flatMap((e): Found[] => {
    if (e.itemId !== p.id || e.reversed !== false || e.actorId !== ctx.meId || !kinds.includes(e.action)) return [];
    // Named exactly by its ID: one that isn't, or is listed twice, could be the wrong one.
    if (typeof e.id !== "string" || e.id.trim() === "" || seen.get(e.id) !== 1) return [];
    if (!minor(e.amountMinor) || e.amountMinor <= 0 || e.amountMinor > MAX_TOTAL) return [];
    const day = dayOf(e.date);
    if (day === null) return [];
    // Only a spend may name an expense it was linked to; anything else naming one isn't understood.
    const linked = typeof e.sourceId === "string" && e.sourceId !== "";
    if (e.sourceId !== null && !(linked && e.action === "spend")) return [];
    let to: PlanPerson | null = null;
    if (e.action === "refund") {
      to = ctx.members.find((m) => m.id === e.memberId) ?? null;
      if (to === null) return []; // someone no longer in the group can't be named for certain
    }
    return [{ e, kind: e.action as CorrectionKind, amount: e.amountMinor, date: e.date, day, linked, to }];
  });
}

/** What the pot comes to once `x` no longer counts, and what (if anything) stops it. */
type After = {
  heldBefore: number;
  heldAfter: number;
  /** What's to go, before and after; null with no goal, or where it doesn't change. */
  toGo: { target: number; before: number; after: number } | null;
  /** The one person whose money in (a pot one holder keeps) or holding (a pot each keeps) changes, if any. */
  person: { id: string; before: number; after: number } | null;
  /** Their part of an ask still to put in, after. */
  askLeft: number | null;
  blocked: string | null;
};

function after(ctx: DetailContext, f: PotFunds, x: Found, show: (n: number) => string): After {
  const p = ctx.plan;
  const target = minor(p.targetMinor) && p.targetMinor > 0 ? p.targetMinor : null;
  const share = (id: string) => f.people.get(id) ?? { in: 0, back: 0, out: 0, spent: 0, pledged: 0, credited: 0, holds: 0 };
  const { in: putIn, back, spent } = f.totals;
  const amount = x.amount;
  const past = (n: number) => (target === null ? "Reversing it would put more in the pot than Kitty's limit." : `Reversing it would put more in the pot than its goal of ${show(target)}.`);

  if (f.custody === "holder") {
    // PlanWriter: what's in (deposits less refunds) stays within the goal and covers what was spent, and the recorder's own credit stays whole.
    const cap = target ?? MAX_TOTAL;
    const netBefore = putIn - back;
    const netAfter = x.kind === "deposit" ? netBefore - amount : x.kind === "refund" ? netBefore + amount : netBefore;
    const spentAfter = x.kind === "spend" ? spent - amount : spent;
    const heldAfter = netAfter - spentAfter;
    const whose = x.kind === "deposit" ? ctx.meId : x.kind === "refund" ? x.to!.id : null;
    const person = whose === null ? null : {
      id: whose, before: share(whose).credited, after: share(whose).credited + (x.kind === "deposit" ? -amount : amount),
    };
    let blocked: string | null = null;
    if (person !== null && person.after < 0) blocked = "Money was given back to you from it since. Reverse that refund first.";
    else if (heldAfter < 0) blocked = "Reversing it would leave less than nothing in the pot: money spent or given back since depends on it. Reverse that first.";
    else if (netAfter > cap) blocked = past(netAfter);
    return {
      heldBefore: f.held, heldAfter,
      toGo: target === null || netAfter === netBefore ? null : { target, before: target - netBefore, after: target - netAfter },
      person,
      askLeft: person === null || f.ask === null ? null : Math.max(0, f.ask - person.after),
      blocked,
    };
  }

  // PlanWriter: what the recorder holds stays whole, and everything held stays within the goal.
  const mine = share(ctx.meId).holds;
  const change = x.kind === "contribute" ? -amount : amount;
  const heldAfter = f.held + change;
  let blocked: string | null = null;
  if (mine + change < 0) blocked = "You've taken out or spent some of it since. Reverse that first.";
  else if (heldAfter > target!) blocked = past(heldAfter);
  return {
    heldBefore: f.held, heldAfter,
    toGo: { target: target!, before: target! - f.held, after: target! - heldAfter },
    person: { id: ctx.meId, before: mine, after: mine + change },
    askLeft: null,
    blocked,
  };
}

/** What the caller did, as a sentence starts: "You added R 1000,00". */
function what(ctx: DetailContext, x: Found, amountText: string): string {
  switch (x.kind) {
    case "deposit":
    case "contribute":
      return `You added ${amountText}`;
    case "refund":
      return `You gave ${amountText} back to ${x.to!.id === ctx.meId ? "yourself" : x.to!.name}`;
    case "spend":
      return x.linked ? `You spent ${amountText} from it, linked to an expense` : `You spent ${amountText} from it`;
    case "withdraw":
      return `You took out ${amountText}`;
  }
}

/**
 * The caller's own entries on `ctx`'s pot they may reverse, newest first, each with what stops it if anything does.
 * Empty on anything but an open pot whose history adds up to its figures, at the version on screen.
 */
export function correctionsFor(ctx: DetailContext, funds: Funds, money: Money): Correction[] {
  const f = fundsOf(ctx, funds);
  if (f === null) return [];
  const show = shower(ctx, money);
  return found(ctx, f).map((x) => ({
    id: x.e.id,
    kind: x.kind,
    amountMinor: x.amount,
    date: x.date,
    label: `${what(ctx, x, show(x.amount))} · ${x.day}`,
    blocked: after(ctx, f, x, show).blocked,
  }));
}

/**
 * Whether correcting is held back only because the history doesn't add up: an open pot where the caller has an entry
 * of their own that would otherwise be listed. Said so, rather than leave them wondering where it went.
 */
export function correctionsWithheld(ctx: DetailContext, funds: Funds): boolean {
  const p = ctx.plan;
  if (p.kind !== "pot" || p.closed || fundsOf(ctx, funds) !== null) return false;
  const kinds = p.custody === "holder" || p.custody === "members" ? (KINDS[p.custody] as readonly string[]) : [];
  return ctx.activity.some((e) => e.itemId === p.id && e.reversed === false && e.actorId === ctx.meId && kinds.includes(e.action));
}

/**
 * The review the person confirms for reversing `entryId`, or what to fix first, against the pot as `ctx` and `funds`
 * show it: the entry as recorded (its date, amount and what it was), who it affects, and the pot's figures after,
 * exactly. Nothing is offered for an entry something depends on.
 */
export function correctionReview(ctx: DetailContext, funds: Funds, entryId: string | null, money: Money): ActionReview | { error: string } {
  const p = ctx.plan;
  if (p.kind === "pot" && p.closed) return { error: CORRECTION_MESSAGES.closed };
  const f = fundsOf(ctx, funds);
  if (f === null) return { error: CORRECTION_MESSAGES.unavailable };
  if (entryId === null) return { error: CORRECTION_MESSAGES.pick };
  const x = found(ctx, f).find((c) => c.e.id === entryId);
  if (x === undefined) return { error: CORRECTION_MESSAGES.unavailable };
  const show = shower(ctx, money);
  const a = after(ctx, f, x, show);
  if (a.blocked !== null) return { error: a.blocked };

  const amountText = show(x.amount);
  const title = p.title.trim() || "the pot";
  const holderName = f.holderId === ctx.meId ? "you" : ctx.members.find((m) => m.id === f.holderId)?.name ?? "a former member";
  const self = x.to?.id === ctx.meId;
  const toName = x.to === null ? "" : self ? "yourself" : x.to.name;
  const inPot = `In the pot goes from ${show(a.heldBefore)} to ${show(a.heldAfter)}.`;
  const toGo = a.toGo === null ? [] : [`To go for the goal of ${show(a.toGo.target)} goes from ${show(a.toGo.before)} to ${show(a.toGo.after)}.`];
  const linked = x.linked ? [CORRECTION_MESSAGES.linked] : [];
  // Every entry but a holder's spend changes one person's money in or holding.
  const moves = () => `goes from ${show(a.person!.before)} to ${show(a.person!.after)}.`;
  const asked = (who: string) =>
    a.askLeft === null || f.ask === null ? [] : [a.askLeft > 0 ? `${who} will have ${show(a.askLeft)} of the ${show(f.ask)} asked still to put in.` : `All of the ${show(f.ask)} asked stays in.`];

  const [heading, consequences] = ((): [string, string[]] => {
    switch (x.kind) {
      case "deposit":
        return [`Reverse the ${amountText} you added on ${x.day}`, [
          `On ${x.day} you recorded adding ${amountText} to ${title}, ${f.holderId === ctx.meId ? "which you hold" : `for ${holderName} to hold`}.`,
          f.holderId === ctx.meId ? "It affects only you." : `It affects you and ${holderName}, who holds the pot.`,
          `Your money in ${moves()}`,
          inPot, ...toGo, ...asked("You"),
        ]];
      case "refund":
        return [`Reverse the ${amountText} you gave back to ${toName} on ${x.day}`, [
          `On ${x.day} you recorded giving ${amountText} back to ${toName} from the money you hold for ${title}.`,
          self ? "It affects only you." : `It affects you and ${x.to!.name}.`,
          `${self ? "Your" : `${x.to!.name}'s`} money in ${moves()}`,
          inPot, ...toGo, ...asked(self ? "You" : x.to!.name),
        ]];
      case "spend":
        if (f.custody === "holder") {
          return [`Reverse the ${amountText} you spent on ${x.day}`, [
            `On ${x.day} you recorded spending ${amountText} from the money you hold for ${title}.`,
            "It affects only you.", inPot, ...linked,
          ]];
        }
        return [`Reverse the ${amountText} you spent on ${x.day}`, [
          `On ${x.day} you recorded spending ${amountText} from your part of ${title}.`,
          "It affects only you.", `What you hold ${moves()}`, inPot, ...toGo, ...linked,
        ]];
      case "contribute":
        return [`Reverse the ${amountText} you added on ${x.day}`, [
          `On ${x.day} you recorded adding ${amountText} of your own to ${title}.`,
          "It affects only you.", `What you hold ${moves()}`, inPot, ...toGo,
        ]];
      case "withdraw":
        return [`Reverse the ${amountText} you took out on ${x.day}`, [
          `On ${x.day} you recorded taking ${amountText} out of ${title}.`,
          "It affects only you.", `What you hold ${moves()}`, inPot, ...toGo,
        ]];
    }
  })();
  const all = [...consequences, CORRECTION_MESSAGES.kept];
  return {
    planId: p.id,
    request: { kind: "reverse", body: { version: ctx.version, entryId: x.e.id, note: null } },
    currency: ctx.currency,
    amountMinor: x.amount,
    amountText,
    heading,
    consequences: all,
    shares: null,
    // Whose money in a reversed refund gives back: if they leave or are renamed before it's confirmed, it's confirmed again.
    ...(x.to === null ? {} : { recipient: { id: x.to.id, name: x.to.name } }),
    summary: [`Check before saving: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, ...all].join(" "),
  };
}
