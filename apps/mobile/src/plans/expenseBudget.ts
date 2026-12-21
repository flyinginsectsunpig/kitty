import type { ExpenseWriteDto } from "@kitty/api-client";
import type { PlanResource } from "@kitty/core";

/**
 * Phase 5: counting an ordinary one-off expense against one of its group's open budgets. Type-only imports, so plain Node
 * can load this file as is.
 *
 * The ledger keeps an expense's tag when the body leaves planId out (clearPlan false), tags it with planId, and untags it
 * with clearPlan true; never both. Here nothing is chosen for the person: until they pick, a new expense has no budget and
 * a saved one keeps the one it has, even when the budgets couldn't be read. A tag the ledger would refuse (closed, not
 * covering the date) is said before saving, never dropped or swapped. Repeating schedules take no tag at all.
 */

/** An open budget of the group: a monthly one runs for the month from `startsOn`, an until one to `endsOn`, inclusive. */
export type BudgetOption = { id: string; groupId: string; title: string; period: "monthly" | "until"; startsOn: string; endsOn: string | null };

/** What the person picked: nothing (keep what's there), a budget, or to take the expense off its budget. */
export type BudgetChoice = { kind: "keep" } | { kind: "set"; budget: BudgetOption } | { kind: "clear" };

/** The saved expense's tag as read back: still being read, unreadable (offline, gone, not this group's), or a budget. */
export type CurrentTag = { id: string; read: "loading" | "unavailable" } | { id: string; read: "open" | "closed"; budget: BudgetOption };

export const KEEP: BudgetChoice = { kind: "keep" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The month to read budgets for ("2026-12"), or null while the date isn't a date. */
export function budgetMonth(date: string): string | null {
  return DATE.test(date) ? date.slice(0, 7) : null;
}

/** A plan as a budget to offer, or null when it isn't a budget of `groupId` with a start. */
export function budgetOf(plan: PlanResource, groupId: string): BudgetOption | null {
  if (plan.kind !== "budget" || plan.dueOn === null) return null;
  return { id: plan.id, groupId, title: plan.title, period: plan.budgetPeriod === "until" ? "until" : "monthly", startsOn: plan.dueOn, endsOn: plan.budgetEndsOn };
}

/** "2026-12-01" plus a month as the ledger adds it (DateOnly.AddMonths: the day held, or the month's last). */
function nextMonth(start: string): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const year = m === 12 ? y + 1 : y;
  const month = m === 12 ? 1 : m + 1;
  const day = Math.min(d, new Date(Date.UTC(year, month, 0)).getUTCDate());
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The ledger's rule for tagging an expense: a monthly budget takes dates in its month, an until budget any date up to its end. */
export function covers(budget: BudgetOption, date: string): boolean {
  if (!DATE.test(date)) return false;
  if (budget.period === "until") return budget.endsOn !== null && date <= budget.endsOn;
  return budget.startsOn <= date && date < nextMonth(budget.startsOn);
}

const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** The period it covers, as shown: "Dec 2026", or "until 31 Jan 2027". */
export function period(budget: BudgetOption): string {
  if (budget.period === "until") return budget.endsOn === null ? "until further notice" : `until ${shortDate(budget.endsOn)}`;
  return `${MONTHS[Number(budget.startsOn.slice(5, 7)) - 1]} ${budget.startsOn.slice(0, 4)}`;
}

/** "Groceries · Dec 2026". */
export function budgetLabel(budget: BudgetOption): string {
  return `${budget.title} · ${period(budget)}`;
}

/** The open budgets of the group a one-off on `date` may count against, from that month's plans; none is picked here. */
export function budgetsFor(plans: readonly PlanResource[], groupId: string, date: string): BudgetOption[] {
  return plans.flatMap((p) => {
    const b = p.closed ? null : budgetOf(p, groupId);
    return b && covers(b, date) ? [b] : [];
  });
}

/** The budget the saved expense will have after this save: picked, kept, or none. */
export function resultingTag(choice: BudgetChoice, current: CurrentTag | null): string | null {
  if (choice.kind === "set") return choice.budget.id;
  if (choice.kind === "clear") return null;
  return current?.id ?? null;
}

/**
 * The tag fields of the body. Picking the budget it already has is keeping it; removing is sent only when there's a tag
 * to remove. Never planId and clearPlan together.
 */
export function budgetFields(choice: BudgetChoice, current: CurrentTag | null): Pick<ExpenseWriteDto, "planId" | "clearPlan"> {
  if (choice.kind === "set" && choice.budget.id !== current?.id) return { planId: choice.budget.id, clearPlan: false };
  if (choice.kind === "clear" && current !== null) return { clearPlan: true };
  return { clearPlan: false };
}

export const BUDGET_MESSAGES = {
  refused: "That budget can't take this expense any more. Choose another budget or none.",
  otherGroup: "That budget belongs to another group. Choose one of this group's budgets or none.",
  keptRefused: "Its budget can't take this expense any more. Remove it from the budget or choose another.",
} as const;

/**
 * Why the tag would be refused, or null. Checked against what's known: the date, a budget shown closed, and any budget the
 * ledger already refused (`refusedId`). Anything else the ledger checks when it saves.
 */
export function budgetProblem(o: { choice: BudgetChoice; current: CurrentTag | null; date: string; groupId: string; refusedId: string | null }): string | null {
  if (!DATE.test(o.date)) return null; // the date says so itself
  if (o.choice.kind === "clear") return null;
  if (o.choice.kind === "set") {
    const b = o.choice.budget;
    if (b.groupId !== o.groupId) return BUDGET_MESSAGES.otherGroup;
    if (b.id === o.refusedId) return BUDGET_MESSAGES.refused;
    if (!covers(b, o.date)) return `${b.title} doesn't cover ${shortDate(o.date)}. Choose another budget or none.`;
    return null;
  }
  const kept = o.current;
  if (kept === null) return null;
  if (kept.id === o.refusedId) return BUDGET_MESSAGES.keptRefused;
  if (kept.read === "closed") return `${kept.budget.title} was closed. Remove it from the budget or choose another.`;
  if (kept.read === "open" && !covers(kept.budget, o.date)) return `${kept.budget.title} doesn't cover ${shortDate(o.date)}. Remove it from the budget or choose another.`;
  return null;
}

/** The ledger's codes for a tag it won't take: not a budget here or not covering the date (400), or closed (409). */
export function isTagRefusal(code: string | undefined): boolean {
  return code === "plan_tag_invalid" || code === "plan_changed";
}
