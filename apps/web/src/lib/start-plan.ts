import type { LedgerClient } from "@kitty/api-client";
import { isGroupKind, isUuid, type GroupKind, type StartDraft } from "@kitty/core";
import { formatMoney, isSupported, parseMoney } from "@kitty/money";

/**
 * Start a plan on the web, as the app's Plans tab does it (apps/mobile/src/plans/startPlanModel.ts): Kitty deals four cards,
 * Pot, Budget, Bill and List; one short form for the picked kind, in one of my groups or a new group made with it; a
 * summary with every amount exactly as it will be kept, in the group's currency; then one request, only once confirmed.
 * The requests themselves are core's: planResources(…).create for an existing group, at the board version just read, and
 * startGroup for a new group and its plan together. This file only checks what was typed and words it: the browser checks
 * it to say what's wrong at once, and the server checks it again before anything is sent.
 */

export type StartKind = "pot" | "budget" | "bill" | "list";

/** The four cards Kitty deals, in order. */
export const START_KINDS: readonly StartKind[] = ["pot", "budget", "bill", "list"];

export const CARDS: Readonly<Record<StartKind, { name: string; blurb: string }>> = {
  pot: { name: "Pot", blurb: "Save up together" },
  budget: { name: "Budget", blurb: "Keep spending in check" },
  bill: { name: "Bill", blurb: "Share something due" },
  list: { name: "List", blurb: "Shop together" },
};

export const PLACEHOLDERS: Readonly<Record<StartKind, string>> = { pot: "Cape Town trip", budget: "Groceries", bill: "Electricity", list: "Saturday shop" };

/** What a plan is for, as the ledger takes it. Never guessed from the name: a monthly budget counts its category's spending. */
export const PLAN_CATEGORIES = ["food", "groceries", "transport", "accommodation", "utilities", "rent", "entertainment", "shopping", "other"] as const;
export type PlanCategory = (typeof PLAN_CATEGORIES)[number];

export const isCategory = (value: unknown): value is PlanCategory => typeof value === "string" && (PLAN_CATEGORIES as readonly string[]).includes(value);
export const categoryName = (category: PlanCategory) => category.charAt(0).toUpperCase() + category.slice(1);

/** The group choice for a new group made with the plan. A group's ID is a UUID, so never this. */
export const NEW_GROUP = "new";
/** The ledger's limits: a plan's title, a group's name, and any amount. */
export const MAX_TITLE = 120;
export const MAX_GROUP_NAME = 60;
export const MAX_MINOR = 10_000_000_000;
/** What the server reads of any one typed field: anything longer is not a form this page sent. */
const MAX_TYPED = 200;

export const MESSAGES = {
  offline: "Couldn't reach Kitty. Check your connection, then try again.",
  title: `Give it a name, up to ${MAX_TITLE} characters.`,
  category: "Choose what it's for: budgets count spending by category.",
  target: "Enter a target above zero, or leave it empty.",
  ask: "Enter what to ask each person, above zero, or leave it empty.",
  limit: "Enter the budget's limit, above zero.",
  bill: "Enter the bill's amount, above zero.",
  big: "That amount is more than Kitty can keep.",
  date: "Choose a real date.",
  firstDue: "Choose when a monthly bill is first due.",
  endsOn: "Choose when the budget ends: this month or later.",
  group: "Choose a group, or start a new one.",
  groupGone: "That group isn't in your groups any more. Choose another.",
  groupName: `Give the new group a name, up to ${MAX_GROUP_NAME} characters.`,
  currency: "Choose a currency Kitty supports.",
  groupsFailed: "Couldn't load your groups. You can still start a new group, or try again.",
  checkFailed: "Couldn't check the group's plans. Try again in a moment.",
  currencyChanged: "That group's currency changed. Check the amount, then review again.",
  stale: "The group's plans just changed. Check the plan and confirm again.",
  gone: "You're not in that group any more. Choose another group.",
  uncertain: "Kitty didn't confirm the plan. It may already be saved: send the very same plan again (it's never saved twice), or check your plans.",
  busy: "Still starting your plan. Try again in a moment.",
  refused: "Kitty couldn't start the plan. Check it, then try again.",
  invalid: "Something in the form wasn't right. Check it, then review again.",
} as const;

