import type { GroupKind, GroupStart, PlanCreate, PlanFailure, PlanResourceDetail, PlanResourceList, PlanWrite, StartDraft, StartFailure, Started } from "@kitty/core";

/**
 * Phase 5: Start a plan from the Plans tab. A pot, budget, bill or list, in one of my groups or in a new group made with it.
 * Type-only imports and money passed in, so plain Node can load this file as is.
 *
 * Everything is checked here as the ledger checks it, in the currency of the group it goes to, and confirmed on a summary
 * before one request goes: planResources.create against the board version just read for an existing group, or startGroup
 * for a new group and its plan together. Never two writes, and nothing is queued for later.
 *
 * A request whose answer never came may have landed. It stays frozen with its IDs and is only ever sent again as it was, so
 * the ledger makes it at most once; a new request is made only after a definite answer.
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

/**
 * What a plan is for, as the ledger takes it (Categories.All): never guessed from its title, and never left to the ledger's
 * "other", since a monthly budget counts its category's spending and a bill's, pot's or list's spending counts by its own.
 */
export const PLAN_CATEGORIES = ["food", "groceries", "transport", "accommodation", "utilities", "rent", "entertainment", "shopping", "other"] as const;
export type PlanCategory = (typeof PLAN_CATEGORIES)[number];

export function isCategory(value: unknown): value is PlanCategory {
  return typeof value === "string" && (PLAN_CATEGORIES as readonly string[]).includes(value);
}

/** Under the categories until one is picked. */
export const CATEGORY_HINT = "Pick one: Kitty never guesses it from the name.";

