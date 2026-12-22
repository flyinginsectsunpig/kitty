import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { detailContext, detailView } from "../src/plans/planActions.ts";
import { POT_PEOPLE_MESSAGES, potPeople } from "../src/plans/potPeopleModel.ts";

// Plain `node --test` (Node 24 strips the types): who put what into a pot, from plan details shaped as Kitty.Ledger's
// PlanResources answers them, by PlanWriter's rules (Credited, HeldBy, Amounts).

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const [POT, BILL, BUDGET, OTHER_POT] = [0xb1, 0xb2, 0xb3, 0xb5].map(id);
const [ME, BOB, CAT, GONE] = [0xd1, 0xd2, 0xd3, 0xd4].map(id);
const TODAY = "2026-12-21";

const money = {
  format(minor, currency) {
    if (currency === "ZAR") return `R ${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`;
    throw new Error(`Unsupported currency '${currency}'.`);
  },
};

const pot = (over = {}) => ({
  id: POT, kind: "pot", title: "Cape Town trip", category: "travel", targetMinor: 1200000, usedMinor: 0, remainingMinor: 1200000, dueOn: null,
  monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: "members", pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
/** A pot Bob keeps, asking R3000 of each person. */
const held = (over = {}) => pot({ custody: "holder", holderId: BOB, askPerMemberMinor: 300000, askLeftMinor: 300000, ...over });
let events = 0x900;
const event = (over = {}) => ({ id: id(events++), itemId: POT, action: "contribute", actorId: ME, amountMinor: 1000, date: "2026-12-05", sourceId: null,
  reversed: false, note: "", memberId: null, listItemId: null, ...over });
const member = (memberId, displayName) => ({ id: memberId, displayName, userId: memberId, isPlaceholder: false, paymentDetails: null });
const group = (members = [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat")]) => ({
  id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: "standard", coordinatorMemberId: null, members,
});
/** Plan details as the ledger lists them: `oldestFirst` is reversed into its newest-first order. */
const context = (plan, oldestFirst = [], { members, currency = "ZAR" } = {}) => {
  const ctx = detailContext(G, { version: 7, currency, month: "2026-12", meId: ME, missingRates: 0, activity: [...oldestFirst].reverse(), plan, items: null },
    { ...group(members), baseCurrency: currency });
  assert.ok(!("problem" in ctx), `no context: ${ctx.problem}`);
  return ctx;
};
const peopleOf = (view) => view.people.map((p) => [p.name, ...p.lines]);
const summaryOf = (view) => view.summary.map((f) => [f.label, f.value]);
const WITHHELD = { kind: "withheld", message: POT_PEOPLE_MESSAGES.withheld };

describe("a pot one holder keeps", () => {
  /**
   * Bob keeps it. I put in R3000 (and a R400 deposit I reversed), Cat R2000 and was refunded R500, someone since removed
   * R500, Bob R1000; Bob spent R800. Cat's first pledge was replaced. In: 6500 - 500 - 800 = 5200; to go: 12000 - 6000.
   */
  const history = () => {
    const reversed = event({ action: "deposit", actorId: ME, amountMinor: 40000, memberId: BOB, reversed: true });
    const replaced = event({ action: "pledge", actorId: CAT, amountMinor: 100000, reversed: true });
    return [
      event({ action: "collection", actorId: ME, amountMinor: 0, memberId: BOB }),
      event({ action: "deposit", actorId: ME, amountMinor: 300000, memberId: BOB }),
      event({ action: "deposit", actorId: CAT, amountMinor: 200000, memberId: BOB }),
      event({ action: "deposit", actorId: GONE, amountMinor: 50000, memberId: BOB }),
      event({ action: "deposit", actorId: BOB, amountMinor: 100000, memberId: BOB }),
      reversed,
      event({ action: "reverse", actorId: ME, amountMinor: 0, sourceId: reversed.id }),
      event({ action: "refund", actorId: BOB, amountMinor: 50000, memberId: CAT }),
      event({ action: "spend", actorId: BOB, amountMinor: 80000, sourceId: id(0xe1) }),
      replaced,
      event({ action: "pledge", actorId: CAT, amountMinor: 150000, sourceId: replaced.id }),
      event({ action: "pledge", actorId: ME, amountMinor: 20000 }),
      event({ action: "rename", actorId: ME, amountMinor: 0 }),
    ];
  };
  const plan = (over = {}) => held({ usedMinor: 520000, remainingMinor: 600000, pledgedMinor: 170000, askLeftMinor: 0, ...over });

  test("exact sums down to what Bob holds, and each person's net in, pledges apart, and what's still asked of them", () => {
    const view = potPeople(context(plan(), history()), money);
    assert.equal(view.kind, "breakdown");
    assert.equal(view.custody, "holder");
    assert.equal(view.note, null);
    assert.deepEqual(summaryOf(view), [
      ["Put in by everyone", "R 6500,00"], ["Refunded", "R 500,00"], ["Spent from it", "R 800,00"], ["Held now, by Bob", "R 5200,00"],
    ]);
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 3000,00", "Pledged R 200,00: a promise, not money in the pot", "All of the R 3000,00 asked is in"],
      ["Bob", "Put in R 1000,00", "Spent R 800,00 from it", "Holds the R 5200,00 in the pot", "R 2000,00 of the R 3000,00 asked still to put in"],
      ["Cat", "Put in R 2000,00, R 500,00 refunded: R 1500,00 net", "Pledged R 1500,00: a promise, not money in the pot",
        "R 1500,00 of the R 3000,00 asked still to put in"],
      [POT_PEOPLE_MESSAGES.former, "Put in R 500,00"],
    ]);
    assert.equal(view.people[2].label,
      "Cat: Put in R 2000,00, R 500,00 refunded: R 1500,00 net. Pledged R 1500,00: a promise, not money in the pot. R 1500,00 of the R 3000,00 asked still to put in.");
    assert.deepEqual(view.people.map((p) => [p.id, p.former]), [[ME, false], [BOB, false], [CAT, false], [GONE, true]]);
  });

  test("a refund comes off its recipient's money in, never the holder who paid it; reversing it gives the credit back", () => {
    const refund = event({ action: "refund", actorId: BOB, amountMinor: 50000, memberId: CAT });
    const base = [event({ action: "deposit", actorId: CAT, amountMinor: 200000, memberId: BOB }), refund];
    const view = potPeople(context(held({ usedMinor: 150000, remainingMinor: 1050000, askLeftMinor: 300000 }), base), money);
    assert.deepEqual(peopleOf(view).slice(1), [
      ["Bob", "Holds the R 1500,00 in the pot", "R 3000,00 of the R 3000,00 asked still to put in"],
      ["Cat", "Put in R 2000,00, R 500,00 refunded: R 1500,00 net", "R 1500,00 of the R 3000,00 asked still to put in"],
    ]);
    const undone = [base[0], { ...refund, reversed: true }, event({ action: "reverse", actorId: BOB, amountMinor: 0, sourceId: refund.id })];
    const again = potPeople(context(held({ usedMinor: 200000, remainingMinor: 1000000, askLeftMinor: 300000 }), undone), money);
    assert.deepEqual(summaryOf(again), [["Put in by everyone", "R 2000,00"], ["Held now, by Bob", "R 2000,00"]]);
    assert.deepEqual(peopleOf(again)[2], ["Cat", "Put in R 2000,00", "R 1000,00 of the R 3000,00 asked still to put in"]);
  });

  test("kept by me, with no goal: held by you, and my ask left agrees with the ledger's", () => {
    const view = potPeople(context(held({ holderId: ME, targetMinor: null, remainingMinor: null, usedMinor: 120000, askLeftMinor: 180000 }),
      [event({ action: "deposit", actorId: ME, amountMinor: 120000, memberId: ME })]), money);
    assert.deepEqual(summaryOf(view), [["Put in by everyone", "R 1200,00"], ["Held now, by you", "R 1200,00"]]);
    assert.deepEqual(peopleOf(view)[0], ["You", "Put in R 1200,00", "Holds the R 1200,00 in the pot", "R 1800,00 of the R 3000,00 asked still to put in"]);
  });

  test("a holder no longer in the group is said as a former member, never guessed at", () => {
    const view = potPeople(context(held({ holderId: GONE, askPerMemberMinor: null, askLeftMinor: null, usedMinor: 1000, remainingMinor: 1199000 }),
      [event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: GONE })]), money);
    assert.deepEqual(summaryOf(view).at(-1), ["Held now, by a former member", "R 10,00"]);
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 10,00"], ["Bob", "Nothing put in yet"], ["Cat", "Nothing put in yet"], [POT_PEOPLE_MESSAGES.former, "Holds the R 10,00 in the pot"],
    ]);
  });
});