/** Under the summary: what a pot's ask, an estimate and a monthly bill are, as the ledger keeps them. */
export const ASK_NOTE = "The ask is only a request: it creates no debt and counts no money until someone puts money in.";
export const ESTIMATE_NOTE = "An estimate: payments can go past it until its total is confirmed.";
export const MONTHLY_NOTE = "Each month's bill is added before it's due: adding one pays nothing and nobody owes anything.";
export const LIST_NOTE = "A shared list: no money changes hands.";
export const PEOPLE_NOTE = "Once it starts, add people from People: a placeholder for anyone not on Kitty yet, and an invite link to share.";

/** What its category does to the group's budgets, as the ledger counts them. */
export function countingNote(kind: StartKind, category: PlanCategory, period: StartForm["period"] = "monthly"): string {
  const name = categoryName(category);
  switch (kind) {
    case "budget":
      return period === "until"
        ? `It counts only spending counted against it, up to its end: other ${name} spending isn't included.`
        : `Each month it counts ${name} spending not counted against another budget, ${name} bills and pots paid from shared funds, and anything counted against it.`;
    case "bill": return `Payments towards it count in a monthly ${name} budget, if the group has one.`;
    case "pot": return `Spending from it counts in a monthly ${name} budget, if the group has one; money put in doesn't.`;
    case "list": return `A shop from it counts in a monthly ${name} budget, if the group has one, unless it's counted against a budget you choose.`;
  }
}

// Groups ---------------------------------------------------------------------------------------------------------------

/** One of my groups, as GET /groups lists it. */
export type StartGroup = { id: string; name: string; currency: string; kind: GroupKind };

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** My groups from GET /groups, well formed only; a kind the app doesn't know is a casual group. */
export function startGroups(list: unknown): StartGroup[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((g): StartGroup[] => {
    const r = g as { id?: unknown; name?: unknown; baseCurrency?: unknown; kind?: unknown } | null;
    if (typeof r !== "object" || r === null || !isUuid(r.id) || typeof r.name !== "string" || !text(r.baseCurrency)) return [];
    return [{ id: r.id.toLowerCase(), name: r.name.trim() || "Untitled group", currency: r.baseCurrency.trim(), kind: r.kind === "household" ? "household" : "casual" }];
  });
}

export type GroupsRead = { ok: true; groups: StartGroup[] } | { ok: false; error: string };

/** My groups as the ledger lists them now; never the ledger's own words when it fails. */
export async function readStartGroups(client: LedgerClient): Promise<GroupsRead> {
  try {
    const { data, response } = await client.GET("/groups");
    if (!response.ok || data === undefined) return { ok: false, error: MESSAGES.groupsFailed };
    return { ok: true, groups: startGroups(data) };
  } catch {
    return { ok: false, error: MESSAGES.offline };
  }
}

// The form -------------------------------------------------------------------------------------------------------------

/**
 * The form as typed. Only what the kind takes is ever sent: `amount` is a pot's optional target, a budget's limit or a
 * bill's amount (its estimate when `estimated`); `ask` a pot's optional ask of each person; `date` a pot's "needed by" or
 * a bill's due date, needed only when it repeats `monthly`; `period` and `endsOn` a budget's. `category` and `group` are ""
 * until chosen; `group` is a group's ID or NEW_GROUP, and the new group's fields count only for NEW_GROUP.
 */
export type StartForm = {
  kind: StartKind;
  title: string;
  category: string;
  amount: string;
  ask: string;
  date: string;
  period: "monthly" | "until";
  endsOn: string;
  monthly: boolean;
  estimated: boolean;
  group: string;
  groupName: string;
  groupKind: GroupKind;
  currency: string;
};

export type Field = "title" | "group" | "groupName" | "currency" | "category" | "amount" | "ask" | "date" | "endsOn";
export type FieldErrors = Partial<Record<Field, string>>;

/** The order fields are shown in, so the summary of what's wrong reads in the same order. */
export const FIELD_ORDER: readonly Field[] = ["title", "group", "groupName", "currency", "category", "amount", "ask", "date", "endsOn"];

/**
 * A new form for `kind`: in `preset` when it's one of my groups, a new group when I have none at all, otherwise no group
 * until one is chosen (also while my groups couldn't be read: null). No category is chosen for anyone.
 */
