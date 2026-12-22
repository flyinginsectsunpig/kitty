import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import { previewSplit } from "../../../packages/money/src/split.ts";
import {
  blocked, budgetScope, budgetsFor, checkoutContext, covers, createCheckoutSubmitter, MAX_SHARES, MESSAGES, newDraft, review, shareLine, sharePreview,
  sharesText, stale, summary, withScan,
} from "../src/plans/listCheckoutModel.ts";
import { MAX_SLIP_FRAGMENTS, SLIP_MESSAGES, slipAmount, slipMessage, slipRows, slipTotal } from "../src/plans/slipTotal.ts";

// Plain `node --test` (Node 24 strips the types): the real checkout model, over the real typed plan client, against a stub ledger.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const P = id(0xb1);
const [MILK, EGGS, BREAD] = [0xc1, 0xc2, 0xc3].map(id);
const [ME, BOB, CAT] = [0xd1, 0xd2, 0xd3].map(id);
const [POT, THEIRS, SAVINGS, SHUT, EMPTY] = [0xe1, 0xe2, 0xe3, 0xe4, 0xe5].map(id);
const [FOOD, TRIP, NOVEMBER, CLOSED, ENDED] = [0xf1, 0xf2, 0xf3, 0xf4, 0xf5].map(id);
const V = 7;
const DAY = "2026-12-05";

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });
const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * @kitty/money's calls, for rand only: what the model is given, so its arithmetic is the model's own. The split is the
 * real previewSplit by shares, the one the app passes in.
 */
const money = {
  parse(text, currency) {
    assert.equal(currency, "ZAR");
    const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim());
    return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
  },
  format: (minor, currency) => `${currency === "ZAR" ? "R" : currency} ${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`,
  box: (minor) => `${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`,
  split: (totalMinor, participants) => previewSplit(totalMinor, "shares", participants),
};

/**
 * The ledger's SplitCalculator by shares, written out again here from Kitty.Ledger: order members by their lowercase ID
 * (ordinal), floor total × weight ÷ the weights' sum, then one minor unit each in that order until the total is reached.
 */
function ledgerShares(totalMinor, weights) {
  const ordered = Object.keys(weights).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sum = ordered.reduce((t, m) => t + BigInt(weights[m]), 0n);
  const amounts = ordered.map((m) => Number((BigInt(totalMinor) * BigInt(weights[m])) / sum));
  let left = totalMinor - amounts.reduce((t, a) => t + a, 0);
  for (let i = 0; left > 0; i = (i + 1) % amounts.length, left--) amounts[i] += 1;
  return Object.fromEntries(ordered.map((m, i) => [m, amounts[i]]));
}

const resource = (over = {}) => ({
  id: P, kind: "list", title: "Saturday shop", category: "groceries", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, ...over,
});
const item = (itemId, text, position, ticked, quantity = 1) =>
  ({ id: itemId, text, quantity, estimatedPriceMinor: 2999, addedById: ME, position, ticked });
const detail = (over = {}) => ({
  version: V, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan: resource(),
  items: [item(MILK, "Milk", 1, true, 2), item(EGGS, "Eggs", 0, true), item(BREAD, "Bread", 2, false, null)], ...over,
});
const member = (memberId, displayName) => ({ id: memberId, displayName, userId: memberId, isPlaceholder: false, paymentDetails: null });
const group = (over = {}) => ({
  id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: "standard", coordinatorMemberId: null,
  members: [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat")], ...over,
});
const pot = (potId, over = {}) => resource({ id: potId, kind: "pot", title: "Food kitty", custody: "holder", holderId: ME, usedMinor: 50000, ...over });
const budget = (budgetId, title, over = {}) =>
  resource({ id: budgetId, kind: "budget", title, targetMinor: 300000, dueOn: "2026-12-01", budgetPeriod: "monthly", ...over });
/** This month's groceries, a trip until the 10th, last month's, a closed one and one that ended before the shop. */
const budgets = () => [
  budget(FOOD, "Groceries"),
  budget(TRIP, "Cape trip", { category: "transport", budgetPeriod: "until", dueOn: "2026-11-01", budgetEndsOn: "2026-12-10" }),
  budget(NOVEMBER, "November food", { dueOn: "2026-11-01" }),
  budget(CLOSED, "Old groceries", { closed: true }),
  budget(ENDED, "Weekend away", { budgetPeriod: "until", dueOn: "2026-12-01", budgetEndsOn: "2026-12-04" }),
];
const plansList = (plans = [pot(POT)], over = {}) =>
  ({ version: V, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans, missingRates: 0, ...over });

const context = (over = {}) => {
  const ctx = checkoutContext(over.detail ?? detail(), over.group ?? group(), over.plans ?? plansList());
  assert.ok(!("problem" in ctx), `no context: ${ctx.problem}`);
  return ctx;
};
const draft = (over = {}) => ({ ...newDraft(DAY), amount: "184,50", ...over });
const shopFor = (over = {}, ctx = context()) => {
  const shop = review(ctx, draft(over), money);
  assert.ok(!("error" in shop), `no review: ${shop.error}`);
  return shop;
};

/**
 * The checkout route as openapi-fetch hands it back: an Idempotency-Key replays its stored answer (422 with another
 * body), a stale version is 409 plan_changed, and a shop that lands bumps the board and takes the ticked items off.
 * `script` queues one-off behaviour for the next calls: { before: "network" } fails before the ledger sees it,
 * { after: "network" } commits and loses the reply, { hold } waits for that promise, { status, error } answers so.
 */
function fakeLedger() {
  const state = { version: V, applied: [], calls: [], script: [], replies: new Map() };
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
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
      state.applied.push(init.body);
      result = { status: 200, data: detail({ version: state.version, items: [item(BREAD, "Bread", 0, false, null)] }) };
    }
    state.replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }
  return { state, client: { POST } };
}

