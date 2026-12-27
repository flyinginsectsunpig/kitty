import type { GroupDto } from "@kitty/api-client";
import type {
  PlanContribution, PlanFailure, PlanPayment, PlanPledge, PlanRefund, PlanResource, PlanResourceDetail, planResources, PlanReversal, PlanSpend, PlanWithdrawal,
  PlanWrite,
} from "@kitty/core";
import type { SaveSignal } from "./planFeed";

/**
 * Phase 5: a pot's, bill's or budget's details, and the money actions the typed plan routes take on them: adding money to
 * a pot, pledging to one, spending from one its holder keeps, and paying a bill. Type-only imports and money passed in, so
 * plain Node can load this file as is.
 *
 * Every figure is the ledger's, in the group's own currency: nothing here converts, re-adds or guesses. Each action is
 * checked against the ledger's own rules before it's offered, confirmed with its exact amount and what it does to who owes
 * whom, and sent once with its operation ID as the Idempotency-Key. A write whose answer never came may have landed: it
 * stays frozen and only ever goes again as it was. Nothing is queued for later; every action needs a connection.
 *
 * Claiming or releasing a bill, and confirming an estimated bill's total, go through the ledger's /planning command
 * instead (billClaims.ts, billFinalise.ts). Not offered, because the typed plan routes don't take them: recording spending against a budget
 * (that's an expense tagged to it). Money back out of a pot (a holder giving it back, and a person taking out or spending
 * what they hold of a pot each keeps their own part of) is reviewed by potReturnModel.ts, against what the pot's history says
 * each person has, and sent by the same submitter, so it's one write at a time with everything else. Reversing one of the
 * caller's own pot entries is reviewed by potCorrectionModel.ts and sent by it too. A payment or spend linked to a purchase
 * already in the group's expenses is reviewed by linkedPurchaseModel.ts and sent by it too.
 */

/**
 * @kitty/money, passed in: parse what was typed, show an amount, and split a total by share weights as the ledger rounds it
 * (previewSplit by shares: each share floored, then a minor unit each in the ledger's member order).
 */
export type ActionMoney = {
  parse(text: string, currency: string): number | null;
  format(minor: number, currency: string): string;
  split(totalMinor: number, participants: { memberId: string; value: number }[]): { memberId: string; minor: number }[] | { error: string };
};

export type PlanEvent = PlanResourceDetail["activity"][number];
export type PlanPerson = { id: string; name: string };

/** One plan as the ledger showed it at `version`, with its group's people and kind. */
export type DetailContext = {
  groupId: string;
  version: number;
  currency: string;
  /** The month the figures are for, YYYY-MM. */
  month: string;
  meId: string;
  household: boolean;
  /** The household's coordinator as the group read names them, or null. */
  coordinatorId: string | null;
  /** Everyone in the group now, with the caller as "you". */
  members: PlanPerson[];
  /**
   * Members the group still lists who have left it: no account now, yet in this plan's history or holding it, which only a
   * signed-in member can be. Their money stays in a pot's history; their pledges no longer count, as the ledger's don't.
   */
  formerIds?: readonly string[];
  plan: PlanResource;
  activity: PlanEvent[];
  /** Spending in another currency with no rate yet: left out of a budget's figures. */
  missingRates: number;
};

/** The most shares the ledger takes for one person. */
export const MAX_SHARES = 1000;

export const MESSAGES = {
  offline: "Adding, pledging, spending, paying, giving back, taking out and correcting need a connection.",
  gone: "This plan is no longer available.",
  currency: "This group's currency changed. Go back to Plans and open it again.",
  amount: "Enter an amount more than zero.",
  closed: "This plan is closed: nothing more can be added or paid.",
  unavailable: "That can't be done on this plan.",
  household: "Only a household can pay from household money.",
  shares: `Give everyone a whole number of shares, from 1 to ${MAX_SHARES}.`,
  stale: "The plan changed. Check the new figures and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (never saved twice), or refresh to check.",
  busy: "Still saving that. Try again in a moment.",
  missingRates: "Some spending in another currency has no exchange rate yet, so it isn't counted here.",
} as const;

const minor = (v: unknown): v is number => Number.isSafeInteger(v);
const names = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "24 Dec 2026", or null when it isn't a real YYYY-MM-DD date. */
export function dayText(date: string | null | undefined): string | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  const real = m !== null && Number(m[3]) >= 1 && Number(m[3]) <= new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return m && month && real ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

/** "December 2026" for 2026-12, or null. */
function monthText(month: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  const name = m ? FULL_MONTHS[Number(m[2]) - 1] : undefined;
  return m && name ? `${name} ${m[1]}` : null;
}

/** Whole percent of `target` that `used` is: 100 only once it's all there, never rounded up to it. */
function percentOf(used: number, target: number): number {
  if (!minor(used) || !minor(target) || target <= 0 || used <= 0) return 0;
  if (used >= target) return 100;
  return Number((BigInt(used) * BigInt(100)) / BigInt(target));
}

