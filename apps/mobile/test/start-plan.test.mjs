import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import { startGroup } from "../../../packages/core/src/start-plan.ts";
import {
  ASK_NOTE, CARDS, categoryName, check, confirmLabel, countingNote, createStartSubmitter, currencyOf, dayText, ESTIMATE_NOTE, fieldsOf, isCategory, isDay,
  MAX_MINOR, MESSAGES, MONTHLY_NOTE, NEW_GROUP, newForm, PLAN_CATEGORIES, review, START_KINDS, startGroups, summary,
} from "../src/plans/startPlanModel.ts";

// Plain `node --test` (Node 24 strips the types): the real Start a plan model, over the real typed plan client and
// startGroup, against a stub ledger that keeps Idempotency-Keys and board versions as Kitty.Ledger does.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [FLAT, HOME, TOKYO, GONE] = [0xa1, 0xa2, 0xa3, 0xa4].map(id);
const ME = id(0xd1);
const TODAY = "2026-12-21";
const CURRENCIES = ["EUR", "JPY", "USD", "ZAR"];

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });

/** Precision as @kitty/money has it: two decimals for rand, none for yen. Every currency asked for is noted. */
const EXPONENT = { ZAR: 2, JPY: 0, EUR: 2, USD: 2 };
const asked = [];
const money = {
  parse(text, currency) {
    asked.push(currency);
    const m = /^(\d{1,12})(?:[.,](\d+))?$/.exec(text.trim());
    const fraction = m?.[2] ?? "";
    return m && fraction.length <= EXPONENT[currency] ? Number(m[1] + fraction.padEnd(EXPONENT[currency], "0")) : null;
  },
  format: (minor, currency) => `${currency} ${minor}`,
};

const summaries = () => [
  { id: FLAT, name: "Flat 4", baseCurrency: "ZAR", memberCount: 3, myNet: [], kind: "casual" },
  { id: HOME, name: "17 Acacia Rd", baseCurrency: "ZAR ", memberCount: 2, myNet: [], kind: "household" },
  { id: TOKYO, name: "Tokyo", baseCurrency: "JPY", memberCount: 4, myNet: [] },
];
const ctx = (over = {}) => ({ groups: startGroups(summaries()), today: TODAY, currencies: CURRENCIES, ...over });
/** The category each test's person picks for its kind of plan, unless a test picks another. */
const PICKED = { pot: "transport", budget: "groceries", bill: "utilities", list: "groceries" };
const form = (over = {}) => ({ ...newForm("pot", ctx().groups), title: "Cape Town trip", group: FLAT, category: PICKED[over.kind ?? "pot"], ...over });
/** The summary's category lines for a kind with its picked category: what it is, and what that does to the budgets. */
const counted = (kind, period = "monthly", category = PICKED[kind]) => [`Category: ${categoryName(category)}`, countingNote(kind, category, period)];
const specFor = (over = {}, c = ctx()) => {
  const spec = check(form(over), c, money);
  assert.ok(!("error" in spec), `no spec: ${spec.error}`);
  return spec;
};
const reviewFor = (over = {}, board = { version: 4, currency: "ZAR" }) => {
  const spec = specFor(over);
  const r = review(spec, spec.to === "new" ? null : board);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};

/** As the ledger makes it: a new pot is a collection kept by its creator, and an ask is all left, as nothing is in yet. */
const resource = (body) => ({
  id: body.id, kind: body.kind, title: body.title.trim(), category: body.category ?? "other", targetMinor: body.targetMinor ?? null, usedMinor: 0,
  remainingMinor: body.targetMinor ?? null, dueOn: body.dueOn ?? null, monthly: body.monthly, estimated: body.estimated, claimedBy: null,
  holderId: body.kind === "pot" ? ME : null, closed: false, custody: body.kind === "pot" ? "holder" : null, pledgedMinor: 0,
  askPerMemberMinor: body.askPerMemberMinor ?? null, askLeftMinor: body.askPerMemberMinor ?? null, budgetPeriod: body.budgetPeriod ?? null,
  budgetEndsOn: body.budgetEndsOn ?? null, itemCount: null, itemsLeft: null,
});
/** Categories.All, as Kitty.Ledger has it. */
const LEDGER_CATEGORIES = ["food", "groceries", "transport", "accommodation", "utilities", "rent", "entertainment", "shopping", "other"];
/**
 * PlanWriter.Create: a category, when given, is one of the ledger's (left out, it's "other"); only a pot (a collection)
 * asks each member, positive and within SplitCalculator.MaxTotalMinor; only a bill repeats monthly, and only from a first
 * due date; only a bill is an estimate.
 */
const askRefused = (plan) =>
  plan.category != null && !LEDGER_CATEGORIES.includes(plan.category)
    ? { status: 400, error: problem(400, "validation_failed", "Choose an existing expense category.") }
    : plan.askPerMemberMinor != null && (plan.kind !== "pot" || !Number.isSafeInteger(plan.askPerMemberMinor) || plan.askPerMemberMinor <= 0 || plan.askPerMemberMinor > MAX_MINOR)
    ? { status: 400, error: problem(400, "validation_failed", "Only a collection asks each member for an amount, positive and within the expense limit.") }
    : plan.monthly && (plan.kind !== "bill" || plan.dueOn == null)
      ? { status: 400, error: problem(400, "validation_failed", "Monthly bills need a first due date.") }
      : plan.estimated && plan.kind !== "bill"
        ? { status: 400, error: problem(400, "validation_failed", "Only bills can be estimates.") }
        : null;

/**
 * POST /groups/{groupId}/plans, POST /groups/with-plan and GET /groups/{groupId}/plans/{planId} as openapi-fetch hands them
 * back. An Idempotency-Key replays its stored answer (422 with another body); a plan at another version is 409
 * plan_changed; a group or plan ID already used is 409 already_exists; someone not in the group gets 404. `forget()` drops
 * the stored answers, as the ledger does after a day. `script` queues one-off behaviour for the next POSTs: { before:
 * "network" } fails before the ledger sees it, { after: "network" } commits and loses the reply, { hold } waits for that
 * promise, { status, error } answers so; { get: "network" } fails the next read.
 */
