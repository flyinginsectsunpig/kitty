import type { ActionMoney, ActionRequest, ActionReview, DetailContext, PlanPerson } from "./planActions";
import type { PotFunds } from "./potPeopleModel";

/**
 * Phase 5: money back out of a pot, by PlanWriter's rules, from the very plan details the screen already holds. Type-only
 * imports, and money and the pot's funds (potPeopleModel's potFunds, for the same details) passed in, so plain Node can
 * load this file as is.
 * - A pot one holder keeps: only its holder gives money back (a refund), to someone in the group with money in it, up to
 *   what they have in (Credited) and never more than is in the pot.
 * - A pot each person keeps their own part of: anyone takes out (a withdrawal) or spends (a new purchase, never linked to
 *   an expense) what they hold of it (HeldBy), and no more.
 * Nothing is offered on a closed pot, or on one whose history doesn't add up to its figures: what someone has in or holds
 * is only ever the history's, matched to the ledger's figures exactly. Each is only recorded: Kitty moves no money, no
 * expense is made and nobody owes anything. The review is an ActionReview, sent by planActions' submitter, so it's one
 * write at a time with every other money action, and one without an answer only ever goes again as it was.
 */

export type ReturnKind = "refund" | "withdraw" | "spend";

export const RETURN_NAMES: Record<ReturnKind, string> = { refund: "Give money back", withdraw: "Take money out", spend: "Spend from my part" };
const AMOUNT_LABELS: Record<ReturnKind, string> = { refund: "Amount to give back", withdraw: "Amount to take out", spend: "Amount spent" };

export const RETURN_MESSAGES = {
  withheld: "Giving money back and taking it out aren't offered: this pot's history doesn't add up to its figures.",
  recipient: "Choose who gets the money back.",
  amount: "Enter an amount more than zero.",
  closed: "This plan is closed: nothing more can be added or paid.",
  unavailable: "That can't be done on this pot.",
  recipients: "Who gets it back?",
} as const;

/** The form as typed: `memberId` is who a refund goes to, never picked for the person. */
export type ReturnDraft = { kind: ReturnKind; amount: string; memberId: string | null };

export function newReturnDraft(kind: ReturnKind): ReturnDraft {
  return { kind, amount: "", memberId: null };
}

/** Someone the holder may give money back to: what they have in, and the most that can go to them now. */
export type Recipient = { id: string; name: string; creditedMinor: number; maxMinor: number };

type Funds = PotFunds | { withheld: string } | null;
type Money = Pick<ActionMoney, "parse" | "format">;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);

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

const nameOf = (ctx: DetailContext, m: PlanPerson) => (m.id === ctx.meId ? "You" : m.name.trim() || "A member");

/**
 * Who the caller, holding an open pot one holder keeps, may give money back to: everyone in the group now with money in
 * it, the caller included, in the group's order. Nobody no longer in the group: they can't be named for certain.
 */
export function recipientsFor(ctx: DetailContext, funds: Funds): Recipient[] {
  const f = fundsOf(ctx, funds);
  const p = ctx.plan;
  if (f === null || p.kind !== "pot" || p.closed || f.custody !== "holder" || f.holderId !== ctx.meId || f.held <= 0) return [];
  return ctx.members.flatMap((m) => {
    const credited = f.people.get(m.id)?.credited ?? 0;
    return credited > 0 ? [{ id: m.id, name: nameOf(ctx, m), creditedMinor: credited, maxMinor: Math.min(credited, f.held) }] : [];
  });
}

/** What the caller holds of a pot each person keeps, by its history; 0 for anything else. */
function mine(ctx: DetailContext, f: PotFunds): number {
  return f.custody === "members" ? f.people.get(ctx.meId)?.holds ?? 0 : 0;
}

/** Money the caller may take back out of this pot, by the ledger's rules: nothing on a closed pot or a history that doesn't add up. */
export function returnsFor(ctx: DetailContext, funds: Funds): ReturnKind[] {
  const f = fundsOf(ctx, funds);
  if (f === null || ctx.plan.kind !== "pot" || ctx.plan.closed) return [];
  if (f.custody === "holder") return recipientsFor(ctx, f).length > 0 ? ["refund"] : [];
  return mine(ctx, f) > 0 ? ["withdraw", "spend"] : [];
}

/**
 * Whether money back out is held back only because the history doesn't add up: an open pot with money in, that the
 * caller holds or each person keeps. Said so, rather than leave the caller wondering where it went.
 */
export function returnsWithheld(ctx: DetailContext, funds: Funds): boolean {
  const p = ctx.plan;
  if (p.kind !== "pot" || p.closed || !minor(p.usedMinor) || p.usedMinor <= 0 || fundsOf(ctx, funds) !== null) return false;
  return p.custody === "members" || (p.custody === "holder" && p.holderId === ctx.meId);
}

/** What the form says before anything is typed: its heading, the limits, and for a refund who can get money back. */
export type ReturnForm = {
  heading: string;
  amountLabel: string;
  limits: string[];
  recipients: { id: string; label: string }[] | null;
};

export function returnForm(ctx: DetailContext, funds: Funds, draft: ReturnDraft, money: Money): ReturnForm {
  const show = shower(ctx, money);
  const f = fundsOf(ctx, funds);
  const base = { heading: RETURN_NAMES[draft.kind], amountLabel: AMOUNT_LABELS[draft.kind] };
  if (f === null) return { ...base, limits: [], recipients: null };
  if (draft.kind === "refund") {
    const recipients = recipientsFor(ctx, f);
    const picked = recipients.find((r) => r.id === draft.memberId);
    return {
      ...base,
      limits: [
        `You hold ${show(f.held)} for the pot. Give back up to what someone has in, and no more than is in the pot.`,
        ...(picked ? [`Up to ${show(picked.maxMinor)} to ${picked.id === ctx.meId ? "you" : picked.name}.`] : []),
        "Kitty only records it: hand the money over yourself.",
      ],
      recipients: recipients.map((r) => ({ id: r.id, label: `${r.name} · ${show(r.creditedMinor)} in` })),
    };
  }
  const held = mine(ctx, f);
  return {
    ...base,
    limits: [`You hold ${show(held)} of the pot's money. ${draft.kind === "withdraw" ? "Take out" : "Spend"} up to that.`, "Kitty only records it: no money moves."],
    recipients: null,
  };
}