describe("a pot each person keeps their own part of", () => {
  test("each person's net in, spending and what they hold, summing to what's in; an ask isn't broken down", () => {
    const view = potPeople(context(pot({ usedMinor: 640000, remainingMinor: 560000, askPerMemberMinor: 100000, askLeftMinor: 100000 }), [
      event({ action: "goal", actorId: ME, amountMinor: 0 }),
      event({ action: "contribute", actorId: ME, amountMinor: 500000 }),
      event({ action: "contribute", actorId: BOB, amountMinor: 300000 }),
      event({ action: "withdraw", actorId: BOB, amountMinor: 100000 }),
      event({ action: "spend", actorId: ME, amountMinor: 60000 }),
      event({ action: "contribute", actorId: CAT, amountMinor: 7000, reversed: true }),
    ]), money);
    assert.equal(view.custody, "members");
    assert.deepEqual(summaryOf(view), [
      ["Put in by everyone", "R 8000,00"], ["Taken out", "R 1000,00"], ["Spent from it", "R 600,00"], ["Held now, by whoever put it in", "R 6400,00"],
    ]);
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 5000,00", "Spent R 600,00 from it", "Holds R 4400,00 of the pot's money"],
      ["Bob", "Put in R 3000,00, took out R 1000,00: R 2000,00 net", "Holds R 2000,00 of the pot's money"],
      ["Cat", "Nothing put in yet"],
    ]);
  });

  test("all of it taken out: none held, and a former member's history still counts", () => {
    const view = potPeople(context(pot({ usedMinor: 2000, remainingMinor: 1198000 }), [
      event({ action: "contribute", actorId: ME, amountMinor: 5000 }),
      event({ action: "withdraw", actorId: ME, amountMinor: 5000 }),
      event({ action: "contribute", actorId: GONE, amountMinor: 2000 }),
    ]), money);
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 50,00, took out R 50,00: R 0,00 net", "Holds none of the pot's money now"],
      ["Bob", "Nothing put in yet"], ["Cat", "Nothing put in yet"],
      [POT_PEOPLE_MESSAGES.former, "Put in R 20,00", "Holds R 20,00 of the pot's money"],
    ]);
  });
});