/**
 * A pot's goal, what counts towards it and what's held, by the very rule the feed uses (planFeed.ts potProgress, which
 * this file can't import as a value): a pot one holder keeps counts what was put in net of refunds (the goal less what's
 * to go), and spending lowers only what's held; a pot each person keeps counts what's held. Figures that can't be the
 * ledger's count only what's held. Null without a goal.
 */
function goalOf(p: PlanResource): { target: number; funded: number; held: number } | null {
  if (p.kind !== "pot" || !minor(p.targetMinor) || p.targetMinor <= 0) return null;
  const held = minor(p.usedMinor) ? Math.max(0, p.usedMinor) : 0;
  const net = p.custody === "holder" && minor(p.remainingMinor) ? p.targetMinor - p.remainingMinor : null;
  return { target: p.targetMinor, funded: net !== null && minor(net) && net >= held ? net : held, held };
}

/**
 * The plan's context from fresh reads of it and its group, or why there is none: `gone` when it's a list (which opens on
 * its own screen) or the caller isn't in the group any more, `currency` when the plan and the group disagree on it.
 */
export function detailContext(groupId: string, detail: PlanResourceDetail, group: GroupDto): DetailContext | { problem: "gone" | "currency" } {
  if (typeof groupId !== "string" || groupId.trim() === "") throw new TypeError("A plan's details need its group ID.");
  if (detail.plan.kind === "list") return { problem: "gone" };
  const meId = detail.meId;
  if (!group.members.some((m) => m.id === meId)) return { problem: "gone" };
  if (detail.currency.trim() !== group.baseCurrency.trim()) return { problem: "currency" };
  const activity = detail.activity ?? [];
  // A removed member stays in the group's list with no account, like a placeholder; a placeholder never records anything.
  const recorded = new Set<unknown>([...activity.map((e) => e.actorId), detail.plan.holderId]);
  return {
    groupId,
    version: detail.version,
    currency: detail.currency.trim(),
    month: detail.month,
    meId,
    household: group.kind === "household",
    coordinatorId: typeof group.coordinatorMemberId === "string" ? group.coordinatorMemberId : null,
    members: group.members.map((m) => ({ id: m.id, name: m.id === meId ? "you" : m.displayName })),
    formerIds: group.members.filter((m) => m.isPlaceholder === true && m.id !== meId && recorded.has(m.id)).map((m) => m.id),
    plan: detail.plan,
    activity,
    missingRates: minor(detail.missingRates) ? detail.missingRates : 0,
  };
}

/** Someone by member ID, as a sentence starts: "You", their name, or a former member. */
function who(ctx: DetailContext, memberId: string | null | undefined): string {
  if (memberId === ctx.meId) return "You";
  return ctx.members.find((m) => m.id === memberId)?.name ?? "A former member";
}
const whom = (ctx: DetailContext, memberId: string | null | undefined) => (memberId === ctx.meId ? "you" : who(ctx, memberId));

// Showing --------------------------------------------------------------------------------------------------------------

export type Fact = { label: string; value: string };
export type HistoryLine = { id: string; text: string; date: string | null; reversed: boolean; label: string };

export type DetailView = {
  kind: "pot" | "bill" | "budget";
  title: string;
  status: string;
  /** The figure that matters most, and what it means. */
  headline: { amount: string; note: string };
  /** How far a pot has got, a bill is paid or a budget is spent: 0 to 1 for the bar, and the whole percent read out. */
  progress: { fraction: number; percent: number } | null;
  facts: Fact[];
  notes: string[];
  /** Newest first, as the ledger lists them. */
  history: HistoryLine[];
  /** The title, status and headline, read out as one. */
  label: string;
};

/** An amount in the plan's currency; a currency the app can't show is said as its code and minor units, never guessed at. */
function shower(ctx: DetailContext, money: ActionMoney) {
  return (amount: number) => {
    try {
      return money.format(amount, ctx.currency);
    } catch {
      return `${amount} ${ctx.currency} minor units`;
    }
  };
}

const fraction = (used: number, of: number) => Math.min(1, Math.max(0, used / of));

function historyLine(ctx: DetailContext, e: PlanEvent, show: (n: number) => string): HistoryLine {
  const person = who(ctx, e.actorId);
  const amount = minor(e.amountMinor) && e.amountMinor > 0 ? show(e.amountMinor) : null;
  const what = (() => {
    switch (e.action) {
      case "contribute":
      case "deposit": return amount ? `${person} added ${amount}` : `${person} added money`;
      case "pledge": return amount ? `${person} pledged ${amount}` : `${person} pledged`;
      case "pay": return amount ? `${person} paid ${amount}` : `${person} paid`;
      case "link": return amount ? `${person} linked a payment of ${amount}` : `${person} linked a payment`;
      case "spend": return amount ? `${person} spent ${amount} from it` : `${person} spent from it`;
      case "withdraw": return amount ? `${person} took out ${amount}` : `${person} took money out`;
      case "refund": return `${person} refunded ${amount ?? "money"} to ${whom(ctx, e.memberId)}`;
      case "reverse": return `${person} reversed an entry`;
      case "claim": return `${person} claimed it`;
      case "release": return `${person} released the claim`;
      case "finalise": return amount ? `${person} confirmed the total: ${amount}` : `${person} confirmed the total`;
      case "cancel": return `${person} closed it`;
      case "rename": return `${person} renamed it`;
      default: return `${person} changed it`;
    }
  })();
  const date = dayText(e.date);
  const label = [what, date, e.reversed ? "reversed" : null].filter(Boolean).join(", ");
  return { id: e.id, text: what, date, reversed: e.reversed === true, label };
}

