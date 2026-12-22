import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  cleanPlans, createFeedLoader, createPlanReactions, dueText, FEED_MESSAGES, feedRow, findRow, keyOf, localDay, moneyText, nextUpItems,
  percentOf, planFeed, potProgress, reactionFor, reactionTiming, withConfirmed,
} from "../src/plans/planFeed.ts";
import { budgetMood, createGoalMarks, createTickMoments, momentTiming, PEEK_PERCENT } from "../src/plans/planMomentsModel.ts";

// Plain `node --test` (Node 24 strips the types): the real Plans feed model, with money and storage passed in.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [FLAT, TRIP] = [0xa1, 0xa2].map(id);
const [POWER, CAPE, SHOP, FOOD, RENT] = [0xb1, 0xb2, 0xb3, 0xb4, 0xb5].map(id);
const ME = id(0xc1);
const TODAY = "2026-12-21"; // a Monday

/** @kitty/money's formatMoney as far as this needs: each currency's own minor units, and a throw for one it doesn't know. */
const EXP = { ZAR: 2, USD: 2, JPY: 0 };
const money = {
  format(minor, currency) {
    const e = EXP[currency];
    if (e === undefined) throw new Error(`Unsupported currency '${currency}'.`);
    if (!Number.isSafeInteger(minor)) throw new Error("Amount must be a safe integer of minor units.");
    return `${currency} ${e ? (minor / 10 ** e).toFixed(e) : minor}`;
  },
};
const deps = { money, today: TODAY };

