import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import {
  blocked, checkoutContext, createCheckoutSubmitter, MESSAGES, newDraft, review, stale, withScan,
} from "../src/plans/listCheckoutModel.ts";

// Plain `node --test` (Node 24 strips the types): the real checkout model, over the real typed plan client, against a stub ledger.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const P = id(0xb1);
const [MILK, EGGS, BREAD] = [0xc1, 0xc2, 0xc3].map(id);
const [ME, BOB, CAT] = [0xd1, 0xd2, 0xd3].map(id);
const [POT, THEIRS, SAVINGS, SHUT, EMPTY] = [0xe1, 0xe2, 0xe3, 0xe4, 0xe5].map(id);
const V = 7;
const DAY = "2026-12-05";

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** @kitty/money's three calls, for rand only: what the model is given, so its arithmetic is the model's own. */
const money = {
  parse(text, currency) {
    assert.equal(currency, "ZAR");
    const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim());
    return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
  },
  format: (minor, currency) => `${currency === "ZAR" ? "R" : currency} ${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`,
  box: (minor) => `${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`,
};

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

describe("sending", () => {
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
