import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import { previewSplit } from "../../../packages/money/src/split.ts";
import {
  ACTION_NAMES, actionSignal, actionsFor, createActionSubmitter, dayText, detailContext, detailView, listAddSignal, MAX_SHARES, MESSAGES, newDraft,
  PAID_AS_NAMES, paidAsName, paidAsOptions, review, shareLine, sharePreview, sharesText, splitStale, stale,
} from "../src/plans/planActions.ts";
import { createPlanReactions } from "../src/plans/planFeed.ts";

// Plain `node --test` (Node 24 strips the types): the real plan details and actions model, over the real typed plan
// client and the real reactions queue, against a stub ledger.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const [POT, BILL, BUDGET, LIST] = [0xb1, 0xb2, 0xb3, 0xb4].map(id);
const [ME, BOB, CAT, GONE] = [0xd1, 0xd2, 0xd3, 0xd4].map(id);
const V = 7;
const TODAY = "2026-12-21";
const USER = "alice";

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });

/** @kitty/money as far as this needs: rand with cents, yen without, a throw for anything else; the split is the real one. */
const EXPONENT = { ZAR: 2, JPY: 0 };
const money = {
  parse(text, currency) {
    const m = /^(\d{1,9})(?:[.,](\d+))?$/.exec(text.trim());
    const fraction = m?.[2] ?? "";
    return m && fraction.length <= EXPONENT[currency] ? Number(m[1] + fraction.padEnd(EXPONENT[currency], "0")) : null;
  },
  format(minor, currency) {
    if (currency === "ZAR") return `R ${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`;
    if (currency === "JPY") return `JPY ${minor}`;
    throw new Error(`Unsupported currency '${currency}'.`);
  },
  split: (totalMinor, participants) => previewSplit(totalMinor, "shares", participants),
};

const resource = (over = {}) => ({
  id: POT, kind: "pot", title: "Cape Town trip", category: "travel", targetMinor: 1200000, usedMinor: 720000, remainingMinor: 480000, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: "members", pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const bill = (over = {}) => resource({ id: BILL, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0,
  remainingMinor: 124000, dueOn: "2026-12-24", custody: null, ...over });
const budget = (over = {}) => resource({ id: BUDGET, kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, usedMinor: 210000,
  remainingMinor: 90000, dueOn: "2026-12-01", custody: null, budgetPeriod: "monthly", ...over });
let events = 0x900;
const event = (over = {}) => ({ id: id(events++), itemId: POT, action: "contribute", actorId: ME, amountMinor: 1000, date: "2026-12-05", sourceId: null,
  reversed: false, note: "", memberId: null, listItemId: null, ...over });
const detail = (plan = resource(), over = {}) => ({ version: V, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan, items: null, ...over });
const member = (memberId, displayName) => ({ id: memberId, displayName, userId: memberId, isPlaceholder: false, paymentDetails: null });
const group = (over = {}) => ({
  id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: "standard", coordinatorMemberId: null,
  members: [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat")], ...over,
});

const context = (plan = resource(), over = {}) => {
  const ctx = detailContext(G, over.detail ?? detail(plan), over.group ?? group());
  assert.ok(!("problem" in ctx), `no context: ${ctx.problem}`);
  return ctx;
};
const actionOf = (ctx, draft) => {
  const action = review(ctx, { ...newDraft(draft.kind), ...draft }, money, TODAY);
  assert.ok(!("error" in action), `no review: ${action.error}`);
  return action;
};
const errorOf = (ctx, draft) => review(ctx, { ...newDraft(draft.kind), ...draft }, money, TODAY);
const facts = (view) => view.facts.map((f) => [f.label, f.value]);

/**
 * The plan routes as openapi-fetch hands them back: an Idempotency-Key replays its stored answer (422 with another body),
 * a stale version is 409 plan_changed, and a write that lands bumps the board and changes the plan. `script` queues
 * one-off behaviour for the next calls: { before: "network" } fails before the ledger sees it, { after: "network" }
 * commits and loses the reply, { hold } waits for that promise, { status, error } answers so.
 */
function fakeLedger(plan = resource()) {
  const state = { version: V, plan: { ...plan }, applied: [], calls: [], script: [], replies: new Map() };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  const apply = (path, body) => {
    const p = state.plan;
    if (path.endsWith("/pledges")) p.pledgedMinor = body.amountMinor;
    else {
      p.usedMinor += body.amountMinor;
      p.remainingMinor -= body.amountMinor;
      if (p.kind === "bill" && p.remainingMinor === 0) p.closed = true;
    }
  };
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
    let result;
    if (init.body.version !== state.version) result = { status: 409, error: problem(409, "plan_changed") };
    else {
      state.version += 1;
      state.applied.push({ path, body: init.body });
      apply(path, init.body);
      result = { status: 200, data: detail({ ...state.plan }, { version: state.version }) };
    }
    state.replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }
  return { state, client: { POST } };
}

let operations = 0x1000; // every operation ID in the file is new, across screens as on a phone

/** One details screen's submitter for `user`, over `ledger`, reporting to its own reactions queue. */
function setup({ plan = resource(), ledger = fakeLedger(plan), user = USER } = {}) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const plans = planResources(ledger.client, G, uuid);
  const net = { online: true };
  const reactions = createPlanReactions({ money });
  const signals = [];
  const submitter = createActionSubmitter({
    plans, groupId: G, planId: plan.id, user, online: () => net.online,
    confirm: (signal) => {
      signals.push(signal);
      return reactions.confirm(signal);
    },
  });
  return { ledger, made, net, submitter, signals, reactions, ctx: context(plan) };
}

describe("the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/planActions.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("a submitter needs the plan client, its plan, its account, and where saves go", () => {
    const plans = planResources(fakeLedger().client, G, () => id(1));
    const deps = { plans, groupId: G, planId: POT, user: USER, online: () => true, confirm: () => null };
    assert.throws(() => createActionSubmitter(undefined), TypeError);
    assert.throws(() => createActionSubmitter({ ...deps, plans: {} }), TypeError);
    assert.throws(() => createActionSubmitter({ ...deps, confirm: undefined }), TypeError);
    assert.throws(() => createActionSubmitter({ ...deps, online: undefined }), TypeError);
    for (const key of ["groupId", "planId", "user"]) assert.throws(() => createActionSubmitter({ ...deps, [key]: " " }), TypeError, key);
    assert.ok(createActionSubmitter(deps));
  });
});