/** What the details screen shows for `ctx`'s plan, on `today` (YYYY-MM-DD). */
export function detailView(ctx: DetailContext, money: ActionMoney, today: string): DetailView {
  const p = ctx.plan;
  const show = shower(ctx, money);
  const title = p.title.trim() || "Untitled plan";
  const history = ctx.activity.map((e) => historyLine(ctx, e, show));
  const view = (kind: DetailView["kind"], status: string, headline: DetailView["headline"], progress: DetailView["progress"], facts: Fact[], notes: string[]): DetailView => ({
    kind, title, status, headline, progress, facts, notes: p.closed && status !== "Paid" ? [...notes, "This plan is closed."] : notes, history,
    label: [title, status, `${headline.amount} ${headline.note}`].join(", "),
  });

  if (p.kind === "pot") {
    // How far it's got towards the goal is the ledger's net put in; what's in the pot is what's held now (goalOf).
    const goal = goalOf(p);
    const target = goal?.target ?? null;
    const percent = goal === null ? null : percentOf(goal.funded, goal.target);
    const toGo = goal === null ? null : Math.max(0, minor(p.remainingMinor) ? p.remainingMinor : goal.target - goal.funded);
    const facts: Fact[] = [{ label: "In the pot", value: show(p.usedMinor) }];
    if (target !== null) facts.push({ label: "Goal", value: show(target) }, { label: "To go", value: toGo! > 0 ? show(toGo!) : "Goal reached" });
    // The date it was started for, as given; a pot is never due, so a date gone by is only said as passed while it's short.
    const by = dayText(p.dueOn);
    if (by !== null) facts.push({ label: "Needed by", value: !p.closed && toGo !== 0 && p.dueOn! < today ? `${by}, passed` : by });
    if (minor(p.pledgedMinor) && p.pledgedMinor > 0) facts.push({ label: "Pledged, not yet in", value: show(p.pledgedMinor) });
    if (minor(p.askPerMemberMinor)) facts.push({ label: "Asked of each person", value: show(p.askPerMemberMinor) });
    if (minor(p.askLeftMinor)) facts.push({ label: "Your part left", value: p.askLeftMinor > 0 ? show(p.askLeftMinor) : "All in" });
    facts.push({ label: "Kept by", value: p.custody === "holder" ? who(ctx, p.holderId) : "Each person keeps what they put in" });
    const reached = goal !== null && goal.funded >= goal.target;
    // Spent by the holder: still counted towards the goal, and no longer in the pot.
    const spent = goal === null ? 0 : goal.funded - goal.held;
    return view(
      "pot",
      p.closed ? "Closed" : reached ? "Goal reached" : "Open",
      goal === null ? { amount: show(p.usedMinor), note: "in the pot" } : { amount: show(goal.funded), note: `of ${show(goal.target)}, ${percent}% funded` },
      goal === null ? null : { fraction: fraction(goal.funded, goal.target), percent: percent! },
      facts,
      spent > 0 ? [`${show(spent)} spent from it still counts towards the goal. ${show(goal!.held)} is held now.`] : [],
    );
  }

  if (p.kind === "bill") {
    const total = minor(p.targetMinor) ? p.targetMinor : null;
    const left = minor(p.remainingMinor) ? Math.max(0, p.remainingMinor) : total === null ? null : Math.max(0, total - p.usedMinor);
    const paid = !p.estimated && left !== null && left <= 0;
    const due = dayText(p.dueOn);
    const overdue = !paid && typeof p.dueOn === "string" && p.dueOn < today;
    const facts: Fact[] = [];
    if (total !== null) facts.push({ label: p.estimated ? "Estimated bill" : "Bill", value: show(total) });
    facts.push({ label: "Paid so far", value: show(p.usedMinor) });
    if (!paid && left !== null) facts.push({ label: "Left to pay", value: show(left) });
    if (due !== null) facts.push({ label: "Due", value: overdue ? `${due}, overdue` : due });
    facts.push({ label: "Claimed by", value: p.claimedBy === null ? "Nobody yet" : who(ctx, p.claimedBy) });
    if (p.monthly) facts.push({ label: "Repeats", value: "Every month" });
    const notes = p.estimated ? ["This bill is an estimate: payments can go past it until its total is confirmed."] : [];
    // Each month of a repeating bill is its own, under the same name: its due date, with the year, says which this is.
    if (p.monthly && due !== null) notes.push(`Each month of this bill is its own. This is the one due ${due}.`);
    return view(
      "bill",
      paid ? "Paid" : p.closed ? "Closed" : overdue ? "Overdue" : "Unpaid",
      paid ? { amount: show(total ?? p.usedMinor), note: "paid" } : { amount: show(left ?? 0), note: "left to pay" },
      total !== null && total > 0 ? { fraction: fraction(p.usedMinor, total), percent: percentOf(p.usedMinor, total) } : null,
      facts,
      notes,
    );
  }

  // A budget: what the ledger counted against it in its period, against its limit.
  const limit = minor(p.targetMinor) && p.targetMinor > 0 ? p.targetMinor : null;
  const left = limit === null ? null : minor(p.remainingMinor) ? p.remainingMinor : limit - p.usedMinor;
  const until = p.budgetPeriod === "until";
  const period = until
    ? [dayText(p.dueOn), dayText(p.budgetEndsOn)].every((d) => d !== null) ? `${dayText(p.dueOn)} to ${dayText(p.budgetEndsOn)}` : "Until its end date"
    : monthText(ctx.month) ?? "This month";
  const facts: Fact[] = [{ label: "Spent", value: show(p.usedMinor) }];
  if (limit !== null) facts.push({ label: "Limit", value: show(limit) });
  if (left !== null) facts.push(left >= 0 ? { label: "Left", value: show(left) } : { label: "Over by", value: show(-left) });
  facts.push({ label: until ? "Runs" : "Month", value: period });
  // Its category and what's counted against it (the tag) are told apart, as the ledger counts them (PlanningEndpoints.ViewAsync).
  const category = capital((typeof p.category === "string" ? p.category.trim() : "") || "other");
  facts.push({ label: "Category", value: category });
  facts.push({
    label: "Counts",
    value: until
      ? `Only spending counted against this budget, up to its end: other ${category} spending isn't included`
      : `${category} spending this month not counted against another budget, ${category} bills and pots paid from shared funds, and anything counted against this budget`,
  });
  return view(
    "budget",
    p.closed ? "Closed" : left !== null && left < 0 ? "Over budget" : "On track",
    left === null ? { amount: show(p.usedMinor), note: "spent" } : left >= 0 ? { amount: show(left), note: `left of ${show(limit!)}` } : { amount: show(-left), note: `over ${show(limit!)}` },
    limit === null ? null : { fraction: fraction(p.usedMinor, limit), percent: percentOf(p.usedMinor, limit) },
    facts,
    ctx.missingRates > 0 ? [MESSAGES.missingRates] : [],
  );
}