function fakeLedger() {
  const state = {
    boards: new Map([[FLAT, { version: 4, currency: "ZAR", plans: new Map() }], [HOME, { version: 9, currency: "ZAR", plans: new Map() }]]),
    groups: new Map(), applied: [], calls: [], script: [], reads: [], replies: new Map(),
  };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  const detail = (board, plan) => ({ version: board.version, currency: board.currency, month: "2026-12", meId: ME, missingRates: 0, activity: [], plan, items: null });
  const used = (planId) => [...state.boards.values()].some((b) => b.plans.has(planId));

  function apply(path, init) {
    if (path === "/groups/with-plan") {
      const { group, plan } = init.body;
      if (state.boards.has(group.id) || used(plan.id)) return { status: 409, error: problem(409, "already_exists") };
      if (!CURRENCIES.includes(group.baseCurrency)) return { status: 400, error: problem(400, "currency_unsupported", `'${group.baseCurrency}' is not a supported currency.`) };
      const refused = askRefused(plan);
      if (refused) return refused; // the group and its plan together, or neither
      const board = { version: 1, currency: group.baseCurrency, plans: new Map([[plan.id, resource(plan)]]) };
      state.boards.set(group.id, board);
      state.groups.set(group.id, { id: group.id, name: group.name.trim(), baseCurrency: group.baseCurrency, colour: null, kind: group.kind ?? "casual",
        coordinatorMemberId: group.kind === "household" ? ME : null, members: [] });
      state.applied.push(init.body);
      return { status: 201, data: { group: state.groups.get(group.id), plan: detail(board, board.plans.get(plan.id)) } };
    }
    const board = state.boards.get(init.params.path.groupId);
    if (!board) return { status: 404, error: problem(404, "not_found") };
    if (init.body.version !== board.version || used(init.body.id)) return { status: 409, error: problem(409, "plan_changed") };
    const refused = askRefused(init.body);
    if (refused) return refused;
    board.version += 1;
    board.plans.set(init.body.id, resource(init.body));
    state.applied.push(init.body);
    return { status: 201, data: detail(board, board.plans.get(init.body.id)) };
  }

  async function POST(path, init) {
    state.calls.push({ path, params: init.params, headers: init.headers, body: init.body });
    const next = state.script.shift() ?? {};
    if (next.hold) await next.hold;
    if (next.before === "network") throw new TypeError("fetch failed");
    if (next.status) return reply(next.status, undefined, next.error);
    const key = init.headers["Idempotency-Key"];
    const request = JSON.stringify(init.body);
    const seen = state.replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    const result = apply(path, init);
    state.replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }

  async function GET(path, init) {
    state.reads.push({ path, params: init.params });
    if (state.script[0]?.get === "network") {
      state.script.shift();
      throw new TypeError("fetch failed");
    }
    const { groupId, planId } = init.params.path;
    const board = state.boards.get(groupId);
    const plan = board?.plans.get(planId);
    return plan ? reply(200, detail(board, plan)) : reply(404, undefined, problem(404, "not_found"));
  }

  return { state, client: { POST, GET }, forget: () => state.replies.clear() };
}

let operations = 0x1000; // every ID in the file is new, across screens as on a phone

/** One Plans screen's submitter, over `ledger`: a second call on the same ledger is another screen or account on the phone. */
function setup(ledger = fakeLedger()) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const net = { online: true };
  const submitter = createStartSubmitter({
    create: (groupId, plan) => planResources(ledger.client, groupId, uuid).create(plan),
    start: (draft) => startGroup(ledger.client, uuid, draft),
    find: async (groupId, planId) => {
      try {
        return await planResources(ledger.client, groupId, uuid).get(planId);
      } catch (e) {
        if (e.kind === "not-found" || e.kind === "forbidden") return null;
        throw e;
      }
    },
    online: () => net.online,
  });
  return { ledger, made, net, submitter };
}

describe("the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/startPlanModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("a submitter needs a way to send, to read back and to know it's online", () => {
    assert.throws(() => createStartSubmitter(undefined), TypeError);
    assert.throws(() => createStartSubmitter({ create: () => null, start: () => null, online: () => true }), TypeError);
  });

  test("four cards, in the dealt order, each with its name and what it's for", () => {
    assert.deepEqual(START_KINDS, ["pot", "budget", "bill", "list"]);
    assert.deepEqual(START_KINDS.map((k) => CARDS[k].name), ["Pot", "Budget", "Bill", "List"]);
  });
});

describe("my groups and the form", () => {
  test("well-formed groups only, the currency trimmed, and a kind the app doesn't know is casual", () => {
    const list = [...summaries(), null, { id: "", name: "x", baseCurrency: "ZAR" }, { id: GONE, name: "No money" }, { id: GONE, name: " ", baseCurrency: "EUR", kind: "weird" }];
    assert.deepEqual(startGroups(list), [
      { id: FLAT, name: "Flat 4", currency: "ZAR", kind: "casual" },
      { id: HOME, name: "17 Acacia Rd", currency: "ZAR", kind: "household" },
      { id: TOKYO, name: "Tokyo", currency: "JPY", kind: "casual" },
      { id: GONE, name: "Untitled group", currency: "EUR", kind: "casual" },
    ]);
    assert.deepEqual(startGroups(null), []);
  });

  test("no group is chosen for the person; with none at all it's a new group, but not before the groups are known", () => {
    assert.equal(newForm("bill", ctx().groups).group, null);
    assert.equal(newForm("bill", []).group, NEW_GROUP);
    assert.equal(newForm("bill", null).group, null);
    assert.deepEqual(newForm("list", []), {
      kind: "list", title: "", category: null, amount: "", ask: "", date: "", period: "monthly", endsOn: "", monthly: false, estimated: false, group: NEW_GROUP, groupName: "",
      groupKind: "casual", currency: "ZAR",
    });
  });

  test("the amount is in the chosen group's currency, or the new group's", () => {
    const { groups } = ctx();
    assert.equal(currencyOf(form({ group: TOKYO }), groups), "JPY");
    assert.equal(currencyOf(form({ group: NEW_GROUP, currency: "EUR" }), groups), "EUR");
    assert.equal(currencyOf(form({ group: null }), groups), null);
    assert.equal(currencyOf(form({ group: GONE }), groups), null);
  });

  test("each kind's fields: a pot's target, ask and date are optional, a budget runs monthly or until, a list has none", () => {
    assert.deepEqual(fieldsOf("pot"), { amount: "Target (optional)", ask: "Ask each person (optional)", date: "Needed by (optional)", period: false });
    assert.deepEqual(fieldsOf("budget"), { amount: "Limit", ask: null, date: null, period: true });
    assert.deepEqual(fieldsOf("bill"), { amount: "Amount", ask: null, date: "Due on (optional)", period: false });
    assert.deepEqual(fieldsOf("list"), { amount: null, ask: null, date: null, period: false });
  });

  test("a bill's fields are named for its choices: an estimated amount, and a first due date once it repeats", () => {
    assert.deepEqual(fieldsOf("bill", { monthly: false, estimated: false }), fieldsOf("bill"));
    assert.deepEqual(fieldsOf("bill", { monthly: true, estimated: false }), { amount: "Amount", ask: null, date: "First due on", period: false });
    assert.deepEqual(fieldsOf("bill", { monthly: false, estimated: true }), { amount: "Estimated amount", ask: null, date: "Due on (optional)", period: false });
    assert.deepEqual(fieldsOf("pot", { monthly: true, estimated: true }), fieldsOf("pot"), "only a bill's change");
  });

  test("dates are real calendar days the ledger takes", () => {
    assert.deepEqual(["2026-12-21", "2028-02-29", "1900-01-01", "9998-12-31"].map(isDay), [true, true, true, true]);
    assert.deepEqual(["2026-02-30", "2027-02-29", "1899-12-31", "9999-01-01", "2026-1-01", "", "tomorrow"].map(isDay), [false, false, false, false, false, false, false]);
    assert.equal(dayText("2027-01-05"), "5 Jan 2027");
  });
});