let operations = 0x1000; // every operation ID in the file is new, across screens as on a phone

/** One list screen's submitter, over `ledger`: a second call on the same ledger is another screen or account on the phone. */
function setup(ledger = fakeLedger()) {
  const made = [];
  const uuid = () => {
    made.push(id(operations++));
    return made[made.length - 1];
  };
  const plans = planResources(ledger.client, G, uuid);
  const net = { online: true };
  const submitter = createCheckoutSubmitter({ start: (request) => plans.checkout(P, request), online: () => net.online });
  return { ledger, made, net, submitter, shop: shopFor() };
}

describe("the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/listCheckoutModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("the slip's parser imports only types too", () => {
    const code = source("../src/plans/slipTotal.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(|console\./);
  });

  test("a submitter needs a way to send and to know it's online", () => {
    assert.throws(() => createCheckoutSubmitter(undefined), TypeError);
    assert.throws(() => createCheckoutSubmitter({ start: () => null }), TypeError);
  });
});

describe("the shop's context", () => {
  test("only what's ticked on the ledger goes, in list order; unticked items stay", () => {
    const ctx = context();
    assert.deepEqual(ctx.items, [{ id: EGGS, label: "Eggs" }, { id: MILK, label: "Milk × 2" }]);
    assert.equal(ctx.keeping, 1);
    assert.deepEqual([ctx.version, ctx.currency, ctx.meId, ctx.title], [V, "ZAR", ME, "Saturday shop"]);
  });

  test("everyone in the group, with the shopper as you", () => {
    assert.deepEqual(context().members, [{ id: ME, name: "you" }, { id: BOB, name: "Bob" }, { id: CAT, name: "Cat" }]);
  });

  test("only open pots the shopper holds, with money in them", () => {
    const plans = plansList([
      pot(POT),
      pot(THEIRS, { holderId: BOB }),
      pot(SAVINGS, { custody: "members", holderId: null }),
      pot(SHUT, { closed: true }),
      pot(EMPTY, { usedMinor: 0 }),
      resource({ id: id(0xf1), kind: "budget", title: "Groceries" }),
    ]);
    assert.deepEqual(context({ plans }).pots, [{ id: POT, title: "Food kitty", heldMinor: 50000 }]);
  });

  test("household only in a household group", () => {
    assert.equal(context().household, false);
    assert.equal(context({ group: group({ kind: "household" }) }).household, true);
  });

  test("gone when the list is closed or no list, or the shopper isn't in the group", () => {
    assert.deepEqual(checkoutContext(detail({ plan: resource({ closed: true }) }), group(), plansList()), { problem: "gone" });
    assert.deepEqual(checkoutContext(detail({ plan: resource({ kind: "budget" }) }), group(), plansList()), { problem: "gone" });
    assert.deepEqual(checkoutContext(detail(), group({ members: [member(BOB, "Bob")] }), plansList()), { problem: "gone" });
  });

  test("the list and the group disagreeing on the currency is refused", () => {
    assert.deepEqual(checkoutContext(detail({ currency: "EUR" }), group(), plansList()), { problem: "currency" });
  });
});

describe("before it opens", () => {
  test("needs a connection, every tick synced, and something ticked", () => {
    assert.equal(blocked({ connected: false, waitingTicks: 0, ticked: 2 }), MESSAGES.offline);
    assert.equal(blocked({ connected: true, waitingTicks: 1, ticked: 2 }), MESSAGES.waiting);
    assert.equal(blocked({ connected: true, waitingTicks: 0, ticked: 0 }), MESSAGES.nothing);
    assert.equal(blocked({ connected: true, waitingTicks: 0, ticked: 2 }), null);
  });
});

