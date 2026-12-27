import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import { previewSplit } from "../../../packages/money/src/split.ts";
import {
  ACTION_NAMES, actionSignal, actionsFor, createActionSubmitter, dayText, detailContext, detailView, heldByMe, listAddSignal, MAX_SHARES, MESSAGES, newDraft,
  PAID_AS_NAMES, paidAsName, paidAsOptions, payDefault, review, shareLine, sharePreview, sharesText, splitStale, stale,
} from "../src/plans/planActions.ts";
import { groupDefaults } from "../../../packages/core/src/group/kind.ts";
import { BILL_PAYMENT_MESSAGES, billPayments } from "../src/plans/billPaymentModel.ts";
import {
  LINK_MESSAGES, linkReview, linkScope, purchaseCheck, purchaseList, PURCHASE_PAGE, readPurchase, readPurchasePage,
} from "../src/plans/linkedPurchaseModel.ts";
import { createPlanReactions, feedRow, potProgress } from "../src/plans/planFeed.ts";
import { potFunds } from "../src/plans/potPeopleModel.ts";
import { newReturnDraft, returnReview } from "../src/plans/potReturnModel.ts";
import { correctionReview } from "../src/plans/potCorrectionModel.ts";
import { CLAIM_MESSAGES, CLAIM_NAMES, claimCommand, claimFor, claimReview, claimStale, createClaimSubmitter } from "../src/plans/billClaims.ts";
import {
  createFinaliseSubmitter, dueText, FINALISE_MESSAGES, finaliseCommand, finaliseFor, finaliseReview, finaliseScope, finaliseStale, finaliseWithheld, MAX_TOTAL,
} from "../src/plans/billFinalise.ts";
import {
  closeReview, createManageSubmitter, creationOf, EDITOR_REVERSES, editorEntries, editorFor, isManager, listManageContext, MANAGE_MESSAGES, manageContext,
  manageFor, manageShown, manageStale, manageWithheld, MAX_TITLE, renameReview,
} from "../src/plans/planManagementModel.ts";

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
 * a stale version is 409 plan_changed, and a write that lands bumps the board and changes the plan. A spend follows the
 * ledger's rule for a pot one holder keeps: only its holder (ME), only a new purchase (pooled, no expense), and only up to
 * what's in it, which it takes out without touching the goal or what's to go; anything else is 400 (from a pot each person
 * keeps, anyone's new purchase, which puts it back to go). A refund is only
 * its holder's (ME), to someone named, up to what's in it; a withdrawal only from a pot each person keeps, up to what's in
 * it; both take it out and put it back to go (what each person has in is the screen tests' to check). A reversal names one
 * of `entries` still standing, recorded by ME, on an open plan (anything else is 400; what depends on it is the screen
 * tests' to check): it flags that entry reversed and undoes its figures. A payment or spend naming an `expenseId` links one
 * of `expenses` by PlanWriter.LinkAsync: this group's, the same full amount and currency, paid by ME, counted by nothing
 * yet (`linked`), and for a spend ME the only payer with nobody else's share; anything else is 422. `script` queues
 * one-off behaviour for the next calls: { before: "network" } fails before the ledger sees it, { after: "network" }
 * commits and loses the reply, { hold } waits for that promise, { status, error } answers so.
 */
function fakeLedger(plan = resource()) {
  const state = { version: V, plan: { ...plan }, applied: [], calls: [], script: [], replies: new Map(), entries: [], expenses: [], linked: new Set() };
  /** PlanWriter.LinkAsync, for the purchase a body names. */
  const linkable = (body, spend) => {
    const e = state.expenses.find((x) => x.id === body.expenseId);
    return e !== undefined && e.amountMinor === body.amountMinor && e.currency.trim() === "ZAR" && e.payers.some((p) => p.memberId === ME) &&
      !state.linked.has(e.id) && (!spend || (e.payers.length === 1 && e.shares.every((s) => s.memberId === ME || s.amountMinor === 0)));
  };
  const unlinkable = { status: 422, error: problem(422, "validation_failed", "Link an unallocated purchase you paid, for the same full amount and currency.") };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  const standing = (entryId) => state.entries.find((e) => e.id === entryId && !e.reversed && e.actorId === ME && e.amountMinor > 0);
  const apply = (path, body) => {
    const p = state.plan;
    if (path.endsWith("/reversals")) {
      const e = standing(body.entryId);
      e.reversed = true;
      // Money in comes back out; money out goes back in. A holder's spending never touched what's to go.
      const sign = e.action === "deposit" || e.action === "contribute" ? -1 : 1;
      p.usedMinor += sign * e.amountMinor;
      if (p.remainingMinor !== null && !(e.action === "spend" && p.custody === "holder")) p.remainingMinor -= sign * e.amountMinor;
    } else if (path.endsWith("/pledges")) p.pledgedMinor = body.amountMinor;
    else if (path.endsWith("/spends") && p.custody === "holder") p.usedMinor -= body.amountMinor;
    else if (path.endsWith("/spends") || path.endsWith("/refunds") || path.endsWith("/withdrawals")) {
      p.usedMinor -= body.amountMinor;
      if (p.remainingMinor !== null) p.remainingMinor += body.amountMinor;
    } else {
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
    const p = state.plan;
    if (init.body.version !== state.version) result = { status: 409, error: problem(409, "plan_changed") };
    else if (path.endsWith("/spends") && !((p.custody === "holder" && p.holderId === ME || p.custody === "members") && !p.closed &&
      (init.body.pooled === true ? init.body.expenseId == null : typeof init.body.expenseId === "string") && init.body.amountMinor > 0 && init.body.amountMinor <= p.usedMinor)) {
      result = { status: 400, error: problem(400, "validation_failed", "Only allocate funds you hold.") };
    } else if (path.endsWith("/payments") && init.body.expenseId != null && (init.body.pooled || init.body.weights != null)) {
      result = { status: 422, error: problem(422, "validation_failed", "Link an existing purchase or record a new payment, not both.") };
    } else if ((path.endsWith("/payments") || path.endsWith("/spends")) && init.body.expenseId != null && !linkable(init.body, path.endsWith("/spends"))) {
      result = unlinkable;
    } else if (path.endsWith("/refunds") && !(p.custody === "holder" && p.holderId === ME && !p.closed && typeof init.body.memberId === "string" &&
      init.body.amountMinor > 0 && init.body.amountMinor <= p.usedMinor)) {
      result = { status: 400, error: problem(400, "validation_failed", "The collector can refund only available contributor credit.") };
    } else if (path.endsWith("/withdrawals") && !(p.custody === "members" && !p.closed && init.body.amountMinor > 0 && init.body.amountMinor <= p.usedMinor)) {
      result = { status: 400, error: problem(400, "validation_failed", "Only withdraw funds you hold.") };
    } else if (path.endsWith("/reversals") && (p.closed || !standing(init.body.entryId))) {
      result = { status: 400, error: problem(400, "validation_failed", "Only the recorder can reverse an active payment.") };
    } else {
      state.version += 1;
      state.applied.push({ path, body: init.body });
      apply(path, init.body);
      if (init.body.expenseId != null) state.linked.add(init.body.expenseId);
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
    assert.throws(() => createActionSubmitter({ ...deps, plans: { contribute: plans.contribute, pledge: plans.pledge, pay: plans.pay } }), TypeError, "no spend");
    const money = { contribute: plans.contribute, pledge: plans.pledge, pay: plans.pay, spend: plans.spend };
    assert.throws(() => createActionSubmitter({ ...deps, plans: { ...money, withdraw: plans.withdraw } }), TypeError, "no refund");
    assert.throws(() => createActionSubmitter({ ...deps, plans: { ...money, refund: plans.refund } }), TypeError, "no withdrawal");
    assert.throws(() => createActionSubmitter({ ...deps, plans: { ...money, refund: plans.refund, withdraw: plans.withdraw } }), TypeError, "no reversal");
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
    assert.equal(ctx.coordinatorId, null);
    assert.equal(context(resource(), { group: group({ kind: "household", coordinatorMemberId: BOB }) }).coordinatorId, BOB);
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

  /** Bob keeps it, toward R12000: R3000 put in and R500 of it spent, as the ledger answers (R2500 held, R9000 to go). */
  const spentFrom = (over = {}) => resource({ custody: "holder", holderId: BOB, usedMinor: 250000, remainingMinor: 900000, ...over });

  test("a pot one holder spent from: funded by what was put in, as the ledger's to go says, with what's held apart", () => {
    const view = detailView(context(spentFrom()), money, TODAY);
    assert.deepEqual(view.headline, { amount: "R 3000,00", note: "of R 12000,00, 25% funded" });
    assert.deepEqual(view.progress, { fraction: 0.25, percent: 25 });
    assert.deepEqual(facts(view).slice(0, 3), [["In the pot", "R 2500,00"], ["Goal", "R 12000,00"], ["To go", "R 9000,00"]]);
    assert.deepEqual(view.notes, ["R 500,00 spent from it still counts towards the goal. R 2500,00 is held now."]);
    assert.equal(view.label, "Cape Town trip, Open, R 3000,00 of R 12000,00, 25% funded");
    // Put in up to the goal and some spent: reached, and nothing more to add.
    const met = context(spentFrom({ usedMinor: 1100000, remainingMinor: 0 }));
    assert.deepEqual([detailView(met, money, TODAY).status, detailView(met, money, TODAY).progress.percent], ["Goal reached", 100]);
    assert.deepEqual(actionsFor(met), ["pledge"]);
  });

  test("figures that can't be the ledger's count only what's held, never more; nothing spent says nothing apart", () => {
    for (const remainingMinor of [null, 1000000]) {
      const view = detailView(context(spentFrom({ remainingMinor })), money, TODAY);
      assert.deepEqual([view.headline.amount, view.progress.percent, view.notes], ["R 2500,00", 20, []], String(remainingMinor));
    }
    assert.deepEqual(detailView(context(spentFrom({ usedMinor: 300000 })), money, TODAY).notes, []);
  });

  test("the details, the feed, the group's plans and Home say the same funded figure for every pot", () => {
    const feedMoney = { format: (n, c) => money.format(n, c) };
    const cases = [
      spentFrom(), spentFrom({ usedMinor: 300000 }), spentFrom({ remainingMinor: null }), spentFrom({ remainingMinor: 1000000 }),
      spentFrom({ usedMinor: 1100000, remainingMinor: 0 }), resource(), resource({ usedMinor: 0, remainingMinor: 1200000 }),
      resource({ custody: "holder", holderId: ME, askPerMemberMinor: 400000, askLeftMinor: 100000 }), resource({ targetMinor: null, remainingMinor: null }),
    ];
    for (const plan of cases) {
      const view = detailView(context(plan), money, TODAY);
      const row = feedRow({ groupId: G, groupName: "Flat 4", currency: "ZAR", needsYou: false, plan }, { money: feedMoney, today: TODAY });
      const goal = potProgress(plan);
      assert.deepEqual(view.progress, row.progress, JSON.stringify(plan));
      assert.deepEqual(view.progress, goal === null ? null : { fraction: goal.fraction, percent: goal.percent });
      if (goal !== null) assert.match(row.label, new RegExp(`, ${goal.percent}% funded`));
    }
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

  test("a monthly bill says which month's it is by its own due date, with the year, whatever month is on screen", () => {
    const later = bill({ monthly: true, dueOn: "2028-01-15" });
    const view = detailView(context(later, { detail: detail(later, { month: "2026-12" }) }), money, TODAY);
    assert.deepEqual(facts(view).find(([label]) => label === "Due"), ["Due", "15 Jan 2028"]);
    assert.deepEqual(view.notes, ["Each month of this bill is its own. This is the one due 15 Jan 2028."]);
    assert.deepEqual(detailView(context(bill({ monthly: true, dueOn: null })), money, TODAY).notes, [], "no date, nothing claimed about it");
    const impossible = detailView(context(bill({ monthly: true, dueOn: "2028-02-30" })), money, TODAY);
    assert.deepEqual([impossible.notes, facts(impossible).some(([label]) => label === "Due")], [[], false], "nor a date that isn't one");
    assert.deepEqual([dayText("2028-02-29"), dayText("2027-02-29"), dayText("2028-04-31"), dayText("2028-01-00")], ["29 Feb 2028", null, null, null]);
    assert.deepEqual(detailView(context(bill({ dueOn: "2028-01-15" })), money, TODAY).notes, [], "a one-off says nothing about months");
  });

  test("a budget: what the ledger counted against it this month, what's left of the limit, and what counts", () => {
    const view = detailView(context(budget()), money, TODAY);
    assert.equal(view.status, "On track");
    assert.deepEqual(view.headline, { amount: "R 900,00", note: "left of R 3000,00" });
    assert.deepEqual(view.progress, { fraction: 0.7, percent: 70 });
    assert.deepEqual(facts(view), [
      ["Spent", "R 2100,00"], ["Limit", "R 3000,00"], ["Left", "R 900,00"], ["Month", "December 2026"], ["Category", "Groceries"],
      ["Counts", "Groceries spending this month not counted against another budget, Groceries bills and pots paid from shared funds, and anything counted against this budget"],
    ]);
  });

  test("a monthly budget's category is its own: a utilities budget never says it counts groceries, and a blank one is the ledger's other", () => {
    const power = facts(detailView(context(budget({ title: "Power", category: "utilities" })), money, TODAY));
    assert.deepEqual(power.slice(-2), [
      ["Category", "Utilities"],
      ["Counts", "Utilities spending this month not counted against another budget, Utilities bills and pots paid from shared funds, and anything counted against this budget"],
    ]);
    assert.deepEqual(facts(detailView(context(budget({ category: " " })), money, TODAY)).at(-2), ["Category", "Other"]);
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
    assert.deepEqual(facts(view).slice(3), [
      ["Runs", "1 Nov 2026 to 10 Jan 2027"], ["Category", "Groceries"],
      ["Counts", "Only spending counted against this budget, up to its end: other Groceries spending isn't included"],
    ]);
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

  test("household money only in a household; a draft starts as the payer's alone unless told otherwise", () => {
    assert.deepEqual(paidAsOptions(context(bill())), ["mine", "split"]);
    assert.deepEqual(paidAsOptions(context(bill(), { group: group({ kind: "household" }) })), ["mine", "split", "household"]);
    assert.equal(newDraft("pay").paidAs, "mine");
    assert.deepEqual(newDraft("pay", "split"), { kind: "pay", amount: "", paidAs: "split", shares: {} });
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

  test("adding money to a pot its holder spent from: towards the goal on top of what was put in, held on top of what's held", () => {
    const pot = context(resource({ custody: "holder", holderId: BOB, usedMinor: 250000, remainingMinor: 900000 }));
    const add = actionOf(pot, { kind: "contribute", amount: "1500" });
    assert.equal(add.consequences[1], "That makes R 4500,00 of R 12000,00 put in, with R 4000,00 held.");
    assert.deepEqual(add.consequences.slice(-1), ["No expense is recorded and nobody owes anything."]);
    assert.equal(actionOf(pot, { kind: "contribute", amount: "9000" }).consequences[1], "That reaches the goal of R 12000,00.");
    assert.deepEqual(errorOf(pot, { kind: "contribute", amount: "9000,01" }), { error: "Only R 9000,00 is still to go. Add up to that." });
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

describe("a new payment, by the group's approved defaults", () => {
  const SHARES = groupDefaults("household").split;
  const EQUAL = groupDefaults("casual").split;
  const home = (over = {}) => context(bill(), { group: group({ kind: "household", ...over }) });
  const alone = [member(ME, "Alice")];

  test("the approved defaults: a household by shares, previewed before it's confirmed; a casual group equally", () => {
    assert.deepEqual([SHARES.method, SHARES.previewBeforeConfirm, EQUAL.method], ["shares", true, "equal"]);
  });

  test("with anyone else in the group, a split; alone, the payer's own", () => {
    assert.equal(payDefault(home(), SHARES), "split");
    assert.equal(payDefault(context(bill()), EQUAL), "split");
    assert.equal(payDefault(home({ members: alone }), SHARES), "mine");
    assert.equal(payDefault(context(bill(), { group: group({ members: alone }) }), EQUAL), "mine");
  });

  test("defaults that don't fit the group as read, or anything but a bill, start as the payer's own: never a split nobody chose", () => {
    assert.equal(payDefault(home(), EQUAL), "mine", "a household's default is shares");
    assert.equal(payDefault(context(bill()), SHARES), "mine", "a casual group's is equal");
    assert.equal(payDefault(home(), { method: "shares", previewBeforeConfirm: false }), "mine", "a household's split is always previewed");
    assert.equal(payDefault(context(), EQUAL), "mine");
    assert.equal(payDefault(context(budget()), EQUAL), "mine");
  });

  test("the default split is only where the form starts: the review says every part and who owes whom; Just me and household money stay", () => {
    const casual = actionOf(context(bill()), { ...newDraft("pay", payDefault(context(bill()), EQUAL)), amount: "100,01" });
    assert.deepEqual(casual.shares.map(shareLine), ["You: R 33,34", "Bob: R 33,34", "Cat: R 33,33"]);
    assert.equal(casual.consequences[2], "Bob and Cat each owe you their share.");
    const draft = { ...newDraft("pay", payDefault(home(), SHARES)), amount: "100,01" };
    assert.deepEqual(sharePreview(home(), draft, money).map(shareLine), ["You: R 33,34 · 1 share", "Bob: R 33,34 · 1 share", "Cat: R 33,33 · 1 share"]);
    assert.deepEqual(actionOf(home(), draft).request.body.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.deepEqual(paidAsOptions(home()), ["mine", "split", "household"]);
    assert.equal(actionOf(home(), { ...draft, paidAs: "mine" }).request.body.weights, null);
    assert.equal(actionOf(home(), { ...draft, paidAs: "household" }).request.body.pooled, true);
  });

  test("someone joins or leaves after the default split's review: confirmed again, never sent as it was", () => {
    const action = actionOf(home(), { ...newDraft("pay", "split"), amount: "10" });
    assert.equal(splitStale(action, home({ members: [member(ME, "Alice"), member(BOB, "Bob")] }).members), true);
    assert.equal(splitStale(action, home({ members: [...group().members, member(GONE, "Dan")] }).members), true);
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

  test("a payment in full gets its PAID stamp; part of one rings the bill's bell once, under its own operation ID", async () => {
    const full = setup({ plan: bill() });
    const all = await full.submitter.submit(actionOf(full.ctx, { kind: "pay", amount: "1240", paidAs: "split" }));
    assert.equal(all.kind, "done");
    assert.equal(full.ledger.state.calls[0].path, "/groups/{groupId}/plans/{planId}/payments");
    assert.deepEqual(full.ledger.state.calls[0].body.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.equal(full.reactions.take(USER).kind, "check");

    const part = setup({ plan: bill() });
    const some = await part.submitter.submit(actionOf(part.ctx, { kind: "pay", amount: "200" }));
    assert.equal(some.kind, "done");
    assert.equal(part.signals.length, 1);
    const ring = part.reactions.take(USER);
    assert.deepEqual([ring.kind, ring.id, ring.announcement], ["ring", some.operationId, "Payment recorded on Electricity."]);
    assert.equal(ring.plan.remainingMinor, 104000, "the ledger's figures, as confirmed");
    assert.equal(part.reactions.take(USER), null, "rings once");
  });

  test("a payment the ledger refused, or whose answer never came, rings nothing; its retry's answer rings once", async () => {
    const refused = setup({ plan: bill() });
    refused.ledger.state.script.push({ status: 400, error: problem(400, "validation_failed", "This payment exceeds the unpaid bill.") });
    assert.equal((await refused.submitter.submit(actionOf(refused.ctx, { kind: "pay", amount: "200" }))).kind, "refused");
    assert.equal(refused.reactions.take(USER), null);

    const lost = setup({ plan: bill() });
    lost.ledger.state.script.push({ after: "network" });
    assert.equal((await lost.submitter.submit(actionOf(lost.ctx, { kind: "pay", amount: "200" }))).kind, "uncertain");
    assert.equal(lost.reactions.has(USER), false, "no answer: nothing plays");
    assert.equal((await lost.submitter.retry()).kind, "done");
    assert.equal(lost.reactions.take(USER).kind, "ring");
    assert.equal(lost.reactions.take(USER), null);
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

// Spending from a pot its holder keeps -----------------------------------------------------------------------------------

/** A pot one holder keeps, with R 300,00 of its R 500,00 goal in: the caller's, unless `holderId` says otherwise. */
const heldPot = (over = {}) => resource({ custody: "holder", holderId: ME, targetMinor: 50000, usedMinor: 30000, remainingMinor: 20000, ...over });

describe("spending: who may", () => {
  test("only the holder of an open pot one holder keeps, with money in it", () => {
    assert.deepEqual(actionsFor(context(heldPot())), ["contribute", "pledge", "spend"]);
    assert.deepEqual(actionsFor(context(heldPot({ usedMinor: 50000, remainingMinor: 0 }))), ["pledge", "spend"], "a full pot can still be spent from");
    assert.deepEqual(actionsFor(context(heldPot({ targetMinor: null, remainingMinor: null }))), ["contribute", "pledge", "spend"], "no goal");
    assert.deepEqual(actionsFor(context(heldPot({ holderId: BOB }))), ["contribute", "pledge"], "someone else holds it");
    assert.deepEqual(actionsFor(context(heldPot({ holderId: null }))), ["contribute", "pledge"], "nobody named");
    assert.deepEqual(actionsFor(context(heldPot({ usedMinor: 0, remainingMinor: 50000 }))), ["contribute", "pledge"], "nothing held");
    assert.deepEqual(actionsFor(context(heldPot({ closed: true }))), []);
    assert.equal(ACTION_NAMES.spend, "Spend from the pot");
  });

  test("never in a pot each person keeps: what each holds there is never worked out from its history", () => {
    const activity = [event({ amountMinor: 30000 }), event({ action: "withdraw", amountMinor: 1000 })];
    const each = context(resource(), { detail: detail(resource(), { activity }) });
    assert.deepEqual(actionsFor(each), ["contribute", "pledge"]);
    assert.equal(heldByMe(each), null);
    assert.deepEqual(errorOf(each, { kind: "spend", amount: "10" }), { error: MESSAGES.unavailable });
  });

  test("what the caller holds is the ledger's figure, and only theirs; pledges are never part of it", () => {
    assert.equal(heldByMe(context(heldPot({ pledgedMinor: 90000 }))), 30000);
    assert.equal(heldByMe(context(heldPot({ usedMinor: 0 }))), 0);
    for (const over of [{ holderId: BOB }, { closed: true }, { custody: "members" }, { usedMinor: 1.5 }, { usedMinor: -1 }]) {
      assert.equal(heldByMe(context(heldPot(over))), null, JSON.stringify(over));
    }
    assert.equal(heldByMe(context(bill({ holderId: ME, custody: "holder" }))), null, "only a pot");
  });

  test("anyone else's review is refused before anything is built", () => {
    assert.deepEqual(errorOf(context(heldPot({ holderId: BOB })), { kind: "spend", amount: "10" }), { error: MESSAGES.unavailable });
    assert.deepEqual(errorOf(context(heldPot({ closed: true })), { kind: "spend", amount: "10" }), { error: MESSAGES.closed });
    assert.deepEqual(errorOf(context(bill()), { kind: "spend", amount: "10" }), { error: MESSAGES.unavailable });
    assert.deepEqual(errorOf(context(budget()), { kind: "spend", amount: "10" }), { error: MESSAGES.unavailable });
  });
});

describe("spending: the review", () => {
  test("the exact amount, what's held and what's left, against the version on screen: a new purchase, no expense, no debt", () => {
    const action = actionOf(context(heldPot()), { kind: "spend", amount: "120" });
    assert.deepEqual(action.request, {
      kind: "spend", body: { version: V, amountMinor: 12000, date: TODAY, note: null, expenseId: null, pooled: true },
    });
    assert.deepEqual([action.planId, action.currency, action.amountMinor, action.amountText, action.shares], [POT, "ZAR", 12000, "R 120,00", null]);
    assert.equal(action.heading, "Spend R 120,00 from Cape Town trip");
    assert.deepEqual(action.consequences, [
      "You hold R 300,00: R 180,00 will be left in the pot.",
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      "The goal stays R 500,00.",
    ]);
    assert.equal(action.summary, "Check before saving: Spend R 120,00 from Cape Town trip. Amount: R 120,00 (ZAR). "
      + "You hold R 300,00: R 180,00 will be left in the pot. "
      + "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything. The goal stays R 500,00.");
    assert.equal("weights" in action.request.body, false, "nothing is split");
  });

  test("exactly all of it is said so; a minor unit more is refused", () => {
    assert.equal(actionOf(context(heldPot()), { kind: "spend", amount: "300" }).consequences[0],
      "You hold R 300,00: this spends all of it, and nothing will be left in the pot.");
    assert.deepEqual(errorOf(context(heldPot()), { kind: "spend", amount: "300,01" }), { error: "You hold R 300,00. Spend up to that." });
  });

  test("pledges are told apart from money held, and never counted towards what can be spent", () => {
    const ctx = context(heldPot({ pledgedMinor: 90000 }));
    assert.deepEqual(errorOf(ctx, { kind: "spend", amount: "300,01" }), { error: "You hold R 300,00. Spend up to that." });
    assert.equal(actionOf(ctx, { kind: "spend", amount: "10" }).consequences[2], "Pledges (R 900,00) aren't money in the pot, so they can't be spent.");
  });

  test("a pot with no goal has no goal to keep", () => {
    const action = actionOf(context(heldPot({ targetMinor: null, remainingMinor: null })), { kind: "spend", amount: "10" });
    assert.equal(action.consequences.length, 2);
    assert.doesNotMatch(action.summary, /goal/);
  });

  test("an amount that isn't a positive whole number of minor units is refused", () => {
    for (const amount of ["", "0", "abc", "-5", "1,234"]) {
      assert.deepEqual(errorOf(context(heldPot()), { kind: "spend", amount }), { error: MESSAGES.amount }, JSON.stringify(amount));
    }
  });

  test("stale once the pot on screen moved on, and nothing for Kitty to react to", () => {
    const action = actionOf(context(heldPot()), { kind: "spend", amount: "10" });
    assert.equal(stale(action, V), false);
    assert.equal(stale(action, V + 1), true);
    assert.equal(splitStale(action, []), false);
    assert.equal(actionSignal(action, detail(heldPot({ usedMinor: 29000 })), id(5), USER, G), null);
  });
});

describe("spending: sending", () => {
  test("one spend request, keyed by its operation ID, with exactly the confirmed body; the ledger's figures back, goal untouched, no reaction", async () => {
    const plan = heldPot();
    const { ledger, made, submitter, signals, reactions, ctx } = setup({ plan });
    const action = actionOf(ctx, { kind: "spend", amount: "120" });
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    assert.deepEqual(result.review, action);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/spends");
    assert.deepEqual(call.params, { path: { groupId: G, planId: POT } });
    assert.deepEqual(call.body, { version: V, amountMinor: 12000, date: TODAY, note: null, expenseId: null, pooled: true, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual([result.detail.plan.usedMinor, result.detail.plan.targetMinor, result.detail.plan.remainingMinor], [18000, 50000, 20000]);
    assert.equal(submitter.pending, null);
    assert.deepEqual(signals, []);
    assert.equal(reactions.take(USER), null);
  });

  test("all of it: saved, and nothing left to spend", async () => {
    const plan = heldPot();
    const { submitter, ctx } = setup({ plan });
    const result = await submitter.submit(actionOf(ctx, { kind: "spend", amount: "300" }));
    assert.equal(result.kind, "done");
    const after = context(result.detail.plan, { detail: result.detail });
    assert.equal(heldByMe(after), 0);
    assert.deepEqual(actionsFor(after), ["contribute", "pledge"]);
  });

  test("a lost reply: kept as it was, nothing else starts, and the retry is the very same request, spent once", async () => {
    const plan = heldPot();
    const { ledger, made, submitter, signals, ctx } = setup({ plan });
    const action = actionOf(ctx, { kind: "spend", amount: "120" });
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await submitter.submit(action), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(submitter.pending, action);
    assert.throws(() => submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), /still waiting/, "one write at a time");

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(ledger.state.plan.usedMinor, 18000, "spent once");
    assert.deepEqual(signals, []);
  });

  test("the pot changed first: not saved, nothing kept; the next one is a new operation against the new version", async () => {
    const plan = heldPot();
    const { ledger, made, submitter, ctx } = setup({ plan });
    ledger.state.version += 1;
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "spend", amount: "10" })), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    const fresh = actionOf(context(plan, { detail: detail(plan, { version: V + 1 }) }), { kind: "spend", amount: "10" });
    assert.equal((await submitter.submit(fresh)).kind, "done");
    assert.equal(made.length, 2);
    assert.equal(ledger.state.calls[1].body.version, V + 1);
  });

  test("the ledger holds less than the screen showed, or someone else holds it now: refused with its reason, nothing kept or spent", async () => {
    for (const now of [{ usedMinor: 5000 }, { holderId: BOB }]) {
      const plan = heldPot();
      const ledger = fakeLedger(heldPot(now));
      const { submitter, signals, ctx } = setup({ plan, ledger });
      const result = await submitter.submit(actionOf(ctx, { kind: "spend", amount: "120" }));
      assert.deepEqual(result, { kind: "refused", message: "Only allocate funds you hold." }, JSON.stringify(now));
      assert.equal(submitter.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.deepEqual(signals, []);
    }
  });

  test("not allowed or gone: gone, nothing kept", async () => {
    for (const status of [403, 404]) {
      const { ledger, submitter, signals, ctx } = setup({ plan: heldPot() });
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "spend", amount: "10" })), { kind: "gone" });
      assert.equal(submitter.pending, null);
      assert.deepEqual(signals, []);
    }
  });

  test("offline: nothing is sent or kept", async () => {
    const { ledger, net, submitter, ctx } = setup({ plan: heldPot() });
    net.online = false;
    assert.deepEqual(await submitter.submit(actionOf(ctx, { kind: "spend", amount: "10" })), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
  });

  test("a landed spend whose reply was lost stays its account's own: another account can't send it again", async () => {
    const plan = heldPot();
    const alice = setup({ plan });
    const action = actionOf(alice.ctx, { kind: "spend", amount: "120" });
    alice.ledger.state.script.push({ after: "network" });
    assert.equal((await alice.submitter.submit(action)).kind, "uncertain");

    const bob = setup({ plan, ledger: alice.ledger, user: "bob" });
    assert.equal(bob.submitter.pending, null);
    assert.throws(() => bob.submitter.retry(), /no action waiting/);
    assert.deepEqual(await bob.submitter.submit(action), { kind: "stale", message: MESSAGES.stale }, "never spent twice");

    assert.equal((await alice.submitter.retry()).kind, "done");
    assert.equal(alice.ledger.state.applied.length, 1);
    assert.equal(alice.ledger.state.plan.usedMinor, 18000);
  });
});

// Money back out of a pot ------------------------------------------------------------------------------------------------

/** A pot I keep: R 100,00 of mine and R 200,00 of Bob's in, of a R 500,00 goal. */
const keptPot = (over = {}) => resource({ custody: "holder", holderId: ME, targetMinor: 50000, usedMinor: 30000, remainingMinor: 20000, ...over });
const keptHistory = () => [
  event({ action: "deposit", actorId: BOB, amountMinor: 20000, memberId: ME }), event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: ME }),
];
/** A pot each keeps, all of its R 7200,00 mine. */
const savingsHistory = () => [event({ action: "contribute", actorId: ME, amountMinor: 720000 })];
const withHistory = (plan, activity) => context(plan, { detail: detail(plan, { activity }) });
const returnOf = (ctx, draft) => {
  const r = returnReview(ctx, potFunds(ctx), { ...newReturnDraft(draft.kind), ...draft }, money, TODAY);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};

describe("money back out: sending", () => {
  test("a refund: one request to its route, keyed by its operation ID, with exactly the confirmed body and who gets it; the ledger's figures back, no reaction", async () => {
    const plan = keptPot();
    const { ledger, made, submitter, signals, reactions } = setup({ plan });
    const action = returnOf(withHistory(plan, keptHistory()), { kind: "refund", memberId: BOB, amount: "100" });
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    assert.deepEqual(result.review, action);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/refunds");
    assert.deepEqual(call.params, { path: { groupId: G, planId: POT } });
    assert.deepEqual(call.body, { version: V, memberId: BOB, amountMinor: 10000, date: TODAY, note: null, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual([result.detail.plan.usedMinor, result.detail.plan.remainingMinor], [20000, 30000]);
    assert.equal(submitter.pending, null);
    assert.deepEqual(signals, []);
    assert.equal(reactions.take(USER), null);
    assert.equal(actionSignal(action, result.detail, made[0], USER, G), null);
  });

  test("a refund whose reply was lost: kept as it was, who gets it included; nothing else starts; the retry is the very same request, refunded once", async () => {
    const plan = keptPot();
    const { ledger, made, submitter, ctx } = setup({ plan });
    const action = returnOf(withHistory(plan, keptHistory()), { kind: "refund", memberId: BOB, amount: "100" });
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await submitter.submit(action), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(submitter.pending, action);
    assert.ok(Object.isFrozen(submitter.pending.recipient), "who gets it can't be changed");
    assert.throws(() => submitter.submit(actionOf(ctx, { kind: "contribute", amount: "10" })), /still waiting/, "one write at a time");

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(ledger.state.plan.usedMinor, 20000, "refunded once");
  });

  test("the pot changed first: not saved, nothing kept; refused by the ledger: its reason, nothing kept or refunded", async () => {
    const plan = keptPot();
    const moved = setup({ plan });
    moved.ledger.state.version += 1;
    const action = returnOf(withHistory(plan, keptHistory()), { kind: "refund", memberId: BOB, amount: "100" });
    assert.deepEqual(await moved.submitter.submit(action), { kind: "stale", message: MESSAGES.stale });
    assert.equal(moved.submitter.pending, null);
    assert.equal(moved.ledger.state.applied.length, 0);

    const less = setup({ plan, ledger: fakeLedger(keptPot({ usedMinor: 5000 })) });
    assert.deepEqual(await less.submitter.submit(action), { kind: "refused", message: "The collector can refund only available contributor credit." });
    assert.equal(less.submitter.pending, null);
    assert.equal(less.ledger.state.plan.usedMinor, 5000);
  });

  test("taking out: one withdrawal with exactly the confirmed body; the ledger's figures back, no reaction", async () => {
    const plan = resource();
    const { ledger, made, submitter, signals } = setup({ plan });
    const action = returnOf(withHistory(plan, savingsHistory()), { kind: "withdraw", amount: "200" });
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/withdrawals");
    assert.deepEqual(call.body, { version: V, amountMinor: 20000, date: TODAY, note: null, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual([result.detail.plan.usedMinor, result.detail.plan.remainingMinor], [700000, 500000]);
    assert.deepEqual(signals, []);
    assert.equal(actionSignal(action, result.detail, made[0], USER, G), null);
  });

  test("spending my part of a pot each keeps: one spend, a new purchase with no expense", async () => {
    const plan = resource();
    const { ledger, made, submitter, signals } = setup({ plan });
    const result = await submitter.submit(returnOf(withHistory(plan, savingsHistory()), { kind: "spend", amount: "200" }));
    assert.equal(result.kind, "done");
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/spends");
    assert.deepEqual(call.body, { version: V, amountMinor: 20000, date: TODAY, note: null, expenseId: null, pooled: true, id: made[0] });
    assert.deepEqual(signals, []);
  });

  test("offline: nothing is sent or kept", async () => {
    const plan = resource();
    const { ledger, net, submitter } = setup({ plan });
    net.online = false;
    assert.deepEqual(await submitter.submit(returnOf(withHistory(plan, savingsHistory()), { kind: "withdraw", amount: "10" })), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
  });
});

// Correcting an entry ----------------------------------------------------------------------------------------------------

/** A reversal of `entry` (one of `history`), reviewed against `plan` as the screen shows it, with `history` on the ledger. */
function correcting(plan, history, entry) {
  const s = setup({ plan });
  s.ledger.state.entries = history.map((e) => ({ ...e }));
  const r = correctionReview(withHistory(plan, history), potFunds(withHistory(plan, history)), entry.id, money);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return { ...s, action: r };
}

describe("correcting an entry: sending", () => {
  test("a reversal: one request to its route, keyed by its operation ID, naming exactly the entry at the version on screen; the ledger's figures back, no reaction", async () => {
    const history = keptHistory();
    const { ledger, made, submitter, signals, reactions, action } = correcting(keptPot(), history, history[1]);
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    assert.deepEqual(result.review, action);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/reversals");
    assert.deepEqual(call.params, { path: { groupId: G, planId: POT } });
    assert.deepEqual(call.body, { version: V, entryId: history[1].id, note: null, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual([result.detail.plan.usedMinor, result.detail.plan.remainingMinor], [20000, 30000]);
    assert.equal(ledger.state.entries[1].reversed, true, "flagged, never removed");
    assert.equal(ledger.state.entries.length, 2);
    assert.equal(submitter.pending, null);
    assert.deepEqual(signals, []);
    assert.equal(reactions.take(USER), null);
    assert.equal(actionSignal(action, result.detail, made[0], USER, G), null);
  });

  test("a reversal whose reply was lost: kept as it was; nothing else starts; the retry is the very same request, reversed once", async () => {
    const history = savingsHistory();
    const plan = resource();
    const out = event({ action: "withdraw", actorId: ME, amountMinor: 20000 });
    const { ledger, made, submitter, ctx, action } = correcting({ ...plan, usedMinor: 700000, remainingMinor: 500000 }, [...history, out], out);
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await submitter.submit(action), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(submitter.pending, action);
    assert.ok(Object.isFrozen(submitter.pending.request.body), "the entry it names can't be changed");
    assert.throws(() => submitter.submit(actionOf(ctx, { kind: "pledge", amount: "10" })), /still waiting/, "one write at a time");

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(ledger.state.plan.usedMinor, 720000, "reversed once");
  });

  test("the pot changed first: not saved, nothing kept; refused by the ledger (already reversed there): its reason, nothing kept or reversed", async () => {
    const history = keptHistory();
    const moved = correcting(keptPot(), history, history[1]);
    moved.ledger.state.version += 1;
    assert.deepEqual(await moved.submitter.submit(moved.action), { kind: "stale", message: MESSAGES.stale });
    assert.equal(moved.submitter.pending, null);
    assert.equal(moved.ledger.state.applied.length, 0);

    const done = correcting(keptPot(), history, history[1]);
    done.ledger.state.entries[1].reversed = true;
    assert.deepEqual(await done.submitter.submit(done.action), { kind: "refused", message: "Only the recorder can reverse an active payment." });
    assert.equal(done.submitter.pending, null);
    assert.equal(done.ledger.state.plan.usedMinor, 30000);
  });

  test("offline: nothing is sent or kept", async () => {
    const history = keptHistory();
    const { ledger, net, submitter, action } = correcting(keptPot(), history, history[1]);
    net.online = false;
    assert.deepEqual(await submitter.submit(action), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
  });
});

// Claiming and releasing a bill ------------------------------------------------------------------------------------------

const home = (over = {}) => group({ kind: "household", coordinatorMemberId: ME, ...over });
const PLANNING = "/groups/{groupId}/planning";

/**
 * POST /groups/{groupId}/planning as openapi-fetch hands it back, with the ledger's claim rules: a claim on an open,
 * unclaimed bill still unpaid or an estimate; a release by the claimant or a manager (`managers`); a finalise of an
 * estimate by either, for a total covering what's paid, which ends the estimate (and closes it when that's all paid). The same key replays its
 * stored answer (422 with another body), a stale version or a used operation ID is 409 plan_changed, and the reply is the
 * month's PlanDto, listing `others` (PlanItemDtos the writes never touch, such as a monthly bill's other months) first.
 * `script` as fakeLedger's, plus { status, data } to answer a 2xx with any body.
 */
function fakePlanning(plan = bill(), { caller = ME, managers = [], others = [] } = {}) {
  const state = { version: V, plan: { ...plan }, applied: [], calls: [], script: [], replies: new Map(), ids: new Set() };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  const dto = () => {
    const p = state.plan;
    return {
      version: state.version, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: caller, reminders: false,
      items: [...others.map((o) => ({ ...o })), { id: p.id, kind: p.kind, title: p.title, category: p.category, amountMinor: p.targetMinor ?? 0, usedMinor: p.usedMinor,
        remainingMinor: p.remainingMinor ?? 0, dueOn: p.dueOn, monthly: p.monthly, estimated: p.estimated, claimedBy: p.claimedBy, holderId: null, closed: p.closed }],
      activity: [], removedIds: [], missingRates: 0,
    };
  };
  const refuse = (detail) => ({ status: 400, error: problem(400, "validation_failed", detail) });
  async function POST(path, init) {
    state.calls.push({ path, params: init.params, headers: init.headers, body: init.body });
    const next = state.script.shift() ?? {};
    if (next.hold) await next.hold;
    if (next.before === "network") throw new TypeError("fetch failed");
    if (next.status) return reply(next.status, next.data, next.error);
    const key = init.headers["Idempotency-Key"];
    const request = JSON.stringify(init.body);
    const seen = state.replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    const { body } = init;
    const p = state.plan;
    let result;
    if (body.version !== state.version || state.ids.has(body.id)) result = { status: 409, error: problem(409, "plan_changed") };
    else if (body.itemId !== p.id) result = refuse("Choose an item in this group.");
    else if (p.closed) result = refuse("This record is closed.");
    else if (body.action === "claim" && (p.kind !== "bill" || p.claimedBy !== null || !(p.estimated || p.remainingMinor > 0))) result = refuse("This bill is paid or already claimed.");
    else if (body.action === "release" && !(p.claimedBy === caller || (managers.includes(caller) && p.claimedBy !== null))) {
      result = refuse("Only the owner of this claim or a coordinator can release it.");
    } else if (body.action === "finalise") {
      // PlanWriter: a positive total within the limit, on an estimate, covering payments to date, from a manager or the claimant.
      if (!(Number.isSafeInteger(body.amountMinor) && body.amountMinor > 0 && body.amountMinor <= 10_000_000_000)) result = refuse("Enter a positive amount within the expense limit.");
      else if (!(p.estimated && body.amountMinor >= p.usedMinor && (managers.includes(caller) || p.claimedBy === caller))) {
        result = refuse("Confirm a bill total that covers payments to date.");
      } else {
        Object.assign(p, { targetMinor: body.amountMinor, estimated: false, remainingMinor: body.amountMinor - p.usedMinor });
        p.closed = p.remainingMinor === 0;
        state.version += 1;
        state.ids.add(body.id);
        state.applied.push(body);
        result = { status: 200, data: dto() };
      }
    } else if (body.action !== "claim" && body.action !== "release") result = refuse("Unknown planning operation.");
    else {
      p.claimedBy = body.action === "claim" ? caller : null;
      state.version += 1;
      state.ids.add(body.id);
      state.applied.push(body);
      result = { status: 200, data: dto() };
    }
    state.replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }
  return { state, dto, client: { POST } };
}

/** One details screen's claim submitter over `ledger`, against the bill as `ctx` shows it. */
function claims({ plan = bill(), ledger = fakePlanning(plan), ctx = context(plan) } = {}) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const net = { online: true };
  const claimer = createClaimSubmitter({ client: ledger.client, groupId: G, planId: plan.id, uuid, online: () => net.online });
  return { ledger, made, net, claimer, ctx };
}
const claimOf = (ctx, kind) => {
  const r = claimReview(ctx, kind);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const command = (made, action, over = {}) => ({
  id: made, version: V, month: "2026-12", action, itemId: BILL, amountMinor: 0, monthly: false, estimated: false, pooled: false, ...over,
});

describe("claims: the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/billClaims.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("a claim submitter needs the ledger client, its plan, operation IDs and to know it's online", () => {
    const deps = { client: fakePlanning().client, groupId: G, planId: BILL, uuid: () => id(1), online: () => true };
    assert.throws(() => createClaimSubmitter(undefined), TypeError);
    assert.throws(() => createClaimSubmitter({ ...deps, client: {} }), TypeError);
    assert.throws(() => createClaimSubmitter({ ...deps, uuid: undefined }), TypeError);
    assert.throws(() => createClaimSubmitter({ ...deps, online: undefined }), TypeError);
    for (const key of ["groupId", "planId"]) assert.throws(() => createClaimSubmitter({ ...deps, [key]: " " }), TypeError, key);
    assert.ok(createClaimSubmitter(deps));
  });
});

describe("claims: who may do what", () => {
  test("an open, unclaimed bill still unpaid, or an estimate, can be claimed", () => {
    assert.equal(claimFor(context(bill())), "claim");
    assert.equal(claimFor(context(bill({ usedMinor: 4000, remainingMinor: 120000 }))), "claim");
    assert.equal(claimFor(context(bill({ estimated: true, usedMinor: 124000, remainingMinor: 0 }))), "claim");
    assert.equal(claimFor(context(bill({ estimated: true, usedMinor: 130000, remainingMinor: -6000 }))), "claim", "an estimate past its total");
    assert.deepEqual([CLAIM_NAMES.claim, CLAIM_NAMES.release], ["I'll handle it", "Release the claim"]);
  });

  test("nothing on a paid or closed bill, a pot, a budget, or figures that aren't whole minor units", () => {
    assert.equal(claimFor(context(bill({ usedMinor: 124000, remainingMinor: 0 }))), null, "paid but not yet closed");
    assert.equal(claimFor(context(bill({ usedMinor: 124000, remainingMinor: 0, closed: true }))), null);
    assert.equal(claimFor(context(bill({ closed: true }))), null, "closed unpaid");
    assert.equal(claimFor(context(bill({ closed: true, claimedBy: ME }))), null, "closed, even the claimant's");
    assert.equal(claimFor(context(bill({ remainingMinor: null }))), null);
    assert.equal(claimFor(context(bill({ remainingMinor: 1.5 }))), null);
    assert.equal(claimFor(context(resource())), null);
    assert.equal(claimFor(context(budget())), null);
  });

  test("a claim can be released by whoever holds it", () => {
    assert.equal(claimFor(context(bill({ claimedBy: ME }))), "release");
    assert.equal(claimFor(context(bill({ claimedBy: ME, estimated: true, usedMinor: 124000, remainingMinor: 0 }))), "release");
  });

  test("someone else's claim: only the household's coordinator, as the group read names them, may release it", () => {
    const bobs = bill({ claimedBy: BOB });
    assert.equal(claimFor(context(bobs)), null, "a casual group's member");
    assert.equal(claimFor(context(bobs, { group: home() })), "release");
    assert.equal(claimFor(context(bobs, { group: home({ coordinatorMemberId: BOB }) })), null, "another member coordinates");
    assert.equal(claimFor(context(bobs, { group: home({ coordinatorMemberId: null }) })), null);
    assert.equal(claimFor(context(bobs, { group: group({ coordinatorMemberId: ME }) })), null, "never assumed outside a household");
    assert.equal(claimFor(context(bill({ claimedBy: GONE }), { group: home() })), "release", "a former member's claim");
  });
});

describe("claims: the review", () => {
  test("a claim: who'll handle which bill, and that it pays nothing, before anything is sent", () => {
    const r = claimOf(context(bill()), "claim");
    assert.deepEqual([r.planId, r.kind, r.version, r.month, r.by, r.claimant], [BILL, "claim", V, "2026-12", ME, null]);
    assert.equal(r.heading, "You'll handle Electricity");
    assert.deepEqual(r.consequences, [
      "Everyone in the group will see you're handling it.",
      "Claiming doesn't pay it. Nothing is paid or recorded, and nobody owes anything.",
      "Record a payment once it's paid.",
    ]);
    assert.equal(r.summary, `Check before saving: You'll handle Electricity. ${r.consequences.join(" ")}`);
  });

  test("releasing your own claim, or as coordinator someone else's, says whose", () => {
    const own = claimOf(context(bill({ claimedBy: ME })), "release");
    assert.equal(own.heading, "Release your claim on Electricity");
    assert.equal(own.claimant, ME);
    assert.match(own.consequences.join(" "), /Nothing is paid or recorded.*Payments already recorded stay\./);
    const bobs = claimOf(context(bill({ claimedBy: BOB }), { group: home() }), "release");
    assert.equal(bobs.heading, "Release Bob's claim on Electricity");
    assert.equal(bobs.claimant, BOB);
    assert.match(bobs.consequences[0], /^As the household's coordinator, you're letting go of Bob's claim/);
    assert.equal(claimOf(context(bill({ claimedBy: GONE }), { group: home() }), "release").heading, "Release a former member's claim on Electricity");
  });

  test("only what this bill allows: nothing to confirm otherwise", () => {
    assert.deepEqual(claimReview(context(bill()), "release"), { error: CLAIM_MESSAGES.unavailable });
    assert.deepEqual(claimReview(context(bill({ claimedBy: ME })), "claim"), { error: CLAIM_MESSAGES.unavailable });
    assert.deepEqual(claimReview(context(bill({ claimedBy: BOB })), "release"), { error: CLAIM_MESSAGES.unavailable });
    assert.deepEqual(claimReview(context(bill({ closed: true })), "claim"), { error: CLAIM_MESSAGES.closed });
    assert.deepEqual(claimReview(context(resource()), "claim"), { error: CLAIM_MESSAGES.unavailable });
  });

  test("the command: this bill, the version and month on screen, its operation ID, and no money", () => {
    assert.deepEqual(claimCommand(claimOf(context(bill()), "claim"), id(9)), command(id(9), "claim"));
    const later = context(bill({ claimedBy: ME }), { detail: detail(bill({ claimedBy: ME }), { version: V + 3, month: "2027-01" }) });
    assert.deepEqual(claimCommand(claimOf(later, "release"), id(8)), command(id(8), "release", { version: V + 3, month: "2027-01" }));
  });

  test("stale once the bill on screen moved on, someone else claimed it, or it changed hands", () => {
    const r = claimOf(context(bill()), "claim");
    assert.equal(claimStale(r, context(bill())), false);
    assert.equal(claimStale(r, context(bill(), { detail: detail(bill(), { version: V + 1 }) })), true, "a newer version");
    assert.equal(claimStale(r, context(bill(), { detail: detail(bill(), { month: "2027-01" }) })), true, "another month");
    assert.equal(claimStale(r, context(bill({ claimedBy: BOB }))), true, "claimed meanwhile, same version");
    assert.equal(claimStale(r, context(bill({ usedMinor: 124000, remainingMinor: 0, closed: true }))), true, "paid meanwhile");
    const release = claimOf(context(bill({ claimedBy: BOB }), { group: home() }), "release");
    assert.equal(claimStale(release, context(bill({ claimedBy: BOB }), { group: home() })), false);
    assert.equal(claimStale(release, context(bill({ claimedBy: CAT }), { group: home() })), true, "another person's claim now");
    assert.equal(claimStale(release, context(bill({ claimedBy: BOB }), { group: home({ coordinatorMemberId: BOB }) })), true, "no longer coordinator");
  });
});

describe("claims: sending", () => {
  test("one POST to the planning route, keyed by its operation ID, with exactly the command confirmed; done at the ledger's new version", async () => {
    const { ledger, made, claimer, ctx } = claims();
    const r = claimOf(ctx, "claim");
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    const result = await claimer.submit(r);
    assert.deepEqual(result, { kind: "done", review: r, operationId: made[0], version: V + 1 });
    assert.ok(Object.isFrozen(result.review) && Object.isFrozen(result.review.consequences), "kept as it was sent");
    assert.equal(ledger.state.calls.length, 1);
    const [call] = ledger.state.calls;
    assert.equal(call.path, PLANNING);
    assert.deepEqual(call.params, { path: { groupId: G } });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual(call.body, command(made[0], "claim"));
    assert.equal(ledger.state.plan.claimedBy, ME);
    assert.equal(claimer.pending, null);
    assert.equal(claimer.sending, false);
  });

  test("releasing your own claim, and as coordinator someone else's: one release each", async () => {
    const own = claims({ plan: bill({ claimedBy: ME }) });
    assert.equal((await own.claimer.submit(claimOf(own.ctx, "release"))).kind, "done");
    assert.deepEqual(own.ledger.state.calls[0].body, command(own.made[0], "release"));
    assert.equal(own.ledger.state.plan.claimedBy, null);

    const plan = bill({ claimedBy: BOB });
    const coordinator = claims({ plan, ledger: fakePlanning(plan, { managers: [ME] }), ctx: context(plan, { group: home() }) });
    assert.equal((await coordinator.claimer.submit(claimOf(coordinator.ctx, "release"))).kind, "done");
    assert.deepEqual(coordinator.ledger.state.calls[0].body, command(coordinator.made[0], "release"));
    assert.equal(coordinator.ledger.state.plan.claimedBy, null);
  });

  test("a second tap while it's out shares the first: one request", async () => {
    const { ledger, claimer, ctx } = claims();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const r = claimOf(ctx, "claim");
    const first = claimer.submit(r);
    assert.equal(claimer.submit(r), first);
    assert.equal(claimer.retry(), first, "a retry tap too");
    assert.equal(claimer.sending, true);
    release();
    assert.equal((await first).kind, "done");
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(claimer.sending, false);
  });

  test("offline: nothing is sent, nothing kept", async () => {
    const { ledger, net, claimer, made, ctx } = claims();
    net.online = false;
    assert.deepEqual(await claimer.submit(claimOf(ctx, "claim")), { kind: "offline", message: CLAIM_MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(made.length, 0, "no operation ID spent");
    assert.equal(claimer.pending, null);
  });

  test("a claim for another plan is a mistake", () => {
    const { claimer } = claims();
    const other = claimOf(context(bill({ id: POT })), "claim");
    assert.throws(() => claimer.submit(other), /another plan/);
  });
});

describe("claims: no answer", () => {
  test("the reply lost after it landed: kept, nothing else starts, and the retry is the very same request, applied once", async () => {
    const { ledger, made, claimer, ctx } = claims();
    const r = claimOf(ctx, "claim");
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await claimer.submit(r), { kind: "uncertain", message: CLAIM_MESSAGES.uncertain });
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(claimer.pending, r);
    assert.throws(() => claimer.submit(r), /still waiting/);

    const again = await claimer.retry();
    assert.deepEqual(again, { kind: "done", review: r, operationId: made[0], version: V + 1 });
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1, "never twice");
    assert.equal(claimer.pending, null);
  });

  test("no reply before it landed: the retry is the same request, and saves it", async () => {
    const { ledger, made, claimer, ctx } = claims();
    ledger.state.script.push({ before: "network" });
    assert.equal((await claimer.submit(claimOf(ctx, "claim"))).kind, "uncertain");
    assert.equal(ledger.state.applied.length, 0);
    assert.equal((await claimer.retry()).kind, "done");
    assert.deepEqual(ledger.state.calls.map((c) => c.body.id), [made[0], made[0]]);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("still running, the server failing, an empty reply or not looked at: kept for the same retry", async () => {
    const replies = [
      { status: 409, error: problem(409, "request_in_progress") }, { status: 503, error: "busy" }, { status: 500 }, { status: 200 },
      { status: 401 }, { status: 408 }, { status: 429, error: problem(429, "too_many_requests") },
    ];
    for (const reply of replies) {
      const { ledger, claimer, ctx } = claims();
      const r = claimOf(ctx, "claim");
      ledger.state.script.push(reply);
      const result = await claimer.submit(r);
      assert.equal(result.kind, "uncertain", JSON.stringify(reply));
      assert.equal(result.message, reply.error?.code === "request_in_progress" ? CLAIM_MESSAGES.busy : CLAIM_MESSAGES.uncertain);
      assert.deepEqual(claimer.pending, r);
      assert.equal((await claimer.retry()).kind, "done");
      assert.equal(new Set(ledger.state.calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
      assert.equal(ledger.state.applied.length, 1);
    }
  });

  test("changing the review afterwards can't change what the retry sends", async () => {
    const { ledger, made, claimer, ctx } = claims();
    const r = claimOf(ctx, "claim");
    ledger.state.script.push({ before: "network" });
    await claimer.submit(r);
    r.kind = "release";
    r.version = V + 5;
    r.planId = POT;
    r.heading = "Release your claim";
    const pending = claimer.pending;
    assert.notEqual(pending, r);
    assert.deepEqual([pending.kind, pending.version, pending.planId, pending.heading], ["claim", V, BILL, "You'll handle Electricity"]);
    assert.throws(() => { pending.kind = "release"; }, TypeError);
    assert.throws(() => { pending.consequences.push("Paid."); }, TypeError);
    assert.equal((await claimer.retry()).kind, "done");
    assert.deepEqual(ledger.state.calls[1].body, command(made[0], "claim"));
  });

  test("offline while one is pending: the retry waits, still kept", async () => {
    const { ledger, net, claimer, ctx } = claims();
    ledger.state.script.push({ before: "network" });
    const r = claimOf(ctx, "claim");
    await claimer.submit(r);
    net.online = false;
    assert.equal((await claimer.retry()).kind, "offline");
    assert.equal(ledger.state.calls.length, 1);
    assert.deepEqual(claimer.pending, r);
  });

  test("nothing pending: a retry is a mistake", () => {
    assert.throws(() => claims().claimer.retry(), /no claim change waiting/);
  });
});

describe("claims: definite answers", () => {
  test("the bill changed first: not saved, nothing kept; the next one is a new operation", async () => {
    const { ledger, made, claimer, ctx } = claims();
    ledger.state.version += 1;
    assert.deepEqual(await claimer.submit(claimOf(ctx, "claim")), { kind: "stale", message: CLAIM_MESSAGES.stale });
    assert.equal(claimer.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    const fresh = claimOf(context(bill(), { detail: detail(bill(), { version: V + 1 }) }), "claim");
    assert.equal((await claimer.submit(fresh)).kind, "done");
    assert.equal(made.length, 2);
    assert.notEqual(ledger.state.calls[1].body.id, ledger.state.calls[0].body.id);
    assert.equal(ledger.state.calls[1].body.version, V + 1);
  });

  test("two people claiming at once: the second is refused or stale, never both claimed", async () => {
    const plan = bill();
    const shared = fakePlanning(plan);
    const alice = claims({ plan, ledger: shared });
    const bob = claims({ plan, ledger: shared });
    const [a, b] = await Promise.all([alice.claimer.submit(claimOf(alice.ctx, "claim")), bob.claimer.submit(claimOf(bob.ctx, "claim"))]);
    assert.deepEqual([a.kind, b.kind], ["done", "stale"]);
    assert.equal(shared.state.applied.length, 1);
  });

  test("removed from the group or the bill gone: gone, nothing kept", async () => {
    for (const status of [403, 404]) {
      const { ledger, claimer, ctx } = claims();
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await claimer.submit(claimOf(ctx, "claim")), { kind: "gone" });
      assert.equal(claimer.pending, null);
    }
  });

  test("refused: the ledger's reason, nothing kept", async () => {
    const plan = bill({ claimedBy: BOB });
    // Coordinator on screen, but the ledger no longer agrees.
    const { ledger, claimer } = claims({ plan, ctx: context(plan, { group: home() }) });
    assert.deepEqual(await claimer.submit(claimOf(context(plan, { group: home() }), "release")),
      { kind: "refused", message: "Only the owner of this claim or a coordinator can release it." });
    assert.equal(claimer.pending, null);
    assert.equal(ledger.state.plan.claimedBy, BOB);
    ledger.state.script.push({ status: 422, error: problem(422, "idempotency_key_reused") });
    const again = await claimer.submit(claimOf(context(plan, { group: home() }), "release"));
    assert.deepEqual(again, { kind: "refused", message: "Kitty couldn't save that." });
  });

  test("an answer that doesn't show the change is never called saved, and isn't kept to send again", async () => {
    const shapes = [
      (dto) => ({ ...dto, items: dto.items.map((i) => ({ ...i, claimedBy: BOB })) }),
      (dto) => ({ ...dto, items: [] }),
      (dto) => ({ ...dto, version: V }),
      () => ({ nothing: true }),
    ];
    for (const shape of shapes) {
      const { ledger, claimer, ctx } = claims();
      ledger.state.script.push({ status: 200, data: shape({ ...ledger.dto(), version: V + 1, items: ledger.dto().items.map((i) => ({ ...i, claimedBy: ME })) }) });
      assert.deepEqual(await claimer.submit(claimOf(ctx, "claim")), { kind: "unconfirmed", message: CLAIM_MESSAGES.unconfirmed }, shape.toString());
      assert.equal(claimer.pending, null);
    }
  });

  test("closed while it's out: it lands, but nothing shows, and nothing more is sent", async () => {
    const { ledger, claimer, ctx } = claims();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const out = claimer.submit(claimOf(ctx, "claim"));
    claimer.close();
    release();
    assert.deepEqual(await out, { kind: "closed" });
    assert.equal(ledger.state.applied.length, 1);
    assert.deepEqual(await claimer.submit(claimOf(ctx, "claim")), { kind: "closed" });
    assert.equal(ledger.state.calls.length, 1);
  });
});

// Confirming an estimated bill's total ----------------------------------------------------------------------------------

/** Electricity, estimated at R 1240,00, R 400,00 paid so far, claimed by Alice (the caller). */
const estimate = (over = {}) => bill({ estimated: true, claimedBy: ME, usedMinor: 40000, remainingMinor: 84000, ...over });

/** One details screen's finalise submitter over `ledger`, against the bill as `ctx` shows it. */
function finals({ plan = estimate(), ledger = fakePlanning(plan), ctx = context(plan) } = {}) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const net = { online: true };
  const finaliser = createFinaliseSubmitter({ client: ledger.client, groupId: G, planId: plan.id, uuid, online: () => net.online });
  return { ledger, made, net, finaliser, ctx };
}
const finalOf = (ctx, typed) => {
  const r = finaliseReview(ctx, typed, money);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const finaliseBody = (made, amountMinor, over = {}) => ({
  id: made, version: V, month: "2026-12", action: "finalise", itemId: BILL, amountMinor, monthly: false, estimated: false, pooled: false, ...over,
});

describe("finalise: the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/billFinalise.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("a finalise submitter needs the ledger client, its plan, operation IDs and to know it's online", () => {
    const deps = { client: fakePlanning().client, groupId: G, planId: BILL, uuid: () => id(1), online: () => true };
    assert.throws(() => createFinaliseSubmitter(undefined), TypeError);
    assert.throws(() => createFinaliseSubmitter({ ...deps, client: {} }), TypeError);
    assert.throws(() => createFinaliseSubmitter({ ...deps, uuid: undefined }), TypeError);
    assert.throws(() => createFinaliseSubmitter({ ...deps, online: undefined }), TypeError);
    for (const key of ["groupId", "planId"]) assert.throws(() => createFinaliseSubmitter({ ...deps, [key]: " " }), TypeError, key);
    assert.ok(createFinaliseSubmitter(deps));
  });
});

describe("finalise: who may", () => {
  test("the claimant of an open estimated bill, in any group", () => {
    assert.equal(finaliseFor(context(estimate())), true);
    assert.equal(finaliseFor(context(estimate({ usedMinor: 0, remainingMinor: 124000 }))), true, "nothing paid yet");
    assert.equal(finaliseFor(context(estimate({ usedMinor: 130000, remainingMinor: -6000 }))), true, "paid past the estimate");
  });

  test("the household's coordinator as the group read names them, whoever claimed it, or nobody", () => {
    for (const claimedBy of [BOB, null, GONE]) assert.equal(finaliseFor(context(estimate({ claimedBy }), { group: home() })), true, String(claimedBy));
    assert.equal(finaliseFor(context(estimate({ claimedBy: BOB }), { group: home({ coordinatorMemberId: BOB }) })), false, "another member coordinates");
    assert.equal(finaliseFor(context(estimate({ claimedBy: BOB }), { group: home({ coordinatorMemberId: null }) })), false);
    assert.equal(finaliseFor(context(estimate({ claimedBy: BOB }), { group: group({ coordinatorMemberId: ME }) })), false, "never assumed outside a household");
  });

  test("never inferred: someone else's claim, or nobody's, isn't the caller's to confirm, even if they made it (the details carry no creator)", () => {
    assert.equal(finaliseFor(context(estimate({ claimedBy: BOB }))), false);
    assert.equal(finaliseFor(context(estimate({ claimedBy: null }))), false);
    // History naming the caller is never taken for authority.
    const history = [event({ itemId: BILL, action: "bill", actorId: ME }), event({ itemId: BILL, action: "pay", actorId: ME })];
    assert.equal(finaliseFor(context(estimate({ claimedBy: null }), { detail: detail(estimate({ claimedBy: null }), { activity: history }) })), false);
  });

  test("nothing on an exact, closed or monthly bill, a pot or budget, or figures that aren't whole minor units", () => {
    assert.equal(finaliseFor(context(bill({ claimedBy: ME }))), false, "already exact");
    assert.equal(finaliseFor(context(estimate({ closed: true }))), false);
    assert.equal(finaliseFor(context(resource({ estimated: true, claimedBy: ME }))), false);
    assert.equal(finaliseFor(context(budget({ estimated: true, claimedBy: ME }))), false);
    for (const over of [{ targetMinor: null }, { targetMinor: 1.5 }, { targetMinor: 0 }, { usedMinor: 2.5 }, { usedMinor: -1 }]) {
      assert.equal(finaliseFor(context(estimate(over))), false, JSON.stringify(over));
    }
  });

  test("a monthly estimate with no clear month is withheld, and said so; to someone who couldn't anyway, nothing is said", () => {
    const unclear = estimate({ monthly: true, dueOn: null });
    assert.equal(finaliseFor(context(unclear)), false);
    assert.equal(finaliseWithheld(context(unclear)), true);
    assert.equal(finaliseWithheld(context(estimate({ monthly: true, dueOn: null, claimedBy: BOB }), { group: home() })), true);
    assert.equal(finaliseWithheld(context(estimate({ monthly: true, dueOn: null, claimedBy: BOB }))), false, "nothing to say to someone who couldn't anyway");
    assert.equal(finaliseWithheld(context(estimate({ monthly: true }))), false, "a clear month is offered, not withheld");
    assert.equal(finaliseWithheld(context(estimate())), false);
    assert.deepEqual(finaliseReview(context(unclear), "1300", money), { error: FINALISE_MESSAGES.monthly });
  });
});

describe("finalise: the review", () => {
  test("old against final, paid and left; what it does and doesn't do; read out as one; against the bill on screen", () => {
    const r = finalOf(context(estimate()), "1312,40");
    assert.deepEqual([r.planId, r.version, r.month, r.by, r.claimedBy, r.currency], [BILL, V, "2026-12", ME, ME, "ZAR"]);
    assert.deepEqual([r.estimateMinor, r.totalMinor, r.paidMinor, r.leftMinor], [124000, 131240, 40000, 91240]);
    assert.equal(r.heading, "Electricity's total is R 1312,40");
    assert.deepEqual(r.figures, ["Estimated: R 1240,00", "Final total: R 1312,40", "Paid so far: R 400,00", "Left to pay: R 912,40"]);
    assert.deepEqual(r.consequences, [
      "R 912,40 will be left to pay.",
      "It stops being an estimate: payments can't go past the total after this.",
      "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay.",
    ]);
    assert.equal(r.summary, `Check before saving: ${r.heading}. ${r.figures.map((f) => `${f}.`).join(" ")} ${r.consequences.join(" ")}`);
  });

  test("a total exactly what's paid marks it paid; a minor unit under is refused", () => {
    const paid = finalOf(context(estimate()), "400");
    assert.equal(paid.leftMinor, 0);
    assert.equal(paid.consequences[0], "That's all paid already, so the bill is marked paid.");
    assert.deepEqual(finaliseReview(context(estimate()), "399,99", money), { error: "R 400,00 is paid already. Confirm a total of at least that." });
    // Paid past the estimate: the total covers what's paid, not the estimate.
    const over = context(estimate({ usedMinor: 130000, remainingMinor: -6000 }));
    assert.deepEqual(finaliseReview(over, "1240", money), { error: "R 1300,00 is paid already. Confirm a total of at least that." });
    assert.equal(finalOf(over, "1300").leftMinor, 0);
  });

  test("a positive whole number of minor units within the ledger's limit, in the group's own currency", () => {
    for (const typed of ["", "0", "0,00", "abc", "-5", "1,234"]) assert.deepEqual(finaliseReview(context(estimate({ usedMinor: 0 })), typed, money), { error: FINALISE_MESSAGES.amount }, typed);
    for (const parsed of [184.5, 2 ** 53, Infinity, -1]) {
      assert.deepEqual(finaliseReview(context(estimate()), "1", { ...money, parse: () => parsed }), { error: FINALISE_MESSAGES.amount }, String(parsed));
    }
    assert.deepEqual(finaliseReview(context(estimate()), "1", { ...money, parse: () => MAX_TOTAL + 1 }), { error: FINALISE_MESSAGES.big });
    assert.equal(finaliseReview(context(estimate()), "1", { ...money, parse: () => MAX_TOTAL }).totalMinor, MAX_TOTAL);
    const yen = context(estimate({ targetMinor: 12400, usedMinor: 4000, remainingMinor: 8400 }), {
      detail: detail(estimate({ targetMinor: 12400, usedMinor: 4000, remainingMinor: 8400 }), { currency: "JPY" }), group: group({ baseCurrency: "JPY" }),
    });
    assert.deepEqual(finaliseReview(yen, "13000,5", money), { error: FINALISE_MESSAGES.amount }, "no cents in yen");
    assert.deepEqual(finalOf(yen, "13000").figures, ["Estimated: JPY 12400", "Final total: JPY 13000", "Paid so far: JPY 4000", "Left to pay: JPY 9000"]);
  });

  test("only where it may: closed, exact or someone else's says so, with nothing to confirm", () => {
    assert.deepEqual(finaliseReview(context(estimate({ closed: true })), "1300", money), { error: FINALISE_MESSAGES.closed });
    assert.deepEqual(finaliseReview(context(estimate({ claimedBy: BOB })), "1300", money), { error: FINALISE_MESSAGES.unavailable });
    assert.deepEqual(finaliseReview(context(bill({ claimedBy: ME })), "1300", money), { error: FINALISE_MESSAGES.unavailable });
  });

  test("the command: this bill's total, the version and month on screen, its operation ID, and nothing else", () => {
    assert.deepEqual(finaliseCommand(finalOf(context(estimate()), "1312,40"), id(9)), finaliseBody(id(9), 131240));
    const later = context(estimate(), { detail: detail(estimate(), { version: V + 3, month: "2027-01" }) });
    assert.deepEqual(finaliseCommand(finalOf(later, "1300"), id(8)), finaliseBody(id(8), 130000, { version: V + 3, month: "2027-01" }));
  });

  test("stale once the bill on screen moved on, was paid, changed hands, or the caller may no longer confirm it", () => {
    const r = finalOf(context(estimate()), "1300");
    assert.equal(finaliseStale(r, context(estimate())), false);
    assert.equal(finaliseStale(r, context(estimate(), { detail: detail(estimate(), { version: V + 1 }) })), true, "a newer version");
    assert.equal(finaliseStale(r, context(estimate(), { detail: detail(estimate(), { month: "2027-01" }) })), true, "another month");
    assert.equal(finaliseStale(r, context(estimate({ usedMinor: 50000, remainingMinor: 74000 }))), true, "paid meanwhile, same version");
    assert.equal(finaliseStale(r, context(estimate({ targetMinor: 125000 }))), true, "another estimate");
    assert.equal(finaliseStale(r, context(estimate({ claimedBy: BOB }))), true, "claimed by someone else");
    assert.equal(finaliseStale(r, context(estimate({ estimated: false }))), true, "already confirmed");
    const coordinator = finalOf(context(estimate({ claimedBy: BOB }), { group: home() }), "1300");
    assert.equal(finaliseStale(coordinator, context(estimate({ claimedBy: BOB }), { group: home() })), false);
    assert.equal(finaliseStale(coordinator, context(estimate({ claimedBy: BOB }), { group: home({ coordinatorMemberId: BOB }) })), true, "no longer coordinator");
    assert.equal(finaliseStale(coordinator, context(estimate({ claimedBy: CAT }), { group: home() })), true, "claimed by someone else meanwhile");
  });
});

describe("finalise: sending", () => {
  test("one POST to the planning route, keyed by its operation ID, with exactly the total confirmed; done at the ledger's new version, nothing paid", async () => {
    const { ledger, made, finaliser, ctx } = finals();
    const r = finalOf(ctx, "1312,40");
    assert.equal(ledger.state.calls.length, 0, "reviewing sends nothing");
    const result = await finaliser.submit(r);
    assert.deepEqual(result, { kind: "done", review: r, operationId: made[0], version: V + 1 });
    assert.ok(Object.isFrozen(result.review) && Object.isFrozen(result.review.figures) && Object.isFrozen(result.review.consequences), "kept as it was sent");
    const [call] = ledger.state.calls;
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(call.path, PLANNING);
    assert.deepEqual(call.params, { path: { groupId: G } });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual(call.body, finaliseBody(made[0], 131240));
    assert.deepEqual([ledger.state.plan.targetMinor, ledger.state.plan.estimated, ledger.state.plan.usedMinor], [131240, false, 40000]);
    assert.equal(ledger.state.plan.claimedBy, ME, "the claim stays");
    assert.equal(finaliser.pending, null);
    assert.equal(finaliser.sending, false);
  });

  test("as the household's coordinator, on someone else's claim; and a total that pays it closes it", async () => {
    const plan = estimate({ claimedBy: BOB });
    const coordinator = finals({ plan, ledger: fakePlanning(plan, { managers: [ME] }), ctx: context(plan, { group: home() }) });
    assert.equal((await coordinator.finaliser.submit(finalOf(coordinator.ctx, "400"))).kind, "done");
    assert.deepEqual(coordinator.ledger.state.calls[0].body, finaliseBody(coordinator.made[0], 40000));
    assert.deepEqual([coordinator.ledger.state.plan.estimated, coordinator.ledger.state.plan.closed, coordinator.ledger.state.plan.claimedBy], [false, true, BOB]);
  });

  test("a second tap while it's out shares the first: one request", async () => {
    const { ledger, finaliser, ctx } = finals();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const r = finalOf(ctx, "1300");
    const first = finaliser.submit(r);
    assert.equal(finaliser.submit(r), first);
    assert.equal(finaliser.retry(), first, "a retry tap too");
    assert.equal(finaliser.sending, true);
    release();
    assert.equal((await first).kind, "done");
    assert.equal(ledger.state.calls.length, 1);
  });

  test("offline: nothing is sent, nothing kept, no operation ID spent", async () => {
    const { ledger, net, finaliser, made, ctx } = finals();
    net.online = false;
    assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "offline", message: FINALISE_MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(made.length, 0);
    assert.equal(finaliser.pending, null);
  });

  test("a total for another plan is a mistake", () => {
    const { finaliser } = finals();
    assert.throws(() => finaliser.submit(finalOf(context(estimate({ id: POT })), "1300")), /another plan/);
  });
});

describe("finalise: no answer", () => {
  test("the reply lost after it landed: kept, nothing else starts, and the retry is the very same request with the same operation ID, applied once", async () => {
    const { ledger, made, finaliser, ctx } = finals();
    const r = finalOf(ctx, "1300");
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await finaliser.submit(r), { kind: "uncertain", message: FINALISE_MESSAGES.uncertain });
    assert.equal(ledger.state.applied.length, 1, "it landed");
    assert.deepEqual(finaliser.pending, r);
    assert.throws(() => finaliser.submit(r), /still waiting/);

    const again = await finaliser.retry();
    assert.deepEqual(again, { kind: "done", review: r, operationId: made[0], version: V + 1 });
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1, "never twice");
    assert.equal(finaliser.pending, null);
  });

  test("still running, the server failing, an empty reply or not looked at: kept for the same retry", async () => {
    const replies = [
      { status: 409, error: problem(409, "request_in_progress") }, { status: 503, error: "busy" }, { status: 500 }, { status: 200 },
      { status: 401 }, { status: 408 }, { status: 429, error: problem(429, "too_many_requests") }, { before: "network" },
    ];
    for (const reply of replies) {
      const { ledger, finaliser, ctx } = finals();
      const r = finalOf(ctx, "1300");
      ledger.state.script.push(reply);
      const result = await finaliser.submit(r);
      assert.equal(result.kind, "uncertain", JSON.stringify(reply));
      assert.equal(result.message, reply.error?.code === "request_in_progress" ? FINALISE_MESSAGES.busy : FINALISE_MESSAGES.uncertain);
      assert.deepEqual(finaliser.pending, r);
      assert.equal((await finaliser.retry()).kind, "done");
      assert.equal(new Set(ledger.state.calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
      assert.equal(ledger.state.applied.length, 1);
    }
  });

  test("changing the review afterwards can't change what the retry sends", async () => {
    const { ledger, made, finaliser, ctx } = finals();
    const r = finalOf(ctx, "1300");
    ledger.state.script.push({ before: "network" });
    await finaliser.submit(r);
    r.totalMinor = 1;
    r.version = V + 5;
    r.figures.push("Final total: R 0,01");
    const pending = finaliser.pending;
    assert.notEqual(pending, r);
    assert.deepEqual([pending.totalMinor, pending.version, pending.figures.length], [130000, V, 4]);
    assert.throws(() => { pending.totalMinor = 2; }, TypeError);
    assert.throws(() => { pending.figures.push("x"); }, TypeError);
    assert.equal((await finaliser.retry()).kind, "done");
    assert.deepEqual(ledger.state.calls[1].body, finaliseBody(made[0], 130000));
  });

  test("offline while one is pending: the retry waits, still kept", async () => {
    const { ledger, net, finaliser, ctx } = finals();
    ledger.state.script.push({ before: "network" });
    const r = finalOf(ctx, "1300");
    await finaliser.submit(r);
    net.online = false;
    assert.equal((await finaliser.retry()).kind, "offline");
    assert.equal(ledger.state.calls.length, 1);
    assert.deepEqual(finaliser.pending, r);
  });

  test("nothing pending: a retry is a mistake", () => {
    assert.throws(() => finals().finaliser.retry(), /no total waiting/);
  });
});

describe("finalise: definite answers", () => {
  test("the bill changed first: not saved, nothing kept; the next one is a new operation at the new version", async () => {
    const { ledger, made, finaliser, ctx } = finals();
    ledger.state.version += 1;
    assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "stale", message: FINALISE_MESSAGES.stale });
    assert.equal(finaliser.pending, null);
    assert.equal(ledger.state.applied.length, 0);
    const fresh = finalOf(context(estimate(), { detail: detail(estimate(), { version: V + 1 }) }), "1300");
    assert.equal((await finaliser.submit(fresh)).kind, "done");
    assert.equal(made.length, 2);
    assert.notEqual(ledger.state.calls[1].body.id, ledger.state.calls[0].body.id);
    assert.equal(ledger.state.calls[1].body.version, V + 1);
  });

  test("removed from the group or the bill gone: gone, nothing kept", async () => {
    for (const status of [403, 404]) {
      const { ledger, finaliser, ctx } = finals();
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "gone" });
      assert.equal(finaliser.pending, null);
    }
  });

  test("refused: the ledger's reason, nothing kept and nothing changed", async () => {
    // Claimant on screen, but the ledger has it released at the same version.
    const plan = estimate();
    const ledger = fakePlanning({ ...plan, claimedBy: null });
    const { finaliser } = finals({ plan, ledger });
    assert.deepEqual(await finaliser.submit(finalOf(context(plan), "1300")), { kind: "refused", message: "Confirm a bill total that covers payments to date." });
    assert.equal(finaliser.pending, null);
    assert.deepEqual([ledger.state.plan.estimated, ledger.state.plan.targetMinor], [true, 124000]);
    ledger.state.script.push({ status: 422, error: problem(422, "idempotency_key_reused") });
    assert.deepEqual(await finaliser.submit(finalOf(context(plan), "1300")), { kind: "refused", message: "Kitty couldn't save that." });
  });

  test("an answer that doesn't show exactly that total confirmed is never called saved, and isn't kept to send again", async () => {
    const confirmed = (dto) => ({ ...dto, version: V + 1, items: dto.items.map((i) => ({ ...i, amountMinor: 130000, estimated: false })) });
    const shapes = [
      (dto) => ({ ...dto, items: dto.items.map((i) => ({ ...i, estimated: true })) }),
      (dto) => ({ ...dto, items: dto.items.map((i) => ({ ...i, amountMinor: 129999 })) }),
      (dto) => ({ ...dto, items: dto.items.map((i) => ({ ...i, usedMinor: 50000 })) }),
      (dto) => ({ ...dto, items: dto.items.map((i) => ({ ...i, kind: "budget" })) }),
      (dto) => ({ ...dto, items: [] }),
      (dto) => ({ ...dto, version: V }),
      () => ({ nothing: true }),
    ];
    for (const shape of shapes) {
      const { ledger, finaliser, ctx } = finals();
      ledger.state.script.push({ status: 200, data: shape(confirmed(ledger.dto())) });
      assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "unconfirmed", message: FINALISE_MESSAGES.unconfirmed }, shape.toString());
      assert.equal(finaliser.pending, null);
    }
    // The same answer as the ledger would give it is saved.
    const { ledger, finaliser, ctx } = finals();
    ledger.state.script.push({ status: 200, data: confirmed(ledger.dto()) });
    assert.equal((await finaliser.submit(finalOf(ctx, "1300"))).kind, "done");
  });

  test("closed while it's out (the screen gone, or another account): it lands, but nothing shows, and nothing more is sent", async () => {
    const { ledger, finaliser, ctx } = finals();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const out = finaliser.submit(finalOf(ctx, "1300"));
    finaliser.close();
    release();
    assert.deepEqual(await out, { kind: "closed" });
    assert.equal(ledger.state.applied.length, 1);
    assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "closed" });
    assert.equal(ledger.state.calls.length, 1);
  });

  test("afterwards the claim stays, and payments are held to the confirmed total", async () => {
    const { ledger, finaliser, ctx } = finals();
    await finaliser.submit(finalOf(ctx, "1300"));
    assert.deepEqual(ledger.state.applied.map((b) => b.action), ["finalise"]);
    assert.equal(claimFor(context(ledger.state.plan)), "release", "the claimant keeps the claim");
    assert.deepEqual(actionsFor(context(ledger.state.plan)), ["pay"], "R 900,00 still to pay, now against the total");
    assert.deepEqual(errorOf(context(ledger.state.plan), { kind: "pay", amount: "900,01" }), { error: "Only R 900,00 is left to pay." });
  });
});

// Confirming one month of a monthly estimated bill ------------------------------------------------------------------------

/** January 2028's Electricity, estimated at R 1240,00 with R 400,00 paid and claimed by Alice, read on December 2026's plan. */
const monthlyBill = (over = {}) => estimate({ monthly: true, dueOn: "2028-01-15", ...over });
/** Another month's Electricity in the same series, as the PlanDto lists it: never touched, never taken for this one. */
const otherMonth = (n, dueOn, over = {}) => ({
  id: id(n), kind: "bill", title: "Electricity", category: "utilities", amountMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn,
  monthly: true, estimated: true, claimedBy: null, holderId: null, closed: false, ...over,
});
const MONTHS_AROUND = [otherMonth(0xc1, "2027-12-15"), otherMonth(0xc2, "2028-02-15")];
const monthlyHeading = (total) => `The total of Electricity due 15 Jan 2028 is ${total}`;

describe("finalise: a monthly bill, one month at a time", () => {
  test("offered to its claimant and the household's coordinator, on whatever month's plan it's read", () => {
    assert.equal(finaliseFor(context(monthlyBill())), true);
    for (const month of ["2026-12", "2028-01", "2031-06"]) {
      assert.equal(finaliseFor(context(monthlyBill(), { detail: detail(monthlyBill(), { month }) })), true, month);
    }
    assert.equal(finaliseFor(context(monthlyBill({ claimedBy: BOB }), { group: home() })), true, "the coordinator");
    assert.equal(finaliseWithheld(context(monthlyBill())), false);
  });

  test("never to anyone else: someone else's claim, or nobody's, outside a household or not its coordinator, and nothing said", () => {
    for (const [plan, over] of [
      [monthlyBill({ claimedBy: BOB }), {}],
      [monthlyBill({ claimedBy: null }), {}],
      [monthlyBill({ claimedBy: BOB }), { group: group({ coordinatorMemberId: ME }) }],
      [monthlyBill({ claimedBy: BOB }), { group: home({ coordinatorMemberId: BOB }) }],
    ]) {
      const ctx = context(plan, over);
      assert.equal(finaliseFor(ctx), false);
      assert.equal(finaliseWithheld(ctx), false);
      assert.equal(finaliseScope(ctx), null);
      assert.deepEqual(finaliseReview(ctx, "1300", money), { error: FINALISE_MESSAGES.unavailable });
    }
  });

  test("refused when it isn't clear which month's bill it is: a missing or impossible due date, a flag that isn't one, or no real month on screen", () => {
    const unclear = [
      ...[null, undefined, "", "2028-1-15", "2028-01-15T00:00:00Z", "15/01/2028", 20280115, "2028-02-30", "2027-02-29", "2028-13-01", "2028-00-10",
        "2028-01-00", "1899-12-31", "9999-01-01"].map((dueOn) => [monthlyBill({ dueOn }), {}, `due ${JSON.stringify(dueOn)}`]),
      ...[undefined, null, "true", 1].map((monthly) => [monthlyBill({ monthly }), {}, `monthly ${JSON.stringify(monthly)}`]),
      ...["2026-13", "2026-00", "2026-12-01", "", "1899-12", "26-12"].map((month) => [monthlyBill(), { detail: detail(monthlyBill(), { month }) }, `month ${month}`]),
    ];
    for (const [plan, over, label] of unclear) {
      const ctx = context(plan, over);
      assert.equal(finaliseFor(ctx), false, label);
      assert.equal(finaliseWithheld(ctx), true, label);
      assert.equal(finaliseScope(ctx), null, label);
      assert.deepEqual(finaliseReview(ctx, "1300", money), { error: FINALISE_MESSAGES.monthly }, label);
    }
    // A leap day is a real date.
    assert.equal(finaliseFor(context(monthlyBill({ dueOn: "2028-02-29" }))), true);
    assert.equal(dueText("2028-02-29"), "29 Feb 2028");
    assert.equal(dueText("2027-02-29"), null);
  });

  test("a one-off's rules stay as they were, whatever its date says", () => {
    for (const dueOn of [null, "2028-02-30", "2028-01-15"]) assert.equal(finaliseFor(context(estimate({ dueOn }))), true, String(dueOn));
    const r = finalOf(context(estimate({ dueOn: "2028-01-15" })), "1300");
    assert.equal(r.heading, "Electricity's total is R 1300,00");
    assert.deepEqual([r.monthly, r.dueOn, r.dueText, r.figures.length, r.consequences.length], [false, "2028-01-15", null, 4, 3]);
    assert.equal(finaliseScope(context(estimate())), null);
  });

  test("part paid: the month's due date with its year, old against final, paid and left, and that later months stay as they are", () => {
    const ctx = context(monthlyBill());
    const r = finalOf(ctx, "1300");
    assert.deepEqual([r.planId, r.version, r.month, r.by, r.claimedBy, r.monthly, r.dueOn, r.dueText], [BILL, V, "2026-12", ME, ME, true, "2028-01-15", "15 Jan 2028"]);
    assert.deepEqual([r.estimateMinor, r.totalMinor, r.paidMinor, r.leftMinor], [124000, 130000, 40000, 90000]);
    assert.equal(r.heading, monthlyHeading("R 1300,00"));
    assert.deepEqual(r.figures, ["Due: 15 Jan 2028", "Estimated: R 1240,00", "Final total: R 1300,00", "Paid so far: R 400,00", "Left to pay: R 900,00"]);
    assert.deepEqual(r.consequences, [
      "R 900,00 will be left to pay.",
      "Only the bill due 15 Jan 2028 changes: the other months of Electricity keep their own figures.",
      "Later months stay as they are, estimates included: this total isn't carried into them.",
      "It stops being an estimate: payments can't go past the total after this.",
      "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay.",
    ]);
    assert.equal(r.summary, `Check before saving: ${r.heading}. ${r.figures.map((f) => `${f}.`).join(" ")} ${r.consequences.join(" ")}`);
    assert.equal(finaliseScope(ctx), "This is the bill due 15 Jan 2028. Only its total is confirmed: the other months stay as they are.");
  });

  test("exactly what's paid marks that month paid; a minor unit under what's paid is refused", () => {
    const paid = finalOf(context(monthlyBill()), "400");
    assert.equal(paid.leftMinor, 0);
    assert.equal(paid.consequences[0], "That's all paid already, so the bill is marked paid.");
    assert.deepEqual(finaliseReview(context(monthlyBill()), "399,99", money), { error: "R 400,00 is paid already. Confirm a total of at least that." });
    const over = context(monthlyBill({ usedMinor: 130000, remainingMinor: -6000 }));
    assert.deepEqual(finaliseReview(over, "1240", money), { error: "R 1300,00 is paid already. Confirm a total of at least that." });
  });

  test("the command names that month's bill by its own ID, against the month on screen: nothing about the series, no due date, no money", () => {
    assert.deepEqual(finaliseCommand(finalOf(context(monthlyBill()), "1300"), id(9)), finaliseBody(id(9), 130000));
  });

  test("stale once it's another month's bill, stops repeating, moves on, or another account is reading it", () => {
    const r = finalOf(context(monthlyBill()), "1300");
    assert.equal(finaliseStale(r, context(monthlyBill())), false);
    assert.equal(finaliseStale(r, context(monthlyBill({ dueOn: "2028-02-15" }))), true, "another month's bill, same version");
    assert.equal(finaliseStale(r, context(monthlyBill({ monthly: false }))), true, "the series stopped");
    assert.equal(finaliseStale(r, context(monthlyBill({ dueOn: null }))), true, "no clear month any more");
    assert.equal(finaliseStale(r, context(monthlyBill(), { detail: detail(monthlyBill(), { month: "2027-01" }) })), true, "another month on screen");
    assert.equal(finaliseStale(r, context(monthlyBill(), { detail: detail(monthlyBill(), { version: V + 1 }) })), true, "a newer version");
    assert.equal(finaliseStale(r, context(monthlyBill({ usedMinor: 50000, remainingMinor: 74000 }))), true, "paid meanwhile");
    assert.equal(finaliseStale(r, context(monthlyBill({ claimedBy: BOB }), { detail: detail(monthlyBill({ claimedBy: BOB }), { meId: BOB }) })), true, "another account");
    // A one-off's review is stale against a bill that repeats, and back.
    assert.equal(finaliseStale(finalOf(context(estimate()), "1300"), context(monthlyBill({ dueOn: "2026-12-24" }))), true);
  });

  test("sent once for that month alone: saved only when the ledger shows that month's bill confirmed; the months around it untouched", async () => {
    const plan = monthlyBill();
    const ledger = fakePlanning(plan, { others: MONTHS_AROUND });
    const { made, finaliser, ctx } = finals({ plan, ledger });
    const r = finalOf(ctx, "1300");
    assert.deepEqual(await finaliser.submit(r), { kind: "done", review: r, operationId: made[0], version: V + 1 });
    assert.deepEqual(ledger.state.calls.map((c) => c.body), [finaliseBody(made[0], 130000)]);
    assert.deepEqual([ledger.state.plan.targetMinor, ledger.state.plan.estimated, ledger.state.plan.usedMinor, ledger.state.plan.dueOn], [130000, false, 40000, "2028-01-15"]);
    assert.deepEqual(ledger.dto().items.slice(0, 2), MONTHS_AROUND, "other months keep their estimates");
    assert.equal(finaliser.pending, null);
  });

  test("an answer showing another month's bill confirmed, or this one as another month's, is never called saved", async () => {
    const confirmed = (dto, over = {}) => ({ ...dto, version: V + 1, items: dto.items.map((i) => (i.id === BILL ? { ...i, amountMinor: 130000, estimated: false, ...over } : i)) });
    const shapes = [
      // Same name, another month, confirmed instead: this one still an estimate.
      (dto) => ({ ...dto, version: V + 1, items: dto.items.map((i) => (i.id === id(0xc2) ? { ...i, amountMinor: 130000, usedMinor: 40000, estimated: false } : i)) }),
      (dto) => confirmed(dto, { dueOn: "2028-02-15" }),
      (dto) => confirmed(dto, { dueOn: null }),
      (dto) => confirmed(dto, { monthly: false }),
      (dto) => ({ ...confirmed(dto), month: "2027-01" }),
    ];
    for (const shape of shapes) {
      const plan = monthlyBill();
      const ledger = fakePlanning(plan, { others: MONTHS_AROUND });
      const { finaliser, ctx } = finals({ plan, ledger });
      ledger.state.script.push({ status: 200, data: shape(ledger.dto()) });
      assert.deepEqual(await finaliser.submit(finalOf(ctx, "1300")), { kind: "unconfirmed", message: FINALISE_MESSAGES.unconfirmed }, shape.toString());
      assert.equal(finaliser.pending, null);
    }
    const plan = monthlyBill();
    const ledger = fakePlanning(plan, { others: MONTHS_AROUND });
    const { finaliser, ctx } = finals({ plan, ledger });
    ledger.state.script.push({ status: 200, data: confirmed(ledger.dto()) });
    assert.equal((await finaliser.submit(finalOf(ctx, "1300"))).kind, "done");
  });

  test("a lost reply: only the very same month's total goes again with its operation ID, applied once", async () => {
    const plan = monthlyBill();
    const ledger = fakePlanning(plan, { others: MONTHS_AROUND });
    const { made, finaliser, ctx } = finals({ plan, ledger });
    const r = finalOf(ctx, "1300");
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await finaliser.submit(r), { kind: "uncertain", message: FINALISE_MESSAGES.uncertain });
    assert.deepEqual(finaliser.pending, r);
    assert.equal(finaliser.pending.heading, monthlyHeading("R 1300,00"), "kept naming its month");
    assert.throws(() => finaliser.submit(finalOf(context(monthlyBill({ dueOn: "2028-02-15" })), "1300")), /still waiting/);
    assert.deepEqual(await finaliser.retry(), { kind: "done", review: r, operationId: made[0], version: V + 1 });
    const [a, b] = ledger.state.calls;
    assert.deepEqual([b.body, b.headers], [a.body, a.headers]);
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(made.length, 1);
  });

  test("the ledger moved on, refused it, or the caller lost their place: not saved, nothing kept, that month still an estimate", async () => {
    const plan = monthlyBill();
    const moved = finals({ plan, ledger: fakePlanning(plan) });
    moved.ledger.state.version += 1;
    assert.deepEqual(await moved.finaliser.submit(finalOf(moved.ctx, "1300")), { kind: "stale", message: FINALISE_MESSAGES.stale });

    // Claimant on screen, released at the ledger at the same version: not the caller's to confirm.
    const released = finals({ plan, ledger: fakePlanning({ ...plan, claimedBy: null }) });
    assert.deepEqual(await released.finaliser.submit(finalOf(released.ctx, "1300")), { kind: "refused", message: "Confirm a bill total that covers payments to date." });

    const removed = finals({ plan, ledger: fakePlanning(plan) });
    removed.ledger.state.script.push({ status: 403, error: problem(403, "forbidden") });
    assert.deepEqual(await removed.finaliser.submit(finalOf(removed.ctx, "1300")), { kind: "gone" });

    for (const { ledger, finaliser } of [moved, released, removed]) {
      assert.equal(finaliser.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.deepEqual([ledger.state.plan.estimated, ledger.state.plan.targetMinor], [true, 124000]);
    }
  });
});

// Renaming and closing ---------------------------------------------------------------------------------------------------

/** A plan's creation entry, as PlanWriter records it (or the planning calendar, for a later month of a monthly bill). */
const created = (actorId = ME, action = "collection", itemId = POT) => event({ itemId, action, actorId, amountMinor: 0 });
const emptyPot = (over = {}) => resource({ usedMinor: 0, remainingMinor: 1200000, ...over });
/** What renaming and closing check against: `plan` as read, its history, and the group's coordinator. */
const manageOf = (plan = emptyPot(), { activity = [created(ME, plan.kind === "pot" ? "collection" : plan.kind, plan.id)], coordinator = null, ...over } = {}) =>
  manageContext(detail(plan, { activity, ...over }), coordinator);
const renamed = (m, text) => {
  const r = renameReview(m, text);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const closing = (m) => {
  const r = closeReview(m, money);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};

/**
 * PATCH /groups/{groupId}/plans/{planId} as openapi-fetch hands it back, by PlanWriter's rules: the creator (`creator`) or the
 * coordinator (`coordinator`) renames to 1 to 120 characters after trimming, or closes, a pot only once it holds nothing; a
 * closed plan takes neither, a stale version is 409 plan_changed, and an Idempotency-Key replays its stored answer (422 with
 * another body). `script` as fakeLedger's.
 */
function fakeUpdates(plan, { creator = ME, coordinator = null } = {}) {
  const state = { version: V, plan: { ...plan }, calls: [], script: [], replies: new Map(), applied: [] };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  async function PATCH(path, init) {
    state.calls.push({ path, params: init.params, headers: init.headers, body: init.body });
    const next = state.script.shift() ?? {};
    if (next.hold) await next.hold;
    if (next.before === "network") throw new TypeError("fetch failed");
    if (next.status) return reply(next.status, next.data, next.error);
    const key = init.headers["Idempotency-Key"];
    const request = JSON.stringify(init.body);
    const seen = state.replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    const p = state.plan;
    const b = init.body;
    const manager = creator === ME || coordinator === ME;
    const bad = (why) => ({ status: 400, error: problem(400, "validation_failed", why) });
    let result = null;
    if (b.version !== state.version) result = { status: 409, error: problem(409, "plan_changed") };
    else if (p.closed) result = bad("This record is closed.");
    else if (typeof b.title === "string" && b.closed == null) {
      const title = b.title.trim();
      if (manager && title.length > 0 && title.length <= 120) p.title = title;
      else result = bad("Only the creator or coordinator can rename it, up to 120 characters.");
    } else if (b.title == null && b.closed === true) {
      if (manager && (p.usedMinor === 0 || p.kind === "bill" || p.kind === "budget")) p.closed = true;
      else result = bad("Return or allocate funds before closing.");
    } else result = bad("Send a new title, or closed as true to close the plan.");
    if (result === null) {
      state.version += 1;
      state.applied.push({ path, body: b });
      result = { status: 200, data: detail({ ...p }, { version: state.version }) };
    }
    state.replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }
  return { state, client: { PATCH } };
}

/** One screen's rename-and-close submitter over `ledger`. */
function managing({ plan = emptyPot(), ledger = fakeUpdates(plan) } = {}) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const plans = planResources(ledger.client, G, uuid);
  const net = { online: true };
  const submitter = createManageSubmitter({ update: plans.update, planId: plan.id, online: () => net.online });
  return { ledger, made, net, submitter, m: manageOf(plan) };
}

describe("renaming and closing: the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/planManagementModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("a submitter needs the typed update, its plan and a way to know it's online", () => {
    const plans = planResources(fakeUpdates(emptyPot()).client, G, () => id(1));
    const deps = { update: plans.update, planId: POT, online: () => true };
    assert.throws(() => createManageSubmitter(undefined), TypeError);
    assert.throws(() => createManageSubmitter({ ...deps, update: undefined }), TypeError);
    assert.throws(() => createManageSubmitter({ ...deps, online: undefined }), TypeError);
    assert.throws(() => createManageSubmitter({ ...deps, planId: " " }), TypeError);
    assert.ok(createManageSubmitter(deps));
  });
});

describe("the group's focused editor: what the details hand over", () => {
  const monthly = (over = {}) => bill({ monthly: true, ...over });
  const billOf = (plan, activity, coordinator = null) => manageOf(plan, { activity, coordinator });

  test("stopping a monthly bill: its creator, or the coordinator; never anyone else, nor a bill that isn't monthly", () => {
    assert.deepEqual(editorFor(billOf(monthly(), [created(ME, "bill", BILL)]), []), ["stop"], "I made it");
    assert.deepEqual(editorFor(billOf(monthly(), [created(ME, "scheduled", BILL)]), []), ["stop"], "a later month, in my name");
    assert.deepEqual(editorFor(billOf(monthly(), [created(BOB, "bill", BILL)], ME), []), ["stop"], "I coordinate");
    assert.deepEqual(editorFor(billOf(monthly(), [created(BOB, "bill", BILL)]), []), [], "Bob made it");
    assert.deepEqual(editorFor(billOf(monthly(), []), []), [], "nobody known made it, and I don't coordinate");
    assert.deepEqual(editorFor(billOf(bill(), [created(ME, "bill", BILL)]), []), [], "not monthly");
    assert.deepEqual(editorFor(billOf(emptyPot(), [created(ME)]), []), [], "a pot");
  });

  test("reversing: only my own standing entries no screen reverses, on this open plan", () => {
    const mine = event({ itemId: BILL, action: "pay" });
    const m = billOf(bill(), [created(BOB, "bill", BILL)]);
    assert.deepEqual(editorEntries(m, [mine]).map((e) => e.id), [mine.id]);
    assert.deepEqual(editorFor(m, [mine]), ["reverse"]);
    assert.deepEqual(editorEntries(m, [event({ itemId: BILL, action: "link" })]).length, 1, "a linked purchase too");
    for (const [why, e] of [
      ["Bob's", event({ itemId: BILL, action: "pay", actorId: BOB })],
      ["reversed", event({ itemId: BILL, action: "pay", reversed: true })],
      ["another plan's", event({ itemId: POT, action: "pay" })],
      ["a claim, which moves no money", event({ itemId: BILL, action: "claim" })],
    ]) assert.deepEqual(editorFor(m, [e]), [], why);
    assert.deepEqual(editorFor(billOf(bill({ closed: true }), [created(BOB, "bill", BILL)]), [mine]), [], "closed");
    // A pot's: its pledges only; its money entries are the pot's own corrections'.
    const pot = manageOf(emptyPot({ pledgedMinor: 5000 }), { activity: [created(BOB)] });
    assert.deepEqual(editorFor(pot, [event({ action: "pledge" })]), ["reverse"]);
    for (const action of ["contribute", "withdraw", "spend", "deposit", "refund"]) assert.deepEqual(editorFor(pot, [event({ action })]), [], action);
    assert.deepEqual(EDITOR_REVERSES.budget, undefined, "a budget has nothing to reverse here");
    assert.deepEqual(EDITOR_REVERSES.list, undefined, "nor a list");
  });
});

describe("renaming and closing: who may", () => {
  test("the creator, from the plan's own creation entry; the coordinator, from the group read; nobody else, and never guessed", () => {
    assert.deepEqual(manageFor(manageOf()), ["rename", "close"], "I started it");
    assert.deepEqual(manageFor(manageOf(emptyPot(), { activity: [created(BOB)] })), [], "Bob started it");
    assert.deepEqual(manageFor(manageOf(emptyPot(), { activity: [created(BOB)], coordinator: ME })), ["rename", "close"], "I coordinate");
    assert.deepEqual(manageFor(manageOf(emptyPot(), { activity: [created(BOB)], coordinator: BOB })), [], "Bob started it and coordinates");
    // No creation entry, or two by different people: the creator is unknown, so only the coordinator.
    for (const activity of [[], [created(ME), created(BOB)], [event({ action: "contribute" })], [created(ME, "collection", BILL)]]) {
      const m = manageOf(emptyPot(), { activity });
      assert.equal(m.creatorId, null, JSON.stringify(activity.map((e) => [e.action, e.itemId])));
      assert.deepEqual(manageFor(m), []);
      assert.deepEqual(manageFor(manageOf(emptyPot(), { activity, coordinator: ME })), ["rename", "close"]);
    }
    // The creator is named by the entry, whatever else happened since: a later contribution by Bob changes nothing.
    assert.equal(manageOf(emptyPot(), { activity: [event({ actorId: BOB }), created(ME)] }).creatorId, ME);
    // A month the planning calendar added is in its creator's name.
    const later = manageOf(resource({ id: BILL, kind: "bill", monthly: true, custody: null }), { activity: [created(ME, "scheduled", BILL)] });
    assert.deepEqual([later.creatorId, later.series, isManager(later)], [ME, "later", true]);
    // Another account reading the same plan isn't its creator.
    assert.deepEqual(manageFor(manageOf(emptyPot(), { meId: BOB })), []);
  });

  test("a closed plan offers nothing, and says why if asked", () => {
    const m = manageOf(emptyPot({ closed: true }), { coordinator: ME });
    assert.deepEqual(manageFor(m), []);
    assert.equal(manageWithheld(m, money), null);
    assert.deepEqual(renameReview(m, "Japan trip"), { error: MANAGE_MESSAGES.closed });
    assert.deepEqual(closeReview(m, money), { error: MANAGE_MESSAGES.closed });
    const nobody = manageOf(emptyPot(), { activity: [created(BOB)] });
    assert.deepEqual(renameReview(nobody, "Japan trip"), { error: MANAGE_MESSAGES.unavailable });
    assert.deepEqual(closeReview(nobody, money), { error: MANAGE_MESSAGES.unavailable });
  });

  test("a pot closes only once it holds nothing: a minor unit in it holds it back, with what it holds said", () => {
    const full = manageOf(resource());
    assert.deepEqual(manageFor(full), ["rename"]);
    const why = "This pot holds R 7200,00. Give it back or spend it before closing: only an empty pot can be closed.";
    assert.equal(manageWithheld(full, money), why);
    assert.deepEqual(closeReview(full, money), { error: why });
    assert.deepEqual(manageFor(manageOf(emptyPot({ usedMinor: 1 }))), ["rename"]);
    assert.equal(manageWithheld(manageOf(emptyPot({ usedMinor: 1 })), money), "This pot holds R 0,01. Give it back or spend it before closing: only an empty pot can be closed.");
    // Pledges were never money: a pot with nothing in but pledges closes.
    assert.deepEqual(manageFor(manageOf(emptyPot({ pledgedMinor: 50000 }))), ["rename", "close"]);
    // A figure that isn't one is never taken for empty.
    for (const usedMinor of [-1, 0.5, Number.NaN, "0", null, undefined, 2 ** 60]) {
      const m = manageOf(emptyPot({ usedMinor }));
      assert.deepEqual(manageFor(m), ["rename"], String(usedMinor));
      assert.equal(manageWithheld(m, money), MANAGE_MESSAGES.unknownHeld);
    }
    // Only a manager is told why: anyone else is offered nothing at all.
    assert.equal(manageWithheld(manageOf(resource(), { activity: [created(BOB)] }), money), null);
  });

  test("a bill or budget closes whatever is paid or spent", () => {
    const paid = manageOf(resource({ id: BILL, kind: "bill", usedMinor: 40000, remainingMinor: 84000, custody: null }));
    assert.deepEqual(manageFor(paid), ["rename", "close"]);
    assert.equal(manageWithheld(paid, money), null);
    const spent = manageOf(resource({ id: BUDGET, kind: "budget", usedMinor: 210000, remainingMinor: 90000, custody: null }));
    assert.deepEqual(manageFor(spent), ["rename", "close"]);
  });

  test("a list, from what its screen keeps", () => {
    const list = (over = {}) => listManageContext({ planId: LIST, title: "Saturday shop", version: V, meId: ME, creatorId: ME, closed: false, ...over }, null);
    assert.deepEqual(manageFor(list()), ["rename", "close"]);
    assert.deepEqual(manageFor(list({ creatorId: BOB })), []);
    assert.deepEqual(manageFor(list({ creatorId: null })), []);
    assert.deepEqual(manageFor(listManageContext({ planId: LIST, title: "Saturday shop", version: V, meId: ME, creatorId: BOB, closed: false }, ME)), ["rename", "close"]);
    assert.deepEqual(manageFor(list({ closed: true })), []);
    assert.equal(creationOf(LIST, [created(ME, "list", LIST)]).actorId, ME);
  });
});

describe("renaming: the review", () => {
  test("the name trimmed, exactly what's sent, and what changes and what doesn't", () => {
    const r = renamed(manageOf(), "  Japan trip  ");
    assert.deepEqual([r.planId, r.kind, r.version, r.by, r.title, r.newTitle], [POT, "rename", V, ME, "Cape Town trip", "Japan trip"]);
    assert.deepEqual(r.body, { version: V, title: "Japan trip" });
    assert.equal(r.heading, "Rename Cape Town trip to Japan trip");
    assert.deepEqual(r.consequences, ["Everyone in the group will see the new name. Its figures and history stay as they are, and no money moves."]);
    assert.equal(r.summary, `Check before saving: ${r.heading}. ${r.consequences.join(" ")}`);
  });

  test("from 1 to 120 characters after trimming, as the ledger counts them, and never the name it already has", () => {
    const m = manageOf();
    for (const text of ["", "   ", "\n\t", "x".repeat(MAX_TITLE + 1), ` ${"x".repeat(MAX_TITLE + 1)} `, undefined, null, 42]) {
      assert.deepEqual(renameReview(m, text), { error: MANAGE_MESSAGES.title }, JSON.stringify(text));
    }
    assert.equal(renamed(m, "x").newTitle, "x");
    assert.equal(renamed(m, ` ${"x".repeat(MAX_TITLE)} `).newTitle, "x".repeat(120));
    assert.equal(renamed(m, "😀".repeat(60)).newTitle.length, 120, "UTF-16 units, as the ledger's string length");
    assert.deepEqual(renameReview(m, "😀".repeat(61)), { error: MANAGE_MESSAGES.title });
    assert.deepEqual(renameReview(m, "  Cape Town trip "), { error: MANAGE_MESSAGES.same });
    assert.equal(renamed(m, "cape town trip").newTitle, "cape town trip", "a change of case is a change");
  });

  test("a monthly bill: which months take the new name, by its place in the series", () => {
    const monthly = resource({ id: BILL, kind: "bill", title: "Electricity", monthly: true, custody: null, dueOn: "2026-12-24" });
    const series = (action) => renamed(manageOf(monthly, { activity: action ? [created(ME, action, BILL)] : [], coordinator: ME }), "Power").consequences[0];
    assert.equal(series("bill"), "This is the first month of a monthly bill: months already added keep their names, and months added from now on take the new one.");
    assert.equal(series("scheduled"), "Only this month's bill gets the new name: other months keep theirs, and new months are named after the first month.");
    assert.equal(series(null), "Only this month's bill gets the new name: months already added keep theirs.");
    assert.equal(renamed(manageOf(resource({ id: BILL, kind: "bill", custody: null }), { activity: [created(ME, "bill", BILL)] }), "Power").consequences.length, 1);
  });

  test("a list says its items, shops and history stay", () => {
    const list = listManageContext({ planId: LIST, title: "Saturday shop", version: V, meId: ME, creatorId: ME, closed: false }, null);
    assert.deepEqual(renamed(list, "Sunday shop").consequences, [
      "Everyone in the group will see the new name. Its items, shops and history stay as they are, and no money moves.",
    ]);
  });
});

describe("closing: the review", () => {
  test("an empty pot: can't be undone, no money moves, pledges were never money, and its history stays", () => {
    const r = closing(manageOf(emptyPot({ pledgedMinor: 50000 })));
    assert.deepEqual([r.kind, r.newTitle, r.heading], ["close", null, "Close Cape Town trip"]);
    assert.deepEqual(r.body, { version: V, closed: true });
    assert.deepEqual(r.consequences, [
      "This can't be undone: a closed pot can't be reopened or renamed.",
      "Nothing more can be added, pledged or spent. It holds nothing, so no money moves and nobody owes anything.",
      "Pledges (R 500,00) were never money: nothing is collected or owed for them.",
      "Its history stays as it is.",
    ]);
    assert.equal(r.summary, `Check before saving: Close Cape Town trip. ${r.consequences.join(" ")}`);
  });

  test("a bill part paid: payments and who owes whom stay; a monthly one closes only that month", () => {
    const once = closing(manageOf(resource({ id: BILL, kind: "bill", title: "Electricity", usedMinor: 40000, remainingMinor: 84000, custody: null })));
    assert.deepEqual(once.consequences, [
      "This can't be undone: a closed bill can't be reopened or renamed.",
      "Nothing more can be paid or claimed on it. No money moves: payments already recorded stay, and so does who owes whom from them.",
      "Its history stays as it is.",
    ]);
    const monthly = closing(manageOf(resource({ id: BILL, kind: "bill", title: "Electricity", monthly: true, custody: null }), { activity: [created(ME, "scheduled", BILL)] }));
    assert.equal(monthly.consequences[2], "Only this month's bill closes: the monthly bill carries on, and new months are still added.");
  });

  test("a budget and a list", () => {
    const budget = closing(manageOf(resource({ id: BUDGET, kind: "budget", title: "Groceries", custody: null })));
    assert.deepEqual(budget.consequences.slice(1), ["No money moves: expenses already recorded stay as they are, and nobody owes anything new.", "Its history stays as it is."]);
    const list = closing(listManageContext({ planId: LIST, title: "Saturday shop", version: V, meId: ME, creatorId: ME, closed: false }, null));
    assert.deepEqual(list.consequences, [
      "This can't be undone: a closed list can't be reopened or renamed.",
      "Nothing more can be added, ticked, reordered or shopped. Its items stay as they are, and shops already recorded stay with their expenses.",
    ]);
  });
});

describe("renaming and closing: stale and shown", () => {
  test("a review goes only against the plan as on screen, by the same person, who may still do it", () => {
    const r = renamed(manageOf(), "Japan trip");
    assert.equal(manageStale(r, manageOf()), false);
    assert.equal(manageStale(r, manageOf(emptyPot(), { version: V + 1 })), true, "a newer version");
    assert.equal(manageStale(r, manageOf(emptyPot({ title: "Cape Town" }))), true, "renamed meanwhile");
    assert.equal(manageStale(r, manageOf(emptyPot(), { meId: BOB, activity: [created(BOB)] })), true, "another account");
    assert.equal(manageStale(r, manageOf(emptyPot(), { activity: [created(BOB)] })), true, "no longer a manager");
    assert.equal(manageStale(r, manageOf(emptyPot({ closed: true }))), true, "closed meanwhile");
    const c = closing(manageOf());
    assert.equal(manageStale(c, manageOf(emptyPot({ usedMinor: 100 }))), true, "money in it now");
  });

  test("saved only when the ledger's answer shows exactly that change at a newer version", () => {
    const r = renamed(manageOf(), "Japan trip");
    const after = (plan, version = V + 1) => detail(plan, { version });
    assert.equal(manageShown(r, after(emptyPot({ title: "Japan trip" }))), true);
    assert.equal(manageShown(r, after(emptyPot({ title: "Japan trip" }), V)), false, "same version");
    assert.equal(manageShown(r, after(emptyPot())), false, "old name");
    assert.equal(manageShown(r, after(emptyPot({ id: BILL, title: "Japan trip" }))), false, "another plan");
    const c = closing(manageOf());
    assert.equal(manageShown(c, after(emptyPot({ closed: true }))), true);
    assert.equal(manageShown(c, after(emptyPot())), false, "still open");
    assert.equal(manageShown(c, undefined), false);
  });
});

describe("renaming and closing: sending", () => {
  test("sent once on the typed update: only the new name, against the version on screen, keyed by its operation ID", async () => {
    const { ledger, made, submitter, m } = managing();
    const r = renamed(m, " Japan trip ");
    const result = await submitter.submit(r);
    assert.equal(result.kind, "done");
    assert.deepEqual([result.review, result.operationId, result.detail.plan.title, result.detail.version], [r, made[0], "Japan trip", V + 1]);
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}");
    assert.deepEqual(call.params, { path: { groupId: G, planId: POT } });
    assert.deepEqual(call.body, { id: made[0], version: V, title: "Japan trip" });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("closing sends closed as true and nothing else", async () => {
    const { ledger, made, submitter, m } = managing();
    assert.equal((await submitter.submit(closing(m))).kind, "done");
    assert.deepEqual(ledger.state.calls[0].body, { id: made[0], version: V, closed: true });
    assert.equal(ledger.state.plan.closed, true);
  });

  test("a lost reply: frozen as sent, nothing else goes, and only the very same one goes again, applied once", async () => {
    const { ledger, made, submitter, m } = managing();
    const r = renamed(m, "Japan trip");
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await submitter.submit(r), { kind: "uncertain", message: MANAGE_MESSAGES.uncertain });
    assert.deepEqual(submitter.pending, r);
    assert.ok(Object.isFrozen(submitter.pending) && Object.isFrozen(submitter.pending.body));
    assert.throws(() => submitter.submit(closing(m)), /still waiting/);
    assert.equal((await submitter.retry()).kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual([b.body, b.headers], [a.body, a.headers]);
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(made.length, 1);
    assert.equal(submitter.pending, null);
    assert.throws(() => submitter.retry(), /no change waiting/);
  });

  test("no reply at all, a server failure, or the same write still running: kept to send again as it was", async () => {
    for (const step of [{ before: "network" }, { status: 500, error: problem(500, "server_error") }, { status: 409, error: problem(409, "request_in_progress") },
      { status: 200 }, { status: 401 }, { status: 429 }]) {
      const { ledger, submitter, m } = managing();
      ledger.state.script.push(step);
      const result = await submitter.submit(renamed(m, "Japan trip"));
      assert.equal(result.kind, "uncertain", JSON.stringify(step));
      assert.equal(result.message, step.error?.code === "request_in_progress" ? MANAGE_MESSAGES.busy : MANAGE_MESSAGES.uncertain);
      assert.notEqual(submitter.pending, null);
    }
  });

  test("definite answers let it go: moved on, refused with the ledger's reason, gone, or saved without showing it", async () => {
    const moved = managing();
    moved.ledger.state.version += 1;
    assert.deepEqual(await moved.submitter.submit(renamed(moved.m, "Japan trip")), { kind: "stale", message: MANAGE_MESSAGES.stale });

    // The screen saw an empty pot; the ledger holds money in it: refused, never closed.
    const held = managing({ ledger: fakeUpdates(resource()) });
    assert.deepEqual(await held.submitter.submit(closing(held.m)), { kind: "refused", message: "Return or allocate funds before closing." });
    assert.equal(held.ledger.state.plan.closed, false);

    // The screen took the caller for the creator; the ledger doesn't.
    const notMine = managing({ ledger: fakeUpdates(emptyPot(), { creator: BOB }) });
    assert.deepEqual(await notMine.submitter.submit(renamed(notMine.m, "Japan trip")),
      { kind: "refused", message: "Only the creator or coordinator can rename it, up to 120 characters." });

    const removed = managing();
    removed.ledger.state.script.push({ status: 404, error: problem(404, "not_found") });
    assert.deepEqual(await removed.submitter.submit(renamed(removed.m, "Japan trip")), { kind: "gone" });

    const quiet = managing();
    quiet.ledger.state.script.push({ status: 200, data: detail(emptyPot(), { version: V + 1 }) });
    assert.deepEqual(await quiet.submitter.submit(renamed(quiet.m, "Japan trip")), { kind: "unconfirmed", message: MANAGE_MESSAGES.unconfirmed });

    for (const { submitter } of [moved, held, notMine, removed, quiet]) assert.equal(submitter.pending, null);
  });

  test("offline: nothing is sent, and one waiting stays waiting", async () => {
    const { ledger, submitter, net, m } = managing();
    net.online = false;
    assert.deepEqual(await submitter.submit(renamed(m, "Japan trip")), { kind: "offline", message: MANAGE_MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
    net.online = true;
    ledger.state.script.push({ before: "network" });
    await submitter.submit(renamed(m, "Japan trip"));
    net.online = false;
    assert.deepEqual(await submitter.retry(), { kind: "offline", message: MANAGE_MESSAGES.offline });
    assert.notEqual(submitter.pending, null);
    assert.equal(ledger.state.calls.length, 1);
  });

  test("a second tap while it's out gets the same answer and sends nothing more; a closed screen hears nothing", async () => {
    const { ledger, submitter, m } = managing();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const first = submitter.submit(renamed(m, "Japan trip"));
    assert.equal(submitter.sending, true);
    assert.equal(submitter.submit(closing(m)), first);
    submitter.close();
    release();
    assert.deepEqual(await first, { kind: "closed" });
    assert.equal(ledger.state.calls.length, 1);
    assert.deepEqual(await submitter.submit(renamed(m, "Other")), { kind: "closed" });
  });

  test("another plan's review is refused before anything is sent", () => {
    const { ledger, submitter } = managing();
    assert.throws(() => submitter.submit(renamed(manageOf(resource({ id: BILL, kind: "bill", custody: null }), { activity: [created(ME, "bill", BILL)] }), "Power")), /another plan/);
    assert.equal(ledger.state.calls.length, 0);
  });
});

describe("who paid what on a bill", () => {
  const [EXPENSE, LINKED, UNDONE, NOVEMBER] = [0xe1, 0xe2, 0xe3, 0xb5].map(id);
  /** A payment on the bill as PlanWriter records it: its expense the source, or none from household money. */
  const paid = (over = {}) => event({ itemId: BILL, action: "pay", sourceId: EXPENSE, ...over });
  const quiet = (action, over = {}) => event({ itemId: BILL, action, amountMinor: 0, ...over });
  const payments = (plan, activity, over = {}) => billPayments(context(plan, { detail: detail(plan, { activity, ...over.detail }), group: over.group }), money);
  const sums = (view) => view.summary.map((f) => [f.label, f.value]);
  const labels = (view) => view.payers.map((p) => p.label);

  /**
   * R800 of R1240, newest first as the ledger lists it: mine as an expense on the 10th; Bob's, linked expense, all payers combined dated
   * the 2nd; my R50 on the 6th, reversed; someone since removed, from household money on the 4th. Bob claimed it.
   */
  function mixed() {
    const undone = paid({ amountMinor: 5000, date: "2026-12-06", reversed: true, sourceId: UNDONE });
    return [
      paid({ amountMinor: 30000, date: "2026-12-10" }),
      event({ itemId: BILL, action: "link", actorId: BOB, amountMinor: 20000, date: "2026-12-02", sourceId: LINKED }),
      quiet("reverse", { sourceId: undone.id }),
      undone,
      paid({ actorId: GONE, amountMinor: 30000, date: "2026-12-04", sourceId: null }),
      quiet("claim", { actorId: BOB }),
      quiet("bill"),
    ];
  }
  const part = (over = {}) => bill({ usedMinor: 80000, remainingMinor: 44000, claimedBy: BOB, ...over });

  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/billPaymentModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("only a bill has one", () => {
    assert.equal(billPayments(context(resource()), money), null);
    assert.equal(billPayments(context(budget()), money), null);
  });

  test("each person's payments by date, how each was paid, reversed ones apart, and the claim apart from any payment", () => {
    const view = payments(part(), mixed());
    assert.equal(view.kind, "breakdown");
    assert.deepEqual(sums(view), [["Bill total", "R 1240,00"], ["Total paid", "R 800,00"], ["Still to pay", "R 440,00"], ["Reversed, not counted", "R 50,00"]]);
    assert.deepEqual(labels(view), [
      "You: Recorded R 300,00 in 1 payment. R 300,00 on 10 Dec 2026, recorded as an expense. R 50,00 on 6 Dec 2026, reversed: not counted.",
      "Bob: Recorded R 200,00 in 1 payment. Claimed this bill: a claim isn't a payment. R 200,00 on 2 Dec 2026, linked expense, all payers combined.",
      "A former member: Recorded R 300,00 in 1 payment. R 300,00 on 4 Dec 2026, from household money.",
    ]);
    assert.deepEqual(view.payers.map((p) => [p.id, p.former]), [[ME, false], [BOB, false], [GONE, true]]);
    // What's left is the bill's, never anyone's debt; Cat paid nothing and claimed nothing, so isn't listed.
    assert.deepEqual(view.notes, [BILL_PAYMENT_MESSAGES.debts]);
  });

  test("several payments by one person: newest date first, the same day as the ledger lists them, adding up exactly", () => {
    const view = payments(bill({ targetMinor: 100000, usedMinor: 100000, remainingMinor: 0, closed: true }), [
      paid({ amountMinor: 33333, date: "2026-12-01" }),
      paid({ amountMinor: 33334, date: "2026-12-15" }),
      paid({ amountMinor: 33333, date: "2026-12-15", sourceId: null }),
    ]);
    assert.deepEqual(sums(view), [["Bill total", "R 1000,00"], ["Total paid", "R 1000,00"], ["Still to pay", "Nothing: paid in full"]]);
    assert.deepEqual(labels(view), [
      "You: Recorded R 1000,00 in 3 payments. R 333,34 on 15 Dec 2026, recorded as an expense. R 333,33 on 15 Dec 2026, from household money. " +
        "R 333,33 on 1 Dec 2026, recorded as an expense.",
    ]);
  });

  test("one month of a monthly bill: only its own payments, never another month's", () => {
    const plan = bill({ monthly: true, dueOn: "2026-12-24", usedMinor: 30000, remainingMinor: 94000 });
    const view = payments(plan, [
      paid({ amountMinor: 30000, date: "2026-12-20" }),
      paid({ itemId: NOVEMBER, actorId: BOB, amountMinor: 124000, date: "2026-11-20" }),
      quiet("scheduled", { actorId: BOB }),
    ]);
    assert.deepEqual(sums(view), [["Bill total", "R 1240,00"], ["Total paid", "R 300,00"], ["Still to pay", "R 940,00"]]);
    assert.deepEqual(labels(view), ["You: Recorded R 300,00 in 1 payment. R 300,00 on 20 Dec 2026, recorded as an expense."]);
    assert.deepEqual(view.notes, ["Only payments toward the one due 24 Dec 2026.", BILL_PAYMENT_MESSAGES.debts]);
  });

  test("an estimate: what's left against it, or how far past it payments went", () => {
    const under = payments(bill({ estimated: true, targetMinor: 100000, usedMinor: 40000, remainingMinor: 60000 }), [paid({ amountMinor: 40000 })]);
    assert.deepEqual(sums(under), [["Estimated total", "R 1000,00"], ["Total paid", "R 400,00"], ["Left against the estimate", "R 600,00"]]);
    const over = payments(bill({ estimated: true, targetMinor: 100000, usedMinor: 120000, remainingMinor: -20000 }),
      [paid({ amountMinor: 70000 }), paid({ actorId: BOB, amountMinor: 50000 })]);
    assert.deepEqual(sums(over), [["Estimated total", "R 1000,00"], ["Total paid", "R 1200,00"], ["Paid past the estimate", "R 200,00"]]);
  });

  test("a total confirmed: final, by whom and when", () => {
    const view = payments(bill({ targetMinor: 114000, usedMinor: 114000, remainingMinor: 0, closed: true }), [
      quiet("finalise", { actorId: BOB, date: "2026-12-21" }),
      paid({ amountMinor: 114000, sourceId: null }),
    ]);
    assert.deepEqual(sums(view), [["Final total", "R 1140,00"], ["Total paid", "R 1140,00"], ["Still to pay", "Nothing: paid in full"]]);
    assert.deepEqual(view.notes, ["Total confirmed as final by Bob on 21 Dec 2026.", BILL_PAYMENT_MESSAGES.debts]);
  });

  test("closed before it was paid: what was left unpaid, said as such", () => {
    const view = payments(bill({ usedMinor: 30000, remainingMinor: 94000, closed: true }), [quiet("cancel"), paid({ amountMinor: 30000 })]);
    assert.deepEqual(sums(view), [["Bill total", "R 1240,00"], ["Total paid", "R 300,00"], ["Unpaid when it closed", "R 940,00"]]);
  });

  test("nothing paid: said so, and a claim still isn't a payment", () => {
    assert.deepEqual(payments(bill(), [quiet("bill")]), { kind: "breakdown", summary: [], payers: [], notes: [BILL_PAYMENT_MESSAGES.empty] });
    const claimed = payments(bill({ claimedBy: ME }), [quiet("claim"), quiet("bill")]);
    assert.deepEqual(labels(claimed), ["You: No payments recorded yet. Claimed this bill: a claim isn't a payment."]);
    assert.deepEqual(claimed.summary, []);
  });

  test("every payment reversed: nothing counts, nothing owed", () => {
    const undone = paid({ amountMinor: 5000, date: "2026-12-06", reversed: true });
    const view = payments(bill(), [quiet("reverse", { sourceId: undone.id }), undone]);
    assert.deepEqual(sums(view), [["Bill total", "R 1240,00"], ["Total paid", "R 0,00"], ["Still to pay", "R 1240,00"], ["Reversed, not counted", "R 50,00"]]);
    assert.deepEqual(labels(view), ["You: No payment that counts. R 50,00 on 6 Dec 2026, reversed: not counted."]);
    assert.deepEqual(view.notes, []);
  });

  test("a history that doesn't account for the ledger's figures exactly withholds the breakdown", () => {
    const paidPart = bill({ usedMinor: 30000, remainingMinor: 94000 });
    const p30 = (over = {}) => paid({ amountMinor: 30000, ...over });
    const standing = p30();
    const twice = p30();
    const cases = [
      ["a minor unit more paid than the history shows", bill({ usedMinor: 30001, remainingMinor: 93999 }), [p30()]],
      ["left isn't the total less what's paid", bill({ usedMinor: 30000, remainingMinor: 94001 }), [p30()]],
      ["an exact bill paid past its total", bill({ targetMinor: 20000, usedMinor: 30000, remainingMinor: -10000 }), [p30()]],
      ["paid in full but not closed", bill({ targetMinor: 30000, usedMinor: 30000, remainingMinor: 0, closed: false }), [p30()]],
      ["money moved some other way", paidPart, [p30(), event({ itemId: BILL, action: "spend", amountMinor: 0 })]],
      ["a reversed payment nothing names", paidPart, [p30(), paid({ amountMinor: 5000, reversed: true })]],
      ["a reversal naming a payment that stands", paidPart, [quiet("reverse", { sourceId: standing.id }), standing]],
      ["a reversal naming nothing here", paidPart, [p30(), quiet("reverse", { sourceId: id(0x999) })]],
      ["a link with no expense", paidPart, [p30({ action: "link", sourceId: null })]],
      ["a payment of nothing", bill(), [paid({ amountMinor: 0 })]],
      ["a payment that isn't whole minor units", paidPart, [p30({ amountMinor: 30000.5 })]],
      ["a payment with no real date", paidPart, [p30({ date: "2026-02-30" })]],
      ["a source that's neither an expense nor none", paidPart, [p30({ sourceId: "" })]],
      ["a payment by nobody", paidPart, [p30({ actorId: "" })]],
      ["one entry listed twice", paidPart, [twice, twice]],
      ["a total confirmed while it's still an estimate", bill({ estimated: true, usedMinor: 30000, remainingMinor: 94000 }), [quiet("finalise"), p30()]],
      ["a total confirmed twice", paidPart, [quiet("finalise"), quiet("finalise"), p30()]],
    ];
    for (const [why, plan, activity] of cases) {
      assert.deepEqual(payments(plan, activity), { kind: "withheld", message: BILL_PAYMENT_MESSAGES.withheld }, why);
    }
    // Figures the ledger didn't give can't be accounted for at all.
    for (const plan of [bill({ targetMinor: null }), bill({ remainingMinor: null })]) {
      assert.deepEqual(payments(plan, []), { kind: "withheld", message: BILL_PAYMENT_MESSAGES.unknown });
    }
  });

  test("a currency the app can't show is said as its code and minor units, never guessed at", () => {
    const view = payments(bill({ usedMinor: 30000, remainingMinor: 94000 }), [paid({ amountMinor: 30000 })],
      { detail: { currency: "EUR" }, group: group({ baseCurrency: "EUR" }) });
    assert.deepEqual(sums(view)[1], ["Total paid", "30000 EUR minor units"]);
  });

  test("nothing is read or sent for it", () => {
    const code = source("../src/plans/billPaymentModel.ts");
    assert.doesNotMatch(code, /\b(fetch|GET|POST|submit|send)\(/);
    const BillPaymentsUi = source("../src/plans/BillPayments.tsx");
    assert.doesNotMatch(BillPaymentsUi, /useLedger|Button|Documents|EntryProof/);
  });
});

// Linking a purchase already recorded ------------------------------------------------------------------------------------

const [E1, E2, E3, E4] = [0xe01, 0xe02, 0xe03, 0xe04].map(id);
/** One of the group's expenses as GET /groups/{groupId}/expenses lists it: R 500,00 I paid on the 3rd, split with Bob. */
const purchase = (over = {}) => ({
  id: E1, description: "Eskom prepaid", category: "utilities", currency: "ZAR", amountMinor: 50000, occurredOn: "2026-12-03",
  payers: [{ memberId: ME, amountMinor: 50000 }], split: { method: "equal", participants: [] },
  shares: [{ memberId: ME, amountMinor: 25000 }, { memberId: BOB, amountMinor: 25000 }], version: 3, createdBy: ME,
  createdAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", fxRate: null, fxRateDate: null, fxRateSource: null, convertedAmountMinor: null,
  planId: null, ...over,
});
/** Mine alone, for me alone: the only kind money held for a pot may pay for. */
const mineAlone = (over = {}) => purchase({ id: E2, description: "Braai wood", amountMinor: 12000, shares: [{ memberId: ME, amountMinor: 12000 }],
  payers: [{ memberId: ME, amountMinor: 12000 }], ...over });
const linkOf = (ctx, e) => {
  const r = linkReview(ctx, potFunds(ctx), e, money);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const listOf = (ctx, purchases, refused = new Set()) => purchaseList(ctx, potFunds(ctx), purchases, refused, money);
/** A stub ledger client's GET: each call recorded, each answer scripted, a throw for a dropped connection. */
function reader(...answers) {
  const calls = [];
  return {
    calls,
    client: {
      async GET(path, init) {
        calls.push({ path, params: init.params });
        const next = answers.shift();
        if (next === "network") throw new TypeError("fetch failed");
        const response = new Response(null, { status: next.status });
        return response.ok ? { data: next.data, response } : { error: next.data, response };
      },
    },
  };
}

describe("linking a purchase: the module", () => {
  test("imports only types, so Node and the app load it as is, and sends nothing itself", () => {
    const code = source("../src/plans/linkedPurchaseModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
    assert.doesNotMatch(code, /\b(POST|PUT|PATCH|DELETE|submit|send)\(/);
  });
});

describe("linking a purchase: who may, and up to what", () => {
  test("an open bill with something left, up to that; an estimate, any amount; nothing on a paid or closed bill or a budget", () => {
    assert.deepEqual(linkScope(context(bill()), null), { kind: "pay", limit: 124000 });
    assert.deepEqual(linkScope(context(bill({ estimated: true, usedMinor: 130000, remainingMinor: -6000 })), null), { kind: "pay", limit: null });
    assert.equal(linkScope(context(bill({ usedMinor: 124000, remainingMinor: 0, closed: true })), null), null);
    assert.equal(linkScope(context(bill({ closed: true })), null), null);
    assert.equal(linkScope(context(budget()), null), null);
  });

  test("a pot I hold, up to the ledger's figure; never one someone else holds, an empty one or a closed one", () => {
    assert.deepEqual(linkScope(context(heldPot()), null), { kind: "spend", limit: 30000 });
    for (const over of [{ holderId: BOB }, { usedMinor: 0, remainingMinor: 50000 }, { closed: true }]) {
      assert.equal(linkScope(context(heldPot(over)), null), null, JSON.stringify(over));
    }
  });
});

describe("linking a purchase: what's offered", () => {
  test("by LinkAsync's rules: mine, in the group's currency, for no more than is left, and nothing already counted here", () => {
    const plan = bill({ usedMinor: 40000, remainingMinor: 84000 });
    const counted = event({ itemId: BILL, action: "pay", amountMinor: 40000, sourceId: E3 });
    const undone = event({ itemId: BILL, action: "link", amountMinor: 30000, sourceId: E4, reversed: true });
    const ctx = withHistory(plan, [counted, undone]);
    const read = [
      purchase(),
      purchase({ id: id(0xe10), payers: [{ memberId: BOB, amountMinor: 50000 }] }),
      purchase({ id: id(0xe11), currency: "EUR" }),
      purchase({ id: E3, amountMinor: 40000, payers: [{ memberId: ME, amountMinor: 40000 }], shares: [{ memberId: ME, amountMinor: 40000 }] }),
      purchase({ id: E4, amountMinor: 30000, payers: [{ memberId: ME, amountMinor: 30000 }], shares: [{ memberId: ME, amountMinor: 30000 }] }),
      purchase({ id: id(0xe12), amountMinor: 84001, payers: [{ memberId: ME, amountMinor: 84001 }], shares: [{ memberId: ME, amountMinor: 84001 }] }),
      purchase({ id: id(0xe13), payers: [{ memberId: ME, amountMinor: 30000 }, { memberId: BOB, amountMinor: 20000 }] }),
      purchase(), // the same one on a later page: listed once
    ];
    const list = listOf(ctx, read);
    assert.deepEqual(list.options.map((o) => o.id), [E1, E4, id(0xe13)], "a reversed link no longer counts it");
    assert.deepEqual(list.options[0], {
      id: E1, title: "Eskom prepaid", amountText: "R 500,00", dateText: "3 Dec 2026", paidBy: "Paid by you",
      label: "Eskom prepaid, R 500,00, 3 Dec 2026. Paid by you.",
    });
    assert.equal(list.options[2].paidBy, "Paid by you (R 300,00) and Bob (R 200,00)");
    assert.equal(list.read, 7);
    assert.equal(list.notShown, "Not shown: 1 you didn't pay, 1 in another currency, 1 already counted here and 1 over the R 840,00 left to pay.");
  });

  test("anything that can't be checked for certain is never offered", () => {
    const ctx = context(bill());
    const cases = [
      ["no amount", purchase({ amountMinor: 0 })],
      ["not whole minor units", purchase({ amountMinor: 500.5 })],
      ["payers that don't add up to it", purchase({ payers: [{ memberId: ME, amountMinor: 49999 }] })],
      ["shares that don't add up to it", purchase({ shares: [{ memberId: ME, amountMinor: 25000 }] })],
      ["no payers", purchase({ payers: [] })],
      ["a payer with no member", purchase({ payers: [{ memberId: "", amountMinor: 50000 }] })],
      ["no real date", purchase({ occurredOn: "2026-02-30" })],
      ["no version", purchase({ version: null })],
      ["no ID", purchase({ id: "" })],
      ["not a purchase at all", null],
    ];
    for (const [why, e] of cases) {
      const list = listOf(ctx, [e]);
      assert.deepEqual(list.options, [], why);
      assert.equal(list.notShown, "Not shown: 1 that couldn't be checked.", why);
      assert.deepEqual(linkReview(ctx, null, e, money), { error: LINK_MESSAGES.unavailable }, why);
    }
  });

  test("from a pot: only what I paid alone, for myself alone, up to what I hold; one the ledger refused isn't offered again", () => {
    const ctx = context(heldPot());
    const read = [
      mineAlone(),
      purchase({ id: id(0xe20), amountMinor: 20000, payers: [{ memberId: ME, amountMinor: 20000 }], shares: [{ memberId: ME, amountMinor: 10000 }, { memberId: BOB, amountMinor: 10000 }] }),
      purchase({ id: id(0xe21), amountMinor: 20000, payers: [{ memberId: ME, amountMinor: 10000 }, { memberId: BOB, amountMinor: 10000 }], shares: [{ memberId: ME, amountMinor: 20000 }] }),
      mineAlone({ id: id(0xe22), amountMinor: 30001, payers: [{ memberId: ME, amountMinor: 30001 }], shares: [{ memberId: ME, amountMinor: 30001 }] }),
      mineAlone({ id: id(0xe23), shares: [{ memberId: ME, amountMinor: 12000 }, { memberId: BOB, amountMinor: 0 }] }),
      mineAlone({ id: id(0xe24) }),
    ];
    const list = listOf(ctx, read, new Set([id(0xe24)]));
    assert.deepEqual(list.options.map((o) => o.id), [E2, id(0xe23)], "a share of nothing puts nobody in debt");
    assert.equal(list.notShown, "Not shown: 1 Kitty wouldn't link, 2 paid with or for others and 1 over the R 300,00 you hold.");
  });

  test("nothing to link here: no list at all", () => {
    assert.equal(listOf(context(budget()), [purchase()]), null);
    assert.equal(listOf(context(heldPot({ holderId: BOB })), [mineAlone()]), null);
  });
});

describe("linking a purchase: the review", () => {
  test("to a bill: its full amount and currency, who paid, its date, what's left, no new expense, and who owes whom as it was", () => {
    const r = linkOf(context(bill()), purchase());
    assert.equal(r.heading, "Link R 500,00 to Electricity");
    assert.deepEqual([r.amountMinor, r.amountText, r.currency, r.shares], [50000, "R 500,00", "ZAR", null]);
    assert.deepEqual(r.consequences, [
      "\"Eskom prepaid\", 3 Dec 2026: paid by you.",
      "R 740,00 will be left to pay.",
      "No new expense is recorded: the purchase already in the group's expenses counts towards the bill.",
      "Who owes whom stays as the purchase has it: you R 250,00, Bob R 250,00.",
    ]);
    // Its own date, never today's, and no split or household money: the ledger refuses a link with either.
    assert.deepEqual(r.request, { kind: "pay", body: { version: V, amountMinor: 50000, date: "2026-12-03", note: null, expenseId: E1, pooled: false, weights: null } });
    assert.deepEqual(r.purchase, { id: E1, version: 3 });
    assert.match(r.summary, /^Check before saving: Link R 500,00 to Electricity\. Amount: R 500,00 \(ZAR\)\. /);
  });

  test("paid with someone else, for me alone, all that's left, or towards an estimate", () => {
    const both = linkOf(context(bill({ usedMinor: 74000, remainingMinor: 50000 })),
      purchase({ payers: [{ memberId: ME, amountMinor: 30000 }, { memberId: BOB, amountMinor: 20000 }], shares: [{ memberId: ME, amountMinor: 50000 }] }));
    assert.deepEqual(both.consequences.filter((c) => !c.startsWith("No new")), [
      "\"Eskom prepaid\", 3 Dec 2026: paid by you (R 300,00) and Bob (R 200,00).",
      "That pays the bill in full.",
      "It was for you alone: nobody owes anything for it.",
    ]);
    const estimate = linkOf(context(bill({ estimated: true, targetMinor: 40000, usedMinor: 0, remainingMinor: 40000 })), purchase());
    assert.equal(estimate.consequences[1], "Paid so far will be R 500,00 of an estimated R 400,00.");
  });

  test("more than is left, by a minor unit, is refused; so is anything on a closed bill", () => {
    const over = purchase({ amountMinor: 124001, payers: [{ memberId: ME, amountMinor: 124001 }], shares: [{ memberId: ME, amountMinor: 124001 }] });
    assert.deepEqual(linkReview(context(bill()), null, over, money), { error: "Only R 1240,00 is left to pay. Pick a purchase up to that." });
    assert.deepEqual(linkReview(context(bill({ closed: true })), null, purchase(), money), { error: LINK_MESSAGES.closed });
    assert.deepEqual(linkReview(context(bill()), null, purchase({ currency: "EUR" }), money), { error: LINK_MESSAGES.unavailable });
  });

  test("from a pot I hold: what's held and left, the goal as it was, no new expense, nobody owing", () => {
    const r = linkOf(context(heldPot({ pledgedMinor: 5000 })), mineAlone());
    assert.equal(r.heading, "Spend R 120,00 from Cape Town trip");
    assert.deepEqual(r.consequences, [
      "\"Braai wood\", 3 Dec 2026: paid by you.",
      "You hold R 300,00: R 180,00 will be left in the pot.",
      "The goal stays R 500,00.",
      "No new expense is recorded: the purchase already in the group's expenses is paid from the money you hold. It was yours alone, so nobody owes anything for it.",
      "Pledges (R 50,00) aren't money in the pot, so they can't be spent.",
    ]);
    assert.deepEqual(r.request, { kind: "spend", body: { version: V, amountMinor: 12000, date: "2026-12-03", note: null, expenseId: E2, pooled: false } });
    assert.deepEqual(linkReview(context(heldPot()), null, purchase(), money), { error: LINK_MESSAGES.unavailable }, "Bob has a share");
    const tooMuch = mineAlone({ amountMinor: 30001, payers: [{ memberId: ME, amountMinor: 30001 }], shares: [{ memberId: ME, amountMinor: 30001 }] });
    assert.deepEqual(linkReview(context(heldPot()), null, tooMuch, money), { error: "You hold R 300,00. Pick a purchase up to that." });
  });
});

describe("linking a purchase: sending", () => {
  test("to a bill: one payment keyed by its operation ID, exactly as confirmed; the ledger's figures back, and the bill's check once it's paid", async () => {
    const plan = bill({ usedMinor: 74000, remainingMinor: 50000 });
    const { ledger, made, submitter, signals, reactions, ctx } = setup({ plan });
    ledger.state.expenses.push(purchase());
    const action = linkOf(ctx, purchase());
    const result = await submitter.submit(action);
    assert.equal(result.kind, "done");
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/payments");
    assert.deepEqual(call.params, { path: { groupId: G, planId: BILL } });
    assert.deepEqual(call.body, { version: V, amountMinor: 50000, date: "2026-12-03", note: null, expenseId: E1, pooled: false, weights: null, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.deepEqual([result.detail.plan.usedMinor, result.detail.plan.remainingMinor], [124000, 0]);
    assert.deepEqual(signals.map((s) => s.action), ["payment"]);
    assert.equal(reactions.take(USER).kind, "check");
  });

  test("from a pot: one spend naming the purchase, no new purchase, and no reaction", async () => {
    const { ledger, made, submitter, signals, ctx } = setup({ plan: heldPot() });
    ledger.state.expenses.push(mineAlone());
    const result = await submitter.submit(linkOf(ctx, mineAlone()));
    assert.equal(result.kind, "done");
    assert.deepEqual(ledger.state.calls[0].body, { version: V, amountMinor: 12000, date: "2026-12-03", note: null, expenseId: E2, pooled: false, id: made[0] });
    assert.equal(ledger.state.plan.usedMinor, 18000);
    assert.deepEqual(signals, []);
  });

  test("a lost reply: kept as it was, nothing else starts, and the retry is the very same request, linked once", async () => {
    const { ledger, made, submitter, ctx } = setup({ plan: bill() });
    ledger.state.expenses.push(purchase());
    const action = linkOf(ctx, purchase());
    ledger.state.script.push({ after: "network" });
    assert.deepEqual(await submitter.submit(action), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.deepEqual(submitter.pending, action);
    assert.ok(Object.isFrozen(submitter.pending.purchase), "the purchase it names can't change before it goes again");
    assert.throws(() => submitter.submit(linkOf(ctx, purchase())), /still waiting/, "one write at a time");

    assert.equal((await submitter.retry()).kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(ledger.state.plan.usedMinor, 50000, "paid once");
  });

  test("already counted by another plan, or changed, as only the ledger knows: refused with its reason, nothing kept", async () => {
    for (const change of [(s) => s.linked.add(E1), (s) => (s.expenses[0].amountMinor = 49000), (s) => (s.expenses[0].payers = [{ memberId: BOB, amountMinor: 50000 }])]) {
      const { ledger, submitter, signals, ctx } = setup({ plan: bill() });
      ledger.state.expenses.push(purchase());
      change(ledger.state);
      const result = await submitter.submit(linkOf(ctx, purchase()));
      assert.deepEqual(result, { kind: "refused", message: "Link an unallocated purchase you paid, for the same full amount and currency." });
      assert.equal(submitter.pending, null);
      assert.equal(ledger.state.applied.length, 0);
      assert.deepEqual(signals, []);
    }
  });

  test("a pot purchase someone else shares in, as the ledger has it now: refused", async () => {
    const { ledger, submitter, ctx } = setup({ plan: heldPot() });
    ledger.state.expenses.push(mineAlone({ shares: [{ memberId: ME, amountMinor: 6000 }, { memberId: BOB, amountMinor: 6000 }] }));
    assert.equal((await submitter.submit(linkOf(ctx, mineAlone()))).kind, "refused");
    assert.equal(ledger.state.applied.length, 0);
  });
});

describe("linking a purchase: reading", () => {
  test("a page at a time, this group's only, the next from the last page's cursor", async () => {
    const r = reader({ status: 200, data: { items: [purchase()], nextCursor: "c1" } }, { status: 200, data: { items: [mineAlone()], nextCursor: null } });
    assert.deepEqual(await readPurchasePage(r.client, G, null), { kind: "ok", value: { items: [purchase()], nextCursor: "c1" } });
    assert.deepEqual(await readPurchasePage(r.client, G, "c1"), { kind: "ok", value: { items: [mineAlone()], nextCursor: null } });
    assert.deepEqual(r.calls, [
      { path: "/groups/{groupId}/expenses", params: { path: { groupId: G }, query: { limit: PURCHASE_PAGE } } },
      { path: "/groups/{groupId}/expenses", params: { path: { groupId: G }, query: { cursor: "c1", limit: PURCHASE_PAGE } } },
    ]);
    await assert.rejects(() => readPurchasePage(r.client, " ", null), TypeError);
  });

  test("the group gone for the caller, no connection, or an answer that can't be read", async () => {
    const r = reader({ status: 403 }, { status: 404 }, "network", { status: 500 }, { status: 200, data: { items: null, nextCursor: null } },
      { status: 200, data: { items: [], nextCursor: "" } });
    assert.deepEqual(await readPurchasePage(r.client, G, null), { kind: "gone" });
    assert.deepEqual(await readPurchasePage(r.client, G, null), { kind: "gone" });
    assert.deepEqual(await readPurchasePage(r.client, G, null), { kind: "failed", message: LINK_MESSAGES.network });
    for (let i = 0; i < 3; i++) assert.deepEqual(await readPurchasePage(r.client, G, null), { kind: "failed", message: LINK_MESSAGES.unreadable });
  });

  test("one purchase read again: only the very one asked for", async () => {
    const r = reader({ status: 200, data: purchase() }, { status: 200, data: purchase({ id: E2 }) }, { status: 404 }, { status: 403 }, "network");
    assert.deepEqual(await readPurchase(r.client, G, E1), { kind: "ok", value: purchase() });
    assert.deepEqual(r.calls[0], { path: "/groups/{groupId}/expenses/{expenseId}", params: { path: { groupId: G, expenseId: E1 } } });
    assert.deepEqual(await readPurchase(r.client, G, E1), { kind: "failed", message: LINK_MESSAGES.unreadable });
    assert.deepEqual(await readPurchase(r.client, G, E1), { kind: "missing" });
    assert.deepEqual(await readPurchase(r.client, G, E1), { kind: "gone" });
    assert.deepEqual(await readPurchase(r.client, G, E1), { kind: "failed", message: LINK_MESSAGES.network });
  });

  test("before a new link goes: unchanged goes; changed, gone or unread doesn't", () => {
    const action = linkOf(context(bill()), purchase());
    assert.equal(purchaseCheck(action, { kind: "ok", value: purchase() }), null);
    assert.deepEqual(purchaseCheck(action, { kind: "ok", value: purchase({ version: 4 }) }), { kind: "changed", message: LINK_MESSAGES.changed });
    assert.deepEqual(purchaseCheck(action, { kind: "ok", value: purchase({ id: E2 }) }), { kind: "changed", message: LINK_MESSAGES.changed });
    assert.deepEqual(purchaseCheck(action, { kind: "missing" }), { kind: "missing", message: LINK_MESSAGES.missing });
    assert.deepEqual(purchaseCheck(action, { kind: "failed", message: LINK_MESSAGES.network }), { kind: "failed", message: LINK_MESSAGES.network });
    assert.equal(purchaseCheck(actionOf(context(bill()), { kind: "pay", amount: "10" }), { kind: "missing" }), null, "not a link: nothing to check");
  });
});