describe("the plan's context", () => {
  test("the ledger's plan with everyone in the group, the caller as you, in the group's own currency", () => {
    const ctx = context(resource(), { group: group({ baseCurrency: " ZAR " }) });
    assert.deepEqual(ctx.members, [{ id: ME, name: "you" }, { id: BOB, name: "Bob" }, { id: CAT, name: "Cat" }]);
    assert.deepEqual([ctx.groupId, ctx.version, ctx.currency, ctx.month, ctx.meId, ctx.household], [G, V, "ZAR", "2026-12", ME, false]);
    assert.equal(context(resource(), { group: group({ kind: "household" }) }).household, true);
  });

  test("gone when the caller isn't in the group any more, or it's a list (which opens on its own screen)", () => {
    assert.deepEqual(detailContext(G, detail(), group({ members: [member(BOB, "Bob")] })), { problem: "gone" });
    assert.deepEqual(detailContext(G, detail(resource({ id: LIST, kind: "list" })), group()), { problem: "gone" });
  });

  test("the plan and the group disagreeing on the currency is refused", () => {
    assert.deepEqual(detailContext(G, detail(resource(), { currency: "EUR" }), group()), { problem: "currency" });
  });

  test("needs its group", () => {
    assert.throws(() => detailContext("", detail(), group()), TypeError);
  });
});

describe("what it shows", () => {
  test("a pot with a goal: what's in, of what, how far, and who keeps it", () => {
    const view = detailView(context(), money, TODAY);
    assert.equal(view.kind, "pot");
    assert.equal(view.status, "Open");
    assert.deepEqual(view.headline, { amount: "R 7200,00", note: "of R 12000,00, 60% funded" });
    assert.deepEqual(view.progress, { fraction: 0.6, percent: 60 });
    assert.deepEqual(facts(view), [
      ["In the pot", "R 7200,00"], ["Goal", "R 12000,00"], ["To go", "R 4800,00"], ["Kept by", "Each person keeps what they put in"],
    ]);
    assert.equal(view.label, "Cape Town trip, Open, R 7200,00 of R 12000,00, 60% funded");
  });

  test("pledges stay apart from money in, and the caller's own part of an ask is shown", () => {
    const view = detailView(context(resource({ pledgedMinor: 50000, askPerMemberMinor: 400000, askLeftMinor: 240000 })), money, TODAY);
    assert.deepEqual(facts(view), [
      ["In the pot", "R 7200,00"], ["Goal", "R 12000,00"], ["To go", "R 4800,00"], ["Pledged, not yet in", "R 500,00"],
      ["Asked of each person", "R 4000,00"], ["Your part left", "R 2400,00"], ["Kept by", "Each person keeps what they put in"],
    ]);
    assert.deepEqual(facts(detailView(context(resource({ askPerMemberMinor: 1000, askLeftMinor: 0 })), money, TODAY)).at(-2), ["Your part left", "All in"]);
  });

  test("a pot with no goal, kept by one holder: no bar, and the holder named", () => {
    const pot = (holderId) => resource({ custody: "holder", holderId, targetMinor: null, remainingMinor: null, usedMinor: 3000 });
    const view = detailView(context(pot(BOB)), money, TODAY);
    assert.deepEqual(view.headline, { amount: "R 30,00", note: "in the pot" });
    assert.equal(view.progress, null);
    assert.deepEqual(facts(view), [["In the pot", "R 30,00"], ["Kept by", "Bob"]]);
    assert.deepEqual(facts(detailView(context(pot(ME)), money, TODAY)).at(-1), ["Kept by", "You"]);
  });

  test("a pot at its goal says so; never 100% before it's all there", () => {
    assert.equal(detailView(context(resource({ usedMinor: 1200000, remainingMinor: 0 })), money, TODAY).status, "Goal reached");
    assert.deepEqual(facts(detailView(context(resource({ usedMinor: 1200000, remainingMinor: 0 })), money, TODAY))[2], ["To go", "Goal reached"]);
    assert.equal(detailView(context(resource({ usedMinor: 1199999, remainingMinor: 1 })), money, TODAY).progress.percent, 99);
  });

  test("a bill: what's left, when it's due, and who claimed it", () => {
    const view = detailView(context(bill({ claimedBy: BOB })), money, TODAY);
    assert.equal(view.status, "Unpaid");
    assert.deepEqual(view.headline, { amount: "R 1240,00", note: "left to pay" });
    assert.deepEqual(facts(view), [
      ["Bill", "R 1240,00"], ["Paid so far", "R 0,00"], ["Left to pay", "R 1240,00"], ["Due", "24 Dec 2026"], ["Claimed by", "Bob"],
    ]);
    const late = detailView(context(bill({ dueOn: "2026-12-20" })), money, TODAY);
    assert.equal(late.status, "Overdue");
    assert.deepEqual(facts(late).slice(3), [["Due", "20 Dec 2026, overdue"], ["Claimed by", "Nobody yet"]]);
    assert.deepEqual(facts(detailView(context(bill({ claimedBy: ME })), money, TODAY)).at(-1), ["Claimed by", "You"]);
  });

  test("a paid bill says it's paid, with nothing left to pay and no closed note", () => {
    const view = detailView(context(bill({ usedMinor: 124000, remainingMinor: 0, closed: true, dueOn: "2026-12-01" })), money, TODAY);
    assert.equal(view.status, "Paid");
    assert.deepEqual(view.headline, { amount: "R 1240,00", note: "paid" });
    assert.deepEqual(facts(view).map(([label]) => label), ["Bill", "Paid so far", "Due", "Claimed by"]);
    assert.deepEqual(facts(view)[2], ["Due", "1 Dec 2026"], "never overdue once paid");
    assert.deepEqual(view.notes, []);
  });

  test("an estimated monthly bill says it's an estimate and repeats", () => {
    const view = detailView(context(bill({ estimated: true, monthly: true })), money, TODAY);
    assert.deepEqual(facts(view)[0], ["Estimated bill", "R 1240,00"]);
    assert.deepEqual(facts(view).at(-1), ["Repeats", "Every month"]);
    assert.match(view.notes[0], /estimate/);
  });

  test("a budget: what the ledger counted against it this month, what's left of the limit, and what counts", () => {
    const view = detailView(context(budget()), money, TODAY);
    assert.equal(view.status, "On track");
    assert.deepEqual(view.headline, { amount: "R 900,00", note: "left of R 3000,00" });
    assert.deepEqual(view.progress, { fraction: 0.7, percent: 70 });
    assert.deepEqual(facts(view), [
      ["Spent", "R 2100,00"], ["Limit", "R 3000,00"], ["Left", "R 900,00"], ["Month", "December 2026"],
      ["Counts", "Groceries spending this month, and anything recorded against this budget"],
    ]);
  });

  test("a budget over its limit says by how much", () => {
    const view = detailView(context(budget({ usedMinor: 330000, remainingMinor: -30000 })), money, TODAY);
    assert.equal(view.status, "Over budget");
    assert.deepEqual(view.headline, { amount: "R 300,00", note: "over R 3000,00" });
    assert.deepEqual(view.progress, { fraction: 1, percent: 100 });
    assert.deepEqual(facts(view)[2], ["Over by", "R 300,00"]);
  });

  test("an until budget runs between its dates and counts only what's recorded against it", () => {
    const view = detailView(context(budget({ budgetPeriod: "until", dueOn: "2026-11-01", budgetEndsOn: "2027-01-10" })), money, TODAY);
    assert.deepEqual(facts(view).slice(3), [["Runs", "1 Nov 2026 to 10 Jan 2027"], ["Counts", "Spending recorded against this budget, up to its end"]]);
  });

  test("spending with no exchange rate yet is said to be left out", () => {
    const view = detailView(context(budget(), { detail: detail(budget(), { missingRates: 2 }) }), money, TODAY);
    assert.deepEqual(view.notes, [MESSAGES.missingRates]);
  });

  test("a closed plan says so", () => {
    assert.deepEqual(detailView(context(resource({ closed: true })), money, TODAY).notes, ["This plan is closed."]);
    assert.equal(detailView(context(resource({ closed: true })), money, TODAY).status, "Closed");
  });

  test("history, newest first as the ledger lists it: who did what, when, and what was reversed", () => {
    const activity = [
      event({ amountMinor: 180000 }),
      event({ action: "pledge", actorId: BOB, amountMinor: 50000, date: "2026-12-04" }),
      event({ action: "deposit", actorId: GONE, reversed: true }),
      event({ action: "refund", actorId: BOB, amountMinor: 500, memberId: ME }),
      event({ action: "reverse", amountMinor: 0 }),
      event({ action: "something new", actorId: CAT, amountMinor: 0 }),
    ];
    const view = detailView(context(resource(), { detail: detail(resource(), { activity }) }), money, TODAY);
    assert.deepEqual(view.history.map((h) => h.text), [
      "You added R 1800,00", "Bob pledged R 500,00", "A former member added R 10,00", "Bob refunded R 5,00 to you", "You reversed an entry", "Cat changed it",
    ]);
    assert.deepEqual(view.history.map((h) => h.reversed), [false, false, true, false, false, false]);
    assert.equal(view.history[2].label, "A former member added R 10,00, 5 Dec 2026, reversed");
    assert.equal(view.history[1].date, "4 Dec 2026");
    assert.deepEqual(view.history.map((h) => h.id), activity.map((e) => e.id));
  });

  test("an amount in a currency the app can't show is said as it is, never guessed at", () => {
    const view = detailView(context(resource(), { detail: detail(resource(), { currency: "XTS" }), group: group({ baseCurrency: "XTS" }) }), money, TODAY);
    assert.equal(view.headline.amount, "720000 XTS minor units");
  });

  test("dates as people read them", () => {
    assert.deepEqual(["2026-12-24", "2027-01-01", "2026-13-01", "soon", null].map(dayText), ["24 Dec 2026", "1 Jan 2027", null, null, null]);
  });
});