const resource = (over = {}) => ({
  id: POWER, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const mine = (plan, over = {}) => ({ groupId: FLAT, groupName: "17 Acacia Rd", groupKind: "household", currency: "ZAR", needsYou: false, plan, ...over });

const power = (over = {}) => mine(resource({ claimedBy: ME, dueOn: "2026-12-25", ...over }), { needsYou: true });
const cape = (over = {}, outer = {}) =>
  mine(resource({ id: CAPE, kind: "pot", title: "Cape Town trip", custody: "members", targetMinor: 1200000, usedMinor: 720000, remainingMinor: 480000,
    askPerMemberMinor: 400000, askLeftMinor: 240000, ...over }), { groupId: TRIP, groupName: "Cape crew", needsYou: true, ...outer });
const shop = (over = {}) => mine(resource({ id: SHOP, kind: "list", title: "Shopping", targetMinor: null, remainingMinor: null, itemCount: 9, itemsLeft: 6, ...over }), { needsYou: true });
const food = (over = {}) =>
  mine(resource({ id: FOOD, kind: "budget", title: "Groceries", targetMinor: 300000, usedMinor: 210000, remainingMinor: 90000, dueOn: "2026-12-01",
    budgetPeriod: "monthly", ...over }));
/** The approved design's four plans, as /me/plans sends them. */
const design = () => [power(), cape(), shop(), food()];

describe("the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/planFeed.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });
});

describe("the feed", () => {
  test("Needs you, then On track, each in the ledger's order: nothing re-sorted or decided again here", () => {
    const later = food({ id: RENT, title: "Rent", dueOn: "2026-12-02" });
    // Not by due date, not by group, not by title: as sent.
    const sent = [cape(), shop(), power(), later, food()];
    const feed = planFeed(sent, deps);
    assert.deepEqual(feed.needsYou.map((r) => r.title), ["Cape Town trip", "Shopping", "Electricity"]);
    assert.deepEqual(feed.onTrack.map((r) => r.title), ["Rent", "Groceries"]);
    // The ledger's needsYou stands, even where the figures might say otherwise.
    const flipped = planFeed([mine(resource({ remainingMinor: 0 }), { needsYou: true }), cape({}, { needsYou: false })], deps);
    assert.deepEqual([flipped.needsYou.length, flipped.onTrack[0].title], [1, "Cape Town trip"]);
  });

  test("the approved design's rows", () => {
    const feed = planFeed(design(), deps);
    const shown = [...feed.needsYou, ...feed.onTrack].map((r) => [r.title, r.subtitle, r.amount, r.note]);
    assert.deepEqual(shown, [
      ["Electricity", "17 Acacia Rd", "ZAR 1240.00", "Claimed · Fri"],
      ["Cape Town trip", "ZAR 7200.00 of ZAR 12000.00", "ZAR 2400.00", "Your part left"],
      ["Shopping", "17 Acacia Rd", "6 items", "Open list"],
      ["Groceries", "17 Acacia Rd · This month", "ZAR 900.00", "Left of ZAR 3000.00"],
    ]);
    assert.deepEqual(feed.needsYou[1].progress, { fraction: 0.6, percent: 60 });
    assert.deepEqual(feed.needsYou.map((r) => [r.groupId, r.planId, r.kind, r.key]), [
      [FLAT, POWER, "bill", `${FLAT}:${POWER}`], [TRIP, CAPE, "pot", `${TRIP}:${CAPE}`], [FLAT, SHOP, "list", `${FLAT}:${SHOP}`],
    ]);
  });

  test("each row reads out as one: what, where, how far, how much and what it means", () => {
    const feed = planFeed(design(), deps);
    assert.deepEqual([...feed.needsYou, ...feed.onTrack].map((r) => r.label), [
      "Electricity, 17 Acacia Rd, ZAR 1240.00, Claimed · Fri",
      "Cape Town trip, Cape crew, ZAR 7200.00 of ZAR 12000.00, 60% funded, ZAR 2400.00, Your part left",
      "Shopping, 17 Acacia Rd, 6 items, Open list",
      "Groceries, 17 Acacia Rd · This month, ZAR 900.00, Left of ZAR 3000.00",
    ]);
  });

  test("nothing usable, or the same plan twice, is left out; the input is never changed", () => {
    const sent = Object.freeze([power(), null, 7, { groupId: FLAT }, mine({ ...resource(), id: "" }), mine(resource({ usedMinor: 1.5 })), power(), shop()]);
    assert.deepEqual(cleanPlans(sent).map((p) => p.plan.title), ["Electricity", "Shopping"]);
    assert.deepEqual(cleanPlans("nope"), []);
    assert.equal(sent.length, 8);
    assert.equal(planFeed(sent, deps).needsYou.length, 2);
  });

  test("an untitled plan still has a name", () => {
    assert.equal(feedRow(mine(resource({ title: "  " })), deps).title, "Untitled plan");
  });
});

describe("money", () => {
  test("each plan in its own group's currency and minor units, never converted or added up", () => {
    const yen = cape({ targetMinor: 90000, usedMinor: 45000, remainingMinor: 45000, askLeftMinor: 15000 }, { currency: "JPY", groupId: id(0xa3) });
    const feed = planFeed([cape(), yen], deps);
    assert.deepEqual(feed.needsYou.map((r) => [r.subtitle, r.amount]), [
      ["ZAR 7200.00 of ZAR 12000.00", "ZAR 2400.00"],
      ["JPY 45000 of JPY 90000", "JPY 15000"],
    ]);
  });

  test("a currency the app can't show, or an amount that isn't whole minor units, shows no amount and never throws", () => {
    assert.equal(moneyText(124000, "XXX", money), null);
    for (const bad of [1.5, Number.NaN, 2 ** 53, null, undefined, "100"]) assert.equal(moneyText(bad, "ZAR", money), null, String(bad));
    const odd = feedRow({ ...power(), currency: "XXX" }, deps);
    assert.deepEqual([odd.amount, odd.note], [null, "Claimed · Fri"]);
    const pot = feedRow({ ...cape(), currency: "XXX" }, deps);
    assert.deepEqual([pot.subtitle, pot.amount, pot.progress.percent], ["Cape crew", null, 60], "the bar still shows how far it got");
  });

  test("percent funded is whole and never rounded up to 100 before the goal is met, however big the amounts", () => {
    assert.equal(percentOf(720000, 1200000), 60);
    assert.equal(percentOf(29, 100), 29, "no floating point drift");
    assert.equal(percentOf(9999, 10000), 99);
    assert.equal(percentOf(10000, 10000), 100);
    assert.equal(percentOf(15000, 10000), 100);
    assert.equal(percentOf(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER), 99);
    assert.deepEqual([percentOf(0, 100), percentOf(-5, 100), percentOf(5, 0), percentOf(1.5, 10)], [0, 0, 0, 0]);
  });
});

describe("bills", () => {
  const note = (over, today = TODAY) => feedRow(mine(resource(over)), { money, today }).note;

  test("when they're due: overdue, today, tomorrow, a weekday this week, else the date", () => {
    assert.deepEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-25", "2026-12-27", "2026-12-28", "2027-01-05"].map((d) => dueText(d, TODAY)),
      ["overdue", "today", "tomorrow", "Fri", "Sun", "28 Dec", "5 Jan 2027"]);
    assert.deepEqual([dueText(null, TODAY), dueText("soon", TODAY), dueText("2026-12-25", "")], [null, null, null]);
  });

  test("claimed by someone, estimated, unclaimed or overdue", () => {
    assert.equal(note({ dueOn: "2026-12-25", claimedBy: ME }), "Claimed · Fri");
    assert.equal(note({ dueOn: "2026-12-21", claimedBy: ME }), "Claimed · Today");
    assert.equal(note({ dueOn: "2026-12-25" }), "Due Fri");
    assert.equal(note({ dueOn: "2026-12-19" }), "Overdue");
    assert.equal(note({ dueOn: "2026-12-25", estimated: true, remainingMinor: 0 }), "Estimate · Due Fri");
    assert.equal(note({ dueOn: null }), null);
  });

  test("what's left to pay, or the bill's amount once paid", () => {
    const part = feedRow(mine(resource({ usedMinor: 24000, remainingMinor: 100000 })), deps);
    assert.equal(part.amount, "ZAR 1000.00");
    const paid = feedRow(mine(resource({ usedMinor: 124000, remainingMinor: 0, claimedBy: ME, dueOn: "2026-12-25" })), deps);
    assert.deepEqual([paid.amount, paid.note], ["ZAR 1240.00", "Paid"]);
  });
});