export function newForm(kind: StartKind, groups: readonly StartGroup[] | null, preset: string | null = null, currency = "ZAR"): StartForm {
  const chosen = preset !== null && groups?.some((g) => g.id === preset.toLowerCase()) ? preset.toLowerCase() : groups !== null && groups.length === 0 ? NEW_GROUP : "";
  return {
    kind, title: "", category: "", amount: "", ask: "", date: "", period: "monthly", endsOn: "", monthly: false, estimated: false,
    group: chosen, groupName: "", groupKind: "casual", currency,
  };
}

/** The labels a kind's fields have; a bill's are named for how often it's due and whether its amount is an estimate. */
export function fieldsOf(form: Pick<StartForm, "kind" | "monthly" | "estimated">): { amount: string | null; ask: string | null; date: string | null; period: boolean } {
  switch (form.kind) {
    case "pot": return { amount: "Target (optional)", ask: "Ask each person (optional)", date: "Needed by (optional)", period: false };
    case "budget": return { amount: "Limit", ask: null, date: null, period: true };
    case "bill": return { amount: form.estimated ? "Estimated amount" : "Amount", ask: null, date: form.monthly ? "First due on" : "Due on (optional)", period: false };
    case "list": return { amount: null, ask: null, date: null, period: false };
  }
}

/** The currency the amounts are typed in: the chosen group's or the new group's; null until a group is chosen. */
export function currencyOf(form: Pick<StartForm, "group" | "currency">, groups: readonly StartGroup[]): string | null {
  if (form.group === NEW_GROUP) return isSupported(form.currency) ? form.currency : null;
  return groups.find((g) => g.id === form.group.toLowerCase())?.currency ?? null;
}

const KINDS = new Set<unknown>(START_KINDS);
const typed = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TYPED;

/** A form from the browser, as this page sends it, or null: the server takes nothing else. */
export function parseForm(raw: unknown): StartForm | null {
  const f = raw as Record<string, unknown> | null;
  if (typeof f !== "object" || f === null || Array.isArray(f)) return null;
  const strings = ["title", "category", "amount", "ask", "date", "endsOn", "group", "groupName", "currency"] as const;
  if (!KINDS.has(f.kind) || !strings.every((k) => typed(f[k]))) return null;
  if ((f.period !== "monthly" && f.period !== "until") || typeof f.monthly !== "boolean" || typeof f.estimated !== "boolean" || !isGroupKind(f.groupKind)) return null;
  const s = (k: (typeof strings)[number]) => f[k] as string;
  return {
    kind: f.kind as StartKind, title: s("title"), category: s("category"), amount: s("amount"), ask: s("ask"), date: s("date"), period: f.period,
    endsOn: s("endsOn"), monthly: f.monthly, estimated: f.estimated, group: s("group"), groupName: s("groupName"), groupKind: f.groupKind, currency: s("currency"),
  };
}

// Checking -------------------------------------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day the ledger takes (years 1900 to 9998), as YYYY-MM-DD. */
export function isDay(value: unknown): value is string {
  const m = typeof value === "string" ? DAY.exec(value) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  return y >= 1900 && y <= 9998 && at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}