describe("the review", () => {
  test("split by the group's default: everyone, equal weights, paid by the shopper, the exact total", () => {
    const shop = shopFor();
    assert.deepEqual(shop.request, {
      version: V, mode: "split", amountMinor: 18450, date: DAY, tickedIds: [EGGS, MILK], budgetId: null, note: null,
      weights: { [ME]: 1, [BOB]: 1, [CAT]: 1 }, potId: null,
    });
    assert.equal(shop.amountText, "R 184,50");
    assert.equal(shop.destination, "Split equally between you, Bob and Cat");
    assert.equal(shop.owing, "You paid. Everyone else owes you an equal share.");
    assert.deepEqual(shop.items.map((i) => i.id), [EGGS, MILK]);
    assert.equal(shop.keeping, 1);
  });

  test("on your own in a group of one: nobody owes anything", () => {
    const shop = shopFor({}, context({ group: group({ members: [member(ME, "Alice")] }) }));
    assert.deepEqual(shop.request.weights, { [ME]: 1 });
    assert.equal(shop.owing, "You paid. Nobody owes anything.");
  });

  test("household, I paid: no split and no pot, so no debt; refused outside a household", () => {
    assert.deepEqual(review(context(), draft({ destination: { kind: "household" } }), money), { error: MESSAGES.household });
    const shop = shopFor({ destination: { kind: "household" } }, context({ group: group({ kind: "household" }) }));
    assert.deepEqual([shop.request.mode, shop.request.weights, shop.request.potId], ["household", null, null]);
    assert.equal(shop.destination, "Household · I paid");
    assert.match(shop.owing, /Nobody owes anything/);
  });

  test("from a pot: up to what it holds, with no split", () => {
    const ctx = context();
    const shop = shopFor({ destination: { kind: "pot", potId: POT }, amount: "500" }, ctx);
    assert.deepEqual([shop.request.mode, shop.request.potId, shop.request.weights, shop.request.amountMinor], ["pot", POT, null, 50000]);
    assert.equal(shop.destination, "From Food kitty");
    assert.deepEqual(review(ctx, draft({ destination: { kind: "pot", potId: POT }, amount: "500,01" }), money),
      { error: "Food kitty holds R 500,00. Choose another way to pay." });
    assert.deepEqual(review(ctx, draft({ destination: { kind: "pot", potId: THEIRS } }), money), { error: MESSAGES.pot });
  });

  test("a total that isn't a positive amount is refused", () => {
    for (const amount of ["", "0", "0,00", "abc", "-5", "1,234"]) {
      assert.deepEqual(review(context(), draft({ amount }), money), { error: MESSAGES.amount }, amount);
    }
  });

  test("nothing ticked: nothing to record", () => {
    const ctx = context({ detail: detail({ items: [item(BREAD, "Bread", 0, false)] }) });
    assert.deepEqual(review(ctx, draft(), money), { error: MESSAGES.nothing });
  });

  test("a total read off the slip fills the box, editable, and must be checked before it's used", () => {
    const ctx = context();
    const scanned = withScan(draft({ amount: "" }), 21999, "ZAR", money);
    assert.deepEqual([scanned.amount, scanned.scannedMinor, scanned.reviewed], ["219,99", 21999, false]);
    assert.deepEqual(review(ctx, scanned, money), { error: MESSAGES.review });
    const edited = { ...scanned, amount: "219,90" };
    assert.deepEqual(review(ctx, edited, money), { error: MESSAGES.review }, "editing it doesn't count as checking it");
    const shop = review(ctx, { ...edited, reviewed: true }, money);
    assert.equal(shop.request.amountMinor, 21990, "the confirmed total, not the one read");
  });

  test("a slip read with no usable total changes nothing", () => {
    const before = draft();
    for (const total of [0, -100, 1.5, Number.NaN]) assert.equal(withScan(before, total, "ZAR", money), before);
  });

  test("a review is stale once the list on screen moved on", () => {
    const shop = shopFor();
    assert.equal(stale(shop, V), false);
    assert.equal(stale(shop, V + 1), true);
  });
});