describe("pots", () => {
  test("my part left, then what's to go, then the goal reached", () => {
    const left = feedRow(cape(), deps);
    assert.deepEqual([left.amount, left.note], ["ZAR 2400.00", "Your part left"]);
    const met = feedRow(cape({ askLeftMinor: 0 }), deps);
    assert.deepEqual([met.amount, met.note], ["ZAR 4800.00", "To go"]);
    const full = feedRow(cape({ usedMinor: 1300000, remainingMinor: 0, askLeftMinor: 0 }), deps);
    assert.deepEqual([full.amount, full.note, full.progress], ["ZAR 13000.00", "Goal reached", { fraction: 1, percent: 100 }]);
  });

  test("a pot with no goal shows what's in it, with no bar", () => {
    const kitty = feedRow(cape({ targetMinor: null, remainingMinor: null, askPerMemberMinor: null, askLeftMinor: null, usedMinor: 50000 }), deps);
    assert.deepEqual([kitty.subtitle, kitty.amount, kitty.note, kitty.progress], ["Cape crew", "ZAR 500.00", "In the pot", null]);
    const asked = feedRow(cape({ targetMinor: null, remainingMinor: null, askLeftMinor: 1000, usedMinor: 50000 }), deps);
    assert.deepEqual([asked.amount, asked.note, asked.progress], ["ZAR 10.00", "Your part left", null]);
  });

  /** A pot Bob keeps toward R12000: R3000 put in, R500 of it spent, as the ledger reads it (R2500 held, R9000 to go). */
  const held = (over = {}, outer = {}) =>
    cape({ custody: "holder", holderId: id(0xc2), usedMinor: 250000, remainingMinor: 900000, askPerMemberMinor: null, askLeftMinor: null, ...over }, { needsYou: false, ...outer });

  test("a pot one holder keeps: funded by what was put in, net of refunds, as the ledger's to go says; what's held after spending apart", () => {
    const row = feedRow(held(), deps);
    assert.deepEqual([row.subtitle, row.amount, row.note], ["ZAR 3000.00 of ZAR 12000.00 · ZAR 2500.00 held", "ZAR 9000.00", "To go"]);
    assert.deepEqual(row.progress, { fraction: 0.25, percent: 25 });
    assert.equal(row.label, "Cape Town trip, Cape crew, ZAR 3000.00 of ZAR 12000.00 · ZAR 2500.00 held, 25% funded, ZAR 9000.00, To go");
    assert.doesNotMatch(row.label, /20% funded/);
    // Nothing spent: no held figure apart; the goal reached by money put in, even with some of it spent since.
    assert.equal(feedRow(held({ usedMinor: 300000 }), deps).subtitle, "ZAR 3000.00 of ZAR 12000.00");
    const met = feedRow(held({ usedMinor: 1100000, remainingMinor: 0 }), deps);
    assert.deepEqual([met.subtitle, met.amount, met.note, met.progress.percent], ["ZAR 12000.00 of ZAR 12000.00 · ZAR 11000.00 held", "ZAR 12000.00", "Goal reached", 100]);
  });

  test("an ask still says my part left, with the same funded figure", () => {
    const row = feedRow(held({ askPerMemberMinor: 400000, askLeftMinor: 100000 }, { needsYou: true }), deps);
    assert.deepEqual([row.amount, row.note, row.progress.percent], ["ZAR 1000.00", "Your part left", 25]);
    assert.deepEqual(nextUpItems(planFeed([held({ askPerMemberMinor: 400000, askLeftMinor: 100000 }, { needsYou: true })], deps))[0].detail, "Your part left");
  });

  test("potProgress: each custody, no goal, and figures that can't be the ledger's count only what's held", () => {
    const of = (over) => potProgress({ kind: "pot", targetMinor: 1200000, usedMinor: 250000, remainingMinor: 900000, custody: "holder", ...over });
    assert.deepEqual(of(), { target: 1200000, funded: 300000, held: 250000, fraction: 0.25, percent: 25 });
    assert.deepEqual(of({ custody: "members", usedMinor: 300000 }), { target: 1200000, funded: 300000, held: 300000, fraction: 0.25, percent: 25 });
    assert.equal(of({ custody: "members" }).funded, 250000, "a pot each keeps counts what's held, whatever else is said");
    assert.equal(of({ remainingMinor: null }).funded, 250000, "no to go: only what's held");
    assert.equal(of({ remainingMinor: 1.5 }).funded, 250000);
    assert.equal(of({ remainingMinor: 1000000 }).funded, 250000, "less put in than is held can't be: only what's held");
    assert.deepEqual([of({ remainingMinor: -5000 }).percent, of({ remainingMinor: -5000 }).fraction], [100, 1], "past the goal is full, never more");
    assert.equal(of({ usedMinor: Number.NaN, remainingMinor: 1200000 }).held, 0);
    for (const over of [{ targetMinor: null }, { targetMinor: 0 }, { targetMinor: -1 }, { kind: "bill" }]) assert.equal(of(over), null, JSON.stringify(over));
  });
});

describe("budgets and lists", () => {
  test("a budget: what's left of it this month or until its end, or how far over", () => {
    const until = feedRow(food({ budgetPeriod: "until", budgetEndsOn: "2027-01-10" }), deps);
    assert.equal(until.subtitle, "17 Acacia Rd · Until 10 Jan 2027");
    const over = feedRow(food({ usedMinor: 345000, remainingMinor: -45000 }), deps);
    assert.deepEqual([over.amount, over.note], ["ZAR 450.00", "Over ZAR 3000.00"]);
    const open = feedRow(food({ targetMinor: null, remainingMinor: null }), deps);
    assert.deepEqual([open.amount, open.note], ["ZAR 2100.00", "Spent"]);
  });

  test("a list: how many items are left to get, never money", () => {
    assert.deepEqual(["6 items", "1 item", "All got", null], [6, 1, 0, null].map((n) => feedRow(shop({ itemsLeft: n }), deps).amount));
    assert.equal(feedRow(shop(), deps).progress, null);
  });
});