/** "24 Dec 2026". */
export function dayText(value: string): string {
  const m = DAY.exec(value)!;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** Whole days from `a` to `b`, both real days. */
export const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/** An amount typed in `currency`: a whole, positive number of its minor units within the ledger's limit, or what's wrong. */
function amountOf(typedText: string, currency: string, wrong: string): number | { error: string } {
  const minor = parseMoney(typedText, currency);
  if (minor === null || !Number.isSafeInteger(minor) || minor <= 0) return { error: wrong };
  if (minor > MAX_MINOR) return { error: MESSAGES.big };
  return minor;
}

type PlanBody = StartDraft["plan"];

/** One line of the summary: what it is and its exact value. */
export type Fact = { label: string; value: string };

/** A checked form: where it goes, what is sent (without IDs or version) and the summary it's confirmed on. */
export type StartSpec = {
  kind: StartKind;
  title: string;
  category: PlanCategory;
  newGroup: boolean;
  /** The existing group's ID, or null for a new group. */
  groupId: string | null;
  groupName: string;
  groupKind: GroupKind;
  currency: string;
  plan: PlanBody;
  facts: Fact[];
  notes: string[];
};

export type Checked = { ok: true; spec: StartSpec } | { ok: false; errors: FieldErrors };

/**
 * The form checked as the ledger checks it, with everything that's wrong at once, each by its field. Amounts are read in
 * the currency of the group the plan goes to, and only the fields its kind takes are kept. `today` is YYYY-MM-DD.
 */
export function checkForm(form: StartForm, ctx: { groups: readonly StartGroup[]; today: string }): Checked {
  const errors: FieldErrors = {};
  const title = form.title.trim();
  if (title.length < 1 || title.length > MAX_TITLE) errors.title = MESSAGES.title;

  let where: { id: string | null; name: string; kind: GroupKind; currency: string } | null = null;
  if (form.group === "") errors.group = MESSAGES.group;
  else if (form.group === NEW_GROUP) {
    const name = form.groupName.trim();
    if (name.length < 1 || name.length > MAX_GROUP_NAME) errors.groupName = MESSAGES.groupName;
    if (!isSupported(form.currency)) errors.currency = MESSAGES.currency;
    else where = { id: null, name, kind: form.groupKind === "household" ? "household" : "casual", currency: form.currency };
  } else {
    const group = ctx.groups.find((g) => g.id === form.group.toLowerCase());
    if (!group) errors.group = MESSAGES.groupGone;
    else where = { id: group.id, name: group.name, kind: group.kind, currency: group.currency };
  }

  const category = isCategory(form.category) ? form.category : null;
  if (category === null) errors.category = MESSAGES.category;

  // Amounts can only be read once there's a currency to read them in; until then the group is what's asked for.
  const body = where === null ? null : planOf(form, title, category ?? "other", where.currency, ctx.today, errors);
  if (Object.keys(errors).length > 0 || body === null || where === null || category === null) return { ok: false, errors };

  const facts: Fact[] = [{ label: CARDS[form.kind].name, value: title }, ...body.facts, { label: "Category", value: categoryName(category) }];
  const notes = [...body.notes, countingNote(form.kind, category, form.period)];
  if (where.id === null) {
    facts.push({ label: "New group", value: `${where.name} · ${where.kind === "household" ? "Household · Fridge" : "Casual · Table"} · ${where.currency}` });
    notes.push(PEOPLE_NOTE);
  } else facts.push({ label: "Group", value: `${where.name} (${where.currency})` });

  return {
    ok: true,
    spec: {
      kind: form.kind, title, category, newGroup: where.id === null, groupId: where.id, groupName: where.name, groupKind: where.kind, currency: where.currency,
      plan: body.plan, facts, notes,
    },
  };
}

/** The plan's body for its kind, and its facts and notes on the summary: only the fields that kind takes. */
function planOf(form: StartForm, title: string, category: PlanCategory, currency: string, today: string, errors: FieldErrors): { plan: PlanBody; facts: Fact[]; notes: string[] } | null {
  const money = (minor: number) => formatMoney(minor, currency);
  const read = (field: "amount" | "ask", value: string, wrong: string, optional: boolean): number | null | undefined => {
    if (optional && value.trim() === "") return null;
    const a = amountOf(value, currency, wrong);
    if (typeof a === "number") return a;
    errors[field] = a.error;
    return undefined;
  };
  const dated = (value: string) => value === "" || isDay(value);

  switch (form.kind) {
    case "pot": {
      const target = read("amount", form.amount, MESSAGES.target, true);
      const ask = read("ask", form.ask, MESSAGES.ask, true);
      if (!dated(form.date)) errors.date = MESSAGES.date;
      if (target === undefined || ask === undefined || errors.date) return null;
      const facts: Fact[] = [{ label: "Target", value: target === null ? "No target: put in what you like" : money(target) }];
      const notes: string[] = [];
      if (ask !== null) {
        facts.push({ label: "Asked of each person", value: money(ask) });
        notes.push(ASK_NOTE);
      }
      if (form.date !== "") facts.push({ label: "Needed by", value: dayText(form.date) });
      // No ask is left out, so the pot goes exactly as one without an ask always did.
      const plan: PlanBody = { kind: "pot", title, category, targetMinor: target, dueOn: form.date || null, monthly: false, estimated: false, ...(ask === null ? {} : { askPerMemberMinor: ask }) };
      return { plan, facts, notes };
    }
    case "budget": {
      const limit = read("amount", form.amount, MESSAGES.limit, false);
      const month = today.slice(0, 7);
      const until = form.period === "until";
      if (until && (!isDay(form.endsOn) || form.endsOn < `${month}-01`)) errors.endsOn = MESSAGES.endsOn;
      if (limit === undefined || limit === null || errors.endsOn) return null;
      const facts: Fact[] = [{ label: "Limit", value: money(limit) }, { label: "For", value: until ? `Until ${dayText(form.endsOn)}` : "Every month, from this month" }];
      const plan: PlanBody = { kind: "budget", title, category, targetMinor: limit, monthly: false, estimated: false, budgetPeriod: until ? "until" : "monthly", budgetEndsOn: until ? form.endsOn : null, month };
      return { plan, facts, notes: [] };
    }
    case "bill": {
      const amount = read("amount", form.amount, MESSAGES.bill, false);
      if (form.monthly && form.date === "") errors.date = MESSAGES.firstDue;
      else if (!dated(form.date)) errors.date = MESSAGES.date;
      if (amount === undefined || amount === null || errors.date) return null;
      const facts: Fact[] = [
        { label: form.estimated ? "Estimated amount" : "Amount", value: money(amount) },
        form.monthly ? { label: "Every month", value: `First due ${dayText(form.date)}` } : { label: "Due", value: form.date === "" ? "No due date" : dayText(form.date) },
      ];
      const notes = [...(form.estimated ? [ESTIMATE_NOTE] : []), ...(form.monthly ? [MONTHLY_NOTE] : [])];
      return { plan: { kind: "bill", title, category, targetMinor: amount, dueOn: form.date || null, monthly: form.monthly, estimated: form.estimated }, facts, notes };
    }
    case "list":
      return { plan: { kind: "list", title, category, monthly: false, estimated: false }, facts: [], notes: [LIST_NOTE] };
  }
}

// Review and confirm -----------------------------------------------------------------------------------------------------

/**
 * What a confirm sends back with the form: the IDs made for it when it was reviewed, the board version and currency it was
 * reviewed against, and the day it was reviewed on. The same ticket is sent again to retry, so the ledger makes it at most
 * once; a new review makes a new ticket.
 */
export type StartTicket = { planId: string; groupId: string; version: number | null; currency: string; today: string };

/** The summary the person confirms, and its ticket. */
export type StartReview = {
  kind: StartKind;
  title: string;
  groupName: string;
  groupKind: GroupKind;
  currency: string;
  newGroup: boolean;
  facts: Fact[];
  notes: string[];
  ticket: StartTicket;
};

export function reviewOf(spec: StartSpec, ticket: StartTicket): StartReview {
  return { kind: spec.kind, title: spec.title, groupName: spec.groupName, groupKind: spec.groupKind, currency: spec.currency, newGroup: spec.newGroup, facts: spec.facts, notes: spec.notes, ticket };
}

export type ReviewResult = { ok: true; review: StartReview } | { ok: false; errors?: FieldErrors; message?: string; gone?: boolean };

/** Where a page started it: Plans opens an existing group's plan there; a group's tab opens it in the group. */
export type StartFrom = "plans" | "group";

/** A ticket from the browser, or null. */
export function parseTicket(raw: unknown): StartTicket | null {
  const t = raw as Record<string, unknown> | null;
  if (typeof t !== "object" || t === null) return null;
  if (!isUuid(t.planId) || !isUuid(t.groupId) || !typed(t.currency) || !isDay(t.today)) return null;
  if (t.version !== null && !(Number.isSafeInteger(t.version) && (t.version as number) >= 0)) return null;
  return { planId: t.planId.toLowerCase(), groupId: t.groupId.toLowerCase(), version: t.version as number | null, currency: t.currency, today: t.today };
}

/** A plan the ledger confirmed: where it is and where to open it. */
export type StartedPlan = { groupId: string; planId: string; kind: StartKind; title: string; groupName: string; groupKind: GroupKind; newGroup: boolean; href: string };

export type StartResult =
  | { kind: "done"; started: StartedPlan }
  /** No definite answer: it may have landed. Only ever sent again as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the group's plans or currency changed first. Review again, then confirm again. */
  | { kind: "stale"; message: string }
  /** Not saved: no longer in that group. */
  | { kind: "gone"; message: string }
  /** Not saved: the ledger refused it, or the form wasn't one this page sends. */
  | { kind: "refused"; message: string; errors?: FieldErrors }
  /** Not sent: nothing changed, and the same confirm can be pressed again. */
  | { kind: "unsent"; message: string };

// The cards' state -------------------------------------------------------------------------------------------------------

/**
 * Everything the cards show, as one value: whether they're out, the picked card and its form with what's wrong, the summary
 * being confirmed, whether it went without an answer (`pending`: then it's only ever sent again as it was), what's on its
 * way, and the plan the ledger confirmed.
 */
export type StartState = {
  open: boolean;
  picked: StartKind | null;
  form: StartForm | null;
  errors: FieldErrors;
  message: string | null;
  /** The summary on show, and the very form it was made from. */
  review: { view: StartReview; form: StartForm } | null;
  pending: boolean;
  /** How many times this summary's ticket has been sent. */
  attempts: number;
  busy: "checking" | "sending" | null;
  started: StartedPlan | null;
};

export type StartAction =
  | { type: "open" }
  | { type: "close" }
  | { type: "pick"; kind: StartKind; groups: readonly StartGroup[] | null; preset: string | null }
  | { type: "change"; patch: Partial<StartForm> }
  | { type: "check" }
  | { type: "checked"; form: StartForm; result: ReviewResult; note?: string | null }
  | { type: "edit" }
  | { type: "send" }
  | { type: "sent"; result: StartResult };

export const closedStart = (open = false): StartState => ({
  open, picked: null, form: null, errors: {}, message: null, review: null, pending: false, attempts: 0, busy: null, started: null,
});

/** The cards' next state. Nothing changes under something on its way, and a plan that went unanswered can't be edited away. */
export function startReducer(state: StartState, action: StartAction): StartState {
  const locked = state.busy !== null || state.started !== null;
  switch (action.type) {
    case "open":
      return state.open ? state : { ...state, open: true };
    case "close":
      // Put away, the summary waiting for an answer is kept, to be sent again as it was when they're dealt again.
      if (locked) return state;
      return state.pending ? { ...state, open: false, message: null } : closedStart(false);
    case "pick":
      if (locked) return state;
      if (state.pending) return { ...state, open: true, message: MESSAGES.uncertain };
      return {
        ...state, open: true, picked: action.kind, errors: {}, message: null, review: null,
        form: state.form ? { ...state.form, kind: action.kind } : newForm(action.kind, action.groups, action.preset),
      };
    case "change":
      if (locked || state.review || !state.form) return state;
      return { ...state, form: { ...state.form, ...action.patch }, message: null };
    case "check":
      if (locked) return state;
      return { ...state, busy: "checking", message: null };
    case "checked": {
      if (state.started || state.busy === "sending" || state.pending) return state;
      const base = { ...state, busy: null, form: action.form };
      const r = action.result;
      if (r.ok) return { ...base, errors: {}, message: action.note ?? null, review: { view: r.review, form: action.form }, pending: false, attempts: 0 };
      return { ...base, errors: r.errors ?? {}, message: r.message ?? null, review: null, form: r.gone ? { ...action.form, group: "" } : action.form };
    }
    case "edit":
      if (locked || state.pending) return state;
      return { ...state, review: null, message: null };
    case "send":
      if (locked || !state.review) return state;
      return { ...state, busy: "sending", message: null, attempts: state.attempts + 1 };
    case "sent": {
      const base = { ...state, busy: null };
      const r = action.result;
      switch (r.kind) {
        case "done": return { ...base, review: null, pending: false, message: null, started: r.started };
        case "uncertain": return { ...base, pending: true, message: r.message };
        case "unsent": return { ...base, message: r.message };
        case "stale": return { ...base, review: null, pending: false, message: r.message };
        case "gone": return { ...base, review: null, pending: false, message: r.message, form: base.form && { ...base.form, group: "" } };
        case "refused": return { ...base, review: null, pending: false, message: r.message, errors: r.errors ?? {} };
      }
    }
  }
}