describe("what can be done", () => {
  test("a pot takes money while it has room, and pledges up to its goal", () => {
    assert.deepEqual(actionsFor(context()), ["contribute", "pledge"]);
    assert.deepEqual(actionsFor(context(resource({ usedMinor: 1200000, remainingMinor: 0 }))), ["pledge"]);
    assert.deepEqual(actionsFor(context(resource({ custody: "holder", holderId: BOB, targetMinor: null, remainingMinor: null }))), ["contribute", "pledge"]);
  });

  test("a bill takes payments until it's paid; an estimate until its total is confirmed", () => {
    assert.deepEqual(actionsFor(context(bill())), ["pay"]);
    assert.deepEqual(actionsFor(context(bill({ usedMinor: 124000, remainingMinor: 0 }))), []);
    assert.deepEqual(actionsFor(context(bill({ estimated: true, usedMinor: 124000, remainingMinor: 0 }))), ["pay"]);
  });

  test("nothing on a budget or a closed plan", () => {
    assert.deepEqual(actionsFor(context(budget())), []);
    assert.deepEqual(actionsFor(context(resource({ closed: true }))), []);
    assert.deepEqual(actionsFor(context(bill({ closed: true }))), []);
  });

  test("household money only in a household; a payment starts as the payer's alone", () => {
    assert.deepEqual(paidAsOptions(context(bill())), ["mine", "split"]);
    assert.deepEqual(paidAsOptions(context(bill(), { group: group({ kind: "household" }) })), ["mine", "split", "household"]);
    assert.equal(newDraft("pay").paidAs, "mine");
    assert.deepEqual([ACTION_NAMES.contribute, ACTION_NAMES.pledge, ACTION_NAMES.pay], ["Add money", "Pledge", "Record a payment"]);
    assert.deepEqual(Object.values(PAID_AS_NAMES), ["Just me", "Split equally", "Household money"]);
  });
});