describe("Home's Next up and targets", () => {
  test("only what needs me, in order, opened by its key, with an amount only where there is one", () => {
    const items = nextUpItems(planFeed([...design(), shop({ id: RENT, itemsLeft: null })], deps));
    assert.deepEqual(items, [
      { id: `${FLAT}:${POWER}`, kind: "bill", groupName: "17 Acacia Rd", title: "Electricity", detail: "Claimed · Fri", amountLabel: "ZAR 1240.00" },
      { id: `${TRIP}:${CAPE}`, kind: "pot", groupName: "Cape crew", title: "Cape Town trip", detail: "Your part left", amountLabel: "ZAR 2400.00" },
      { id: `${FLAT}:${SHOP}`, kind: "list", groupName: "17 Acacia Rd", title: "Shopping", detail: "Open list", amountLabel: "6 items" },
      { id: `${FLAT}:${RENT}`, kind: "list", groupName: "17 Acacia Rd", title: "Shopping", detail: "Open list" },
    ]);
  });

  test("never an On track plan; the same plan ID in two groups is two items, each opening only its own group's plan", () => {
    const flatPower = mine(resource({ title: "Flat power" }), { needsYou: true });
    const tripPower = mine(resource({ title: "Trip power" }), { groupId: TRIP, groupName: "Cape crew", needsYou: true });
    // On track first and in between, and the Flat's bill sent twice: as the ledger sent it, first copy kept.
    const feed = planFeed([food(), tripPower, food({ id: RENT, title: "Rent" }), flatPower, cape(), { ...flatPower, plan: { ...flatPower.plan, title: "Again" } }], deps);
    const items = nextUpItems(feed);
    assert.deepEqual(items.map((i) => [i.id, i.title]), [[`${TRIP}:${POWER}`, "Trip power"], [`${FLAT}:${POWER}`, "Flat power"], [`${TRIP}:${CAPE}`, "Cape Town trip"]]);
    // What Home opens for each: the row with that id, never another group's plan of the same ID.
    assert.deepEqual(items.map((i) => feed.needsYou.find((r) => r.key === i.id)).map((r) => [r.groupId, r.planId]), [[TRIP, POWER], [FLAT, POWER], [TRIP, CAPE]]);
    assert.deepEqual(nextUpItems(planFeed([food(), food({ id: RENT })], deps)), [], "nothing needs me: nothing next");
  });

  test("a plan with nothing more to say doesn't say its group twice", () => {
    const quiet = mine(resource({ id: RENT, title: "Rent" }), { needsYou: true }); // unclaimed, no due date, not an estimate
    const unknown = mine(resource({ id: SHOP, kind: "chore", title: "Bins" }), { needsYou: true });
    const odd = cape({}, { currency: "XXX" }); // no goal to show: the subtitle is just the group, but the note still says
    assert.deepEqual(nextUpItems(planFeed([quiet, unknown, odd, { ...food(), needsYou: true }], deps)).map((i) => [i.groupName, i.detail]), [
      ["17 Acacia Rd", ""], ["17 Acacia Rd", ""], ["Cape crew", "Your part left"], ["17 Acacia Rd", "Left of ZAR 3000.00"],
    ]);
  });

  test("a target is found by group and plan together", () => {
    const feed = planFeed(design(), deps);
    assert.equal(findRow(feed, FLAT, FOOD).title, "Groceries");
    assert.equal(findRow(feed, TRIP, FOOD), null, "the right plan in the wrong group isn't it");
    assert.equal(keyOf(FLAT, FOOD), `${FLAT}:${FOOD}`);
  });

  test("a confirmed plan replaces only its own row, and the ledger's needsYou stays", () => {
    const plans = design();
    const after = withConfirmed(plans, TRIP, { ...cape().plan, usedMinor: 900000, askLeftMinor: 60000 });
    assert.equal(after[1].plan.usedMinor, 900000);
    assert.equal(after[1].needsYou, true);
    assert.equal(after[0], plans[0]);
    assert.equal(withConfirmed(plans, FLAT, { ...cape().plan, usedMinor: 1 })[1].plan.usedMinor, 720000, "another group's plan of that ID isn't it");
  });

  test("the phone's date as the ledger writes dates", () => {
    assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  });
});