describe("checked as the ledger checks it", () => {
  test("a pot without a target or date: just a title, to an existing group at the board's version", () => {
    const spec = specFor();
    assert.equal(spec.to, "existing");
    assert.equal(spec.groupId, FLAT);
    assert.deepEqual(spec.plan, { kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: null, dueOn: null, monthly: false, estimated: false });
    assert.deepEqual(spec.lines, ["Pot · Cape Town trip", "No target: put in what you like", ...counted("pot"), "In Flat 4 (ZAR)"]);
    assert.equal(spec.amountText, null);
    assert.equal(spec.askText, null);
    assert.ok(!("holderId" in spec.plan), "the ledger makes the caller its holder");
  });

  test("a pot's target and needed-by date, in the group's currency", () => {
    const spec = specFor({ amount: "12000", date: "2027-03-01", title: "  Cape Town trip " });
    assert.deepEqual(spec.plan, { kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: "2027-03-01", monthly: false, estimated: false });
    assert.deepEqual(spec.lines, ["Pot · Cape Town trip", "Target ZAR 1200000", "Needed by 1 Mar 2027", ...counted("pot"), "In Flat 4 (ZAR)"]);
  });

  test("a pot's target, when given, is above zero and within the ledger's limit", () => {
    for (const amount of ["0", "0,00", "abc", "-5", "1,234"]) assert.deepEqual(check(form({ amount }), ctx(), money), { error: MESSAGES.target }, amount);
    assert.deepEqual(check(form({ amount: String(MAX_MINOR / 100 + 1) }), ctx(), money), { error: MESSAGES.big });
    assert.equal(specFor({ amount: String(MAX_MINOR / 100) }).plan.targetMinor, MAX_MINOR);
    // A parser handing back a fraction of a minor unit, or more than a number holds exactly, is never sent.
    for (const parsed of [184.5, 2 ** 53, Infinity]) assert.deepEqual(check(form({ amount: "1" }), ctx(), { ...money, parse: () => parsed }), { error: MESSAGES.target });
  });

  test("a monthly budget: its limit, placed in the phone's month, with no due date or end", () => {
    const spec = specFor({ kind: "budget", title: "Groceries", amount: "3000" });
    assert.deepEqual(spec.plan, {
      kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, monthly: false, estimated: false, budgetPeriod: "monthly", budgetEndsOn: null,
      month: "2026-12",
    });
    assert.ok(!("dueOn" in spec.plan), "a budget takes a month, not a due date");
    assert.deepEqual(spec.lines, ["Budget · Groceries", "Limit ZAR 300000 a month, from this month", ...counted("budget"), "In Flat 4 (ZAR)"]);
    assert.deepEqual(check(form({ kind: "budget", amount: "" }), ctx(), money), { error: MESSAGES.limit });
  });

  test("a budget until a date: an end this month or later", () => {
    const until = (endsOn) => check(form({ kind: "budget", title: "Trip", amount: "500", period: "until", endsOn }), ctx(), money);
    assert.deepEqual(until("2026-11-30"), { error: MESSAGES.endsOn });
    assert.deepEqual(until(""), { error: MESSAGES.endsOn });
    assert.deepEqual(until("2026-02-30"), { error: MESSAGES.endsOn });
    assert.equal(until("2026-12-01").plan.budgetEndsOn, "2026-12-01", "the first of this month is the earliest the ledger takes");
    const spec = until("2027-01-10");
    assert.deepEqual([spec.plan.budgetPeriod, spec.plan.budgetEndsOn, spec.plan.month], ["until", "2027-01-10", "2026-12"]);
    assert.deepEqual(spec.lines.slice(1, 2), ["Limit ZAR 50000 until 10 Jan 2027"]);
    assert.deepEqual(spec.lines.slice(2, 4), counted("budget", "until"), "an until budget counts only what's counted against it");
  });

  test("a bill: an amount it needs, and an optional due date", () => {
    const spec = specFor({ kind: "bill", title: "Electricity", amount: "1240", date: "2027-01-01" });
    assert.deepEqual(spec.plan, { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-01", monthly: false, estimated: false });
    assert.deepEqual(spec.lines, ["Bill · Electricity", "Amount ZAR 124000", "Due 1 Jan 2027", ...counted("bill"), "In Flat 4 (ZAR)"]);
    assert.deepEqual(specFor({ kind: "bill", amount: "10" }).lines[2], "No due date");
    assert.deepEqual(check(form({ kind: "bill", amount: "" }), ctx(), money), { error: MESSAGES.bill });
    assert.deepEqual(check(form({ kind: "bill", amount: "10", date: "2026-13-01" }), ctx(), money), { error: MESSAGES.date });
  });

  test("a list: a title only, whatever else the form still holds from another card", () => {
    const spec = specFor({ kind: "list", title: "Saturday shop", amount: "500", date: "2027-01-01", period: "until", endsOn: "2027-02-01" });
    assert.deepEqual(spec.plan, { kind: "list", title: "Saturday shop", category: "groceries", monthly: false, estimated: false });
    assert.equal(spec.amountText, null);
    assert.deepEqual(spec.lines, ["List · Saturday shop", "A shared list: no money changes hands", ...counted("list"), "In Flat 4 (ZAR)"]);
  });

  test("a title from 1 to 120 characters, trimmed", () => {
    for (const title of ["", "   ", "x".repeat(121)]) assert.deepEqual(check(form({ title }), ctx(), money), { error: MESSAGES.title }, JSON.stringify(title));
    assert.equal(specFor({ title: ` ${"x".repeat(120)} ` }).title.length, 120);
  });

  test("a group must be chosen, and still be one of mine", () => {
    assert.deepEqual(check(form({ group: null }), ctx(), money), { error: MESSAGES.group });
    assert.deepEqual(check(form({ group: GONE }), ctx(), money), { error: MESSAGES.groupGone });
    assert.deepEqual(check(form(), ctx({ groups: ctx().groups.filter((g) => g.id !== FLAT) }), money), { error: MESSAGES.groupGone });
  });

  test("amounts are read in the group's own currency: no cents in yen, and never rescaled", () => {
    asked.length = 0;
    assert.deepEqual(check(form({ group: TOKYO, amount: "1500,5" }), ctx(), money), { error: MESSAGES.target });
    const spec = specFor({ group: TOKYO, amount: "1500" });
    assert.equal(spec.plan.targetMinor, 1500);
    assert.equal(spec.currency, "JPY");
    assert.deepEqual([...new Set(asked)], ["JPY"]);
  });

  test("a new group with it: a name, Table or Fridge, and a currency Kitty supports, in one draft", () => {
    const fresh = { group: NEW_GROUP, groupName: " Flat 4 ", groupKind: "household", currency: "EUR", kind: "bill", title: "Rent", category: "rent", amount: "950" };
    const spec = specFor(fresh);
    assert.equal(spec.to, "new");
    assert.deepEqual(spec.draft, {
      group: { name: "Flat 4", baseCurrency: "EUR", kind: "household" },
      plan: { kind: "bill", title: "Rent", category: "rent", targetMinor: 95000, dueOn: null, monthly: false, estimated: false },
    });
    assert.deepEqual(spec.lines.slice(-3, -1), counted("bill", "monthly", "rent"));
    assert.deepEqual([spec.newGroup, spec.groupKind, spec.currency], [true, "household", "EUR"]);
    assert.equal(spec.lines.at(-1), "In a new group: Flat 4 · Household · Fridge · EUR");
    assert.equal(specFor({ ...fresh, groupKind: "casual" }).lines.at(-1), "In a new group: Flat 4 · Casual · Table · EUR");
    for (const groupName of ["", "  ", "x".repeat(61)]) assert.deepEqual(check(form({ ...fresh, groupName }), ctx(), money), { error: MESSAGES.groupName });
    assert.deepEqual(check(form({ ...fresh, currency: "XXX" }), ctx(), money), { error: MESSAGES.currency });
  });
});

describe("a plan's category", () => {
  test("never chosen for the person nor guessed from the title: every kind, in an existing or a new group, asks for it", () => {
    for (const kind of START_KINDS) {
      assert.equal(newForm(kind, ctx().groups).category, null, kind);
      // Named Groceries or Electricity, it's still asked for, never taken from the name or left to the ledger's "other".
      for (const title of ["Groceries", "Electricity"]) {
        assert.deepEqual(check(form({ kind, title, amount: "960", category: null }), ctx(), money), { error: MESSAGES.category }, `${kind} ${title}`);
        assert.deepEqual(check(form({ kind, title, amount: "960", category: null, group: NEW_GROUP, groupName: "Flat 4" }), ctx(), money), { error: MESSAGES.category });
      }
    }
    // Asked for after the name and the group, and before any amount, as the sheet lays them out.
    assert.deepEqual(check(form({ category: null, title: "" }), ctx(), money), { error: MESSAGES.title });
    assert.deepEqual(check(form({ category: null, group: null }), ctx(), money), { error: MESSAGES.group });
    assert.deepEqual(check(form({ kind: "budget", category: null, amount: "" }), ctx(), money), { error: MESSAGES.category });
  });

  test("only the ledger's own values, exactly: each is sent as picked, and anything else is asked for again", () => {
    assert.deepEqual([...PLAN_CATEGORIES], LEDGER_CATEGORIES);
    for (const category of PLAN_CATEGORIES) {
      assert.ok(isCategory(category));
      for (const kind of START_KINDS) assert.equal(specFor({ kind, title: "Shared", amount: "100", category }).plan.category, category, `${kind} ${category}`);
    }
    for (const category of ["Groceries", " groceries", "groceries ", "travel", "", "OTHER", 0, undefined, {}, ["food"]]) {
      assert.equal(isCategory(category), false, JSON.stringify(category));
      assert.deepEqual(check(form({ kind: "budget", amount: "3000", category }), ctx(), money), { error: MESSAGES.category }, JSON.stringify(category));
    }
  });

  test("the summary says the category and what it does to the budgets, a monthly budget's apart from an until one's", () => {
    const monthly = specFor({ kind: "budget", title: "Groceries", amount: "3000", category: "groceries" });
    assert.deepEqual(monthly.lines.slice(1, 4), [
      "Limit ZAR 300000 a month, from this month",
      "Category: Groceries",
      "Each month it counts Groceries spending not counted against another budget, Groceries bills and pots paid from shared funds, and anything counted against it",
    ]);
    const until = specFor({ kind: "budget", title: "Trip", amount: "500", category: "transport", period: "until", endsOn: "2027-01-10" });
    assert.deepEqual(until.lines.slice(1, 4), [
      "Limit ZAR 50000 until 10 Jan 2027", "Category: Transport", "It counts only spending counted against it, up to its end: other Transport spending isn't included",
    ]);
    // R960 of household electricity is utilities: it says so, and which budget its payments count in.
    const power = specFor({ kind: "bill", title: "Electricity", amount: "960", category: "utilities", group: HOME });
    assert.deepEqual(power.lines.slice(-3, -1), ["Category: Utilities", "Payments towards it count in a monthly Utilities budget, if the group has one"]);
    assert.deepEqual(specFor({ category: "accommodation" }).lines.slice(-3, -1),
      ["Category: Accommodation", "Spending from it counts in a monthly Accommodation budget, if the group has one; money put in doesn't"]);
    assert.deepEqual(specFor({ kind: "list", title: "Saturday shop", category: "food" }).lines.slice(-3, -1),
      ["Category: Food", "A shop from it counts in a monthly Food budget, if the group has one, unless it's counted against a budget you choose"]);
    const r = review(monthly, { version: 4, currency: "ZAR" });
    assert.equal(r.category, "groceries");
    assert.match(summary(r), /Category: Groceries\. Each month it counts Groceries spending/);
  });

  test("the summary is the one sent: a category changed after checking is refused, and the confirmed one is frozen", () => {
    const changed = specFor({ kind: "budget", title: "Groceries", amount: "3000", category: "groceries" });
    changed.plan.category = "utilities";
    assert.deepEqual(review(changed, { version: 4, currency: "ZAR" }), { error: MESSAGES.category });
    const unknown = specFor({ kind: "budget", title: "Groceries", amount: "3000", category: "groceries" });
    Object.assign(unknown, { category: "travel" });
    unknown.plan.category = "travel";
    assert.deepEqual(review(unknown, { version: 4, currency: "ZAR" }), { error: MESSAGES.category });
    const fresh = specFor({ kind: "list", title: "Bring list", category: "food", group: NEW_GROUP, groupName: "Trip" });
    fresh.draft.plan.category = "other";
    assert.deepEqual(review(fresh, null), { error: MESSAGES.category });

    const r = reviewFor({ kind: "budget", title: "Groceries", amount: "3000", category: "groceries" });
    assert.throws(() => { r.request.plan.category = "other"; }, TypeError);
    assert.equal(r.request.plan.category, "groceries");
  });

  test("an existing group's create carries it, and a lost reply's retry sends the very same category, made once", async () => {
    const { ledger, made, submitter } = setup();
    ledger.state.script.push({ after: "network" });
    const r = reviewFor({ kind: "budget", title: "Groceries", amount: "3000", category: "groceries" });
    assert.equal((await submitter.submit(r)).kind, "uncertain");
    const result = await submitter.retry();
    assert.equal(result.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.equal(a.body.category, "groceries");
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, { "Idempotency-Key": made[0] });
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(result.detail.plan.category, "groceries", "the ledger kept what was picked, not its default");
  });

  test("a new group's one atomic start carries it on its plan, and a lost reply's retry is the same start", async () => {
    const { ledger, submitter } = setup();
    ledger.state.script.push({ before: "network" });
    const r = reviewFor({ kind: "bill", title: "Electricity", amount: "960", category: "utilities", group: NEW_GROUP, groupName: "Flat 4", groupKind: "household" });
    assert.equal((await submitter.submit(r)).kind, "uncertain");
    assert.equal((await submitter.retry()).kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(ledger.state.calls.map((c) => c.path), ["/groups/with-plan", "/groups/with-plan"]);
    assert.equal(a.body.plan.category, "utilities");
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(ledger.state.boards.get(a.body.group.id).plans.get(a.body.plan.id).category, "utilities");
  });

  test("a category the ledger refuses makes nothing, not even the new group, and keeps nothing", async () => {
    for (const to of ["existing", "new"]) {
      const { ledger, submitter } = setup();
      const r = reviewFor({ kind: "list", title: "Saturday shop", ...(to === "new" ? { group: NEW_GROUP, groupName: "Trip" } : {}) });
      const odd = to === "new"
        ? { ...r, request: { ...r.request, draft: { ...r.request.draft, plan: { ...r.request.draft.plan, category: "travel" } } } }
        : { ...r, request: { ...r.request, plan: { ...r.request.plan, category: "travel" } } };
      assert.deepEqual(await submitter.submit(odd), { kind: "refused", message: "Choose an existing expense category." }, to);
      assert.equal(submitter.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.equal(ledger.state.groups.size, 0);
    }
  });
});

describe("a pot's ask of each person", () => {
  const trip = { amount: "12000", ask: "3000" };

  test("R12000 target, R3000 each: the ask in exact minor units, on its own line apart from the target, said to be no debt", () => {
    const spec = specFor(trip);
    assert.deepEqual(spec.plan, {
      kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 300000,
    });
    assert.deepEqual([spec.amountText, spec.askText], ["ZAR 1200000", "ZAR 300000"]);
    assert.deepEqual(spec.lines, ["Pot · Cape Town trip", "Target ZAR 1200000", "Asked of each person ZAR 300000", ASK_NOTE, ...counted("pot"), "In Flat 4 (ZAR)"]);
    assert.match(ASK_NOTE, /no debt/);
    assert.match(ASK_NOTE, /counts no money/);
    assert.ok(!("holderId" in spec.plan), "kept by its creator, as the ledger decides");
  });

  test("blank or spaces: no ask at all, sent exactly as a pot without one always was", () => {
    for (const ask of ["", "   "]) {
      const spec = specFor({ amount: "12000", ask });
      assert.ok(!("askPerMemberMinor" in spec.plan), JSON.stringify(ask));
      assert.equal(spec.askText, null);
      assert.deepEqual(spec.lines, ["Pot · Cape Town trip", "Target ZAR 1200000", ...counted("pot"), "In Flat 4 (ZAR)"]);
    }
  });

  test("an ask without a target, as the ledger allows", () => {
    const spec = specFor({ ask: "3000" });
    assert.deepEqual([spec.plan.targetMinor, spec.plan.askPerMemberMinor], [null, 300000]);
    assert.deepEqual(spec.lines.slice(1, 4), ["No target: put in what you like", "Asked of each person ZAR 300000", ASK_NOTE]);
  });

  test("when given, above zero, in whole minor units and within the ledger's limit; nothing else is checked first", () => {
    for (const ask of ["0", "0,00", "abc", "-5", "1,234", "30.005"]) assert.deepEqual(check(form({ ...trip, ask }), ctx(), money), { error: MESSAGES.ask }, ask);
    assert.deepEqual(check(form({ ...trip, ask: String(MAX_MINOR / 100 + 1) }), ctx(), money), { error: MESSAGES.big });
    assert.equal(specFor({ ask: String(MAX_MINOR / 100) }).plan.askPerMemberMinor, MAX_MINOR);
    // A parser handing back a fraction of a minor unit, or more than a number holds exactly, is never sent.
    for (const parsed of [184.5, 2 ** 53, Infinity, -1]) {
      assert.deepEqual(check(form({ ask: "1" }), ctx(), { ...money, parse: () => parsed }), { error: MESSAGES.ask }, String(parsed));
    }
    // A bad target is the first thing to fix, and a bad ask is still caught with a good target.
    assert.deepEqual(check(form({ amount: "0", ask: "0" }), ctx(), money), { error: MESSAGES.target });
    assert.deepEqual(check(form({ amount: "12000", ask: "x", date: "2026-02-30" }), ctx(), money), { error: MESSAGES.ask });
  });

  test("read in the group's own currency: no cents in yen, and the new group's currency for a new group", () => {
    asked.length = 0;
    assert.deepEqual(check(form({ group: TOKYO, ask: "3000,5" }), ctx(), money), { error: MESSAGES.ask });
    const yen = specFor({ group: TOKYO, amount: "120000", ask: "30000" });
    assert.deepEqual([yen.plan.targetMinor, yen.plan.askPerMemberMinor, yen.askText], [120000, 30000, "JPY 30000"]);
    assert.deepEqual([...new Set(asked)], ["JPY"]);

    asked.length = 0;
    const fresh = specFor({ group: NEW_GROUP, groupName: "Trip", currency: "EUR", amount: "12000", ask: "30,50" });
    assert.deepEqual(fresh.draft.plan, {
      kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 3050,
    });
    assert.equal(fresh.lines[2], "Asked of each person EUR 3050");
    assert.deepEqual([...new Set(asked)], ["EUR"]);
  });

  test("the group's currency changed since the ask was read: refused, to check it again", () => {
    assert.deepEqual(review(specFor({ ask: "3000" }), { version: 4, currency: "JPY" }), { error: MESSAGES.currencyChanged });
  });

  test("never sent with a budget, bill or list, and never stops one, whatever the form still holds from the pot", () => {
    for (const ask of ["3000", "abc", "0"]) {
      const budget = specFor({ kind: "budget", title: "Groceries", amount: "3000", ask });
      const bill = specFor({ kind: "bill", title: "Electricity", amount: "1240", ask });
      const list = specFor({ kind: "list", title: "Saturday shop", ask });
      for (const spec of [budget, bill, list]) {
        assert.ok(!("askPerMemberMinor" in spec.plan), `${spec.kind} ${ask}`);
        assert.equal(spec.askText, null);
        assert.ok(!spec.lines.includes(ASK_NOTE));
        assert.ok(!spec.lines.some((l) => l.startsWith("Asked of each person")));
      }
    }
  });

  test("the summary is its own frozen copy, ask included, and read out with it", () => {
    const spec = specFor(trip);
    const r = review(spec, { version: 4, currency: "ZAR" });
    spec.plan.askPerMemberMinor = 1;
    assert.equal(r.request.plan.askPerMemberMinor, 300000);
    assert.equal(r.askText, "ZAR 300000");
    assert.throws(() => { r.request.plan.askPerMemberMinor = 2; }, TypeError);
    assert.equal(summary(r),
      `Check before starting: Pot · Cape Town trip. Target ZAR 1200000. Asked of each person ZAR 300000. ${ASK_NOTE}. ${counted("pot").join(". ")}. In Flat 4 (ZAR).`);

    const fresh = reviewFor({ ...trip, group: NEW_GROUP, groupName: "Trip" });
    assert.equal(fresh.request.draft.plan.askPerMemberMinor, 300000);
    assert.ok(Object.isFrozen(fresh.request.draft.plan));
  });

  test("an edit after the summary makes a new one: the old one keeps what it showed, the new one only what's typed now", () => {
    const first = reviewFor({ ...trip, ask: "2500" });
    const again = reviewFor(trip);
    const none = reviewFor({ ...trip, ask: "" });
    assert.equal(first.request.plan.askPerMemberMinor, 250000);
    assert.equal(again.request.plan.askPerMemberMinor, 300000);
    assert.ok(!("askPerMemberMinor" in none.request.plan));
    assert.equal(none.askText, null);
    assert.ok(!none.lines.includes(ASK_NOTE));
  });
});

describe("a household bill: monthly and estimated", () => {
  const electricity = { kind: "bill", title: "Electricity", amount: "1240", group: HOME };

  test("left as they start: once, exact, sent exactly as a bill always was", () => {
    const spec = specFor(electricity);
    assert.deepEqual(spec.plan, { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: null, monthly: false, estimated: false });
    assert.deepEqual(spec.lines, ["Bill · Electricity", "Amount ZAR 124000", "No due date", ...counted("bill"), "In 17 Acacia Rd (ZAR)"]);
  });

  test("monthly: refused without its first due date, or with one that isn't a real day; then repeating from it", () => {
    assert.deepEqual(check(form({ ...electricity, monthly: true }), ctx(), money), { error: MESSAGES.firstDue });
    for (const date of ["2027-02-30", "1899-12-31", "2027-1-5"]) assert.deepEqual(check(form({ ...electricity, monthly: true, date }), ctx(), money), { error: MESSAGES.date }, date);
    const spec = specFor({ ...electricity, monthly: true, date: "2027-01-05" });
    assert.deepEqual(spec.plan, { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: false });
    assert.deepEqual(spec.lines, ["Bill · Electricity", "Amount ZAR 124000", "Every month, first due 5 Jan 2027", MONTHLY_NOTE, ...counted("bill"), "In 17 Acacia Rd (ZAR)"]);
    assert.match(MONTHLY_NOTE, /pays nothing and nobody owes anything/);
  });

  test("estimated: still a positive amount within the ledger's limit, said to be an estimate on its own line", () => {
    for (const amount of ["", "0", "abc"]) assert.deepEqual(check(form({ ...electricity, estimated: true, amount }), ctx(), money), { error: MESSAGES.bill }, amount);
    assert.deepEqual(check(form({ ...electricity, estimated: true, amount: String(MAX_MINOR / 100 + 1) }), ctx(), money), { error: MESSAGES.big });
    const spec = specFor({ ...electricity, estimated: true, date: "2026-12-28" });
    assert.deepEqual(spec.plan, { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2026-12-28", monthly: false, estimated: true });
    assert.deepEqual(spec.lines, ["Bill · Electricity", "Estimated ZAR 124000", "Due 28 Dec 2026", ESTIMATE_NOTE, ...counted("bill"), "In 17 Acacia Rd (ZAR)"]);
    assert.equal(spec.amountText, "ZAR 124000");
  });

  test("both, read out on the summary as one, and confirmed against the board just read", () => {
    const r = reviewFor({ ...electricity, monthly: true, estimated: true, date: "2027-01-05" }, { version: 9, currency: "ZAR" });
    assert.deepEqual(r.request, {
      to: "existing", groupId: HOME, version: 9,
      plan: { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true },
    });
    assert.equal(summary(r),
      `Check before starting: Bill · Electricity. Estimated ZAR 124000. Every month, first due 5 Jan 2027. ${ESTIMATE_NOTE}. ${MONTHLY_NOTE}. `
      + `${counted("bill").join(". ")}. In 17 Acacia Rd (ZAR).`);
    assert.throws(() => { r.request.plan.monthly = false; }, TypeError, "frozen");
  });

  test("in a new household group: the same bill on the draft, in its currency", () => {
    const spec = specFor({ ...electricity, group: NEW_GROUP, groupName: "Flat 4", groupKind: "household", currency: "EUR", monthly: true, estimated: true, date: "2027-01-05" });
    assert.deepEqual(spec.draft, {
      group: { name: "Flat 4", baseCurrency: "EUR", kind: "household" },
      plan: { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true },
    });
    assert.deepEqual(spec.lines.slice(1), ["Estimated EUR 124000", "Every month, first due 5 Jan 2027", ESTIMATE_NOTE, MONTHLY_NOTE, ...counted("bill"),
      "In a new group: Flat 4 · Household · Fridge · EUR"]);
  });

  test("never sent with a pot, budget or list, whatever the form still holds from the bill", () => {
    const left = { monthly: true, estimated: true };
    assert.deepEqual([specFor({ ...left, amount: "10" }).plan.monthly, specFor({ ...left, amount: "10" }).plan.estimated], [false, false]);
    const budget = specFor({ ...left, kind: "budget", title: "Groceries", amount: "3000" });
    const list = specFor({ ...left, kind: "list", title: "Saturday shop" });
    for (const spec of [budget, list]) {
      assert.deepEqual([spec.plan.monthly, spec.plan.estimated], [false, false], spec.kind);
      assert.ok(!spec.lines.includes(ESTIMATE_NOTE) && !spec.lines.includes(MONTHLY_NOTE));
    }
    // A pot's date stays optional even with the bill's monthly choice left on.
    assert.equal(specFor({ ...left, date: "" }).plan.dueOn, null);
  });

  test("an existing group: one create carrying exactly the choices; a lost reply goes again as it was and is made once", async () => {
    const { ledger, made, submitter } = setup();
    ledger.state.script.push({ after: "network" });
    const r = reviewFor({ ...electricity, monthly: true, estimated: true, date: "2027-01-05" }, { version: 9, currency: "ZAR" });
    assert.equal((await submitter.submit(r)).kind, "uncertain");
    const result = await submitter.retry();
    assert.equal(result.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(a.body, {
      kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true, version: 9, id: made[0],
    });
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(ledger.state.applied.length, 1);
    assert.deepEqual([result.detail.plan.monthly, result.detail.plan.estimated], [true, true]);
  });

  test("a new group: one /groups/with-plan for the group and its monthly estimate, never a second write", async () => {
    const { ledger, made, submitter } = setup();
    const r = reviewFor({ ...electricity, group: NEW_GROUP, groupName: "Flat 4", groupKind: "household", monthly: true, estimated: true, date: "2027-01-05" });
    assert.equal((await submitter.submit(r)).kind, "done");
    const [groupId, planId] = made;
    assert.deepEqual(ledger.state.calls.map((c) => c.path), ["/groups/with-plan"]);
    assert.deepEqual(ledger.state.calls[0].body.plan, {
      kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true, id: planId, version: 0,
    });
    assert.equal(ledger.state.calls[0].body.group.id, groupId);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("a monthly bill the ledger refuses (no first due date) makes nothing, not even the new group, and keeps nothing", async () => {
    for (const to of ["existing", "new"]) {
      const { ledger, submitter } = setup();
      const r = reviewFor({ ...electricity, monthly: true, date: "2027-01-05", ...(to === "new" ? { group: NEW_GROUP, groupName: "Flat 4" } : {}) }, { version: 9, currency: "ZAR" });
      const odd = to === "new"
        ? { ...r, request: { ...r.request, draft: { ...r.request.draft, plan: { ...r.request.draft.plan, dueOn: null } } } }
        : { ...r, request: { ...r.request, plan: { ...r.request.plan, dueOn: null } } };
      assert.deepEqual(await submitter.submit(odd), { kind: "refused", message: "Monthly bills need a first due date." }, to);
      assert.equal(submitter.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.equal(ledger.state.groups.size, 0);
    }
  });
});

describe("the summary", () => {
  test("an existing group's plan goes at the board's version just read", () => {
    const r = reviewFor({ amount: "100" }, { version: 11, currency: "ZAR" });
    assert.deepEqual(r.request, {
      to: "existing", groupId: FLAT, version: 11,
      plan: { kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 10000, dueOn: null, monthly: false, estimated: false },
    });
    assert.throws(() => review(specFor(), null), TypeError, "never without a version");
    assert.throws(() => review(specFor(), { version: -1, currency: "ZAR" }), TypeError);
  });

  test("the group's currency changed since the amount was read: refused, to check it again", () => {
    assert.deepEqual(review(specFor({ amount: "100" }), { version: 4, currency: "EUR" }), { error: MESSAGES.currencyChanged });
    assert.ok(!("error" in review(specFor(), { version: 4, currency: " ZAR " })));
  });

  test("a new group's needs no board", () => {
    const r = reviewFor({ group: NEW_GROUP, groupName: "Trip", kind: "list", title: "Bring list" });
    assert.deepEqual(r.request, {
      to: "new",
      draft: { group: { name: "Trip", baseCurrency: "ZAR", kind: "casual" }, plan: { kind: "list", title: "Bring list", category: "groceries", monthly: false, estimated: false } },
    });
  });

  test("frozen all the way down, and its own copy: nothing changes what's confirmed", () => {
    const spec = specFor({ amount: "100" });
    const r = review(spec, { version: 4, currency: "ZAR" });
    spec.plan.targetMinor = 1;
    spec.lines.push("changed");
    assert.equal(r.request.plan.targetMinor, 10000);
    assert.equal(r.lines.length, 5);
    assert.throws(() => { r.request.plan.title = "Other"; }, TypeError);
    assert.throws(() => { r.request.version = 5; }, TypeError);
    assert.throws(() => { r.lines.push("x"); }, TypeError);
  });

  test("read out as one, and confirmed by name", () => {
    const r = reviewFor({ kind: "bill", title: "Electricity", amount: "1240" });
    assert.equal(summary(r),
      "Check before starting: Bill · Electricity. Amount ZAR 124000. No due date. Category: Utilities. "
      + "Payments towards it count in a monthly Utilities budget, if the group has one. In Flat 4 (ZAR).");
    assert.equal(confirmLabel(r), "Confirm: start Electricity in Flat 4");
    assert.equal(confirmLabel(reviewFor({ group: NEW_GROUP, groupName: "Trip" })), "Confirm: start Cape Town trip in the new group Trip");
  });
});

describe("sending", () => {
  test("an existing group: one create, at the board's version, keyed by the plan's own ID", async () => {
    const { ledger, made, submitter } = setup();
    const r = reviewFor({ kind: "bill", title: "Electricity", amount: "1240" });
    const result = await submitter.submit(r);
    assert.equal(result.kind, "done");
    assert.deepEqual(result.plan, { groupId: FLAT, planId: made[0], kind: "bill", title: "Electricity", groupName: "Flat 4", groupKind: "casual", newGroup: false });
    assert.equal(result.review, r);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans");
    assert.deepEqual(call.params, { path: { groupId: FLAT } });
    assert.deepEqual(call.body, { ...r.request.plan, version: 4, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.boards.get(FLAT).version, 5);
  });

  test("a new group: one start, the group and its plan together, never a second write", async () => {
    const { ledger, made, submitter } = setup();
    const r = reviewFor({ group: NEW_GROUP, groupName: "Flat 4", groupKind: "household", kind: "budget", title: "Groceries", amount: "3000" });
    const result = await submitter.submit(r);
    assert.equal(result.kind, "done");
    const [groupId, planId] = made;
    assert.deepEqual(result.plan, { groupId, planId, kind: "budget", title: "Groceries", groupName: "Flat 4", groupKind: "household", newGroup: true });
    assert.deepEqual(ledger.state.calls.map((c) => c.path), ["/groups/with-plan"]);
    const [call] = ledger.state.calls;
    assert.deepEqual(call.headers, { "Idempotency-Key": groupId });
    assert.deepEqual(call.body, {
      group: { name: "Flat 4", baseCurrency: "ZAR", kind: "household", id: groupId },
      plan: { ...r.request.draft.plan, id: planId, version: 0 },
    });
    assert.ok(!("holderId" in call.body.plan));
    assert.equal(ledger.state.applied.length, 1);
  });

  test("a pot asking R3000 each in an existing group: one create carrying the ask, kept by me as the ledger defaults", async () => {
    const { ledger, made, submitter } = setup();
    const r = reviewFor({ amount: "12000", ask: "3000" });
    const result = await submitter.submit(r);
    assert.equal(result.kind, "done");
    assert.deepEqual(ledger.state.calls.map((c) => c.path), ["/groups/{groupId}/plans"]);
    assert.deepEqual(ledger.state.calls[0].body, {
      kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 300000,
      version: 4, id: made[0],
    });
    const { plan } = result.detail;
    assert.deepEqual([plan.custody, plan.holderId, plan.targetMinor, plan.askPerMemberMinor, plan.askLeftMinor, plan.usedMinor, plan.pledgedMinor],
      ["holder", ME, 1200000, 300000, 300000, 0, 0], "asked, but nothing counted as in");
    assert.equal(ledger.state.applied.length, 1);
  });

  test("a pot asking R3000 each in a new group: one atomic /groups/with-plan request, the ask on its plan", async () => {
    const { ledger, made, submitter } = setup();
    const r = reviewFor({ group: NEW_GROUP, groupName: "Cape Town", amount: "12000", ask: "3000" });
    const result = await submitter.submit(r);
    assert.equal(result.kind, "done");
    const [groupId, planId] = made;
    assert.deepEqual(ledger.state.calls.map((c) => c.path), ["/groups/with-plan"]);
    assert.deepEqual(ledger.state.calls[0].body, {
      group: { name: "Cape Town", baseCurrency: "ZAR", kind: "casual", id: groupId },
      plan: {
        kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 300000,
        id: planId, version: 0,
      },
    });
    assert.ok(!("holderId" in ledger.state.calls[0].body.plan));
    const { plan } = result.detail;
    assert.deepEqual([plan.custody, plan.holderId, plan.askPerMemberMinor, plan.askLeftMinor, plan.usedMinor], ["holder", ME, 300000, 300000, 0]);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("an ask the ledger refuses: nothing made, not even the new group, and nothing kept", async () => {
    for (const to of ["existing", "new"]) {
      const { ledger, submitter } = setup();
      const r = reviewFor({ ask: "3000", ...(to === "new" ? { group: NEW_GROUP, groupName: "Trip" } : {}) });
      const tooMuch = MAX_MINOR + 1;
      const odd = to === "new"
        ? { ...r, request: { ...r.request, draft: { ...r.request.draft, plan: { ...r.request.draft.plan, askPerMemberMinor: tooMuch } } } }
        : { ...r, request: { ...r.request, plan: { ...r.request.plan, askPerMemberMinor: tooMuch } } };
      const result = await submitter.submit(odd);
      assert.equal(result.kind, "refused", to);
      assert.match(result.message, /asks each member/);
      assert.equal(submitter.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.equal(ledger.state.groups.size, 0);
      assert.equal(ledger.state.calls.length, 1);
    }
  });

  test("an ask whose reply was lost is sent again as it was, and made once", async () => {
    const { ledger, submitter } = setup();
    ledger.state.script.push({ after: "network" });
    const r = reviewFor({ group: NEW_GROUP, groupName: "Trip", amount: "12000", ask: "3000" });
    assert.equal((await submitter.submit(r)).kind, "uncertain");
    assert.equal((await submitter.retry()).kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.equal(b.body.plan.askPerMemberMinor, 300000);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("a second tap while it's out shares the first: one request", async () => {
    const { ledger, submitter } = setup();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const r = reviewFor();
    const first = submitter.submit(r);
    assert.equal(submitter.submit(r), first);
    assert.equal(submitter.retry(), first, "a retry tap too");
    assert.equal(submitter.sending, true);
    release();
    await first;
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(submitter.sending, false);
  });

  test("offline: nothing is sent and nothing is kept", async () => {
    const { ledger, net, submitter } = setup();
    net.online = false;
    assert.deepEqual(await submitter.submit(reviewFor()), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
  });
});

describe("no answer", () => {
  for (const to of ["existing", "new"]) {
    const make = () => reviewFor(to === "new" ? { group: NEW_GROUP, groupName: "Trip" } : {});

    test(`${to} group, no reply: kept as it was, a new plan refused, and the retry is the very same request`, async () => {
      const { ledger, made, submitter } = setup();
      const r = make();
      ledger.state.script.push({ before: "network" });
      assert.deepEqual(await submitter.submit(r), { kind: "uncertain", message: MESSAGES.uncertain });
      assert.equal(submitter.pending, r);
      assert.throws(() => submitter.submit(make()), /still waiting/);
      const ids = made.length;

      assert.equal((await submitter.retry()).kind, "done");
      const [a, b] = ledger.state.calls;
      assert.deepEqual(b.body, a.body);
      assert.deepEqual(b.headers, a.headers);
      assert.equal(made.length, ids, "no new IDs");
      assert.equal(ledger.state.applied.length, 1);
      assert.equal(submitter.pending, null);
    });

    test(`${to} group, the reply lost after it landed: the retry gets the ledger's stored answer, made once`, async () => {
      const { ledger, submitter } = setup();
      ledger.state.script.push({ after: "network" });
      assert.equal((await submitter.submit(make())).kind, "uncertain");
      assert.equal(ledger.state.applied.length, 1, "it landed");
      const again = await submitter.retry();
      assert.equal(again.kind, "done");
      assert.equal(ledger.state.applied.length, 1);
    });

    test(`${to} group, landed and its stored answer gone: the conflict is read back as this very plan, never made twice`, async () => {
      const { ledger, made, submitter } = setup();
      ledger.state.script.push({ after: "network" });
      await submitter.submit(make());
      ledger.forget();
      const again = await submitter.retry();
      assert.equal(again.kind, "done");
      assert.equal(again.plan.planId, to === "new" ? made[1] : made[0]);
      assert.equal(again.plan.newGroup, to === "new", "read back, it's still said whether its group was made with it");
      assert.equal(ledger.state.applied.length, 1);
      assert.equal(ledger.state.reads.length, 1, "read back once");
    });
  }

  test("never landed and the board moved meanwhile: read back, not there, so it's stale and let go", async () => {
    const { ledger, made, submitter } = setup();
    ledger.state.script.push({ before: "network" });
    await submitter.submit(reviewFor());
    ledger.state.boards.get(FLAT).version += 1; // someone else's change
    assert.deepEqual(await submitter.retry(), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);

    // Confirmed again at the board as it is now: a new plan, with its own ID.
    assert.equal((await submitter.submit(reviewFor({}, { version: 5, currency: "ZAR" }))).kind, "done");
    assert.equal(made.length, 2);
    assert.notEqual(ledger.state.calls[2].body.id, ledger.state.calls[0].body.id);
  });

  test("reading it back fails too: still kept, for the same retry", async () => {
    const { ledger, submitter } = setup();
    ledger.state.script.push({ before: "network" });
    const r = reviewFor();
    await submitter.submit(r);
    ledger.state.boards.get(FLAT).version += 1;
    ledger.state.script.push({}, { get: "network" });
    assert.deepEqual(await submitter.retry(), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.equal(submitter.pending, r);
  });

  test("still running, the server failing, an empty reply or not looked at: kept for the same retry", async () => {
    const replies = [
      { status: 409, error: problem(409, "request_in_progress") }, { status: 503, error: "busy" }, { status: 500 }, { status: 201 },
      { status: 401 }, { status: 408 }, { status: 429, error: problem(429, "too_many_requests") },
    ];
    for (const to of ["existing", "new"]) {
      for (const answer of replies) {
        const { ledger, submitter } = setup();
        const r = reviewFor(to === "new" ? { group: NEW_GROUP, groupName: "Trip" } : {});
        ledger.state.script.push(answer);
        const result = await submitter.submit(r);
        assert.equal(result.kind, "uncertain", `${to} ${JSON.stringify(answer)}`);
        if (answer.error?.code === "request_in_progress") assert.equal(result.message, MESSAGES.busy);
        assert.equal(submitter.pending, r);
        assert.equal((await submitter.retry()).kind, "done");
        assert.equal(new Set(ledger.state.calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
        assert.equal(ledger.state.applied.length, 1);
      }
    }
  });

  test("offline while one is pending: the retry waits, still kept", async () => {
    const { ledger, net, submitter } = setup();
    ledger.state.script.push({ before: "network" });
    const r = reviewFor();
    await submitter.submit(r);
    net.online = false;
    assert.equal((await submitter.retry()).kind, "offline");
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(submitter.pending, r);
  });

  test("nothing pending: a retry is a mistake", () => {
    assert.throws(() => setup().submitter.retry(), /no plan waiting/);
  });
});

describe("definite answers", () => {
  test("the board changed first: stale, not saved, nothing kept, and not read back", async () => {
    const { ledger, submitter } = setup();
    ledger.state.boards.get(FLAT).version += 1;
    assert.deepEqual(await submitter.submit(reviewFor()), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    assert.equal(ledger.state.reads.length, 0);
  });

  test("no longer in the group: gone, nothing kept", async () => {
    for (const status of [403, 404]) {
      const { ledger, submitter } = setup();
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await submitter.submit(reviewFor()), { kind: "gone", message: MESSAGES.gone });
      assert.equal(submitter.pending, null);
    }
    const { ledger, submitter } = setup();
    ledger.state.boards.delete(FLAT); // removed from it before sending
    assert.equal((await submitter.submit(reviewFor())).kind, "gone");
    assert.equal(ledger.state.applied.length, 0);
  });

  test("refused: the ledger's reason, nothing kept", async () => {
    const reason = "A budget for this category already exists this month.";
    const { ledger, submitter } = setup();
    ledger.state.script.push({ status: 400, error: problem(400, "validation_failed", reason) });
    assert.deepEqual(await submitter.submit(reviewFor({ kind: "budget", title: "Food", amount: "10" })), { kind: "refused", message: reason });
    assert.equal(submitter.pending, null);

    const fresh = setup();
    const r = reviewFor({ group: NEW_GROUP, groupName: "Trip" });
    const odd = { ...r, request: { ...r.request, draft: { ...r.request.draft, group: { ...r.request.draft.group, baseCurrency: "XXX" } } } };
    assert.deepEqual(await fresh.submitter.submit(odd), { kind: "refused", message: "'XXX' is not a supported currency." });
    assert.equal(fresh.submitter.pending, null);
    assert.equal(fresh.ledger.state.applied.length, 0);
  });
});

describe("across screens and accounts", () => {
  test("a landed plan whose reply was lost stays its screen's own; another screen or account can't resend it", async () => {
    const alice = setup();
    alice.ledger.state.script.push({ after: "network" });
    const r = reviewFor();
    assert.equal((await alice.submitter.submit(r)).kind, "uncertain");

    const bob = setup(alice.ledger);
    assert.equal(bob.submitter.pending, null);
    assert.throws(() => bob.submitter.retry(), /no plan waiting/);
    // Even the very same summary, under a new ID, is checked against the board it saw, so it's never made twice.
    assert.deepEqual(await bob.submitter.submit(r), { kind: "stale", message: MESSAGES.stale });
    assert.equal(alice.ledger.state.applied.length, 1);

    const again = await alice.submitter.retry();
    assert.equal(again.kind, "done");
    assert.equal(again.plan.planId, alice.made[0]);
    assert.equal(alice.ledger.state.applied.length, 1);
  });
});