describe("the review", () => {
  test("adding money: the exact amount in minor units, dated today, against the version on screen", () => {
    const action = actionOf(context(), { kind: "contribute", amount: "1800" });
    assert.deepEqual(action.request, { kind: "contribute", body: { version: V, amountMinor: 180000, date: TODAY, note: null } });
    assert.deepEqual([action.planId, action.currency, action.amountMinor, action.amountText], [POT, "ZAR", 180000, "R 1800,00"]);
    assert.equal(action.heading, "Add R 1800,00 to Cape Town trip");
    assert.deepEqual(action.consequences, [
      "Each person keeps what they put in: this records it as yours, in the pot.",
      "The pot will have R 9000,00 of R 12000,00.",
      "No expense is recorded and nobody owes anything.",
    ]);
    assert.equal(action.shares, null);
    assert.equal(action.summary, "Check before saving: Add R 1800,00 to Cape Town trip. Amount: R 1800,00 (ZAR). "
      + "Each person keeps what they put in: this records it as yours, in the pot. The pot will have R 9000,00 of R 12000,00. "
      + "No expense is recorded and nobody owes anything.");
  });

  test("adding money: up to what's still to go, and reaching the goal is said", () => {
    assert.deepEqual(errorOf(context(), { kind: "contribute", amount: "4800,01" }), { error: "Only R 4800,00 is still to go. Add up to that." });
    assert.equal(actionOf(context(), { kind: "contribute", amount: "4800" }).consequences[1], "That reaches the goal of R 12000,00.");
  });

  test("adding money to a held pot says who holds it", () => {
    const held = (holderId) => actionOf(context(resource({ custody: "holder", holderId })), { kind: "contribute", amount: "10" }).consequences[0];
    assert.equal(held(BOB), "Bob holds this pot: record it once you've given them the money.");
    assert.equal(held(ME), "You hold this pot: this records money you've put in.");
    const open = actionOf(context(resource({ custody: "holder", holderId: BOB, targetMinor: null, remainingMinor: null, usedMinor: 3000 })), { kind: "contribute", amount: "10" });
    assert.equal(open.consequences[1], "The pot will have R 40,00.");
  });

  test("an amount that isn't a positive whole number of minor units is refused", () => {
    for (const amount of ["", "0", "0,00", "abc", "-5", "1,234", " "]) {
      assert.deepEqual(errorOf(context(), { kind: "contribute", amount }), { error: MESSAGES.amount }, JSON.stringify(amount));
    }
    for (const parsed of [184.5, 2 ** 53, Infinity, -1]) {
      const odd = { ...money, parse: () => parsed };
      assert.deepEqual(review(context(), { ...newDraft("contribute"), amount: "1" }, odd, TODAY), { error: MESSAGES.amount }, String(parsed));
    }
  });

  test("a pledge is a promise, up to the goal, replacing the caller's last one", () => {
    const action = actionOf(context(), { kind: "pledge", amount: "500" });
    assert.deepEqual(action.request, { kind: "pledge", body: { version: V, amountMinor: 50000, note: null } });
    assert.equal(action.heading, "Pledge R 500,00 to Cape Town trip");
    assert.deepEqual(action.consequences, ["A promise, not money: nothing is paid and nobody owes anything."]);
    assert.deepEqual(errorOf(context(), { kind: "pledge", amount: "12000,01" }), { error: "Pledge up to the goal of R 12000,00." });
    const activity = [event({ action: "pledge", actorId: BOB, amountMinor: 1 }), event({ action: "pledge", amountMinor: 20000 })];
    const again = actionOf(context(resource(), { detail: detail(resource(), { activity }) }), { kind: "pledge", amount: "500" });
    assert.equal(again.consequences[1], "It replaces your pledge of R 200,00.");
  });

  test("a payment just for me: an expense for the payer alone, nobody owes anything", () => {
    const action = actionOf(context(bill()), { kind: "pay", amount: "200" });
    assert.deepEqual(action.request, {
      kind: "pay", body: { version: V, amountMinor: 20000, date: TODAY, note: null, expenseId: null, pooled: false, weights: null },
    });
    assert.equal(action.heading, "Pay R 200,00 towards Electricity");
    assert.deepEqual(action.consequences, ["R 1040,00 will be left to pay.", "Recorded as an expense you paid, for you alone. Nobody owes anything."]);
    assert.equal(actionOf(context(bill()), { kind: "pay", amount: "1240" }).consequences[0], "That pays the bill in full.");
  });

  test("a payment is up to what's left, unless the bill is an estimate", () => {
    assert.deepEqual(errorOf(context(bill()), { kind: "pay", amount: "1240,01" }), { error: "Only R 1240,00 is left to pay." });
    const estimate = actionOf(context(bill({ estimated: true, usedMinor: 124000, remainingMinor: 0 })), { kind: "pay", amount: "100" });
    assert.equal(estimate.consequences[0], "Paid so far will be R 1340,00 of an estimated R 1240,00.");
  });

  test("a split payment: everyone equally, each person's exact part as the ledger rounds it, and who owes whom", () => {
    const action = actionOf(context(bill()), { kind: "pay", amount: "100,01", paidAs: "split" });
    assert.deepEqual(action.request.body.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.equal(action.request.body.pooled, false);
    assert.deepEqual(action.shares.map((l) => [l.id, l.minor]), [[ME, 3334], [BOB, 3334], [CAT, 3333]]);
    assert.equal(action.shares.reduce((t, l) => t + l.minor, 0), 10001);
    assert.deepEqual(action.shares.map(shareLine), ["You: R 33,34", "Bob: R 33,34", "Cat: R 33,33"]);
    assert.deepEqual(action.consequences, [
      "R 1139,99 will be left to pay.", "Recorded as an expense you paid, split equally between you, Bob and Cat.", "Bob and Cat each owe you their share.",
    ]);
    assert.match(action.summary, /You: R 33,34\. Bob: R 33,34\. Cat: R 33,33\.$/);
  });

  test("a split with one other person, or nobody else", () => {
    const two = context(bill(), { group: group({ members: [member(ME, "Alice"), member(BOB, "Bob")] }) });
    assert.equal(actionOf(two, { kind: "pay", amount: "10", paidAs: "split" }).consequences[2], "Bob owes you their share.");
    const alone = context(bill(), { group: group({ members: [member(ME, "Alice")] }) });
    const own = actionOf(alone, { kind: "pay", amount: "10", paidAs: "split" });
    assert.deepEqual(own.request.body.weights, { [ME]: 1 });
    assert.equal(own.consequences[2], "Nobody else is in the group, so nobody owes anything.");
  });

  test("household money: no expense and no debt, only in a household", () => {
    assert.deepEqual(errorOf(context(bill()), { kind: "pay", amount: "10", paidAs: "household" }), { error: MESSAGES.household });
    const action = actionOf(context(bill(), { group: group({ kind: "household" }) }), { kind: "pay", amount: "10", paidAs: "household" });
    assert.deepEqual([action.request.body.pooled, action.request.body.weights], [true, null]);
    assert.equal(action.consequences[1], "Paid from household money: no expense is recorded and nobody owes anything.");
  });

  test("only what the ledger allows on this plan", () => {
    assert.deepEqual(errorOf(context(), { kind: "pay", amount: "10" }), { error: MESSAGES.unavailable });
    assert.deepEqual(errorOf(context(bill()), { kind: "contribute", amount: "10" }), { error: MESSAGES.unavailable });
    assert.deepEqual(errorOf(context(budget()), { kind: "pay", amount: "10" }), { error: MESSAGES.unavailable });
    assert.deepEqual(errorOf(context(resource({ closed: true })), { kind: "pledge", amount: "10" }), { error: MESSAGES.closed });
    assert.deepEqual(errorOf(context(resource({ usedMinor: 1200000, remainingMinor: 0 })), { kind: "contribute", amount: "10" }), { error: MESSAGES.unavailable });
  });

  test("in the plan's own currency's minor units, never rescaled or assumed rand", () => {
    const yen = context(bill({ targetMinor: 12400, remainingMinor: 12400 }), { detail: detail(bill({ targetMinor: 12400, remainingMinor: 12400 }), { currency: "JPY" }), group: group({ baseCurrency: " JPY " }) });
    const action = actionOf(yen, { kind: "pay", amount: "1500" });
    assert.deepEqual([action.amountMinor, action.amountText, action.currency], [1500, "JPY 1500", "JPY"]);
    assert.match(action.summary, /Amount: JPY 1500 \(JPY\)\./);
    assert.deepEqual(errorOf(yen, { kind: "pay", amount: "1500,5" }), { error: MESSAGES.amount });
  });

  test("a review is stale once the plan on screen moved on", () => {
    const action = actionOf(context(), { kind: "contribute", amount: "10" });
    assert.equal(stale(action, V), false);
    assert.equal(stale(action, V + 1), true);
  });
});

describe("splitting a bill in a household, by shares", () => {
  const home = (over = {}) => context(bill(), { group: group({ kind: "household", ...over }) });
  const pay = (ctx, amount, shares = {}, paidAs = "split") => actionOf(ctx, { kind: "pay", amount, paidAs, shares });

  test("a casual group splits equally; a household by shares; both keep just me and (a household) household money", () => {
    assert.equal(paidAsName(context(bill()), "split"), "Split equally");
    assert.equal(paidAsName(home(), "split"), "Split by shares");
    assert.deepEqual(["mine", "household"].map((o) => paidAsName(home(), o)), ["Just me", "Household money"]);
    assert.deepEqual(newDraft("pay"), { kind: "pay", amount: "", paidAs: "mine", shares: {} }, "nobody owes anything until the payer picks a split");
  });

  test("everyone starts at 1 share: each person's exact part as the ledger rounds it, and the exact weights sent", () => {
    const ctx = home();
    assert.deepEqual(ctx.members.map((m) => sharesText(newDraft("pay"), m.id)), ["1", "1", "1"]);
    const action = pay(ctx, "100,01");
    assert.deepEqual(action.request, {
      kind: "pay", body: { version: V, amountMinor: 10001, date: TODAY, note: null, expenseId: null, pooled: false, weights: { [ME]: 1, [BOB]: 1, [CAT]: 1 } },
    });
    assert.deepEqual(action.shares.map((l) => [l.id, l.weight, l.minor]), [[ME, 1, 3334], [BOB, 1, 3334], [CAT, 1, 3333]]);
    assert.deepEqual(action.shares.map(shareLine), ["You: R 33,34 · 1 share", "Bob: R 33,34 · 1 share", "Cat: R 33,33 · 1 share"]);
    assert.deepEqual(action.consequences, [
      "R 1139,99 will be left to pay.", "Recorded as an expense you paid, split by shares between you, Bob and Cat.", "Bob and Cat each owe you their share.",
    ]);
  });

  test("unequal shares with odd cents: floored by weight, the leftover cents a minor unit each in the ledger's member order", () => {
    const action = pay(home(), "10", { [ME]: "3", [BOB]: " 2 ", [CAT]: "2" });
    assert.deepEqual(action.request.body.weights, { [ME]: 3, [BOB]: 2, [CAT]: 2 });
    assert.deepEqual(action.shares.map((l) => [l.id, l.minor]), [[ME, 429], [BOB, 286], [CAT, 285]]);
    assert.equal(action.shares.reduce((t, l) => t + l.minor, 0), 1000, "always the whole payment");
    assert.deepEqual(action.shares.map(shareLine), ["You: R 4,29 · 3 shares", "Bob: R 2,86 · 2 shares", "Cat: R 2,85 · 2 shares"]);
    assert.match(action.summary, /split by shares between you, Bob and Cat\. Bob and Cat each owe you their share\. You: R 4,29 · 3 shares\. Bob: R 2,86 · 2 shares\. Cat: R 2,85 · 2 shares\.$/);
    assert.deepEqual(action.request.body.weights, Object.fromEntries(action.shares.map((l) => [l.id, l.weight])), "what's shown is what's sent");

    // Listed as the group lists them, rounded as the ledger orders them: never by the order on screen.
    const listed = home({ members: [member(CAT, "Cat"), member(BOB, "Bob"), member(ME, "Alice")] });
    assert.deepEqual(pay(listed, "0,04").shares.map((l) => [l.id, l.minor]), [[CAT, 1], [BOB, 1], [ME, 2]]);
  });

  test("anything but a whole number of shares from 1 to the ledger's most is refused, never guessed at or sent", () => {
    assert.equal(MAX_SHARES, 1000);
    for (const typed of ["0", "", " ", "1001", "1.5", "1,5", "-1", "abc", "1e3", "10000", "+2", "٣"]) {
      const draft = { ...newDraft("pay"), amount: "10", paidAs: "split", shares: { [BOB]: typed } };
      assert.deepEqual(review(home(), draft, money, TODAY), { error: MESSAGES.shares }, JSON.stringify(typed));
      assert.equal(sharePreview(home(), draft, money), null, JSON.stringify(typed));
    }
    assert.deepEqual(pay(home(), "10", { [ME]: "1000", [BOB]: "1000", [CAT]: "1" }).request.body.weights, { [ME]: 1000, [BOB]: 1000, [CAT]: 1 });
    // The amount is still checked first, and still only up to what's left.
    assert.deepEqual(errorOf(home(), { kind: "pay", amount: "", paidAs: "split", shares: { [BOB]: "0" } }), { error: MESSAGES.amount });
    assert.deepEqual(errorOf(home(), { kind: "pay", amount: "1240,01", paidAs: "split" }), { error: "Only R 1240,00 is left to pay." });
  });

  test("the preview while typing: only in a household's split, and only once the amount and every share are usable", () => {
    const draft = (over) => ({ ...newDraft("pay"), paidAs: "split", amount: "10", ...over });
    assert.deepEqual(sharePreview(home(), draft({ shares: { [ME]: "3", [BOB]: "2", [CAT]: "2" } }), money).map(shareLine),
      ["You: R 4,29 · 3 shares", "Bob: R 2,86 · 2 shares", "Cat: R 2,85 · 2 shares"]);
    assert.equal(sharePreview(home(), draft({ amount: "" }), money), null);
    assert.equal(sharePreview(home(), draft({ amount: "10," }), money), null, "half typed");
    assert.equal(sharePreview(home(), draft({ paidAs: "mine" }), money), null);
    assert.equal(sharePreview(home(), draft({ paidAs: "household" }), money), null);
    assert.equal(sharePreview(context(bill()), draft(), money), null, "a casual group splits equally, shown on the review");
  });

  test("shares typed for someone no longer in the group are never sent; someone new starts at 1", () => {
    const action = pay(home(), "10", { [GONE]: "5", [BOB]: "2" });
    assert.deepEqual(action.request.body.weights, { [ME]: 1, [BOB]: 2, [CAT]: 1 });
    assert.deepEqual(action.shares.map((l) => l.id), [ME, BOB, CAT]);
  });

  test("a casual group's split stays equal, whatever shares a draft holds", () => {
    const action = actionOf(context(bill()), { kind: "pay", amount: "10", paidAs: "split", shares: { [BOB]: "5" } });
    assert.deepEqual(action.request.body.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.deepEqual(action.shares.map(shareLine), ["You: R 3,34", "Bob: R 3,33", "Cat: R 3,33"]);
    assert.equal(action.consequences[1], "Recorded as an expense you paid, split equally between you, Bob and Cat.");
  });

  test("just me and household money in a household: no split, no debt, whatever shares were typed", () => {
    const mine = pay(home(), "10", { [BOB]: "5" }, "mine");
    assert.deepEqual([mine.request.body.pooled, mine.request.body.weights, mine.shares], [false, null, null]);
    assert.equal(mine.consequences[1], "Recorded as an expense you paid, for you alone. Nobody owes anything.");
    const pooled = pay(home(), "10", { [BOB]: "5" }, "household");
    assert.deepEqual([pooled.request.body.pooled, pooled.request.body.weights, pooled.shares], [true, null, null]);
  });

  test("a split confirmed against other people than those on screen must be confirmed again", () => {
    const action = pay(home(), "10", { [BOB]: "2" });
    assert.equal(splitStale(action, home().members), false);
    assert.equal(splitStale(action, home({ members: [member(ME, "Alice"), member(BOB, "Bob")] }).members), true, "someone left");
    assert.equal(splitStale(action, home({ members: [...group().members, member(GONE, "Dan")] }).members), true, "someone joined");
    assert.equal(splitStale(action, home({ members: [member(ME, "Alice"), member(BOB, "Robert"), member(CAT, "Cat")] }).members), true, "renamed");
    assert.equal(splitStale(pay(home(), "10", {}, "mine"), []), false, "no split, nobody else in it");
    assert.equal(splitStale(actionOf(context(), { kind: "contribute", amount: "10" }), []), false);
  });

  test("nothing is sent before it's confirmed; then one payment with exactly the weights shown", async () => {
    const plan = bill();
    const ledger = fakeLedger(plan);
    const { made, submitter, signals } = setup({ plan, ledger });
    const action = pay(home(), "10", { [ME]: "3", [BOB]: "2", [CAT]: "2" });
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    assert.equal((await submitter.submit(action)).kind, "done");
    assert.equal(ledger.state.calls.length, 1);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/payments");
    assert.deepEqual(call.body, {
      version: V, amountMinor: 1000, date: TODAY, note: null, expenseId: null, pooled: false, weights: { [ME]: 3, [BOB]: 2, [CAT]: 2 }, id: made[0],
    });
    assert.equal(signals.length, 1);
  });
});

describe("saved signals", () => {
  test("a contribution draws the pot's pencil, a payment checks the bill, a pledge moves no money", () => {
    const plan = resource({ usedMinor: 900000, remainingMinor: 300000 });
    const contribution = actionSignal(actionOf(context(), { kind: "contribute", amount: "1800" }), detail(plan), id(1), USER, G);
    assert.deepEqual(contribution, { action: "contribution", user: USER, groupId: G, operationId: id(1), currency: "ZAR", amountMinor: 180000, plan });
    const paid = bill({ usedMinor: 124000, remainingMinor: 0 });
    assert.deepEqual(actionSignal(actionOf(context(bill()), { kind: "pay", amount: "1240" }), detail(paid), id(2), USER, G),
      { action: "payment", user: USER, groupId: G, operationId: id(2), plan: paid });
    assert.equal(actionSignal(actionOf(context(), { kind: "pledge", amount: "10" }), detail(), id(3), USER, G), null);
  });

  test("an item added to a list scribbles on it, for that account only, once", () => {
    const reactions = createPlanReactions({ money });
    const list = resource({ id: LIST, kind: "list", title: "Shopping", targetMinor: null, remainingMinor: null, usedMinor: 0, custody: null, itemCount: 3, itemsLeft: 2 });
    const signal = listAddSignal(USER, G, id(4), detail(list));
    assert.deepEqual(signal, { action: "list-add", user: USER, groupId: G, operationId: id(4), plan: list });
    assert.equal(reactions.confirm(signal).kind, "scribble");
    assert.equal(reactions.confirm(signal), null, "its reply reported again never plays twice");
    assert.equal(reactions.take("bob"), null, "another account never sees it");
    assert.equal(reactions.take(USER), null, "and it's dropped once another account looked");
  });
});

describe("sending", () => {
  test("one contribution request, keyed by its operation ID, with exactly the confirmed body; the pencil only once it's confirmed", async () => {
    const { ledger, made, submitter, signals, reactions, ctx } = setup();
    const action = actionOf(ctx, { kind: "contribute", amount: "1800" });
    assert.deepEqual(signals, [], "nothing on review");
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    assert.deepEqual(result.review, action, "the review as it was confirmed");
    assert.ok(Object.isFrozen(result.review) && Object.isFrozen(result.review.request.body), "kept as it was sent");
    assert.equal(result.operationId, made[0]);
    assert.equal(result.detail.plan.usedMinor, 900000);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/contributions");
    assert.deepEqual(call.params, { path: { groupId: G, planId: POT } });
    assert.deepEqual(call.body, { ...action.request.body, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.equal(submitter.pending, null);

    assert.deepEqual(signals, [{ action: "contribution", user: USER, groupId: G, operationId: made[0], currency: "ZAR", amountMinor: 180000, plan: result.detail.plan }]);
    const pencil = reactions.take(USER);
    assert.deepEqual([pencil.kind, pencil.from, pencil.to, pencil.celebrate], ["pencil", 0.6, 0.75, false]);
    assert.equal(pencil.announcement, "R 1800,00 added · Cape Town trip is 75% funded.");
  });

  test("reaching the goal takes Kitty's glasses off", async () => {
    const { submitter, reactions, ctx } = setup();
    await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "4800" }));
    const pencil = reactions.take(USER);
    assert.deepEqual([pencil.to, pencil.celebrate], [1, true]);
    assert.equal(pencil.announcement, "R 4800,00 added · Cape Town trip reached its goal.");
  });

  test("a payment in full gets its check; part of one is saved with no check", async () => {
    const full = setup({ plan: bill() });
    const all = await full.submitter.submit(actionOf(full.ctx, { kind: "pay", amount: "1240", paidAs: "split" }));
    assert.equal(all.kind, "done");
    assert.equal(full.ledger.state.calls[0].path, "/groups/{groupId}/plans/{planId}/payments");
    assert.deepEqual(full.ledger.state.calls[0].body.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.equal(full.reactions.take(USER).kind, "check");

    const part = setup({ plan: bill() });
    assert.equal((await part.submitter.submit(actionOf(part.ctx, { kind: "pay", amount: "200" }))).kind, "done");
    assert.equal(part.signals.length, 1);
    assert.equal(part.reactions.take(USER), null);
  });

  test("a pledge is saved with no reaction", async () => {
    const { ledger, submitter, signals, ctx } = setup();
    const result = await submitter.submit(actionOf(ctx, { kind: "pledge", amount: "500" }));
    assert.equal(result.kind, "done");
    assert.equal(ledger.state.calls[0].path, "/groups/{groupId}/plans/{planId}/pledges");
    assert.equal(result.detail.plan.pledgedMinor, 50000);
    assert.deepEqual(signals, []);
  });

  test("a second tap while it's out shares the first: one request, one signal", async () => {
    const { ledger, submitter, signals, ctx } = setup();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const action = actionOf(ctx, { kind: "contribute", amount: "10" });
    const first = submitter.submit(action);
    assert.equal(submitter.submit(action), first);
    assert.equal(submitter.retry(), first, "a retry tap too");
    assert.equal(submitter.sending, true);
    release();
    await first;
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(signals.length, 1);
    assert.equal(submitter.sending, false);
  });

  test("offline: nothing is sent, nothing kept, nothing signalled", async () => {
    const { ledger, net, submitter, signals, ctx } = setup();
    net.online = false;
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
    assert.deepEqual(signals, []);
  });

  test("an action for another plan is a mistake", () => {
    const { submitter } = setup();
    assert.throws(() => submitter.submit(actionOf(context(bill()), { kind: "pay", amount: "10" })), /another plan/);
  });
});

describe("no answer", () => {
  test("no reply: kept as it was, a new action refused, and the retry is the very same request, signalled once", async () => {
    const { ledger, made, submitter, signals, ctx } = setup();
    const action = actionOf(ctx, { kind: "contribute", amount: "1800" });
    ledger.state.script.push({ before: "network" });
    assert.deepEqual(await submitter.submit(action), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.deepEqual(submitter.pending, action);
    assert.deepEqual(signals, [], "never on a failure");
    assert.throws(() => submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), /still waiting/);

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].operationId, made[0]);
  });

  test("the reply lost after it landed: the retry gets the ledger's stored answer, saved and signalled once", async () => {
    const { ledger, submitter, signals, reactions, ctx } = setup();
    ledger.state.script.push({ after: "network" });
    assert.equal((await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "1800" }))).kind, "uncertain");
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(signals, []);
    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    assert.equal(again.detail.version, V + 1);
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(signals.length, 1);
    assert.equal(reactions.confirm(signals[0]), null, "the same operation never reacts twice");
  });

  test("changing the review afterwards can't change what the retry sends, shows or signals", async () => {
    const { ledger, made, submitter, signals, ctx } = setup();
    const action = actionOf(ctx, { kind: "contribute", amount: "100" });
    ledger.state.script.push({ before: "network" });
    assert.equal((await submitter.submit(action)).kind, "uncertain");

    // The review it was sent from, changed every way it can be.
    action.request.body.amountMinor = 1;
    action.request.body.version = V + 5;
    action.amountMinor = 1;
    action.amountText = "R 0,01";
    action.heading = "Add R 0,01 to Cape Town trip";
    action.consequences.length = 0;

    const pending = submitter.pending;
    assert.notEqual(pending, action, "the submitter keeps its own copy");
    assert.deepEqual(
      [pending.amountMinor, pending.amountText, pending.heading, pending.request.body.amountMinor, pending.request.body.version, pending.consequences.length],
      [10000, "R 100,00", "Add R 100,00 to Cape Town trip", 10000, V, 3],
    );
    // And what it kept can't be changed either.
    assert.throws(() => { pending.request.body.amountMinor = 1; }, TypeError);
    assert.throws(() => { pending.amountMinor = 1; }, TypeError);
    assert.throws(() => { pending.consequences.push("Nobody owes anything."); }, TypeError);
    assert.equal(pending.request.body.amountMinor, 10000);

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.deepEqual(b.body, { version: V, amountMinor: 10000, date: TODAY, note: null, id: made[0] });
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(again.review.heading, "Add R 100,00 to Cape Town trip");
    assert.equal(again.review.amountMinor, 10000);
    assert.deepEqual(signals.map((s) => [s.operationId, s.amountMinor]), [[made[0], 10000]]);
    assert.equal(ledger.state.plan.usedMinor, 730000, "saved once, as it was sent");
  });

  test("never landed and the plan moved meanwhile: not saved, let go; the next one is a new operation", async () => {
    const { ledger, made, submitter, signals, ctx } = setup();
    ledger.state.script.push({ before: "network" });
    await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" }));
    ledger.state.version += 1; // someone else's change
    assert.deepEqual(await submitter.retry(), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    assert.deepEqual(signals, []);

    const fresh = actionOf(context(resource(), { detail: detail(resource(), { version: V + 1 }) }), { kind: "contribute", amount: "10" });
    assert.equal((await submitter.submit(fresh)).kind, "done");
    assert.equal(made.length, 2);
    assert.notEqual(ledger.state.calls[2].body.id, ledger.state.calls[0].body.id);
  });

  test("still running, the server failing, an empty reply or not looked at: kept for the same retry", async () => {
    const replies = [
      { status: 409, error: problem(409, "request_in_progress") }, { status: 503, error: "busy" }, { status: 500 }, { status: 200 },
      { status: 401 }, { status: 408 }, { status: 429, error: problem(429, "too_many_requests") },
    ];
    for (const reply of replies) {
      const { ledger, submitter, signals, ctx } = setup();
      const action = actionOf(ctx, { kind: "contribute", amount: "10" });
      ledger.state.script.push(reply);
      const result = await submitter.submit(action);
      assert.equal(result.kind, "uncertain", JSON.stringify(reply));
      assert.equal(result.message, reply.error?.code === "request_in_progress" ? MESSAGES.busy : MESSAGES.uncertain);
      assert.deepEqual(submitter.pending, action);
      assert.deepEqual(signals, []);
      assert.equal((await submitter.retry()).kind, "done");
      assert.equal(new Set(ledger.state.calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
      assert.equal(signals.length, 1);
    }
  });

  test("offline while one is pending: the retry waits, still kept", async () => {
    const { ledger, net, submitter, ctx } = setup();
    ledger.state.script.push({ before: "network" });
    const action = actionOf(ctx, { kind: "contribute", amount: "10" });
    await submitter.submit(action);
    net.online = false;
    assert.equal((await submitter.retry()).kind, "offline");
    assert.equal(ledger.state.calls.length, 1);
    assert.deepEqual(submitter.pending, action);
  });

  test("nothing pending: a retry is a mistake", () => {
    assert.throws(() => setup().submitter.retry(), /no action waiting/);
  });
});

describe("definite answers", () => {
  test("the plan changed first: not saved, nothing kept, nothing signalled", async () => {
    const { ledger, submitter, signals, ctx } = setup();
    ledger.state.version += 1;
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    assert.deepEqual(signals, []);
  });

  test("removed from the group or the plan gone: gone, nothing kept, nothing signalled", async () => {
    for (const status of [403, 404]) {
      const { ledger, submitter, signals, ctx } = setup();
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), { kind: "gone" });
      assert.equal(submitter.pending, null);
      assert.deepEqual(signals, []);
    }
  });

  test("refused: the ledger's reason, nothing kept, nothing signalled", async () => {
    const { ledger, submitter, signals, ctx } = setup({ plan: bill() });
    const reason = "This payment exceeds the unpaid bill.";
    ledger.state.script.push({ status: 400, error: problem(400, "validation_failed", reason) });
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "pay", amount: "10" })), { kind: "refused", message: reason });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    assert.deepEqual(signals, []);
  });
});