/** "Groceries" for groceries. */
export function categoryName(category: PlanCategory): string {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

/** The group choice for a new group made with the plan. A group's ID is a UUID, so never this. */
export const NEW_GROUP = "new";
/** The ledger's limits: a plan's title, a group's name, and any amount (SplitCalculator.MaxTotalMinor). */
export const MAX_TITLE = 120;
export const MAX_GROUP_NAME = 60;
export const MAX_MINOR = 10_000_000_000;

/** @kitty/money, passed in: read what was typed in a currency, and show an amount. */
export type StartMoney = {
  parse(text: string, currency: string): number | null;
  format(minor: number, currency: string): string;
};

/** One of my groups, as GET /groups lists it. */
export type StartGroup = { id: string; name: string; currency: string; kind: GroupKind };

/** What the form is checked against: my groups as last read, the phone's date (YYYY-MM-DD) and the currencies Kitty takes. */
export type StartContext = { groups: readonly StartGroup[]; today: string; currencies: readonly string[] };

/**
 * The sheet as typed. Only what the kind takes is ever sent: `amount` is a pot's optional target, a budget's limit or a
 * bill's amount (its estimate when `estimated`); `ask` a pot's optional ask of each person; `date` a pot's optional
 * "needed by" or a bill's due date, optional unless it repeats `monthly`, when it's the first; `period` and `endsOn` a
 * budget's. `category` is null until the person picks one. `group` is an existing group's ID, NEW_GROUP, or null until
 * chosen; the new group's fields count only for NEW_GROUP.
 */
export type StartForm = {
  kind: StartKind;
  title: string;
  category: PlanCategory | null;
  amount: string;
  ask: string;
  date: string;
  period: "monthly" | "until";
  endsOn: string;
  /** A bill's: once (false) or every month from its due date. */
  monthly: boolean;
  /** A bill's: the amount is exact (false) or an estimate, whose total is confirmed later. */
  estimated: boolean;
  group: string | null;
  groupName: string;
  groupKind: GroupKind;
  currency: string;
};

type PlanBody = Omit<PlanCreate, "id" | "version">;

/** Where it goes and what is sent, without IDs: they're made once, when it's first sent. */
export type StartRequest =
  | { to: "existing"; groupId: string; version: number; plan: PlanBody }
  | { to: "new"; draft: StartDraft };

/** Everything the person confirms before anything is sent, and the request it becomes. Frozen all the way down. */
export type StartReview = {
  kind: StartKind;
  title: string;
  category: PlanCategory;
  groupName: string;
  groupKind: GroupKind;
  currency: string;
  newGroup: boolean;
  amountText: string | null;
  /** A pot's ask of each person, as shown, apart from its target. */
  askText: string | null;
  /** The summary's lines, as shown. */
  lines: readonly string[];
  request: StartRequest;
};

/** A checked form waiting for the board's version (an existing group) before it can be confirmed. */
export type StartSpec = Omit<StartReview, "request"> & ({ to: "existing"; groupId: string; plan: PlanBody } | { to: "new"; draft: StartDraft });

export const MESSAGES = {
  offline: "Starting a plan needs a connection.",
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
  currencyChanged: "That group's currency changed. Check the amount, then review again.",
  stale: "The group's plans just changed. Check the plan and confirm again.",
  gone: "You're not in that group any more. Choose another group.",
  uncertain: "Kitty didn't confirm the plan. It may already be saved: send the very same plan again (never saved twice), or check your plans.",
  busy: "Still starting your plan. Try again in a moment.",
} as const;

/** What a pot's ask is, under it on the summary: the ledger keeps it as a request only, met by money actually put in. */
export const ASK_NOTE = "Only a request: it creates no debt and counts no money until someone puts money in";
/** What an estimated bill is, on the summary: the ledger takes payments past it until its total is confirmed. */
export const ESTIMATE_NOTE = "An estimate: payments can go past it until its total is confirmed";
/** What a monthly bill is, on the summary: the ledger adds each month's bill ahead of it, and adding one pays nothing. */
export const MONTHLY_NOTE = "Each month's bill is added before it's due: adding one pays nothing and nobody owes anything";

/**
 * What its category does to the group's budgets, as the ledger counts them (PlanningEndpoints.ViewAsync): a monthly budget
 * takes its category's spending that month not counted against another budget, its category's bills and pots paid from
 * shared funds, and whatever is counted against it; an until budget only what's counted against it. A bill's payments, a
 * pot's spending and a list's shops are spending in the plan's category, unless a shop is counted against a chosen budget.
 */
export function countingNote(kind: StartKind, category: PlanCategory, period: StartForm["period"] = "monthly"): string {
  const name = categoryName(category);
  switch (kind) {
    case "budget":
      return period === "until"
        ? `It counts only spending counted against it, up to its end: other ${name} spending isn't included`
        : `Each month it counts ${name} spending not counted against another budget, ${name} bills and pots paid from shared funds, and anything counted against it`;
    case "bill":
      return `Payments towards it count in a monthly ${name} budget, if the group has one`;
    case "pot":
      return `Spending from it counts in a monthly ${name} budget, if the group has one; money put in doesn't`;
    case "list":
      return `A shop from it counts in a monthly ${name} budget, if the group has one, unless it's counted against a budget you choose`;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** A real calendar day the ledger takes (years 1900 to 9998), as YYYY-MM-DD. */
export function isDay(value: string): boolean {
  const m = DAY.exec(value);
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

/** My groups from GET /groups, well formed only; a kind the app doesn't know is a casual group. */
export function startGroups(list: unknown): StartGroup[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((g): StartGroup[] => {
    const r = g as { id?: unknown; name?: unknown; baseCurrency?: unknown; kind?: unknown } | null;
    if (typeof r !== "object" || r === null || !text(r.id) || typeof r.name !== "string" || !text(r.baseCurrency)) return [];
    return [{ id: r.id, name: r.name.trim() || "Untitled group", currency: r.baseCurrency.trim(), kind: r.kind === "household" ? "household" : "casual" }];
  });
}

/**
 * A new sheet for `kind`. With no groups at all it starts a new one; otherwise, or while `groups` is still unknown (null),
 * no group is chosen for the person. No category is ever chosen for them.
 */
export function newForm(kind: StartKind, groups: readonly StartGroup[] | null, currency = "ZAR"): StartForm {
  return {
    kind, title: "", category: null, amount: "", ask: "", date: "", period: "monthly", endsOn: "", monthly: false, estimated: false,
    group: groups !== null && groups.length === 0 ? NEW_GROUP : null, groupName: "", groupKind: "casual", currency,
  };
}

/** The currency the amount is typed in: the chosen group's, or the new group's; null until a group is chosen. */
export function currencyOf(form: StartForm, groups: readonly StartGroup[]): string | null {
  if (form.group === NEW_GROUP) return form.currency;
  return groups.find((g) => g.id === form.group)?.currency ?? null;
}

/** Which fields the sheet shows for a kind; a bill's are named for how often it's due and whether its amount is an estimate. */
export function fieldsOf(kind: StartKind, bill: Pick<StartForm, "monthly" | "estimated"> = { monthly: false, estimated: false }):
  { amount: string | null; ask: string | null; date: string | null; period: boolean } {
  switch (kind) {
    case "pot": return { amount: "Target (optional)", ask: "Ask each person (optional)", date: "Needed by (optional)", period: false };
    case "budget": return { amount: "Limit", ask: null, date: null, period: true };
    case "bill": return { amount: bill.estimated ? "Estimated amount" : "Amount", ask: null, date: bill.monthly ? "First due on" : "Due on (optional)", period: false };
    case "list": return { amount: null, ask: null, date: null, period: false };
  }
}

const kindName = (kind: GroupKind) => (kind === "household" ? "Household · Fridge" : "Casual · Table");

/** An amount typed in `currency`: a whole, positive number of its minor units within the ledger's limit, or what's wrong. */
function amountOf(typed: string, currency: string, money: StartMoney, empty: string): number | { error: string } {
  const minor = money.parse(typed, currency);
  if (minor === null || !Number.isSafeInteger(minor) || minor <= 0) return { error: empty };
  if (minor > MAX_MINOR) return { error: MESSAGES.big };
  return minor;
}

/**
 * The form checked as the ledger checks it, or the first thing to fix. Amounts are read in the currency of the group the
 * plan goes to, and only the fields its kind takes are kept.
 */
export function check(form: StartForm, ctx: StartContext, money: StartMoney): StartSpec | { error: string } {
  const title = form.title.trim();
  if (title.length < 1 || title.length > MAX_TITLE) return { error: MESSAGES.title };

  let where: { groupName: string; groupKind: GroupKind; currency: string; existing: StartGroup | null };
  if (form.group === null) return { error: MESSAGES.group };
  if (form.group === NEW_GROUP) {
    const name = form.groupName.trim();
    if (name.length < 1 || name.length > MAX_GROUP_NAME) return { error: MESSAGES.groupName };
    if (!ctx.currencies.includes(form.currency)) return { error: MESSAGES.currency };
    where = { groupName: name, groupKind: form.groupKind === "household" ? "household" : "casual", currency: form.currency, existing: null };
  } else {
    const group = ctx.groups.find((g) => g.id === form.group);
    if (!group) return { error: MESSAGES.groupGone };
    where = { groupName: group.name, groupKind: group.kind, currency: group.currency, existing: group };
  }
  // Only one of the ledger's own values, as picked: anything else, a blank included, is asked for again.
  const category = form.category;
  if (!isCategory(category)) return { error: MESSAGES.category };
  const body = planOf(form, title, category, where.currency, ctx.today, money);
  if ("error" in body) return body;

  const shown = {
    kind: form.kind, title, category, groupName: where.groupName, groupKind: where.groupKind, currency: where.currency, amountText: body.amountText,
    askText: body.askText,
  };
  const lines = [`${CARDS[form.kind].name} · ${title}`, ...body.lines, `Category: ${categoryName(category)}`,
    countingNote(form.kind, category, form.period === "until" ? "until" : "monthly")];
  if (where.existing) {
    lines.push(`In ${where.groupName} (${where.currency})`);
    return { ...shown, newGroup: false, lines, to: "existing", groupId: where.existing.id, plan: body.plan };
  }
  lines.push(`In a new group: ${where.groupName} · ${kindName(where.groupKind)} · ${where.currency}`);
  const draft: StartDraft = { group: { name: where.groupName, baseCurrency: where.currency, kind: where.groupKind }, plan: body.plan };
  return { ...shown, newGroup: true, lines, to: "new", draft };
}

/** The plan's body for its kind, and its lines on the summary: only the fields that kind takes. */
function planOf(form: StartForm, title: string, category: PlanCategory, currency: string, today: string, money: StartMoney):
  { plan: PlanBody; amountText: string | null; askText: string | null; lines: string[] } | { error: string } {
  const dated = (value: string) => value === "" || isDay(value);
  switch (form.kind) {
    case "pot": {
      let target: number | null = null;
      if (form.amount.trim() !== "") {
        const a = amountOf(form.amount, currency, money, MESSAGES.target);
        if (typeof a !== "number") return a;
        target = a;
      }
      let ask: number | null = null;
      if (form.ask.trim() !== "") {
        const a = amountOf(form.ask, currency, money, MESSAGES.ask);
        if (typeof a !== "number") return a;
        ask = a;
      }
      if (!dated(form.date)) return { error: MESSAGES.date };
      const amountText = target === null ? null : money.format(target, currency);
      const askText = ask === null ? null : money.format(ask, currency);
      const lines = [amountText === null ? "No target: put in what you like" : `Target ${amountText}`];
      if (askText !== null) lines.push(`Asked of each person ${askText}`, ASK_NOTE);
      if (form.date !== "") lines.push(`Needed by ${dayText(form.date)}`);
      // No ask is left out, so the pot goes exactly as one without an ask always did; the ledger reads it as none.
      const plan: PlanBody = { kind: "pot", title, category, targetMinor: target, dueOn: form.date || null, monthly: false, estimated: false,
        ...(ask === null ? {} : { askPerMemberMinor: ask }) };
      return { plan, amountText, askText, lines };
    }
    case "budget": {
      const a = amountOf(form.amount, currency, money, MESSAGES.limit);
      if (typeof a !== "number") return a;
      const month = today.slice(0, 7);
      const until = form.period === "until";
      if (until && (!isDay(form.endsOn) || form.endsOn < `${month}-01`)) return { error: MESSAGES.endsOn };
      const amountText = money.format(a, currency);
      // Placed in the phone's month, so "this month" and the earliest end are the ones the person sees.
      const plan: PlanBody = { kind: "budget", title, category, targetMinor: a, monthly: false, estimated: false, budgetPeriod: until ? "until" : "monthly",
        budgetEndsOn: until ? form.endsOn : null, month };
      return { plan, amountText, askText: null, lines: [until ? `Limit ${amountText} until ${dayText(form.endsOn)}` : `Limit ${amountText} a month, from this month`] };
    }
    case "bill": {
      // An estimate is still a positive amount (PlanWriter.Create); a monthly bill needs its first due date to repeat from.
      const a = amountOf(form.amount, currency, money, MESSAGES.bill);
      if (typeof a !== "number") return a;
      const monthly = form.monthly === true;
      const estimated = form.estimated === true;
      if (monthly && form.date === "") return { error: MESSAGES.firstDue };
      if (!dated(form.date)) return { error: MESSAGES.date };
      const amountText = money.format(a, currency);
      const lines = [
        estimated ? `Estimated ${amountText}` : `Amount ${amountText}`,
        monthly ? `Every month, first due ${dayText(form.date)}` : form.date === "" ? "No due date" : `Due ${dayText(form.date)}`,
      ];
      if (estimated) lines.push(ESTIMATE_NOTE);
      if (monthly) lines.push(MONTHLY_NOTE);
      return { plan: { kind: "bill", title, category, targetMinor: a, dueOn: form.date || null, monthly, estimated }, amountText, askText: null, lines };
    }
    case "list":
      return { plan: { kind: "list", title, category, monthly: false, estimated: false }, amountText: null, askText: null, lines: ["A shared list: no money changes hands"] };
  }
}

function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) frozen(inner);
    Object.freeze(value);
  }
  return value;
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * The summary to confirm, its own copy, frozen. An existing group's plan is checked against its board just read: the
 * version it will be sent at, and the group's currency, which must still be the one the amount was read in. A new group's
 * board starts at 0, so it takes no board.
 */
export function review(spec: StartSpec, board: Pick<PlanResourceList, "version" | "currency"> | null): StartReview | { error: string } {
  // The category on the summary is the one sent, and one the ledger takes.
  const sent = spec.to === "new" ? spec.draft.plan.category : spec.plan.category;
  if (!isCategory(spec.category) || sent !== spec.category) return { error: MESSAGES.category };
  const shown = copy({
    kind: spec.kind, title: spec.title, category: spec.category, groupName: spec.groupName, groupKind: spec.groupKind, currency: spec.currency, newGroup: spec.newGroup,
    amountText: spec.amountText, askText: spec.askText, lines: spec.lines,
  });
  if (spec.to === "new") {
    const request: StartRequest = { to: "new", draft: copy(spec.draft) };
    return frozen<StartReview>({ ...shown, request });
  }
  if (board === null || !Number.isSafeInteger(board.version) || board.version < 0) throw new TypeError("An existing group's plan needs its board's version.");
  if (typeof board.currency !== "string" || board.currency.trim() !== spec.currency) return { error: MESSAGES.currencyChanged };
  const request: StartRequest = { to: "existing", groupId: spec.groupId, version: board.version, plan: copy(spec.plan) };
  return frozen<StartReview>({ ...shown, request });
}

/** Everything on the summary, read out as one. */
export function summary(r: Pick<StartReview, "lines">): string {
  return `Check before starting: ${r.lines.join(". ")}.`;
}

/** The confirm button's spoken name. */
export function confirmLabel(r: Pick<StartReview, "title" | "groupName" | "newGroup">): string {
  return r.newGroup ? `Confirm: start ${r.title} in the new group ${r.groupName}` : `Confirm: start ${r.title} in ${r.groupName}`;
}

/** A plan the ledger confirmed: where it is, to open it, and the group it was dealt to; `newGroup` when made with it. */
export type StartedPlan = { groupId: string; planId: string; kind: StartKind; title: string; groupName: string; groupKind: GroupKind; newGroup: boolean };

export type StartOutcome =
  | { kind: "done"; plan: StartedPlan; detail: PlanResourceDetail; review: StartReview }
  /** No definite answer: it stays frozen, to be sent again only as it was. */
  | { kind: "uncertain"; message: string }
  /** Not saved: the group's plans changed first. Read the board again and confirm again. */
  | { kind: "stale"; message: string }
  /** Not saved: the person isn't in that group any more. */
  | { kind: "gone"; message: string }
  /** Not saved: the ledger refused it. */
  | { kind: "refused"; message: string }
  /** Not sent. */
  | { kind: "offline"; message: string };

type Failure = { kind?: PlanFailure | StartFailure; status?: number; code?: string; message?: string };
type Answer = { groupId: string; detail: PlanResourceDetail; groupName?: string; groupKind?: string };
type Frozen = { review: StartReview; groupId: string; planId: string; send(): Promise<Answer>; tried: boolean };

const isKind = (k: unknown): k is StartKind => k === "pot" || k === "budget" || k === "bill" || k === "list";

/**
 * Sends confirmed plans: one at a time, and one without a definite answer only ever again as it was. `create` is
 * planResources(…).create for an existing group, `start` is startGroup for a new one, `find` reads a plan back (null when
 * it isn't there) to tell whether a request that went unanswered landed, and `online` says whether to send at all.
 */
export function createStartSubmitter(deps: {
  create(groupId: string, plan: PlanCreate): PlanWrite;
  start(draft: StartDraft): GroupStart;
  find(groupId: string, planId: string): Promise<PlanResourceDetail | null>;
  online(): boolean;
}) {
  if (typeof deps?.create !== "function" || typeof deps.start !== "function" || typeof deps.find !== "function" || typeof deps.online !== "function") {
    throw new TypeError("Starting a plan needs a way to send it, read it back and know it's online.");
  }
  let frozenWrite: Frozen | null = null;
  let out: Promise<StartOutcome> | null = null;

  const done = (f: Frozen, a: Answer): StartOutcome => {
    const r = f.review;
    const plan: StartedPlan = {
      groupId: a.groupId, planId: a.detail.plan.id, kind: isKind(a.detail.plan.kind) ? a.detail.plan.kind : r.kind, title: a.detail.plan.title || r.title,
      groupName: a.groupName?.trim() || r.groupName, groupKind: a.groupKind === "household" ? "household" : a.groupKind === undefined ? r.groupKind : "casual",
      newGroup: r.request.to === "new",
    };
    return { kind: "done", plan, detail: a.detail, review: r };
  };

  /** A conflict that may be this very request having landed earlier: read it back before calling it anything else. */
  async function landed(f: Frozen, otherwise: StartOutcome): Promise<StartOutcome> {
    try {
      const detail = await deps.find(f.groupId, f.planId);
      return detail ? done(f, { groupId: f.groupId, detail }) : otherwise;
    } catch {
      return { kind: "uncertain", message: MESSAGES.uncertain };
    }
  }

  async function outcome(f: Frozen, e: unknown, before: boolean): Promise<StartOutcome> {
    const x = (typeof e === "object" && e !== null ? e : {}) as Failure;
    switch (x.kind) {
      case "conflict":
        if (x.code === "request_in_progress") return { kind: "uncertain", message: MESSAGES.busy };
        if (f.review.request.to === "new") return landed(f, { kind: "refused", message: x.message ?? MESSAGES.uncertain });
        // The board moved on: someone else's change, or this one landed after an answer that never came.
        return before ? landed(f, { kind: "stale", message: MESSAGES.stale }) : { kind: "stale", message: MESSAGES.stale };
      case "forbidden":
      case "not-found":
        return { kind: "gone", message: MESSAGES.gone };
      case "refused":
        return { kind: "refused", message: x.message ?? "Kitty couldn't start the plan." };
      case "http":
        // Only the ledger checking it and refusing it is definite. A 2xx without a body or the server failing may have
        // committed, and a 401, 408 or 429 means it wasn't looked at: none of those lets go of it.
        if (x.status === 400 || x.status === 422) return { kind: "refused", message: x.message ?? "Kitty couldn't start the plan." };
        return { kind: "uncertain", message: MESSAGES.uncertain };
      default:
        return { kind: "uncertain", message: MESSAGES.uncertain };
    }
  }

  function send(f: Frozen): Promise<StartOutcome> {
    const before = f.tried;
    f.tried = true;
    const answer = f.send().then(
      (a) => done(f, a),
      (e) => outcome(f, e, before),
    ).then((result) => {
      if (result.kind !== "uncertain" && frozenWrite === f) frozenWrite = null;
      return result;
    }).finally(() => {
      out = null;
    });
    out = answer;
    return answer;
  }

  function build(r: StartReview): Frozen {
    const request = r.request;
    if (request.to === "existing") {
      const write = deps.create(request.groupId, { ...request.plan, version: request.version });
      return { review: r, groupId: request.groupId, planId: write.id, tried: false, send: () => write.send().then((detail) => ({ groupId: request.groupId, detail })) };
    }
    const start = deps.start(request.draft);
    return {
      review: r, groupId: start.groupId, planId: start.planId, tried: false,
      send: () => start.send().then((s: Started) => ({ groupId: s.group.id, detail: s.plan, groupName: s.group.name, groupKind: s.group.kind })),
    };
  }

  return {
    /** The plan sent without a definite answer, if any: until it has one, nothing else can be sent. */
    get pending(): StartReview | null {
      return frozenWrite?.review ?? null;
    },
    get sending(): boolean {
      return out !== null;
    },
    /** Sends a confirmed plan. A second tap while it's out gets the same answer; with one pending it's refused. */
    submit(r: StartReview): Promise<StartOutcome> {
      if (out) return out;
      if (frozenWrite) throw new Error("A plan is still waiting for an answer: send it again as it was.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      const f = build(r);
      frozenWrite = f; // kept before it goes, so a lost answer can only be retried
      return send(f);
    },
    /** Sends the pending plan again: the same body and IDs. */
    retry(): Promise<StartOutcome> {
      if (out) return out;
      if (!frozenWrite) throw new Error("There's no plan waiting for an answer.");
      if (!deps.online()) return Promise.resolve({ kind: "offline", message: MESSAGES.offline });
      return send(frozenWrite);
    },
  };
}

export type StartSubmitter = ReturnType<typeof createStartSubmitter>;