// Acting ---------------------------------------------------------------------------------------------------------------

export type ActionKind = "contribute" | "pledge" | "spend" | "pay";
/**
 * How a bill payment is recorded: an expense for the payer alone, one split with the group (a casual group equally; a
 * household by whole shares each person is given, 1 each to start), or household money with no expense.
 */
export type PaidAs = "mine" | "split" | "household";

export const ACTION_NAMES: Record<ActionKind, string> = { contribute: "Add money", pledge: "Pledge", spend: "Spend from the pot", pay: "Record a payment" };
export const PAID_AS_NAMES: Record<PaidAs, string> = { mine: "Just me", split: "Split equally", household: "Household money" };

/** A way to pay as this group offers it: a household's split is by shares. */
export function paidAsName(ctx: DetailContext, paidAs: PaidAs): string {
  return paidAs === "split" && ctx.household ? "Split by shares" : PAID_AS_NAMES[paidAs];
}

/** Room left in a pot with a goal; null for one with none (the ledger caps it at its expense limit). */
function roomOf(p: PlanResource): number | null {
  if (!minor(p.targetMinor) || p.targetMinor <= 0) return null;
  return Math.max(0, minor(p.remainingMinor) ? p.remainingMinor : p.targetMinor - p.usedMinor);
}

/**
 * Money the caller holds for an open pot and may spend: only a pot one holder keeps, only when that's the caller, and
 * only what the ledger says is in it (pledges never are). Null for anyone else, and for a pot each person keeps their
 * own part of: what each person holds there is the ledger's to check, never worked out here.
 */
export function heldByMe(ctx: DetailContext): number | null {
  const p = ctx.plan;
  if (p.kind !== "pot" || p.closed || p.custody !== "holder" || typeof p.holderId !== "string" || p.holderId !== ctx.meId) return null;
  return minor(p.usedMinor) && p.usedMinor >= 0 ? p.usedMinor : null;
}

/** What the caller may do on this plan, by the ledger's rules: nothing on a closed plan or a budget. */
export function actionsFor(ctx: DetailContext): ActionKind[] {
  const p = ctx.plan;
  if (p.closed) return [];
  if (p.kind === "pot") {
    const room = roomOf(p);
    const held = heldByMe(ctx);
    return [...(room === null || room > 0 ? ["contribute" as const] : []), "pledge", ...(held !== null && held > 0 ? ["spend" as const] : [])];
  }
  if (p.kind === "bill") return p.estimated || (minor(p.remainingMinor) && p.remainingMinor > 0) ? ["pay"] : [];
  return [];
}

/** How a payment may be recorded here: household money only in a household. */
export function paidAsOptions(ctx: DetailContext): PaidAs[] {
  return ctx.household ? ["mine", "split", "household"] : ["mine", "split"];
}

