import type { LedgerClient } from "@kitty/api-client";
import { isUuid, myPlans, planResources, type ListItem, type MyPlan, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import { formatMoney } from "@kitty/money";

/**
 * The Plans pages, from /me/plans and /groups/{groupId}/plans/{planId}, as apps/mobile/src/plans/planFeed.ts shows them.
 * The ledger decides which plans need the caller and in what order: nothing here re-sorts them or works that out again,
 * it only splits them into Needs you and On track. Each plan is in its own group's currency: amounts are never converted
 * or added up across plans. Read only: what it reads it reads on the server, and only words and figures go to the page.
 */

export const PLAN_MESSAGES = {
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  failed: "Couldn't load your plans. Try again in a moment.",
  empty: "No plans yet. Start one for a bill, a trip, a shared shop or a monthly budget.",
  groupEmpty: "No open plans in this group yet.",
  missing: "That plan isn't in your plans any more. It may have closed, or you may have left its group.",
  revoked: "You can't see this plan any more.",
  detailFailed: "Couldn't load this plan. Try again in a moment.",
} as const;

/** A plan's kind as its row names it. */
export const KIND: Record<string, string> = { bill: "Bill", budget: "Budget", list: "List", pot: "Pot" };

/** On the fridge, a household's plans go by kind in this order; each kind keeps the ledger's order. */
const FRIDGE = ["bill", "budget", "list", "pot"] as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const minor = (v: unknown): v is number => Number.isSafeInteger(v);

/** A plan the page can show: anything else from the ledger is left out. */
export function isMyPlan(v: unknown): v is MyPlan {
  const p = v as MyPlan | null;
  if (typeof p !== "object" || p === null || !text(p.groupId) || typeof p.groupName !== "string" || !text(p.currency)) return false;
  if (typeof p.needsYou !== "boolean" || typeof p.plan !== "object" || p.plan === null) return false;
  const r = p.plan;
  return text(r.id) && text(r.kind) && typeof r.title === "string" && minor(r.usedMinor);
}

export const keyOf = (groupId: string, planId: string) => `${groupId}:${planId}`;

/** The plans worth showing, in the order given, each once. */
export function cleanPlans(v: unknown): MyPlan[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.filter((p): p is MyPlan => {
    if (!isMyPlan(p)) return false;
    const key = keyOf(p.groupId, p.plan.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** An amount in `currency`, or null when it isn't a whole number of minor units or the currency can't be shown. */
export function moneyText(amount: number | null | undefined, currency: string): string | null {
  if (!minor(amount)) return null;
  try {
    return formatMoney(amount, currency);
  } catch {
    return null;
  }
}

/** Whole percent of `target` that `used` is: 100 only once it's all there, never rounded up to it. */
export function percentOf(used: number, target: number): number {
  if (!minor(used) || !minor(target) || target <= 0 || used <= 0) return 0;
  if (used >= target) return 100;
  return Number((BigInt(used) * BigInt(100)) / BigInt(target));
}

export type Progress = { fraction: number; percent: number };

/**
 * How far a pot with a goal has got, from the ledger's own figures: in a pot one holder keeps, the goal less what's to go;
 * otherwise what's held. Never more than what's held when the figures can't be the ledger's. Null for anything else.
 */
export function potProgress(plan: Pick<PlanResource, "kind" | "targetMinor" | "usedMinor" | "remainingMinor" | "custody">) {
  if (plan.kind !== "pot" || !minor(plan.targetMinor) || plan.targetMinor <= 0) return null;
  const target = plan.targetMinor;
  const held = minor(plan.usedMinor) ? Math.max(0, plan.usedMinor) : 0;
  const net = plan.custody === "holder" && minor(plan.remainingMinor) ? target - plan.remainingMinor : null;
  const funded = net !== null && minor(net) && net >= held ? net : held;
  return { target, funded, held, fraction: Math.min(1, Math.max(0, funded / target)), percent: percentOf(funded, target) };
}

/** How much of a budget is spent, 0 to 1 for the bar; null without a limit. */
export function budgetProgress(plan: Pick<PlanResource, "kind" | "targetMinor" | "usedMinor">): Progress | null {
  if (plan.kind !== "budget" || !minor(plan.targetMinor) || plan.targetMinor <= 0 || !minor(plan.usedMinor)) return null;
  return { fraction: Math.min(1, Math.max(0, plan.usedMinor / plan.targetMinor)), percent: percentOf(plan.usedMinor, plan.targetMinor) };
}

function dayNumber(date: string | null | undefined): number | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(at) ? null : at / DAY_MS;
}

/** "24 Dec", with the year when it isn't `today`'s; "24 Dec 2026" always without a `today`. */
export function dayText(date: string | null | undefined, today?: string): string | null {
  const day = dayNumber(date);
  if (day === null) return null;
  const d = new Date(day * DAY_MS);
  const year = today !== undefined && d.getUTCFullYear() === Number(today.slice(0, 4)) ? "" : ` ${d.getUTCFullYear()}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year}`;
}

/** When something is due, from `today` (YYYY-MM-DD): overdue, today, tomorrow, a weekday within the week, or a date. */
export function dueText(dueOn: string | null, today: string): string | null {
  const due = dayNumber(dueOn);
  const now = dayNumber(today);
  if (due === null || now === null) return null;
  const days = due - now;
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 7) return DAYS[new Date(due * DAY_MS).getUTCDay()]!;
  return dayText(dueOn, today);
}

const SOUTH_AFRICA = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" });

/** The ledger's planning date (South African time), whatever zone the server runs in. */
export function localDay(now: Date): string {
  return SOUTH_AFRICA.format(now);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const items = (n: number) => (n === 1 ? "1 item" : `${n} items`);

/** What a row shows: under the title, the figure on the right and what it means, and a bar when it has a target. */
type Shown = { subtitle: string; amount: string | null; note: string | null; bar: Progress | null; barText: string | null };

function bill(p: MyPlan, plan: PlanResource, today: string): Shown {
  const left = plan.remainingMinor ?? plan.targetMinor;
  const paid = !plan.estimated && minor(plan.remainingMinor) && plan.remainingMinor <= 0;
  const due = dueText(plan.dueOn, today);
  const when = paid ? "Paid" : due === null ? null : due === "overdue" ? "Overdue" : plan.claimedBy !== null ? capital(due) : `Due ${due}`;
  const note = [plan.claimedBy !== null && !paid ? "Claimed" : null, plan.estimated ? "Estimate" : null, when].filter(Boolean).join(" · ");
  return { subtitle: p.groupName, amount: moneyText(paid ? plan.targetMinor : left, p.currency), note: note || null, bar: null, barText: null };
}

function pot(p: MyPlan, plan: PlanResource): Shown {
  const goal = potProgress(plan);
  const asking = minor(plan.askLeftMinor) && plan.askLeftMinor > 0;
  const ask = asking ? moneyText(plan.askLeftMinor, p.currency) : null;
  if (goal === null) {
    if (asking) return { subtitle: p.groupName, amount: ask, note: "Your part left", bar: null, barText: null };
    return { subtitle: p.groupName, amount: moneyText(plan.usedMinor, p.currency), note: "In the pot", bar: null, barText: null };
  }
  const funded = moneyText(goal.funded, p.currency);
  const target = moneyText(goal.target, p.currency);
  const held = moneyText(goal.held, p.currency);
  const reach = funded && target ? [`${funded} of ${target}`, goal.held !== goal.funded && held ? `${held} held` : null].filter(Boolean).join(" · ") : null;
  const subtitle = reach ? `${p.groupName} · ${reach}` : p.groupName;
  const bar = { fraction: goal.fraction, percent: goal.percent };
  const barText = `${goal.percent}% funded`;
  if (asking) return { subtitle, amount: ask, note: "Your part left", bar, barText };
  const toGo = minor(plan.remainingMinor) ? plan.remainingMinor : goal.target - goal.funded;
  if (toGo > 0) return { subtitle, amount: moneyText(toGo, p.currency), note: "To go", bar, barText };
  return { subtitle, amount: funded, note: "Goal reached", bar, barText };
}

function budget(p: MyPlan, plan: PlanResource, today: string): Shown {
  const ends = plan.budgetPeriod === "until" && plan.budgetEndsOn ? dayText(plan.budgetEndsOn, today) : null;
  const period = ends !== null ? `Until ${ends}` : plan.budgetPeriod === "monthly" || plan.monthly ? "This month" : null;
  const subtitle = [p.groupName, period].filter(Boolean).join(" · ");
  const limit = moneyText(plan.targetMinor, p.currency);
  const spent = budgetProgress(plan);
  const bar = spent && { fraction: spent.fraction, percent: spent.percent };
  const barText = spent && `${spent.percent}% spent`;
  if (limit === null || !minor(plan.targetMinor)) return { subtitle, amount: moneyText(plan.usedMinor, p.currency), note: "Spent", bar: null, barText: null };
  const left = minor(plan.remainingMinor) ? plan.remainingMinor : plan.targetMinor - plan.usedMinor;
  if (left < 0) return { subtitle, amount: moneyText(-left, p.currency), note: `Over ${limit}`, bar, barText };
  return { subtitle, amount: moneyText(left, p.currency), note: `Left of ${limit}`, bar, barText };
}

function list(p: MyPlan, plan: PlanResource): Shown {
  const left = minor(plan.itemsLeft) && plan.itemsLeft >= 0 ? plan.itemsLeft : null;
  return { subtitle: p.groupName, amount: left === null ? null : left === 0 ? "All got" : items(left), note: "Open list", bar: null, barText: null };
}

export type PlanRow = Shown & {
  /** groupId:planId, unique on the page. */
  key: string;
  groupId: string;
  planId: string;
  kind: string;
  /** "Bill", "Pot": what the plan is, in words. */
  kindName: string;
  title: string;
  groupName: string;
  needsYou: boolean;
  /** Where choosing it goes: its details beside the list, at an address of its own. */
  href: string;
};

/** Where a plan's details are: on Plans, or on its group's Plans tab. */
export const planHref = {
  all: (planId: string) => `/plans?plan=${encodeURIComponent(planId)}`,
  group: (groupId: string, planId: string) => `/groups/${encodeURIComponent(groupId)}/planning?plan=${encodeURIComponent(planId)}`,
};

/** One plan as a row: what it is, the figure that matters to the caller, and what that figure means. */
export function planRow(p: MyPlan, deps: { today: string; href: (p: MyPlan) => string }): PlanRow {
  const plan = p.plan;
  const shown: Shown =
    plan.kind === "bill" ? bill(p, plan, deps.today) :
    plan.kind === "pot" ? pot(p, plan) :
    plan.kind === "budget" ? budget(p, plan, deps.today) :
    plan.kind === "list" ? list(p, plan) :
    { subtitle: p.groupName, amount: null, note: null, bar: null, barText: null };
  return {
    ...shown,
    key: keyOf(p.groupId, plan.id),
    groupId: p.groupId,
    planId: plan.id,
    kind: plan.kind,
    kindName: KIND[plan.kind] ?? "Plan",
    title: plan.title.trim() || "Untitled plan",
    groupName: p.groupName,
    needsYou: p.needsYou,
    href: deps.href(p),
  };
}

export type Feed = { needsYou: PlanRow[]; onTrack: PlanRow[] };

/** Needs you and On track, each in the ledger's order. */
export function splitFeed(rows: readonly PlanRow[]): Feed {
  return { needsYou: rows.filter((r) => r.needsYou), onTrack: rows.filter((r) => !r.needsYou) };
}

/** Every group's plans, each opening on Plans. */
export function allRows(plans: readonly MyPlan[], today: string): PlanRow[] {
  return cleanPlans(plans).map((p) => planRow(p, { today, href: (x) => planHref.all(x.plan.id) }));
}

/** One group's plans, each opening on that group's Plans tab. Another group's never get in. */
export function groupRows(plans: readonly MyPlan[], groupId: string, today: string): PlanRow[] {
  return cleanPlans(plans)
    .filter((p) => p.groupId === groupId)
    .map((p) => planRow(p, { today, href: (x) => planHref.group(x.groupId, x.plan.id) }));
}

/** A household's plans in fridge order: bills, budgets, lists, then pots. */
export const fridgeOrder = (rows: readonly PlanRow[]) =>
  [...FRIDGE.flatMap((k) => rows.filter((r) => r.kind === k)), ...rows.filter((r) => !(FRIDGE as readonly string[]).includes(r.kind))];

/** The plan an address asks for, as the ledger writes IDs; null for anything but one UUID. */
export function planQuery(value: unknown): string | null {
  return isUuid(value) ? value.toLowerCase() : null;
}

// Reading ------------------------------------------------------------------------------------------------------------

const failedKind = (e: unknown) => (typeof e === "object" && e !== null ? (e as { kind?: unknown }).kind : undefined);

export type FeedRead = { ok: true; plans: MyPlan[] } | { ok: false; error: string };

/** The caller's plans in every group they're in now; never the ledger's own words when it fails. */
export async function readMyPlans(client: LedgerClient): Promise<FeedRead> {
  try {
    return { ok: true, plans: cleanPlans(await myPlans(client)) };
  } catch (e) {
    return { ok: false, error: failedKind(e) === "network" ? PLAN_MESSAGES.offline : PLAN_MESSAGES.failed };
  }
}

export type DetailRead =
  | { ok: true; detail: PlanResourceDetail }
  | { ok: false; reason: "missing" | "revoked" | "failed"; error: string };

const notThere = { ok: false, reason: "missing", error: PLAN_MESSAGES.missing } as const;

/**
 * One plan in one group, read as the caller. Gone (404) or not theirs to see (403) says so; anything else says to try
 * again. A reply that isn't the plan asked for is never shown.
 */
export async function readPlanDetail(client: LedgerClient, groupId: string, planId: string): Promise<DetailRead> {
  if (!isUuid(groupId) || !isUuid(planId)) return notThere;
  try {
    // Reads only: the operation IDs are for writes, which nothing here makes.
    const detail = await planResources(client, groupId, () => crypto.randomUUID()).get(planId);
    if (typeof detail?.plan !== "object" || detail.plan === null || detail.plan.id?.toLowerCase() !== planId.toLowerCase()) {
      return { ok: false, reason: "failed", error: PLAN_MESSAGES.detailFailed };
    }
    return { ok: true, detail };
  } catch (e) {
    const kind = failedKind(e);
    if (kind === "not-found") return notThere;
    if (kind === "forbidden") return { ok: false, reason: "revoked", error: PLAN_MESSAGES.revoked };
    return { ok: false, reason: "failed", error: kind === "network" ? PLAN_MESSAGES.offline : PLAN_MESSAGES.detailFailed };
  }
}

// Details ------------------------------------------------------------------------------------------------------------

export type PlanDetailView = PlanRow & {
  facts: { label: string; value: string }[];
  /** A list's items in its order, or null for any other plan. */
  things: ListThing[] | null;
  activity: { id: string; date: string; text: string; reversed: boolean }[];
  /** Set when some figures couldn't be converted into the group's currency. */
  incomplete: string | null;
  closed: boolean;
};

/** Who did it, as the group knows them: you, a member by name, or someone who's left. */
type People = { meId: string; names: Readonly<Record<string, string>> };
const who = (id: string | null, people: People, me = "You") =>
  id === null ? null : id === people.meId ? me : people.names[id] ?? "A former member";

const STARTED = new Set(["bill", "collection", "budget", "goal", "list", "pot", "create"]);

function happened(e: PlanResourceDetail["activity"][number], currency: string, people: People): string {
  const actor = who(e.actorId, people)!;
  const whom = who(e.memberId, people, "you") ?? "someone";
  const amount = e.amountMinor > 0 ? moneyText(e.amountMinor, currency) : null;
  const some = (words: string) => (amount ? `${words} ${amount}` : words);
  if (STARTED.has(e.action)) return `${actor} started it`;
  switch (e.action) {
    case "contribute":
    case "deposit": return amount ? `${actor} added ${amount}` : `${actor} added money`;
    case "pledge": return some(`${actor} pledged`);
    case "pay": return some(`${actor} paid`);
    case "link": return `${actor} linked ${amount ? `a payment of ${amount}` : "a payment"}`;
    case "spend": return amount ? `${actor} spent ${amount}` : `${actor} spent money`;
    case "withdraw": return `${actor} took ${amount ?? "money"} out`;
    case "refund": return `${actor} refunded ${amount ?? "money"} to ${whom}`;
    case "checkout": return amount ? `${actor} checked out, ${amount}` : `${actor} checked out`;
    case "reverse": return `${actor} reversed an entry`;
    case "claim": return actor === "You" ? "You claimed this bill" : `${actor} said they'd handle it`;
    case "release": return `${actor} released it`;
    case "finalise": return amount ? `${actor} confirmed the total: ${amount}` : `${actor} confirmed the total`;
    case "cancel": return `${actor} closed it`;
    case "rename": return `${actor} renamed it`;
    case "add_item": return `${actor} added an item`;
    case "tick_item": return `${actor} ticked an item`;
    case "untick_item": return `${actor} unticked an item`;
    case "reorder_items": return `${actor} reordered the list`;
    case "scheduled": return "Added for the month";
    default: return `${actor} changed it`;
  }
}

function factsOf(plan: PlanResource, currency: string, people: People, today: string): { label: string; value: string }[] {
  const money = (v: number | null | undefined) => moneyText(v, currency);
  const due = dayText(plan.dueOn, today);
  const facts: [string, string | null | false][] = [];
  switch (plan.kind) {
    case "bill":
      facts.push(
        [plan.estimated ? "Estimated amount" : "Amount", money(plan.targetMinor)],
        ["Paid so far", plan.usedMinor > 0 && money(plan.usedMinor)],
        ["Left to pay", money(plan.remainingMinor)],
        ["Due", due],
        ["Handled by", who(plan.claimedBy, people)],
      );
      break;
    case "pot":
      facts.push(
        ["Goal", money(plan.targetMinor)],
        ["In the pot", money(plan.usedMinor)],
        ["Pledged", plan.pledgedMinor > 0 && money(plan.pledgedMinor)],
        ["Each person's part", money(plan.askPerMemberMinor)],
        ["Your part left", minor(plan.askLeftMinor) && plan.askLeftMinor > 0 && money(plan.askLeftMinor)],
        ["Kept by", plan.custody === "members" ? "Each person keeps their own" : who(plan.holderId, people)],
        ["Due", due],
      );
      break;
    case "budget":
      facts.push(
        ["Limit", money(plan.targetMinor)],
        ["Spent", money(plan.usedMinor)],
        ["Category", text(plan.category) && capital(plan.category)],
        ["Until", plan.budgetPeriod === "until" && dayText(plan.budgetEndsOn, today)],
      );
      break;
    case "list":
      facts.push(
        ["Items", minor(plan.itemCount) && items(plan.itemCount)],
        ["Still to get", minor(plan.itemsLeft) && items(plan.itemsLeft)],
      );
      break;
  }
  facts.push(["Repeats", plan.monthly && "Every month"], ["Status", plan.closed && "Closed"]);
  return facts.filter((f): f is [string, string] => typeof f[1] === "string" && f[1] !== "").map(([label, value]) => ({ label, value }));
}

/** A list's items in its order, as words: never who added them. Shared with a list's own actions (list-actions.ts). */
export function thingsOf(list: readonly ListItem[] | null | undefined, currency: string): ListThing[] {
  if (!Array.isArray(list)) return [];
  return [...list]
    .sort((a, b) => a.position - b.position)
    .map((i) => ({
      id: i.id,
      text: i.text.trim() || "Untitled item",
      quantity: minor(i.quantity) && i.quantity > 1 ? i.quantity : null,
      detail: [minor(i.quantity) && i.quantity > 1 ? `× ${i.quantity}` : null, minor(i.estimatedPriceMinor) ? `about ${moneyText(i.estimatedPriceMinor, currency)}` : null].filter(Boolean).join(" · ") || null,
      ticked: i.ticked === true,
    }));
}

/** One item on a list: its words, how many when more than one, a rough price, and whether it's got. */
export type ListThing = { id: string; text: string; quantity: number | null; detail: string | null; ticked: boolean };

/** How many of a plan's latest entries its details show. */
export const ACTIVITY_SHOWN = 10;

/**
 * One plan's details, from the ledger's reply to the caller: its row, the facts behind the figure, a list's items and the
 * latest entries. `group` is where it is; `needsYou` the feed's word on it, false when the feed doesn't have it. People
 * are named only by the group's own names for them.
 */
export function planDetailView(
  detail: PlanResourceDetail,
  ctx: { groupId: string; groupName: string; needsYou: boolean; names: Readonly<Record<string, string>>; today: string; href: string },
): PlanDetailView {
  const currency = detail.currency;
  const people = { meId: detail.meId, names: ctx.names };
  const p: MyPlan = { groupId: ctx.groupId, groupName: ctx.groupName, groupKind: "", currency, plan: detail.plan, needsYou: ctx.needsYou };
  const row = planRow(p, { today: ctx.today, href: () => ctx.href });
  const latest = detail.activity
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.date === b.e.date ? a.i - b.i : a.e.date < b.e.date ? 1 : -1))
    .slice(0, ACTIVITY_SHOWN)
    .map(({ e }) => ({ id: e.id, date: dayText(e.date, ctx.today) ?? e.date, text: happened(e, currency, people), reversed: e.reversed }));
  return {
    ...row,
    facts: factsOf(detail.plan, currency, people, ctx.today),
    things: detail.plan.kind === "list" ? thingsOf(detail.items, currency) : null,
    activity: latest,
    incomplete: detail.missingRates > 0 ? `Some figures are missing an exchange rate (${detail.missingRates}), so totals may be incomplete.` : null,
    closed: detail.plan.closed,
  };
}

/** The group's own names for its members, and nothing else about them. */
export const memberNames = (members: readonly { id: string; displayName: string }[]): Record<string, string> =>
  Object.fromEntries(members.map((m) => [m.id, m.displayName]));