describe("the slip's total (phase 5)", () => {
  /** A few of the currency codes there are, as @kitty/money lists them, with words that aren't codes among the rows. */
  const KNOWN = ["EUR", "GBP", "JPY", "NAD", "USD", "ZAR"];
  const rand = (rows) => slipTotal(rows, "ZAR", 2, KNOWN);
  const total = (minor) => ({ kind: "total", minor });
  const piece = (text, x, y, h = 0.02) => ({ text, x, y, w: 0.2, h });

  test("a till slip: the total, never the subtotal, tax, savings, cash or change", () => {
    const rows = ["PICK N PAY FAMILY", "MILK 2L 29.99", "EGGS 18 130.44", "SUBTOTAL 160.43", "VAT 15% 24.07", "TOTAL SAVINGS R 10.00",
      "TOTAL R 184.50", "CASH 200.00", "CHANGE 15.50", "TOTAL ITEMS 2"];
    assert.deepEqual(rand(rows), total(18450));
  });

  test("labelled as the total in the ways slips say it", () => {
    for (const row of ["TOTAL 184.50", "Total: R184,50", "GRAND TOTAL 184.50", "AMOUNT DUE 184.50", "BALANCE DUE R 184.50", "TOTAAL R184,50",
      "TOTAL TO PAY 184.50", "TOTAL INCL VAT 184.50", "TOTAL (VAT INCL) 184.50", "TOTAL ZAR 184.50", "184.50 TOTAL"]) {
      assert.deepEqual(rand([row]), total(18450), row);
    }
  });

  test("no labelled total, or only rows that never are one: nothing", () => {
    for (const rows of [[], ["MILK 29.99", "EGGS 45.99"], ["SUBTOTAL 160.43"], ["SUB-TOTAL 160.43", "SUB TOTAL 160.43"], ["CHANGE 15.50"],
      ["TOTAL VAT 24.07"], ["CASH TENDERED 200.00"], ["TOTAL DISCOUNT 10.00"], ["NET TOTAL 160.43"], ["TOTAL"], ["BALANCE DUE 0.00"]]) {
      assert.deepEqual(rand(rows), { kind: "none" }, JSON.stringify(rows));
    }
  });

  test("two different totals, or a total row that isn't one clear amount: a conflict, never a guess", () => {
    for (const rows of [["TOTAL 184.50", "AMOUNT DUE 190.00"], ["TOTAL 1 234,50"], ["TOTAL 2 184.50"], ["TOTAL 184.5"], ["TOTAL 184"],
      ["TOTAL 18450"], ["TOTAL -184.50"], ["TOTAL 184.50-"], ["TOTAL (184.50)"], ["TOTAL 1,234,56.00"], ["TOTAL 1.234.567,891"],
      ["TOTAL 184.50", "TOTAL 15%"]]) {
      assert.deepEqual(rand(rows), { kind: "conflict" }, JSON.stringify(rows));
    }
  });

  test("the same total said twice is still one", () => {
    assert.deepEqual(rand(["TOTAL 184.50", "AMOUNT DUE R184,50", "BALANCE DUE 0.00"]), total(18450));
  });

  test("another currency anywhere on the slip, or against the total, proposes nothing", () => {
    for (const rows of [["TOTAL $184.50"], ["MILK $2.99", "TOTAL 184.50"], ["TOTAL 184.50 USD"], ["TOTAL USD 184.50"], ["TOTAL €184,50"],
      ["TOTAL £184.50"], ["TOTAL R$184,50"], ["TOTAL 184.50", "AMOUNT DUE EUR 184.50"]]) {
      assert.deepEqual(rand(rows), { kind: "currency" }, JSON.stringify(rows));
    }
    assert.deepEqual(slipTotal(["TOTAL R 184.50"], "USD", 2, KNOWN), { kind: "currency" }, "R is rand");
    assert.deepEqual(slipTotal(["TOTAL $184.50"], "NAD", 2, KNOWN), total(18450), "a dollar sign can be the group's own");
    assert.deepEqual(slipTotal(["TOTAL 184.50 USD"], "USD", 2, KNOWN), total(18450));
    assert.deepEqual(rand(["TOTAL PEN 184.50"]), total(18450), "a word that isn't in the list of codes isn't one");
  });

  test("exact minor units in the group's currency, as printed", () => {
    assert.deepEqual(["0.01", "184.50", "184,50", "1,234.50", "1.234,50", "1234.50", "999,999,999,999.99"].map((a) => slipAmount(a, 2)),
      [1, 18450, 18450, 123450, 123450, 123450, 99999999999999]);
    assert.deepEqual(["184.5", "184.505", "184", "1,234,50", "1.234.50", "12,34.50", "1,2345.00", "1234567890123.00"].map((a) => slipAmount(a, 2)),
      [null, null, null, null, null, null, null, null]);
    assert.deepEqual(["1500", "1,500", "1.500"].map((a) => slipAmount(a, 0)), [1500, 1500, 1500]);
    assert.deepEqual(["15.00", "1,50"].map((a) => slipAmount(a, 0)), [null, null]);
    assert.deepEqual(slipTotal(["TOTAL ¥1,500"], "JPY", 0, KNOWN), total(1500));
    assert.deepEqual(slipTotal(["TOTAL 1500.00"], "JPY", 0, KNOWN), { kind: "conflict" }, "decimals the yen doesn't have");
    for (const [digits, code] of [[-1, "ZAR"], [1.5, "ZAR"], [2, "rand"], [2, ""]]) {
      assert.deepEqual(slipTotal(["TOTAL 184.50"], code, digits, KNOWN), { kind: "none" }, `${code} ${digits}`);
    }
  });

  test("the reader's pieces back into rows: a label and its amount on opposite sides are one row, top to bottom", () => {
    const pieces = [
      piece("R 184.50", 0.7, 0.505), piece("TOTAL", 0.05, 0.5),
      piece("MILK", 0.05, 0.3), piece("29.99", 0.7, 0.302),
      piece("CHANGE", 0.05, 0.7), piece("15.50", 0.7, 0.7),
    ];
    assert.deepEqual(slipRows(pieces), ["MILK 29.99", "TOTAL R 184.50", "CHANGE 15.50"]);
    assert.deepEqual(rand(slipRows(pieces)), total(18450));
    // A line apart is another row, so the amount under a label is never taken for its own.
    assert.deepEqual(slipRows([piece("TOTAL", 0.05, 0.5), piece("184.50", 0.7, 0.52)]), ["TOTAL", "184.50"]);
    assert.deepEqual(rand(slipRows([piece("TOTAL", 0.05, 0.5), piece("184.50", 0.7, 0.52)])), { kind: "none" });
  });

  test("anything else from the reader is ignored; more pieces than a slip has reads as nothing", () => {
    assert.deepEqual(slipRows(null), []);
    assert.deepEqual(slipRows("TOTAL 184.50"), []);
    assert.deepEqual(slipRows([null, 7, { text: 5 }, { text: "TOTAL", x: Number.NaN, y: 0, w: 0, h: 1 }, piece("  ", 0, 0), piece("TOTAL 184.50", 0, 0.1, 0)]), []);
    assert.deepEqual(slipRows([piece("  TOTAL\n 184.50 ", 0, 0.1)]), ["TOTAL 184.50"]);
    const many = Array.from({ length: MAX_SLIP_FRAGMENTS + 1 }, (_, n) => piece(n === 0 ? "TOTAL 184.50" : "MILK 29.99", 0, n / 2000, 0.0001));
    assert.deepEqual(slipRows(many), []);
    assert.equal(slipRows(many.slice(0, MAX_SLIP_FRAGMENTS)).length, MAX_SLIP_FRAGMENTS);
    assert.deepEqual(rand([null, 5, "TOTAL 184.50"]), total(18450));
    assert.deepEqual(slipTotal("TOTAL 184.50", "ZAR", 2, KNOWN), { kind: "none" });
  });

  test("what the shopper is told after a read that proposed nothing", () => {
    assert.equal(slipMessage(total(18450), "ZAR"), null);
    assert.equal(slipMessage({ kind: "cancelled" }, "ZAR"), null);
    assert.equal(slipMessage({ kind: "currency" }, "ZAR"), "The slip's total isn't in ZAR. Type the total in ZAR instead.");
    for (const kind of ["none", "conflict", "denied", "unsupported"]) assert.equal(slipMessage({ kind }, "ZAR"), SLIP_MESSAGES[kind]);
  });

  test("a total read off the slip only fills the box: checked and correctable before the usual review", () => {
    const ctx = context();
    const read = rand(["SUBTOTAL 160.43", "TOTAL R 184.50", "CHANGE 15.50"]);
    const scanned = withScan(draft({ amount: "" }), read.minor, ctx.currency, money);
    assert.deepEqual(review(ctx, scanned, money), { error: MESSAGES.review });
    assert.equal(review(ctx, { ...scanned, amount: "184,40", reviewed: true }, money).request.amountMinor, 18440);
  });
});