/**
 * The form as typed. A payment starts as the group's default says (payDefault), anything else as the payer's own.
 * `shares` holds a household's split as typed, by member; anyone missing has 1, and anyone no longer in the group is ignored.
 */
export type ActionDraft = { kind: ActionKind; amount: string; paidAs: PaidAs; shares: Record<string, string> };

export function newDraft(kind: ActionKind, paidAs: PaidAs = "mine"): ActionDraft {
  return { kind, amount: "", paidAs, shares: {} };
}

/** The group's approved split default (@kitty/core GroupDefaults.split), passed in. */
export type SplitDefault = { method: "equal" | "shares"; previewBeforeConfirm: boolean };

/**
 * How a new payment starts, by the group's approved default: split with everyone in the group whenever someone else is
 * in it (a household by shares, each person's exact part previewed as they're typed; a casual group equally), and the
 * payer's own when they're alone in it. A default that doesn't fit the group as read (a household's must be shares,
 * previewed; a casual group's equal) starts it as the payer's own instead. Either way it's only where the form starts:
 * Just me and household money stay a tap away, every part and who owes whom are on the review, and nothing is sent
 * until it's confirmed, against the people on screen then (splitStale).
 */
export function payDefault(ctx: DetailContext, split: SplitDefault): PaidAs {
  if (ctx.plan.kind !== "bill") return "mine";
  const fits = ctx.household ? split.method === "shares" && split.previewBeforeConfirm : split.method === "equal";
  const others = ctx.members.some((m) => m.id !== ctx.meId);
  return fits && others && ctx.members.some((m) => m.id === ctx.meId) ? "split" : "mine";
}

/** What's in a person's share box: what they typed, or 1. */
export function sharesText(draft: ActionDraft, memberId: string): string {
  return draft.shares[memberId] ?? "1";
}

/** A request body as it will be sent, less the operation ID the write adds. */
export type ActionRequest =
  | { kind: "contribute"; body: Omit<PlanContribution, "id"> }
  | { kind: "pledge"; body: Omit<PlanPledge, "id"> }
  | { kind: "spend"; body: Omit<PlanSpend, "id"> }
  | { kind: "pay"; body: Omit<PlanPayment, "id"> }
  | { kind: "refund"; body: Omit<PlanRefund, "id"> }
  | { kind: "withdraw"; body: Omit<PlanWithdrawal, "id"> }
  | { kind: "reverse"; body: Omit<PlanReversal, "id"> };

/** One person's exact part of a split payment, as the ledger will round it, and their shares in a household (null: equal). */
export type ShareLine = { id: string; name: string; weight: number | null; minor: number; amountText: string };

/** Everything the person confirms before anything is sent, and the request it becomes. */
export type ActionReview = {
  planId: string;
  request: ActionRequest;
  currency: string;
  amountMinor: number;
  amountText: string;
  /** "Add R 500,00 to Cape Town trip". */
  heading: string;
  /** What it does, to the plan and to who owes whom. */
  consequences: string[];
  shares: ShareLine[] | null;
  /**
   * Who money given back goes to (potReturnModel.ts), or whose refund a reversal takes back (potCorrectionModel.ts), as the
   * group named them on screen; absent for everything else.
   */
  recipient?: PlanPerson;
  /** The group purchase a linked payment or spend counts, at the version it was read and confirmed (linkedPurchaseModel.ts); absent for everything else. */
  purchase?: { id: string; version: number };
  /** All of it, read out as one. */
  summary: string;
};

/** Each person's whole shares as typed, in member list order, or null when any isn't from 1 to MAX_SHARES. */
function weightsOf(ctx: DetailContext, draft: ActionDraft): number[] | null {
  const weights = ctx.members.map((m) => {
    const text = sharesText(draft, m.id).trim();
    return /^\d{1,4}$/.test(text) ? Number(text) : 0;
  });
  return weights.some((w) => w < 1 || w > MAX_SHARES) ? null : weights;
}

/**
 * Each person's exact part, as the ledger will round it, in member list order: by `weights` (a household's shares), or
 * equally when there are none. The parts always add up to the payment; anything else is never offered.
 */
function shareLines(ctx: DetailContext, amountMinor: number, weights: number[] | null, money: ActionMoney, show: (n: number) => string): ShareLine[] | null {
  const split = money.split(amountMinor, ctx.members.map((m, i) => ({ memberId: m.id, value: weights?.[i] ?? 1 })));
  if (!Array.isArray(split)) return null;
  const lines = ctx.members.map((m, i) => {
    const part = split.find((s) => s.memberId === m.id)?.minor ?? -1;
    return { id: m.id, name: m.name, weight: weights?.[i] ?? null, minor: part, amountText: part < 0 ? "" : show(part) };
  });
  if (split.length !== lines.length || lines.some((l) => !minor(l.minor) || l.minor < 0) || lines.reduce((t, l) => t + l.minor, 0) !== amountMinor) return null;
  return lines;
}