describe("closed screens and other accounts", () => {
  test("closed while it's out: it lands, but nothing shows and nothing is signalled", async () => {
    const { ledger, submitter, signals, ctx } = setup();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const out = submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" }));
    submitter.close();
    release();
    assert.deepEqual(await out, { kind: "closed" });
    assert.equal(ledger.state.applied.length, 1);
    assert.deepEqual(signals, []);
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), { kind: "closed" });
    assert.equal(ledger.state.calls.length, 1, "nothing more is sent");
  });

  test("a landed action whose reply was lost stays its account's own: another account can't save it again or hear of it", async () => {
    const alice = setup();
    const action = actionOf(alice.ctx, { kind: "contribute", amount: "1800" });
    alice.ledger.state.script.push({ after: "network" });
    assert.equal((await alice.submitter.submit(action)).kind, "uncertain");

    const bob = setup({ ledger: alice.ledger, user: "bob" });
    assert.equal(bob.submitter.pending, null);
    assert.throws(() => bob.submitter.retry(), /no action waiting/);
    // Even the very same review, under bob's own new operation ID, is checked against the plan it saw: never saved twice.
    assert.deepEqual(await bob.submitter.submit(action), { kind: "stale", message: MESSAGES.stale });
    assert.notEqual(bob.made[0], alice.made[0]);
    assert.deepEqual(bob.signals, []);

    const again = await alice.submitter.retry();
    assert.equal(again.kind, "done");
    assert.equal(alice.ledger.state.applied.length, 1);
    assert.deepEqual(alice.signals.map((s) => s.user), [USER]);
  });
});