describe("a budget", () => {
  const withBudgets = (over = {}) => context({ plans: plansList([pot(POT), ...budgets()]), ...over });
  const home = () => withBudgets({ group: group({ kind: "household" }) });

  test("the group's open budgets, each with the dates it takes shops for", () => {
    assert.deepEqual(withBudgets().budgets, [
      { id: FOOD, title: "Groceries", category: "groceries", period: "monthly", startsOn: "2026-12-01", endsOn: null },
      { id: TRIP, title: "Cape trip", category: "transport", period: "until", startsOn: "2026-11-01", endsOn: "2026-12-10" },
      { id: NOVEMBER, title: "November food", category: "groceries", period: "monthly", startsOn: "2026-11-01", endsOn: null },
      { id: ENDED, title: "Weekend away", category: "groceries", period: "until", startsOn: "2026-12-01", endsOn: "2026-12-04" },
    ]);
    assert.deepEqual([withBudgets().category, withBudgets().month], ["groceries", "2026-12"], "the list's category, and the month the budgets are for");
  });

  test("where the shop counts, as the ledger counts it: a picked budget alone, as its category; otherwise by the list's category", () => {
    const ctx = withBudgets();
    const [food, trip] = ctx.budgets;
    // Picked: counted against that budget only, filed under its category, which may not be the list's.
    assert.equal(budgetScope(ctx, trip, DAY), "Counts against Cape trip only, as Transport spending.");
    assert.equal(budgetScope(ctx, food, DAY), "Counts against Groceries only, as Groceries spending.");
    // None picked: spending in the list's category, which this month's monthly budget for it counts; never an until one.
    assert.equal(budgetScope(ctx, null, DAY), "No budget chosen: it's Groceries spending, so Groceries, this month's Groceries budget, counts it.");
    const utilities = context({ detail: detail({ plan: resource({ category: "utilities" }) }), plans: plansList([pot(POT), ...budgets()]) });
    assert.equal(budgetScope(utilities, null, DAY), "No budget chosen: it's Utilities spending, and no open monthly Utilities budget counts it this month.");
    // Another month's budgets weren't read: said in general, never guessed.
    assert.equal(budgetScope(ctx, null, "2026-11-15"), "No budget chosen: it's Groceries spending, so a monthly Groceries budget for that month counts it, if the group has one.");
    // On the review and read out with it, the request carrying only the budget's ID as the tag.
    const picked = shopFor({ budgetId: TRIP }, ctx);
    assert.equal(picked.scope, "Counts against Cape trip only, as Transport spending.");
    assert.match(summary(picked), /Budget: Cape trip\. Counts against Cape trip only, as Transport spending\. You paid/);
    assert.equal(picked.request.budgetId, TRIP);
    assert.ok(!("category" in picked.request), "the ledger takes the category from the budget");
    assert.equal(shopFor({}, ctx).scope, budgetScope(ctx, null, DAY));
  });

  test("covers the shop's date as the ledger does: a monthly one its own month, an until one to its end inclusive", () => {
    const [food, trip] = withBudgets().budgets;
    assert.deepEqual(["2026-12-01", "2026-12-31", "2026-11-30", "2027-01-01"].map((d) => covers(food, d)), [true, true, false, false]);
    assert.deepEqual(["2026-11-01", "2026-12-10", "2026-10-31", "2026-12-11"].map((d) => covers(trip, d)), [true, true, false, false]);
    assert.equal(covers({ ...trip, endsOn: null }, DAY), false, "an until budget with no end takes nothing");
    assert.deepEqual(budgetsFor(withBudgets(), DAY).map((b) => b.id), [FOOD, TRIP]);
    assert.deepEqual(budgetsFor(withBudgets(), "2026-11-15").map((b) => b.id), [TRIP, NOVEMBER]);
  });

  test("never picked for the shopper, even when only one covers the date", () => {
    const one = context({ plans: plansList([budget(FOOD, "Groceries")]) });
    assert.equal(newDraft(DAY).budgetId, null);
    const shop = shopFor({}, one);
    assert.equal(shop.request.budgetId, null);
    assert.equal(shop.budget, null);
    assert.doesNotMatch(summary(shop), /Budget/);
  });

  test("the one picked goes with the shop in every way to pay, its title on the confirmation", () => {
    const casual = withBudgets();
    const paid = [
      [shopFor({ budgetId: FOOD }, casual), "split"],
      [shopFor({ budgetId: TRIP, destination: { kind: "pot", potId: POT } }, casual), "pot"],
      [shopFor({ budgetId: FOOD }, home()), "split"],
      [shopFor({ budgetId: FOOD, destination: { kind: "household" } }, home()), "household"],
    ];
    for (const [shop, mode] of paid) {
      assert.equal(shop.request.mode, mode);
      assert.equal(shop.request.budgetId, shop.budget === "Groceries" ? FOOD : TRIP);
      assert.match(summary(shop), new RegExp(`Budget: ${shop.budget}\\. `));
    }
    const fromPot = paid[1][0];
    assert.deepEqual([fromPot.request.weights, fromPot.request.potId, fromPot.owing], [null, POT, "Paid from the pot. Nobody owes anything."]);
    const own = paid[3][0];
    assert.deepEqual([own.request.weights, own.request.potId], [null, null]);
    assert.match(own.owing, /Nobody owes anything/);
  });

  test("one that doesn't cover the date, is closed, or isn't this group's open budget is refused, never swapped", () => {
    for (const budgetId of [NOVEMBER, ENDED, CLOSED, POT, id(0xff)]) {
      assert.deepEqual(review(withBudgets(), draft({ budgetId }), money), { error: MESSAGES.budget }, budgetId);
    }
    // Read again after it closed: the shopper is told, and chooses again.
    const after = context({ plans: plansList([budget(FOOD, "Groceries", { closed: true })]) });
    assert.deepEqual(review(after, draft({ budgetId: FOOD }), money), { error: MESSAGES.budget });
    assert.equal(shopFor({ budgetId: null }, after).request.budgetId, null);
  });
});