describe("loading", () => {
  /** One account's copy on the phone, recording what's written. */
  function phone(copy = null) {
    const state = { copy, writes: [], failWrite: false };
    return {
      state,
      store: {
        read: async () => state.copy,
        write: async (plans) => {
          if (state.failWrite) throw new Error("disk full");
          state.writes.push(plans);
          state.copy = { data: plans, savedAt: 1000 + state.writes.length };
        },
      },
    };
  }
  const networkDown = () => Object.assign(new Error("Couldn't reach Kitty."), { kind: "network", status: 0 });
  const serverDown = () => Object.assign(new Error("Couldn't update the plan."), { kind: "http", status: 500 });
  const held = () => {
    let release;
    const promise = new Promise((resolve, reject) => (release = { resolve, reject }));
    return { promise, release };
  };

  test("needs a way to read the ledger and the phone", () => {
    assert.throws(() => createFeedLoader(undefined), TypeError);
    assert.throws(() => createFeedLoader({ fetch: async () => [] }), TypeError);
  });

  test("a fresh read is shown and saved for this account", async () => {
    const { state, store } = phone();
    const loader = createFeedLoader({ fetch: async () => [...design(), null], store });
    const outcome = await loader.load();
    assert.equal(outcome.kind, "fresh");
    assert.equal(outcome.plans.length, 4, "only what can be shown");
    assert.deepEqual(state.writes, [outcome.plans]);
  });

  test("no connection: the phone's copy, with when it was saved and no error", async () => {
    const { store } = phone({ data: design(), savedAt: 42 });
    const outcome = await createFeedLoader({ fetch: async () => Promise.reject(networkDown()), store }).load();
    assert.deepEqual([outcome.kind, outcome.savedAt, outcome.error, outcome.plans.length], ["cached", 42, null, 4]);
  });

  test("the ledger failing: the copy, and saying the read failed", async () => {
    const { store } = phone({ data: design(), savedAt: 42 });
    const outcome = await createFeedLoader({ fetch: async () => Promise.reject(serverDown()), store }).load();
    assert.deepEqual([outcome.kind, outcome.error], ["cached", FEED_MESSAGES.failed]);
  });

  test("no copy, or one that isn't a feed: why, and whether it's the connection", async () => {
    for (const copy of [null, { data: { not: "a list" }, savedAt: 1 }, { data: [], savedAt: "yesterday" }]) {
      const { store } = phone(copy);
      assert.deepEqual(await createFeedLoader({ fetch: () => Promise.reject(networkDown()), store }).load(),
        { kind: "failed", error: FEED_MESSAGES.offline, offline: true }, JSON.stringify(copy));
      assert.deepEqual(await createFeedLoader({ fetch: () => Promise.reject(serverDown()), store }).load(),
        { kind: "failed", error: FEED_MESSAGES.failed, offline: false });
      assert.deepEqual(await createFeedLoader({ fetch: () => Promise.reject(new TypeError("boom")), store }).load(),
        { kind: "failed", error: FEED_MESSAGES.failed, offline: false });
    }
    const unreadable = { read: async () => Promise.reject(new Error("corrupt")), write: async () => {} };
    assert.equal((await createFeedLoader({ fetch: () => Promise.reject(networkDown()), store: unreadable }).load()).kind, "failed");
  });

  test("a copy that couldn't be saved doesn't stop a good read", async () => {
    const { state, store } = phone();
    state.failWrite = true;
    const warned = [];
    const outcome = await createFeedLoader({ fetch: async () => design(), store, warn: (m) => warned.push(m) }).load();
    assert.equal(outcome.kind, "fresh");
    assert.deepEqual(warned, ["plans: couldn't save the copy"]);
  });

  test("an older read answering late never shows or saves over a newer one", async () => {
    const { state, store } = phone();
    const first = held();
    const answers = [first.promise, Promise.resolve([food()])];
    const loader = createFeedLoader({ fetch: () => answers.shift(), store });
    const older = loader.load();
    const newer = await loader.load();
    assert.deepEqual(newer.plans.map((p) => p.plan.title), ["Groceries"]);
    first.release.resolve(design());
    assert.equal(await older, null);
    assert.deepEqual(state.writes.map((w) => w.length), [1]);
  });

  test("an older read failing late doesn't put the offline copy over a newer read", async () => {
    const { store } = phone({ data: design(), savedAt: 1 });
    const first = held();
    const answers = [first.promise, Promise.resolve([food()])];
    const loader = createFeedLoader({ fetch: () => answers.shift(), store });
    const older = loader.load();
    await loader.load();
    first.release.reject(networkDown());
    assert.equal(await older, null);
  });

  test("closed (the account changed): a reply still out lands nowhere and is never saved", async () => {
    const { state, store } = phone();
    const reply = held();
    const loader = createFeedLoader({ fetch: () => reply.promise, store });
    const out = loader.load();
    loader.close();
    reply.release.resolve(design());
    assert.equal(await out, null);
    assert.deepEqual(state.writes, []);
  });
});