describe("empty and closed", () => {
  test("nothing in yet: said once, nobody listed, no sums", () => {
    assert.deepEqual(potPeople(context(pot()), money), { kind: "breakdown", custody: "members", summary: [], people: [], note: POT_PEOPLE_MESSAGES.empty });
  });

  test("nothing in yet with an ask: everyone's whole ask left, as the ledger says mine is", () => {
    const view = potPeople(context(held(), [event({ action: "collection", actorId: BOB, amountMinor: 0, memberId: BOB })]), money);
    assert.equal(view.note, POT_PEOPLE_MESSAGES.empty);
    assert.deepEqual(view.summary, []);
    assert.deepEqual(peopleOf(view), [
      ["You", "R 3000,00 of the R 3000,00 asked still to put in"],
      ["Bob", "Holds the pot's money: none in it now", "R 3000,00 of the R 3000,00 asked still to put in"],
      ["Cat", "R 3000,00 of the R 3000,00 asked still to put in"],
    ]);
  });

  test("only a pledge: listed, never counted as money in", () => {
    const view = potPeople(context(pot({ pledgedMinor: 5000 }), [event({ action: "pledge", actorId: BOB, amountMinor: 5000 })]), money);
    assert.deepEqual(view.summary, []);
    assert.equal(view.note, POT_PEOPLE_MESSAGES.empty);
    assert.deepEqual(peopleOf(view)[1], ["Bob", "Pledged R 50,00: a promise, not money in the pot"]);
  });

  test("closed: the history stays, and nothing more is asked of anyone", () => {
    const refund = event({ action: "refund", actorId: BOB, amountMinor: 100000, memberId: ME });
    const view = potPeople(context(held({ closed: true, usedMinor: 0, remainingMinor: 1200000, askLeftMinor: 300000 }), [
      event({ action: "deposit", actorId: ME, amountMinor: 100000, memberId: BOB }), refund, event({ action: "cancel", actorId: BOB, amountMinor: 0 }),
    ]), money);
    assert.deepEqual(summaryOf(view), [["Put in by everyone", "R 1000,00"], ["Refunded", "R 1000,00"], ["Held now, by Bob", "R 0,00"]]);
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 1000,00, R 1000,00 refunded: R 0,00 net"], ["Bob", "Holds the pot's money: none in it now"], ["Cat", "Nothing put in yet"],
    ]);
  });
});