describe("a household's split", () => {
  const home = (over = {}) => context({ group: group({ kind: "household", ...over }) });

  test("everyone starts with 1 share; nothing is inferred", () => {
    const ctx = home();
    assert.deepEqual(ctx.members.map((m) => sharesText(newDraft(DAY), m.id)), ["1", "1", "1"]);
    const shop = shopFor({ amount: "1,00" }, ctx);
    assert.deepEqual(shop.request, {
      version: V, mode: "split", amountMinor: 100, date: DAY, tickedIds: [EGGS, MILK], budgetId: null, note: null,
      weights: { [ME]: 1, [BOB]: 1, [CAT]: 1 }, potId: null,
    });
    assert.equal(shop.destination, "Split by shares between you, Bob and Cat");
    assert.equal(shop.owing, "You paid. Everyone else owes you their share.");
  });

  test("exact amounts by member before confirming, rounded as the ledger rounds them and adding up to the total", () => {
    const shop = shopFor({ amount: "100,01", shares: { [ME]: "2" } }, home());
    assert.deepEqual(shop.request.weights, { [ME]: 2, [BOB]: 1, [CAT]: 1 });
    assert.deepEqual(shop.shares, [
      { id: ME, name: "you", weight: 2, minor: 5001, amountText: "R 50,01" },
      { id: BOB, name: "Bob", weight: 1, minor: 2500, amountText: "R 25,00" },
      { id: CAT, name: "Cat", weight: 1, minor: 2500, amountText: "R 25,00" },
    ]);
    assert.deepEqual(shop.shares.map(shareLine), ["You: R 50,01 · 2 shares", "Bob: R 25,00 · 1 share", "Cat: R 25,00 · 1 share"]);
    assert.equal(summary(shop), "Check before recording: R 100,01 for Eggs, Milk × 2. Split by shares between you, Bob and Cat. "
      + "You: R 50,01 · 2 shares. Bob: R 25,00 · 1 share. Cat: R 25,00 · 1 share. "
      + "No budget chosen: it's Groceries spending, and no open monthly Groceries budget counts it this month. You paid. Everyone else owes you their share.");
  });

  test("leftover units go in the ledger's member order, not the order on screen", () => {
    const ctx = home({ members: [member(CAT, "Cat"), member(ME, "Alice"), member(BOB, "Bob")] });
    const shop = shopFor({ amount: "1,00" }, ctx);
    assert.deepEqual(shop.shares.map((l) => [l.id, l.minor]), [[CAT, 33], [ME, 34], [BOB, 33]]);
  });

  test("matches the ledger's rule for any total and shares, always summing to the total", () => {
    const ctx = home();
    const totals = [1, 2, 3, 7, 99, 100, 101, 18450, 99999, 1234567, 999999999];
    const weightings = [[1, 1, 1], [2, 1, 1], [3, 2, 1], [1, 7, 13], [1000, 1, 1], [999, 1000, 998], [5, 5, 5]];
    for (const total of totals) {
      for (const [a, b, c] of weightings) {
        const amount = `${Math.trunc(total / 100)},${String(total % 100).padStart(2, "0")}`;
        const shop = shopFor({ amount, shares: { [ME]: String(a), [BOB]: String(b), [CAT]: String(c) } }, ctx);
        const shown = Object.fromEntries(shop.shares.map((l) => [l.id, l.minor]));
        assert.deepEqual(shown, ledgerShares(total, { [ME]: a, [BOB]: b, [CAT]: c }), `${total} by ${a}:${b}:${c}`);
        assert.equal(shop.shares.reduce((t, l) => t + l.minor, 0), total);
      }
    }
  });

  test("shares are whole numbers from 1 to the ledger's limit", () => {
    for (const bad of ["0", "", " ", "1.5", "1,5", "-1", "+2", "1001", "abc", "1e2"]) {
      assert.deepEqual(review(home(), draft({ shares: { [BOB]: bad } }), money), { error: MESSAGES.shares }, JSON.stringify(bad));
    }
    assert.deepEqual(shopFor({ shares: { [BOB]: String(MAX_SHARES), [CAT]: " 3 " } }, home()).request.weights, { [ME]: 1, [BOB]: 1000, [CAT]: 3 });
  });

  test("shares left over from someone no longer in the group are ignored, and a newcomer starts with 1", () => {
    const ctx = home({ members: [member(ME, "Alice"), member(CAT, "Cat")] });
    const shop = shopFor({ shares: { [BOB]: "4", [ME]: "3" } }, ctx);
    assert.deepEqual(shop.request.weights, { [ME]: 3, [CAT]: 1 });
  });

  test("shown live under the shares once the total and every share are usable", () => {
    const ctx = home();
    assert.equal(sharePreview(ctx, draft({ amount: "" }), money), null);
    assert.equal(sharePreview(ctx, draft({ shares: { [ME]: "0" } }), money), null);
    assert.equal(sharePreview(ctx, draft({ destination: { kind: "household" } }), money), null);
    assert.deepEqual(sharePreview(ctx, draft({ amount: "184,50" }), money).map((l) => l.minor), [6150, 6150, 6150]);
    assert.equal(sharePreview(context(), draft(), money), null, "not in a casual group");
  });

  test("a casual group stays equal, whatever shares a draft holds", () => {
    const shop = shopFor({ shares: { [ME]: "5" } });
    assert.deepEqual(shop.request.weights, { [ME]: 1, [BOB]: 1, [CAT]: 1 });
    assert.equal(shop.shares, null);
    assert.equal(shop.destination, "Split equally between you, Bob and Cat");
  });

  test("I paid and a pot stay debt-free, with no shares", () => {
    const ctx = home();
    const own = shopFor({ destination: { kind: "household" }, shares: { [ME]: "3" } }, ctx);
    assert.deepEqual([own.request.weights, own.shares], [null, null]);
    const fromPot = shopFor({ destination: { kind: "pot", potId: POT }, shares: { [ME]: "3" } }, ctx);
    assert.deepEqual([fromPot.request.weights, fromPot.shares], [null, null]);
  });

  test("on your own in a household: your share is the whole total and nobody owes anything", () => {
    const shop = shopFor({ amount: "10" }, home({ members: [member(ME, "Alice")] }));
    assert.deepEqual(shop.shares.map((l) => l.minor), [1000]);
    assert.equal(shop.owing, "You paid. Nobody owes anything.");
  });
});