/** A household's split by shares as it stands, while the form is filled in: null until the amount and every share are usable. */
export function sharePreview(ctx: DetailContext, draft: ActionDraft, money: ActionMoney): ShareLine[] | null {
  if (!ctx.household || draft.kind !== "pay" || draft.paidAs !== "split") return null;
  const parsed = money.parse(draft.amount, ctx.currency);
  if (parsed === null || !minor(parsed) || parsed <= 0) return null;
  const weights = weightsOf(ctx, draft);
  return weights === null ? null : shareLines(ctx, parsed, weights, money, shower(ctx, money));
}

/** One person's part, as shown and read out: "You: R 61,50", and in a household "You: R 61,50 · 1 share". */
export function shareLine(line: ShareLine): string {
  const part = `${line.name === "you" ? "You" : line.name}: ${line.amountText}`;
  return line.weight === null ? part : `${part} · ${line.weight === 1 ? "1 share" : `${line.weight} shares`}`;
}

/** The review the person confirms, or what to fix first. `today` (YYYY-MM-DD) dates a contribution or payment. */
export function review(ctx: DetailContext, draft: ActionDraft, money: ActionMoney, today: string): ActionReview | { error: string } {
  const p = ctx.plan;
  if (!actionsFor(ctx).includes(draft.kind)) return { error: p.closed ? MESSAGES.closed : MESSAGES.unavailable };
  const parsed = money.parse(draft.amount, ctx.currency);
  if (parsed === null || !minor(parsed) || parsed <= 0) return { error: MESSAGES.amount };
  const amountMinor = parsed;
  const show = shower(ctx, money);
  const amountText = show(amountMinor);
  const title = p.title.trim() || "the plan";
  const done = (request: ActionRequest, heading: string, consequences: string[], shares: ShareLine[] | null = null): ActionReview => ({
    planId: p.id, request, currency: ctx.currency, amountMinor, amountText, heading, consequences, shares,
    summary: [`Check before saving: ${heading}.`, `Amount: ${amountText} (${ctx.currency}).`, ...consequences, ...(shares ?? []).map((l) => `${shareLine(l)}.`)].join(" "),
  });

  switch (draft.kind) {
    case "contribute": {
      const room = roomOf(p);
      if (room !== null && amountMinor > room) return { error: `Only ${show(room)} is still to go. Add up to that.` };
      const goal = room === null ? null : goalOf(p);
      const after = p.usedMinor + amountMinor;
      const keeper = p.custody === "holder"
        ? p.holderId === ctx.meId ? "You hold this pot: this records money you've put in." : `${who(ctx, p.holderId)} holds this pot: record it once you've given them the money.`
        : "Each person keeps what they put in: this records it as yours, in the pot.";
      // Towards the goal it counts on top of what was put in, spent or not; in the pot, on top of what's held.
      const funded = goal === null ? after : goal.funded + amountMinor;
      const reach = goal === null ? `The pot will have ${show(after)}.`
        : funded >= goal.target ? `That reaches the goal of ${show(goal.target)}.`
        : funded === after ? `The pot will have ${show(after)} of ${show(goal.target)}.`
        : `That makes ${show(funded)} of ${show(goal.target)} put in, with ${show(after)} held.`;
      return done(
        { kind: "contribute", body: { version: ctx.version, amountMinor, date: today, note: null } },
        `Add ${amountText} to ${title}`,
        [keeper, reach, "No expense is recorded and nobody owes anything."],
      );
    }
    case "pledge": {
      const cap = roomOf(p) === null ? null : p.targetMinor!;
      if (cap !== null && amountMinor > cap) return { error: `Pledge up to the goal of ${show(cap)}.` };
      const before = ctx.activity.find((e) => e.action === "pledge" && e.actorId === ctx.meId && !e.reversed);
      return done(
        { kind: "pledge", body: { version: ctx.version, amountMinor, note: null } },
        `Pledge ${amountText} to ${title}`,
        [
          "A promise, not money: nothing is paid and nobody owes anything.",
          ...(before && minor(before.amountMinor) ? [`It replaces your pledge of ${show(before.amountMinor)}.`] : []),
        ],
      );
    }
    case "spend": {
      // Offered only to the pot's holder with money in it, so this is the ledger's held figure.
      const held = heldByMe(ctx)!;
      if (amountMinor > held) return { error: `You hold ${show(held)}. Spend up to that.` };
      const left = held - amountMinor;
      const target = roomOf(p) === null ? null : p.targetMinor!;
      return done(
        // A new purchase from the money held: never linked to an expense, so nobody is put in debt.
        { kind: "spend", body: { version: ctx.version, amountMinor, date: today, note: null, expenseId: null, pooled: true } },
        `Spend ${amountText} from ${title}`,
        [
          left === 0 ? `You hold ${show(held)}: this spends all of it, and nothing will be left in the pot.` : `You hold ${show(held)}: ${show(left)} will be left in the pot.`,
          "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
          ...(minor(p.pledgedMinor) && p.pledgedMinor > 0 ? [`Pledges (${show(p.pledgedMinor)}) aren't money in the pot, so they can't be spent.`] : []),
          ...(target === null ? [] : [`The goal stays ${show(target)}.`]),
        ],
      );
    }
    case "pay": {
      const left = minor(p.remainingMinor) ? p.remainingMinor : 0;
      if (!p.estimated && amountMinor > left) return { error: `Only ${show(left)} is left to pay.` };
      const after = p.estimated
        ? `Paid so far will be ${show(p.usedMinor + amountMinor)}${minor(p.targetMinor) ? ` of an estimated ${show(p.targetMinor)}` : ""}.`
        : amountMinor === left ? "That pays the bill in full." : `${show(left - amountMinor)} will be left to pay.`;
      const base = { version: ctx.version, amountMinor, date: today, note: null, expenseId: null };
      const heading = `Pay ${amountText} towards ${title}`;
      switch (draft.paidAs) {
        case "mine":
          return done({ kind: "pay", body: { ...base, pooled: false, weights: null } }, heading,
            [after, "Recorded as an expense you paid, for you alone. Nobody owes anything."]);
        case "household":
          if (!ctx.household) return { error: MESSAGES.household };
          return done({ kind: "pay", body: { ...base, pooled: true, weights: null } }, heading,
            [after, "Paid from household money: no expense is recorded and nobody owes anything."]);
        case "split": {
          // A household splits by the shares each person was given, never by anything inferred; a casual group equally.
          const weights = ctx.household ? weightsOf(ctx, draft) : null;
          if (ctx.household && weights === null) return { error: MESSAGES.shares };
          const shares = shareLines(ctx, amountMinor, weights, money, show);
          if (shares === null) return { error: MESSAGES.amount };
          const others = ctx.members.filter((m) => m.id !== ctx.meId).map((m) => m.name);
          const owing = others.length === 0 ? "Nobody else is in the group, so nobody owes anything."
            : others.length === 1 ? `${others[0]} owes you their share.` : `${names(others)} each owe you their share.`;
          return done(
            // Exactly the weights the shown parts came from.
            { kind: "pay", body: { ...base, pooled: false, weights: Object.fromEntries(shares.map((l) => [l.id, l.weight ?? 1])) } },
            heading,
            [after, `Recorded as an expense you paid, split ${ctx.household ? "by shares" : "equally"} between ${names(ctx.members.map((m) => m.name))}.`, owing],
            shares,
          );
        }
      }
    }
  }
}