describe("reactions", () => {
  const signal = (over = {}) => ({
    action: "contribution", user: "alice", groupId: TRIP, operationId: id(0xd1), currency: "ZAR", amountMinor: 180000,
    plan: { ...cape().plan, usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 }, ...over,
  });

  test("a contribution: the pencil draws only the new part of the bar, and says what it did", () => {
    const r = reactionFor(signal(), money);
    assert.deepEqual([r.kind, r.from, r.to, r.celebrate], ["pencil", 0.6, 0.75, false]);
    assert.equal(r.announcement, "ZAR 1800.00 added · Cape Town trip is 75% funded.");
    assert.deepEqual([r.user, r.groupId, r.planId, r.key, r.id], ["alice", TRIP, CAPE, `${TRIP}:${CAPE}`, id(0xd1)]);
    assert.equal(r.plan.usedMinor, 900000, "the ledger's confirmed figures go with it");
  });

  test("reaching the goal is celebrated once: crossing it, not already past it", () => {
    const reach = reactionFor(signal({ amountMinor: 420000, plan: { ...cape().plan, usedMinor: 1200000 } }), money);
    assert.deepEqual([reach.from, reach.to, reach.celebrate], [0.65, 1, true]);
    assert.equal(reach.announcement, "ZAR 4200.00 added · Cape Town trip reached its goal.");
    assert.equal(reactionFor(signal({ amountMinor: 1000, plan: { ...cape().plan, usedMinor: 1300000 } }), money), null, "nothing new to draw");
  });

  test("money added to a pot its holder spent from: the pencil draws from what was put in, never from what's held", () => {
    // R3000 put in, R500 spent, then R1500 more: R4500 of R12000 put in (R4000 held), as the ledger confirms it.
    const plan = { ...cape().plan, custody: "holder", holderId: id(0xc2), usedMinor: 400000, remainingMinor: 750000, askPerMemberMinor: null, askLeftMinor: null };
    const r = reactionFor(signal({ amountMinor: 150000, plan }), money);
    assert.deepEqual([r.from, r.to, r.celebrate], [0.25, 0.375, false]);
    assert.equal(r.announcement, "ZAR 1500.00 added · Cape Town trip is 37% funded.");
    const reach = reactionFor(signal({ amountMinor: 750000, plan: { ...plan, usedMinor: 1150000, remainingMinor: 0 } }), money);
    assert.deepEqual([reach.to, reach.celebrate, reach.announcement], [1, true, "ZAR 7500.00 added · Cape Town trip reached its goal."]);
  });

  test("only a confirmed save of the right kind, with real figures, earns one", () => {
    const bad = [
      signal({ amountMinor: 0 }), signal({ amountMinor: -5 }), signal({ amountMinor: 1.5 }), signal({ currency: "" }), signal({ currency: "XXX" }),
      signal({ plan: { ...cape().plan, kind: "budget" } }), signal({ plan: { ...cape().plan, targetMinor: null } }),
      signal({ plan: { ...cape().plan, usedMinor: Number.NaN } }), signal({ plan: null }), signal({ user: "" }), signal({ operationId: " " }),
      signal({ groupId: undefined }), signal({ action: "refresh" }), null, undefined, "contribution",
    ];
    for (const s of bad) assert.equal(reactionFor(s, money), null, JSON.stringify(s));
  });

  test("a bill paid in full gets its PAID stamp; a part payment or a payment on an estimate rings its bell once instead", () => {
    const paid = (over) => ({ action: "payment", user: "alice", groupId: FLAT, operationId: id(0xd2), plan: resource({ usedMinor: 124000, remainingMinor: 0, ...over }) });
    const r = reactionFor(paid(), money);
    assert.deepEqual([r.kind, r.announcement, r.key], ["check", "Electricity is paid.", `${FLAT}:${POWER}`]);
    const part = reactionFor(paid({ usedMinor: 24000, remainingMinor: 100000 }), money);
    assert.deepEqual([part.kind, part.announcement, part.key], ["ring", "Payment recorded on Electricity.", `${FLAT}:${POWER}`]);
    assert.doesNotMatch(part.announcement, /\d/, "no figure worked out for it");
    assert.equal(reactionFor(paid({ estimated: true }), money).kind, "ring", "an estimate is never stamped paid");
    assert.equal(reactionFor(paid({ remainingMinor: null }), money).kind, "ring", "paid only by the ledger's own figure");
    assert.equal(reactionFor(paid({ kind: "pot" }), money), null);
    assert.equal(reactionFor({ ...paid(), operationId: "" }, money), null);
  });

  test("something added to a list: Kitty scribbles", () => {
    const r = reactionFor({ action: "list-add", user: "alice", groupId: FLAT, operationId: id(0xd3), plan: shop().plan }, money);
    assert.deepEqual([r.kind, r.announcement], ["scribble", "Added to Shopping."]);
    assert.equal(reactionFor({ action: "list-add", user: "alice", groupId: FLAT, operationId: id(0xd3), plan: food().plan }, money), null);
  });

  test("with animations removed nothing moves: the end shows, and a goal's or a bill's still picture stays a moment", () => {
    assert.deepEqual(reactionTiming({ kind: "pencil", celebrate: false }, true), { animate: false, delay: 0, draw: 0, total: 0 });
    assert.deepEqual(reactionTiming({ kind: "pencil", celebrate: true }, true), { animate: false, delay: 0, draw: 0, total: 1200 });
    assert.deepEqual(reactionTiming({ kind: "check" }, true), { animate: false, delay: 0, draw: 0, total: 1200 });
    assert.deepEqual(reactionTiming({ kind: "ring" }, true), { animate: false, delay: 0, draw: 0, total: 1200 }, "the torn stub, still, a moment");
    assert.deepEqual(reactionTiming({ kind: "scribble" }, true), { animate: false, delay: 0, draw: 0, total: 0 });
    // As the design times it: the pencil starts 0.35 s in, draws for 1 s, and the header Kitty is back by 1.65 s.
    assert.deepEqual(reactionTiming({ kind: "pencil", celebrate: false }, false), { animate: true, delay: 350, draw: 1000, total: 1650 });
    assert.deepEqual(reactionTiming({ kind: "ring" }, false), { animate: true, delay: 0, draw: 700, total: 1400 }, "one ring");
    for (const kind of ["pencil", "check", "ring", "scribble"]) {
      const t = reactionTiming({ kind, celebrate: true }, false);
      assert.ok(t.animate && t.delay + t.draw <= t.total, kind);
    }
  });

  describe("the queue", () => {
    const queue = () => createPlanReactions({ money });

    test("needs a way to show money", () => {
      assert.throws(() => createPlanReactions({}), TypeError);
    });

    test("each operation reacts once, however often its reply is reported, and a taken one never comes back", () => {
      const q = queue();
      assert.ok(q.confirm(signal()));
      assert.equal(q.confirm(signal()), null, "the same write's stored answer, reported again");
      assert.equal(q.take("alice").id, id(0xd1));
      assert.equal(q.take("alice"), null);
      assert.equal(q.confirm(signal()), null, "not even after it played");
      assert.equal(q.take("alice"), null);
    });

    test("one at a time, in the order confirmed", () => {
      const q = queue();
      q.confirm(signal());
      q.confirm(signal({ operationId: id(0xd9), amountMinor: 1000, plan: { ...cape().plan, usedMinor: 901000 } }));
      assert.deepEqual([q.take("alice").id, q.take("alice").id, q.take("alice")], [id(0xd1), id(0xd9), null]);
    });

    test("only the account that saved sees it: another account's are dropped, never shown", () => {
      const q = queue();
      q.confirm(signal());
      assert.equal(q.has("bob"), false);
      assert.equal(q.take("bob"), null);
      assert.equal(q.take("alice"), null, "dropped once someone else was signed in");
      q.confirm(signal({ user: "bob" }));
      assert.equal(q.take("bob").user, "bob", "the same operation ID under another account is its own");
      q.confirm(signal({ operationId: id(0xda) }));
      assert.equal(q.take(null), null);
      assert.equal(q.has("alice"), false);
    });

    test("listeners hear confirmed saves, not takes, and can stop listening", () => {
      const q = queue();
      let heard = 0;
      const stop = q.subscribe(() => (heard += 1));
      q.confirm(signal());
      q.confirm(signal()); // a repeat
      q.confirm(signal({ amountMinor: 0, operationId: id(0xdb) })); // earns nothing
      assert.equal(heard, 1);
      q.take("alice");
      assert.equal(heard, 1);
      stop();
      q.confirm(signal({ operationId: id(0xdc), amountMinor: 1000 }));
      assert.equal(heard, 1);
    });

    test("remembers a bounded number of operations", () => {
      const q = createPlanReactions({ money, remember: 2 });
      for (const n of [1, 2, 3]) q.confirm(signal({ operationId: id(0xe0 + n) }));
      while (q.take("alice"));
      assert.ok(q.confirm(signal({ operationId: id(0xe1) })), "the oldest was let go");
      assert.equal(q.confirm(signal({ operationId: id(0xe3) })), null);
    });
  });
});