describe("withheld rather than invented", () => {
  const one = [event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: BOB })];
  const fine = (over = {}) => held({ usedMinor: 10000, remainingMinor: 1190000, askLeftMinor: 290000, ...over });

  test("the case it's checked against adds up", () => {
    assert.equal(potPeople(context(fine(), one), money).kind, "breakdown");
  });

  test("a history that doesn't reach the ledger's figures: in, pledged, to go or my ask left", () => {
    assert.deepEqual(potPeople(context(pot({ usedMinor: 720000, remainingMinor: 480000 })), money), WITHHELD, "entries missing");
    assert.deepEqual(potPeople(context(fine({ usedMinor: 10001 }), one), money), WITHHELD, "a minor unit more in");
    assert.deepEqual(potPeople(context(fine({ pledgedMinor: 500 }), one), money), WITHHELD, "a pledge not in the history");
    assert.deepEqual(potPeople(context(fine({ remainingMinor: 1189999 }), one), money), WITHHELD, "to go disagrees");
    assert.deepEqual(potPeople(context(fine({ remainingMinor: null }), one), money), WITHHELD, "a goal with nothing to go");
    assert.deepEqual(potPeople(context(fine({ askLeftMinor: 300000 }), one), money), WITHHELD, "my ask left disagrees");
    assert.deepEqual(potPeople(context(fine({ askLeftMinor: null }), one), money), WITHHELD, "an ask with no part left");
  });

  test("entries this pot can't take, or that break its rules", () => {
    const bad = (e, over = {}) => potPeople(context(fine(over), [...one, event(e)]), money);
    assert.deepEqual(bad({ action: "mystery", amountMinor: 0 }), WITHHELD, "an action nobody knows");
    assert.deepEqual(bad({ action: "pay", amountMinor: 0, reversed: true }), WITHHELD, "a bill's entry, even reversed");
    assert.deepEqual(bad({ action: "contribute", amountMinor: 0, reversed: true }), WITHHELD, "savings' entry on a collection");
    assert.deepEqual(bad({ action: "spend", actorId: ME, amountMinor: 1000 }, { usedMinor: 9000 }), WITHHELD, "spent by someone other than the holder");
    assert.deepEqual(bad({ action: "refund", actorId: ME, amountMinor: 1000, memberId: ME }, { usedMinor: 9000, remainingMinor: 1191000 }), WITHHELD,
      "refunded by someone other than the holder");
    assert.deepEqual(bad({ action: "refund", actorId: BOB, amountMinor: 1000, memberId: null }, { usedMinor: 9000, remainingMinor: 1191000 }), WITHHELD,
      "refunded to nobody");
    assert.deepEqual(bad({ action: "refund", actorId: BOB, amountMinor: 20000, memberId: CAT }, { usedMinor: -10000, remainingMinor: 1210000 }), WITHHELD,
      "more refunded than was put in");
    assert.deepEqual(bad({ action: "deposit", actorId: CAT, amountMinor: 1000, memberId: CAT }, { usedMinor: 11000, remainingMinor: 1189000 }), WITHHELD,
      "taken in by someone other than the holder");
    assert.deepEqual(bad({ action: "pledge", amountMinor: 0 }), WITHHELD, "an active pledge of nothing");
    assert.deepEqual(bad({ action: "pledge", amountMinor: 10.5 }, { pledgedMinor: 10.5 }), WITHHELD, "part of a minor unit");
    assert.deepEqual(bad({ action: "pledge", amountMinor: 500, reversed: "no" }, { pledgedMinor: 500 }), WITHHELD, "reversed neither true nor false");
    assert.deepEqual(bad({ action: "pledge", amountMinor: 500, actorId: "" }, { pledgedMinor: 500 }), WITHHELD, "nobody's");
    assert.deepEqual(potPeople(context(pot({ usedMinor: 0 }), [event({ action: "deposit", amountMinor: 0, reversed: true })]), money), WITHHELD,
      "a collection's entry on savings");
  });

  test("a person holding less than nothing in savings, even when the total agrees", () => {
    const view = potPeople(context(pot({ usedMinor: 500, remainingMinor: 1199500 }), [
      event({ action: "contribute", actorId: ME, amountMinor: 1000 }), event({ action: "withdraw", actorId: BOB, amountMinor: 500 }),
    ]), money);
    assert.deepEqual(view, WITHHELD);
  });

  test("a pot of unknown custody, or one holder that names nobody", () => {
    const unknown = { kind: "withheld", message: POT_PEOPLE_MESSAGES.unknown };
    assert.deepEqual(potPeople(context(pot({ custody: null })), money), unknown);
    assert.deepEqual(potPeople(context(pot({ custody: "shared" })), money), unknown);
    assert.deepEqual(potPeople(context(held({ holderId: null })), money), unknown);
  });

  test("another plan's entries are left out, never counted here", () => {
    const view = potPeople(context(fine(), [...one, event({ itemId: OTHER_POT, action: "deposit", actorId: CAT, amountMinor: 99900, memberId: BOB })]), money);
    assert.deepEqual(summaryOf(view), [["Put in by everyone", "R 100,00"], ["Held now, by Bob", "R 100,00"]]);
  });
});