/** A new action is checked against the plan on screen: if that moved on, the person confirms again. */
export function stale(action: ActionReview, shownVersion: number): boolean {
  return action.request.body.version !== shownVersion;
}

/** A split names who pays what: if the people on screen changed since, even with the plan as it was, they confirm again. */
export function splitStale(action: ActionReview, members: PlanPerson[]): boolean {
  const shares = action.shares;
  if (shares === null) return false;
  return shares.length !== members.length || shares.some((l, i) => l.id !== members[i]?.id || l.name !== members[i]?.name);
}

/** Money given back names who gets it: if they left the group or were renamed since, even with the plan as it was, they confirm again. */
export function recipientStale(action: ActionReview, members: PlanPerson[]): boolean {
  const to = action.recipient;
  if (to === undefined) return false;
  return !members.some((m) => m.id === to.id && m.name === to.name);
}

// Saved signals --------------------------------------------------------------------------------------------------------

/**
 * What Kitty reacts to once the ledger confirmed `action`: a pot's coin and pencil, a bill's bell (part of it) or PAID
 * stamp (all of it), as reactionFor decides from the plan in the ledger's reply. A pledge moves no money, and
 * spending, giving back and taking out take money out, which no reaction draws, and a reversal only corrects the history:
 * none gets one.
 */
export function actionSignal(action: ActionReview, detail: PlanResourceDetail, operationId: string, user: string, groupId: string): SaveSignal | null {
  switch (action.request.kind) {
    case "contribute":
      return { action: "contribution", user, groupId, operationId, currency: action.currency, amountMinor: action.amountMinor, plan: detail.plan };
    case "pay":
      return { action: "payment", user, groupId, operationId, plan: detail.plan };
    case "pledge":
    case "spend":
    case "refund":
    case "withdraw":
    case "reverse":
      return null;
  }
}

/** What Kitty reacts to once the ledger confirmed an item added to a list. */
export function listAddSignal(user: string, groupId: string, operationId: string, detail: PlanResourceDetail): SaveSignal {
  return { action: "list-add", user, groupId, operationId, plan: detail.plan };
}

// Sending --------------------------------------------------------------------------------------------------------------

export type ActionOutcome =
  | { kind: "done"; detail: PlanResourceDetail; review: ActionReview; operationId: string }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the plan changed first. */
  | { kind: "stale"; message: string }
  /** Not saved: the plan or the caller's place in the group is gone. */
  | { kind: "gone" }
  /** Not saved: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string }
  /** The screen that sent it is gone: whatever came back is nobody's to show. */
  | { kind: "closed" };

type Failure = { kind?: PlanFailure; status?: number; code?: string; message?: string };