/**
 * The review the person confirms, or what to fix first, against the pot as `ctx` and `funds` show it. `today`
 * (YYYY-MM-DD) dates it. Every figure is the history's, matched to the ledger's: what's left in the pot and to whom,
 * and what's still to go.
 */
export function returnReview(ctx: DetailContext, funds: Funds, draft: ReturnDraft, money: Money, today: string): ActionReview | { error: string } {
  const p = ctx.plan;
  const f = fundsOf(ctx, funds);
  if (f === null || !returnsFor(ctx, f).includes(draft.kind)) return { error: p.closed ? RETURN_MESSAGES.closed : RETURN_MESSAGES.unavailable };
  const show = shower(ctx, money);
  const recipients = draft.kind === "refund" ? recipientsFor(ctx, f) : [];
  const to = recipients.find((r) => r.id === draft.memberId);
  if (draft.kind === "refund" && to === undefined) return { error: RETURN_MESSAGES.recipient };
  const parsed = money.parse(draft.amount, ctx.currency);
  if (parsed === null || !minor(parsed) || parsed <= 0) return { error: RETURN_MESSAGES.amount };
  const amountMinor = parsed;
  const amountText = show(amountMinor);
  const title = p.title.trim() || "the pot";
  const target = minor(p.targetMinor) && p.targetMinor > 0 ? p.targetMinor : null;
  // potFunds only stands when what's to go is the ledger's, exactly; money out puts it back to go.
  const toGo = target === null || !minor(p.remainingMinor) ? null : `To go for the goal of ${show(target)} will be ${show(p.remainingMinor + amountMinor)}.`;
  const left = f.held - amountMinor;
  const inPot = left === 0 ? "Nothing will be left in the pot." : `${show(left)} will be left in the pot.`;
  const done = (request: ActionRequest, heading: string, consequences: string[], recipient?: PlanPerson): ActionReview => ({
    planId: p.id, request, currency: ctx.currency, amountMinor, amountText, heading, consequences, shares: null,
    ...(recipient ? { recipient } : {}),
    summary: [`Check before saving: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, ...consequences].join(" "),
  });

  if (draft.kind === "refund") {
    const r = to!;
    const self = r.id === ctx.meId;
    if (amountMinor > r.creditedMinor) return { error: `${self ? "You have" : `${r.name} has`} ${show(r.creditedMinor)} in. Give back up to that.` };
    if (amountMinor > f.held) return { error: `The pot has ${show(f.held)} in it. Give back up to that.` };
    const after = r.creditedMinor - amountMinor;
    const ask = f.ask === null ? null : Math.max(0, f.ask - after);
    const person = ctx.members.find((m) => m.id === r.id)!;
    return done(
      { kind: "refund", body: { version: ctx.version, memberId: r.id, amountMinor, date: today, note: null } },
      `Give ${amountText} back to ${self ? "yourself" : r.name} from ${title}`,
      [
        self
          ? `This records that you took ${amountText} of your own money back out of the money you hold for the pot.`
          : `This records that you gave ${r.name} ${amountText} back from the money you hold for the pot.`,
        `${self ? "Your" : `${r.name}'s`} money in goes from ${show(r.creditedMinor)} to ${show(after)}.`,
        inPot,
        ...(toGo ? [toGo] : []),
        ...(ask === null ? [] : [ask > 0 ? `${self ? "You" : r.name} will have ${show(ask)} of the ${show(f.ask!)} asked still to put in.` : `All of the ${show(f.ask!)} asked stays in.`]),
        self
          ? "Kitty moves no money: no expense is recorded and nobody owes anything."
          : `Kitty moves no money: hand it to ${r.name} yourself. No expense is recorded and nobody owes anything.`,
      ],
      { id: person.id, name: person.name },
    );
  }

  const held = mine(ctx, f);
  const verb = draft.kind === "withdraw" ? "Take out" : "Spend";
  if (amountMinor > held) return { error: `You hold ${show(held)}. ${verb} up to that.` };
  const yours = held === amountMinor
    ? `You hold ${show(held)} of the pot's money: this ${draft.kind === "withdraw" ? "takes out" : "spends"} all of it.`
    : `You hold ${show(held)} of the pot's money: ${show(held - amountMinor)} of it will be left yours.`;
  if (draft.kind === "withdraw") {
    return done(
      { kind: "withdraw", body: { version: ctx.version, amountMinor, date: today, note: null } },
      `Take ${amountText} out of ${title}`,
      [yours, inPot, ...(toGo ? [toGo] : []), "This records that you took your own money back. Kitty moves no money: no expense is recorded and nobody owes anything."],
    );
  }
  return done(
    // A new purchase from what the caller holds: never linked to an expense, so nobody is put in debt.
    { kind: "spend", body: { version: ctx.version, amountMinor, date: today, note: null, expenseId: null, pooled: true } },
    `Spend ${amountText} from your part of ${title}`,
    [
      yours, inPot, ...(toGo ? [toGo] : []),
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      ...(minor(p.pledgedMinor) && p.pledgedMinor > 0 ? [`Pledges (${show(p.pledgedMinor)}) aren't money in the pot, so they can't be spent.`] : []),
    ],
  );
}