describe("identities and wording", () => {
  test("I'm always You; a long name is kept whole; a blank one is a member, never someone else", () => {
    const long = "Bartholomew Fitzgerald-Montgomery the Third of Upper Walmer";
    const members = [member(BOB, long), member(ME, "Alice"), member(CAT, "  ")];
    const view = potPeople(context(pot({ usedMinor: 3000, remainingMinor: 1197000 }), [
      event({ action: "contribute", actorId: BOB, amountMinor: 1000 }), event({ action: "contribute", actorId: ME, amountMinor: 1000 }),
      event({ action: "contribute", actorId: CAT, amountMinor: 1000 }),
    ], { members }), money);
    assert.deepEqual(view.people.map((p) => p.name), [long, "You", "A member"]);
    assert.equal(view.people[0].label, `${long}: Put in R 10,00. Holds R 10,00 of the pot's money.`);
  });

  test("a currency the app can't show is said in minor units, never guessed at", () => {
    const view = potPeople(context(pot({ usedMinor: 700, remainingMinor: 1199300 }), [event({ amountMinor: 700 })], { currency: "XTS" }), money);
    assert.deepEqual(view.people[0].lines, ["Put in 700 XTS minor units", "Holds 700 XTS minor units of the pot's money"]);
  });

  test("nothing in the pot's own figures changes", () => {
    const ctx = context(held({ usedMinor: 520000, remainingMinor: 680000, askLeftMinor: 300000 }));
    const before = JSON.stringify(ctx);
    assert.deepEqual(potPeople(ctx, money), WITHHELD);
    assert.equal(JSON.stringify(ctx), before);
  });
});

describe("only pots", () => {
  test("a bill and a budget have no breakdown, and say nothing new", () => {
    const bill = pot({ id: BILL, kind: "bill", title: "Electricity", custody: null, targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: "2026-12-24" });
    const budget = pot({ id: BUDGET, kind: "budget", title: "Groceries", custody: null, targetMinor: 300000, usedMinor: 0, remainingMinor: 300000,
      dueOn: "2026-12-01", budgetPeriod: "monthly" });
    for (const plan of [bill, budget]) {
      const ctx = context(plan, [event({ itemId: plan.id, action: "pay", amountMinor: 1000 })]);
      assert.equal(potPeople(ctx, money), null);
      assert.ok(!detailView(ctx, money, TODAY).facts.some((f) => f.label === "Needed by"));
    }
  });
});

describe("a pot's target date", () => {
  const facts = (plan) => detailView(context(plan), money, TODAY).facts.map((f) => [f.label, f.value]);

  test("said after what's to go; passed only while it's short and open", () => {
    assert.deepEqual(facts(pot({ dueOn: "2027-01-10" })).slice(0, 4), [["In the pot", "R 0,00"], ["Goal", "R 12000,00"], ["To go", "R 12000,00"], ["Needed by", "10 Jan 2027"]]);
    assert.deepEqual(facts(pot({ dueOn: "2026-12-20" }))[3], ["Needed by", "20 Dec 2026, passed"]);
    assert.deepEqual(facts(pot({ dueOn: "2026-12-20", usedMinor: 1200000, remainingMinor: 0 }))[3], ["Needed by", "20 Dec 2026"]);
    assert.deepEqual(facts(pot({ dueOn: "2026-12-20", closed: true }))[3], ["Needed by", "20 Dec 2026"]);
    assert.deepEqual(facts(pot({ dueOn: TODAY }))[3], ["Needed by", "21 Dec 2026"]);
  });

  test("with no goal, after what's in; no date, or not a real one, says nothing", () => {
    assert.deepEqual(facts(pot({ dueOn: "2027-01-10", targetMinor: null, remainingMinor: null }))[1], ["Needed by", "10 Jan 2027"]);
    assert.ok(!facts(pot()).some(([label]) => label === "Needed by"));
    assert.ok(!facts(pot({ dueOn: "2027-02-30" })).some(([label]) => label === "Needed by"));
  });
});

test("plain Node loads the model: nothing but types imported", () => {
  const source = readFileSync(new URL("../src/plans/potPeopleModel.ts", import.meta.url), "utf8");
  assert.deepEqual(source.match(/^import .*$/gm), ['import type { DetailContext, Fact } from "./planActions";']);
});