function outcome(e: unknown): Extract<ActionOutcome, { kind: "uncertain" | "stale" | "gone" | "refused" }> {
  const f = (typeof e === "object" && e !== null ? e : {}) as Failure;
  switch (f.kind) {
    case "conflict":
      return f.code === "request_in_progress" ? { kind: "uncertain", message: MESSAGES.busy } : { kind: "stale", message: MESSAGES.stale };
    case "forbidden":
    case "not-found":
      return { kind: "gone" };
    case "http":
      // Only the ledger checking it and refusing it is definite. A 2xx without a body or the server failing may have
      // committed, and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
      if (f.status === 400 || f.status === 422) return { kind: "refused", message: f.message ?? "Kitty couldn't save that." };
      return { kind: "uncertain", message: MESSAGES.uncertain };
    default:
      return { kind: "uncertain", message: MESSAGES.uncertain };
  }
}

type PlanClient = Pick<ReturnType<typeof planResources>, "contribute" | "pledge" | "spend" | "pay" | "refund" | "withdraw" | "reverse">;

/** A deep, frozen copy of a confirmed review: whoever made it can't change what's kept, shown, sent again or signalled. */
function kept(action: ActionReview): ActionReview {
  const freeze = (v: unknown) => {
    if (typeof v !== "object" || v === null) return;
    Object.values(v).forEach(freeze);
    Object.freeze(v);
  };
  const copy = JSON.parse(JSON.stringify(action)) as ActionReview;
  freeze(copy);
  return copy;
}

/**
 * Sends one plan's actions for one account: one at a time, and one without a definite answer only ever again as it was.
 * `plans` is planResources for the plan's group, `online` says whether to send at all, and `confirm` hears each save the
 * ledger confirmed (the app's planReactions), once, and never once `close` was called.
 */
export function createActionSubmitter(deps: {
  plans: PlanClient;
  groupId: string;
  planId: string;
  user: string;
  online(): boolean;
  confirm(signal: SaveSignal): unknown;
}) {
  if (typeof deps?.plans?.contribute !== "function" || typeof deps.plans.pledge !== "function" || typeof deps.plans.spend !== "function" ||
    typeof deps.plans.pay !== "function" || typeof deps.plans.refund !== "function" || typeof deps.plans.withdraw !== "function" ||
    typeof deps.plans.reverse !== "function") {
    throw new TypeError("Plan actions need the typed plan client.");
  }
  if (typeof deps.online !== "function" || typeof deps.confirm !== "function") throw new TypeError("Plan actions need to know they're online and where saves go.");
  for (const [name, value] of [["group ID", deps.groupId], ["plan ID", deps.planId], ["user", deps.user]] as const) {
    if (typeof value !== "string" || value.trim() === "") throw new TypeError(`Plan actions need a ${name}.`);
  }
  let frozen: { write: PlanWrite; review: ActionReview } | null = null;
  let out: Promise<ActionOutcome> | null = null;
  let closed = false;

  const start = ({ request }: ActionReview): PlanWrite => {
    switch (request.kind) {
      case "contribute": return deps.plans.contribute(deps.planId, request.body);
      case "pledge": return deps.plans.pledge(deps.planId, request.body);
      case "spend": return deps.plans.spend(deps.planId, request.body);
      case "pay": return deps.plans.pay(deps.planId, request.body);
      case "refund": return deps.plans.refund(deps.planId, request.body);
      case "withdraw": return deps.plans.withdraw(deps.planId, request.body);
      case "reverse": return deps.plans.reverse(deps.planId, request.body);
    }
  };

  function send(write: PlanWrite, action: ActionReview): Promise<ActionOutcome> {
    const answer = write.send().then(
      (detail): ActionOutcome => {
        frozen = null;
        if (closed) return { kind: "closed" };
        const signal = actionSignal(action, detail, write.id, deps.user, deps.groupId);
        try {
          if (signal) deps.confirm(signal);
        } catch {
          // Kitty's reaction is a flourish: the save stands without it.
        }
        return { kind: "done", detail, review: action, operationId: write.id };
      },
      (e): ActionOutcome => {
        const result = outcome(e);
        if (result.kind !== "uncertain") frozen = null;
        return closed ? { kind: "closed" } : result;
      },
    ).finally(() => {
      out = null;
    });
    out = answer;
    return answer;
  }

  return {
    /** The action sent without a definite answer, if any, frozen as it was sent: until it has one, nothing else can be sent. */
    get pending(): ActionReview | null {
      return frozen?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed action. A second tap while it's out gets the same answer; with one pending it's refused. */
    submit(action: ActionReview): Promise<ActionOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (frozen) throw new Error("An action is still waiting for an answer: send it again as it was.");
      if (action?.planId !== deps.planId) throw new Error("That action is for another plan.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      const review = kept(action);
      const write = start(review);
      frozen = { write, review }; // kept before it goes, so a lost answer can only be retried
      return send(write, review);
    },
    /** Sends the pending action again: the same body and operation ID. */
    retry(): Promise<ActionOutcome> {
      if (out) return out;
      if (closed) return Promise.resolve({ kind: "closed" });
      if (!frozen) throw new Error("There's no action waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      return send(frozen.write, frozen.review);
    },
    /** The screen is gone (closed, or another account): nothing more is sent, and no answer signals or shows. */
    close() {
      closed = true;
    },
  };
}

export type ActionSubmitter = ReturnType<typeof createActionSubmitter>;