describe("sending", () => {
  test("a household split counted against a budget goes as confirmed, and a retry sends exactly that again", async () => {
    const ledger = fakeLedger();
    const { made, submitter } = setup(ledger);
    const ctx = context({ group: group({ kind: "household" }), plans: plansList([budget(FOOD, "Groceries")]) });
    const shop = shopFor({ budgetId: FOOD, shares: { [ME]: "2", [CAT]: "3" } }, ctx);
    ledger.state.script.push({ before: "network" });
    assert.equal((await submitter.submit(shop)).kind, "uncertain");
    assert.equal((await submitter.retry()).kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(a.body, { ...shop.request, id: made[0] });
    assert.deepEqual(a.body.weights, { [ME]: 2, [BOB]: 1, [CAT]: 3 });
    assert.equal(a.body.budgetId, FOOD);
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(ledger.state.applied, [a.body]);
  });

  test("one checkout request, keyed by its operation ID, with exactly the confirmed body", async () => {
    const { ledger, made, submitter, shop } = setup();
    const result = await submitter.submit(shop);
    assert.equal(result.kind, "done");
    assert.equal(result.review, shop);
    assert.deepEqual(result.detail.items.map((i) => i.id), [BREAD], "the unticked item stays");
    const [call] = ledger.state.calls;
    assert.equal(call.path, "/groups/{groupId}/plans/{planId}/checkout");
    assert.deepEqual(call.params, { path: { groupId: G, planId: P } });
    assert.deepEqual(call.body, { ...shop.request, id: made[0] });
    assert.deepEqual(call.headers, { "Idempotency-Key": made[0] });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("a second tap while it's out shares the first: one request", async () => {
    const { ledger, submitter, shop } = setup();
    let release;
    ledger.state.script.push({ hold: new Promise((r) => (release = r)) });
    const first = submitter.submit(shop);
    const second = submitter.submit(shop);
    assert.equal(first, second);
    assert.equal(submitter.retry(), first, "a retry tap too");
    assert.equal(submitter.sending, true);
    release();
    await first;
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(submitter.sending, false);
  });

  test("the confirmed total goes exactly, in the minor units of the list's own currency", async () => {
    /** Precision as @kitty/money has it: two decimals for rand, none for yen. */
    const EXPONENT = { ZAR: 2, JPY: 0 };
    const asked = [];
    const precise = {
      parse(text, currency) {
        asked.push(currency);
        const m = /^(\d{1,9})(?:[.,](\d+))?$/.exec(text.trim());
        const fraction = m?.[2] ?? "";
        return m && fraction.length <= EXPONENT[currency] ? Number(m[1] + fraction.padEnd(EXPONENT[currency], "0")) : null;
      },
      format: (minor, currency) => `${currency} ${minor}`,
      box: (minor) => String(minor),
    };
    const amountOf = (ctx, amount, m = precise) => {
      const shop = review(ctx, draft({ amount }), m);
      return "error" in shop ? shop.error : shop.request.amountMinor;
    };

    const rand = context();
    assert.deepEqual(["0,01", "184,5", "184.50", "184", "184,505"].map((a) => amountOf(rand, a)), [1, 18450, 18450, 18400, MESSAGES.amount]);
    const yen = context({ detail: detail({ currency: "JPY" }), group: group({ baseCurrency: " JPY " }), plans: plansList([pot(POT)], { currency: "JPY" }) });
    assert.equal(yen.currency, "JPY");
    assert.deepEqual(["1500", "1500,5"].map((a) => amountOf(yen, a)), [1500, MESSAGES.amount], "no cents in yen, and never rescaled");
    assert.deepEqual([...new Set(asked)], ["ZAR", "JPY"], "parsed in the list's currency, not assumed rand");
    // A parser handing back a fraction of a minor unit, or more than a number holds exactly, is never sent.
    for (const parsed of [184.5, 2 ** 53, Infinity]) assert.equal(amountOf(rand, "184,50", { ...precise, parse: () => parsed }), MESSAGES.amount, String(parsed));

    const { ledger, made, submitter } = setup();
    const shop = review(yen, draft({ amount: "1500" }), precise);
    assert.equal(shop.amountText, "JPY 1500");
    assert.equal((await submitter.submit(shop)).kind, "done");
    const [call] = ledger.state.calls;
    assert.deepEqual(call.body, { ...shop.request, id: made[0] });
    assert.equal(call.body.amountMinor, 1500);
  });

  test("offline: nothing is sent and nothing is kept", async () => {
    const { ledger, net, submitter, shop } = setup();
    net.online = false;
    assert.deepEqual(await submitter.submit(shop), { kind: "offline", message: MESSAGES.offline });
    assert.equal(ledger.state.calls.length, 0);
    assert.equal(submitter.pending, null);
  });
});

describe("no answer", () => {
  test("no reply: kept as it was, a new shop refused, and the retry is the very same request", async () => {
    const { ledger, made, submitter, shop } = setup();
    ledger.state.script.push({ before: "network" });
    assert.deepEqual(await submitter.submit(shop), { kind: "uncertain", message: MESSAGES.uncertain });
    assert.equal(submitter.pending, shop);
    assert.throws(() => submitter.submit(shopFor({ amount: "10" })), /still waiting/);

    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.deepEqual(b.headers, a.headers);
    assert.equal(made.length, 1, "no new operation ID");
    assert.equal(ledger.state.applied.length, 1);
    assert.equal(submitter.pending, null);
  });

  test("the reply lost after it landed: the retry gets the ledger's stored answer, recorded once", async () => {
    const { ledger, submitter, shop } = setup();
    ledger.state.script.push({ after: "network" });
    assert.equal((await submitter.submit(shop)).kind, "uncertain");
    const again = await submitter.retry();
    assert.equal(again.kind, "done");
    assert.equal(again.detail.version, V + 1);
    assert.equal(ledger.state.applied.length, 1);
  });

  test("changing the review afterwards can't change what the retry sends", async () => {
    const { ledger, submitter, shop } = setup();
    ledger.state.script.push({ before: "network" });
    await submitter.submit(shop);
    shop.request.amountMinor = 1;
    shop.request.tickedIds.push(BREAD);
    await submitter.retry();
    const [a, b] = ledger.state.calls;
    assert.deepEqual(b.body, a.body);
    assert.equal(b.body.amountMinor, 18450);
  });

  test("never landed and the list moved meanwhile: not recorded, let go; the next shop is a new operation", async () => {
    const { ledger, made, submitter, shop } = setup();
    ledger.state.script.push({ before: "network" });
    await submitter.submit(shop);
    ledger.state.version += 1; // someone else's change
    assert.deepEqual(await submitter.retry(), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);

    const fresh = shopFor({}, context({ detail: detail({ version: V + 1 }) }));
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
      const { ledger, submitter, shop } = setup();
      ledger.state.script.push(reply);
      const result = await submitter.submit(shop);
      assert.equal(result.kind, "uncertain", JSON.stringify(reply));
      assert.equal(submitter.pending, shop);
      assert.equal((await submitter.retry()).kind, "done");
      assert.equal(new Set(ledger.state.calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
    }
  });

  test("offline while one is pending: the retry waits, still kept", async () => {
    const { ledger, net, submitter, shop } = setup();
    ledger.state.script.push({ before: "network" });
    await submitter.submit(shop);
    net.online = false;
    assert.equal((await submitter.retry()).kind, "offline");
    assert.equal(ledger.state.calls.length, 1);
    assert.equal(submitter.pending, shop);
  });

  test("nothing pending: a retry is a mistake", () => {
    assert.throws(() => setup().submitter.retry(), /no shop waiting/);
  });
});

describe("definite answers", () => {
  test("the list changed first: not recorded, nothing kept", async () => {
    const { ledger, submitter, shop } = setup();
    ledger.state.version += 1;
    assert.deepEqual(await submitter.submit(shop), { kind: "stale", message: MESSAGES.stale });
    assert.equal(submitter.pending, null);
    assert.equal(ledger.state.applied.length, 0);
  });

  test("removed from the group or the list gone: gone, nothing kept", async () => {
    for (const status of [403, 404]) {
      const { ledger, submitter, shop } = setup();
      ledger.state.script.push({ status, error: problem(status, status === 403 ? "forbidden" : "not_found") });
      assert.deepEqual(await submitter.submit(shop), { kind: "gone" });
      assert.equal(submitter.pending, null);
    }
  });

  test("refused: the ledger's reason, nothing kept", async () => {
    const { ledger, submitter, shop } = setup();
    const reason = "Only the pot's holder can pay from it, up to what it holds.";
    ledger.state.script.push({ status: 400, error: problem(400, "validation_failed", reason) });
    assert.deepEqual(await submitter.submit(shop), { kind: "refused", message: reason });
    assert.equal(submitter.pending, null);
    await turn();
    assert.equal(ledger.state.applied.length, 0);
  });
});

describe("across screens and accounts", () => {
  test("a landed shop whose reply was lost stays its screen's own, and no other screen or account can record it again", async () => {
    const alice = setup();
    alice.ledger.state.script.push({ after: "network" });
    assert.equal((await alice.submitter.submit(alice.shop)).kind, "uncertain");
    assert.equal(alice.ledger.state.applied.length, 1, "it landed");

    // The next account (or this list opened again) starts with nothing pending: it can't resend what it never sent.
    const bob = setup(alice.ledger);
    assert.equal(bob.submitter.pending, null);
    assert.throws(() => bob.submitter.retry(), /no shop waiting/);
    // Even the very same review, under its own new operation ID, is checked against the list it saw, so it's never recorded twice.
    assert.deepEqual(await bob.submitter.submit(alice.shop), { kind: "stale", message: MESSAGES.stale });
    assert.notEqual(bob.made[0], alice.made[0]);
    assert.equal(alice.ledger.state.applied.length, 1);
    // Read afresh, the list has nothing ticked left to record.
    const after = context({ detail: detail({ version: V + 1, items: [item(BREAD, "Bread", 0, false, null)] }) });
    assert.deepEqual(review(after, draft(), money), { error: MESSAGES.nothing });

    // The first screen's retry is still its own frozen request, and gets the ledger's stored answer.
    const again = await alice.submitter.retry();
    assert.equal(again.kind, "done");
    assert.equal(again.detail.version, V + 1);
    const sent = alice.ledger.state.calls.filter((c) => c.headers["Idempotency-Key"] === alice.made[0]);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].body, sent[0].body);
    assert.equal(alice.ledger.state.applied.length, 1);
    assert.equal(bob.submitter.pending, null);
  });
});