describe("Kitty's moments (planMomentsModel)", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/planMomentsModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  describe("a budget's Kitty over its tin", () => {
    const budget = (used, remaining = 300000 - used, over = {}) => ({ kind: "budget", targetMinor: 300000, usedMinor: used, remainingMinor: remaining, ...over });

    test("peeks from 90% spent, never rounded up to it; at the limit itself still peeks; past it covers its eyes", () => {
      assert.equal(PEEK_PERCENT, 90);
      assert.equal(budgetMood(budget(0)), null);
      assert.equal(budgetMood(budget(210000)), null, "70%");
      assert.equal(budgetMood(budget(269999)), null, "89.99% is 89%");
      assert.equal(budgetMood(budget(270000)), "peek", "90%");
      assert.equal(budgetMood(budget(299999)), "peek");
      assert.equal(budgetMood(budget(300000)), "peek", "exactly at the limit is not over");
      assert.equal(budgetMood(budget(300001)), "cover", "a cent over");
      assert.equal(budgetMood(budget(345000)), "cover");
    });

    test("read from the ledger's own left figure, as the feed reads it, else the limit less what's spent", () => {
      assert.equal(budgetMood(budget(100000, -1)), "cover", "the ledger says over, whatever was spent");
      assert.equal(budgetMood(budget(290000, 100000)), null, "the ledger says 2/3 left");
      assert.equal(budgetMood(budget(285000, null)), "peek");
      assert.equal(budgetMood(budget(310000, 1.5)), "cover");
    });

    test("only a budget with a limit; huge figures don't drift", () => {
      for (const over of [{ kind: "pot" }, { kind: "bill" }, { targetMinor: null }, { targetMinor: 0 }, { targetMinor: -5 }, { targetMinor: 1.5 }]) {
        assert.equal(budgetMood(budget(299000, 1000, over)), null, JSON.stringify(over));
      }
      assert.equal(budgetMood(budget(0, null, { usedMinor: Number.NaN })), null);
      const big = Number.MAX_SAFE_INTEGER;
      assert.equal(budgetMood({ kind: "budget", targetMinor: big, usedMinor: 0, remainingMinor: Math.floor(big / 10) + 1 }), null, "just under 90%");
      assert.equal(budgetMood({ kind: "budget", targetMinor: big, usedMinor: 0, remainingMinor: Math.floor(big / 10) }), "peek");
    });
  });

  describe("goal confetti, once per pot", () => {
    /** ./storage's primitives over a Map, a turn late, so unserialised claims would both win. */
    function storage() {
      const data = new Map();
      const turn = () => new Promise((r) => setImmediate(r));
      return {
        data,
        fail: false,
        userPrefix: (user) => `kitty:${user}:`,
        async readJson(key) {
          await turn();
          if (this.fail) throw new Error("disk");
          return data.has(key) ? JSON.parse(data.get(key)) : null;
        },
        async writeJson(key, value) {
          await turn();
          data.set(key, JSON.stringify(value));
        },
      };
    }
    const POT = `${TRIP}:${CAPE}`;

    test("needs the phone's storage", () => {
      assert.throws(() => createGoalMarks({}), TypeError);
    });

    test("the first claim wins, and every one after it, however many at once, doesn't", async () => {
      const store = storage();
      const marks = createGoalMarks({ storage: store });
      assert.deepEqual(await Promise.all([marks.claim("alice", POT), marks.claim("alice", POT), marks.claim("alice", POT)]), [true, false, false]);
      assert.equal(await marks.claim("alice", POT), false);
    });

    test("kept across a restart: a new copy over the same storage remembers", async () => {
      const store = storage();
      assert.equal(await createGoalMarks({ storage: store }).claim("alice", POT), true);
      assert.equal(await createGoalMarks({ storage: store }).claim("alice", POT), false, "after the app opened again");
    });

    test("per account and per pot; only the pot's IDs are kept, under the account's own key: no money, no names", async () => {
      const store = storage();
      const marks = createGoalMarks({ storage: store });
      assert.equal(await marks.claim("alice", POT), true);
      assert.equal(await marks.claim("bob", POT), true, "another account's pot is its own");
      assert.equal(await marks.claim("alice", `${FLAT}:${CAPE}`), true, "the same plan ID in another group is another pot");
      assert.deepEqual([...store.data.keys()].sort(), ["kitty:alice:plan-moments", "kitty:bob:plan-moments"]);
      assert.deepEqual(JSON.parse(store.data.get("kitty:alice:plan-moments")), [POT, `${FLAT}:${CAPE}`]);
    });

    test("storage failing, or nobody signed in: no confetti rather than twice", async () => {
      const store = storage();
      store.fail = true;
      const marks = createGoalMarks({ storage: store });
      assert.equal(await marks.claim("alice", POT), false);
      assert.equal(await marks.claim("", POT), false);
      assert.equal(await marks.claim("alice", " "), false);
      store.fail = false;
      assert.equal(await marks.claim("alice", POT), true, "a later claim still works");
    });

    test("an unreadable record counts as none; the first pot stays remembered after 200 more", async () => {
      const store = storage();
      store.data.set("kitty:alice:plan-moments", JSON.stringify({ not: "a list" }));
      const marks = createGoalMarks({ storage: store });
      assert.equal(await marks.claim("alice", "g:1"), true);
      await marks.claim("alice", "g:2");
      await marks.claim("alice", "g:3");
      for (let n = 4; n <= 201; n++) await marks.claim('alice', 'g:' + n);
      assert.equal(await createGoalMarks({ storage: store }).claim('alice', 'g:1'), false);
    });
  });

  describe("a list tick's paw strike", () => {
    const tick = (over = {}) => ({ user: "alice", groupId: FLAT, planId: SHOP, itemId: id(0xf1), operationId: id(0xf9), ticked: true, ...over });

    test("each confirmed tick strikes once, for whoever listens now; a repeat, an untick or a bad report never does", () => {
      const moments = createTickMoments();
      const heard = [];
      const stop = moments.subscribe((t) => heard.push(t.operationId));
      assert.equal(moments.confirm(tick()), true);
      assert.equal(moments.confirm(tick()), false, "its answer reported again");
      assert.equal(moments.confirm(tick({ operationId: id(0xfa), ticked: false })), false, "unticked: no strike");
      for (const bad of [null, undefined, tick({ user: "" }), tick({ operationId: " " }), tick({ itemId: undefined }), tick({ ticked: "yes" })]) {
        assert.equal(moments.confirm(bad), false, JSON.stringify(bad));
      }
      assert.deepEqual(heard, [id(0xf9)]);
      stop();
      assert.equal(moments.confirm(tick({ operationId: id(0xfb) })), true);
      assert.deepEqual(heard, [id(0xf9)], "stopped listening: nothing more heard");
    });

    test("nothing waits: a tick confirmed while no list listens never strikes later", () => {
      const moments = createTickMoments();
      moments.confirm(tick());
      const heard = [];
      moments.subscribe((t) => heard.push(t));
      assert.deepEqual(heard, []);
    });

    test("the same operation ID under another account is its own; only so many are remembered", () => {
      const moments = createTickMoments(1);
      assert.equal(moments.confirm(tick()), true);
      assert.equal(moments.confirm(tick({ user: "bob" })), true);
      assert.equal(moments.confirm(tick()), true, "the oldest was let go");
    });
  });

  test("with animations removed nothing moves: no strike or confetti to draw, and the caught slip holds a moment", () => {
    assert.deepEqual(momentTiming("strike", true), { animate: false, draw: 0, total: 0 });
    assert.deepEqual(momentTiming("confetti", true), { animate: false, draw: 0, total: 0 });
    assert.deepEqual(momentTiming("crumple", true), { animate: false, draw: 0, total: 1200 });
    for (const kind of ["strike", "crumple", "confetti"]) {
      const t = momentTiming(kind, false);
      assert.ok(t.animate && t.draw > 0 && t.draw <= t.total && t.total <= 1500, kind);
    }
  });
});
