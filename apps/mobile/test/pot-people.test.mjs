import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { detailContext, detailView, recipientStale } from "../src/plans/planActions.ts";
import { CORRECTION_MESSAGES, correctionReview, correctionsFor, correctionsWithheld } from "../src/plans/potCorrectionModel.ts";
import { LINK_MESSAGES, linkReview, linkScope, linkWithheld, purchaseList } from "../src/plans/linkedPurchaseModel.ts";
import { POT_PEOPLE_MESSAGES, potFunds, potPeople } from "../src/plans/potPeopleModel.ts";
import {
  newReturnDraft, RETURN_MESSAGES, RETURN_NAMES, recipientsFor, returnForm, returnReview, returnsFor, returnsWithheld,
} from "../src/plans/potReturnModel.ts";

// Plain `node --test` (Node 24 strips the types): who put what into a pot, and what can go back out of it, from plan
// details shaped as Kitty.Ledger's PlanResources answers them, by PlanWriter's rules (Credited, HeldBy, Amounts).

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const [POT, BILL, BUDGET, OTHER_POT] = [0xb1, 0xb2, 0xb3, 0xb5].map(id);
const [ME, BOB, CAT, GONE] = [0xd1, 0xd2, 0xd3, 0xd4].map(id);
const TODAY = "2026-12-21";

const money = {
  parse(text, currency) {
    const m = currency === "ZAR" ? /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim()) : null;
    return m ? Number(m[1] + (m[2] ?? "").padEnd(2, "0")) : null;
  },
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

  test("the headline's funded figure is the history's net put in, and what's held is the breakdown's: spending lowers only what's held", () => {
    const ctx = context(plan(), history());
    const funds = potFunds(ctx);
    const view = detailView(ctx, money, TODAY);
    // Put in 6500 less 500 refunded: 6000 of 12000, 50%; 800 spent leaves 5200 held, as the breakdown says.
    assert.equal(funds.totals.in - funds.totals.back, 6000_00);
    assert.deepEqual(view.headline, { amount: "R 6000,00", note: "of R 12000,00, 50% funded" });
    assert.deepEqual(view.notes, ["R 800,00 spent from it still counts towards the goal. R 5200,00 is held now."]);
    assert.equal(funds.held, 5200_00);
    assert.deepEqual(view.facts.find((f) => f.label === "In the pot"), { label: "In the pot", value: "R 5200,00" });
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

describe("members who have left", () => {
  // The group still lists a removed member, with no account, as it lists a placeholder who never signed up.
  const GRAN = id(0xd5);
  const placeholder = (memberId, displayName) => ({ id: memberId, displayName, userId: null, isPlaceholder: true, paymentDetails: null });
  const members = [member(ME, "Alice"), member(BOB, "Bob"), member(CAT, "Cat"), placeholder(GONE, "Dee"), placeholder(GRAN, "Gran")];
  const kept = (over = {}) => held({ askPerMemberMinor: null, askLeftMinor: null, ...over });

  test("a removed member's money stays as a former member's, their pledge no longer counts, and a placeholder stays by name", () => {
    const history = [
      event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: BOB }),
      event({ action: "deposit", actorId: GONE, amountMinor: 500, memberId: BOB }),
      event({ action: "pledge", actorId: GONE, amountMinor: 3000 }),
      event({ action: "pledge", actorId: CAT, amountMinor: 2000 }),
    ];
    // The ledger's pledged figure leaves the removed member's pledge out.
    const ctx = context(kept({ usedMinor: 1500, remainingMinor: 1198500, pledgedMinor: 2000 }), history, { members });
    assert.deepEqual(ctx.formerIds, [GONE]);
    const view = potPeople(ctx, money);
    assert.equal(view.kind, "breakdown");
    assert.deepEqual(peopleOf(view), [
      ["You", "Put in R 10,00"], ["Bob", "Holds the R 15,00 in the pot"], ["Cat", "Pledged R 20,00: a promise, not money in the pot"],
      ["Gran", "Nothing put in yet"], [POT_PEOPLE_MESSAGES.former, "Put in R 5,00"],
    ]);
    assert.deepEqual(view.people.map((p) => [p.id, p.former]), [[ME, false], [BOB, false], [CAT, false], [GRAN, false], [GONE, true]]);
    assert.equal(potFunds(ctx).totals.pledged, 2000);
    // Counting it, as a ledger that still did would, no longer adds up.
    assert.deepEqual(potPeople(context(kept({ usedMinor: 1500, remainingMinor: 1198500, pledgedMinor: 5000 }), history, { members }), money), WITHHELD);
  });

  test("a removed member who only pledged isn't listed at all", () => {
    const view = potPeople(context(kept({ usedMinor: 1000, remainingMinor: 1199000 }), [
      event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: BOB }),
      event({ action: "pledge", actorId: GONE, amountMinor: 3000 }),
    ], { members }), money);
    assert.deepEqual(view.people.map((p) => p.id), [ME, BOB, CAT, GRAN]);
  });

  test("a removed holder is said as a former member, though the group still lists their name", () => {
    const ctx = context(kept({ holderId: GONE, usedMinor: 1000, remainingMinor: 1199000 }),
      [event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: GONE })], { members });
    assert.deepEqual(ctx.formerIds, [GONE]);
    const view = potPeople(ctx, money);
    assert.deepEqual(summaryOf(view).at(-1), ["Held now, by a former member", "R 10,00"]);
    assert.deepEqual(peopleOf(view).at(-1), [POT_PEOPLE_MESSAGES.former, "Holds the R 10,00 in the pot"]);
    assert.ok(!peopleOf(view).some(([name]) => name === "Dee"));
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

// Money back out --------------------------------------------------------------------------------------------------------

/**
 * A pot I keep, asking R2000 of each person: I put in R1000, Bob R2000, Cat R500, someone since removed R300; I spent
 * R300. In: 3800 - 300 = 3500; to go: 12000 - 3800; my ask left: 2000 - 1000.
 */
const mine = (over = {}) => held({ holderId: ME, usedMinor: 350000, remainingMinor: 820000, askPerMemberMinor: 200000, askLeftMinor: 100000, ...over });
const kept = (spentMinor = 30000) => [
  event({ action: "deposit", actorId: ME, amountMinor: 100000, memberId: ME }),
  event({ action: "deposit", actorId: BOB, amountMinor: 200000, memberId: ME }),
  event({ action: "deposit", actorId: CAT, amountMinor: 50000, memberId: ME }),
  event({ action: "deposit", actorId: GONE, amountMinor: 30000, memberId: ME }),
  event({ action: "spend", actorId: ME, amountMinor: spentMinor }),
];
/** A pot each person keeps: I put in R5000 and spent R600, Bob put in R3000 and took out R1000. In: 6400; I hold 4400. */
const saved = (over = {}) => pot({ usedMinor: 640000, remainingMinor: 560000, ...over });
const savings = () => [
  event({ action: "contribute", actorId: ME, amountMinor: 500000 }),
  event({ action: "contribute", actorId: BOB, amountMinor: 300000 }),
  event({ action: "withdraw", actorId: BOB, amountMinor: 100000 }),
  event({ action: "spend", actorId: ME, amountMinor: 60000 }),
];
const draft = (kind, over = {}) => ({ ...newReturnDraft(kind), ...over });
const reviewOf = (ctx, d) => {
  const r = returnReview(ctx, potFunds(ctx), d, money, TODAY);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const errorOf = (ctx, d) => returnReview(ctx, potFunds(ctx), d, money, TODAY);

describe("a pot's funds, person by person", () => {
  test("what each person has in a pot one holder keeps, and holds of one each keeps, at the version read", () => {
    const funds = potFunds(context(mine(), kept()));
    assert.deepEqual([funds.planId, funds.version, funds.custody, funds.holderId, funds.held, funds.ask], [POT, 7, "holder", ME, 350000, 200000]);
    assert.deepEqual([...funds.people].map(([id, p]) => [id, p.credited, p.holds]), [[ME, 100000, 0], [BOB, 200000, 0], [CAT, 50000, 0], [GONE, 30000, 0]]);
    const each = potFunds(context(saved(), savings()));
    assert.deepEqual([...each.people].map(([id, p]) => [id, p.credited, p.holds]), [[ME, 0, 440000], [BOB, 0, 200000]]);
    assert.ok(Object.isFrozen(each.people.get(ME)));
  });

  test("withheld as the breakdown is, and nothing for anything but a pot", () => {
    assert.deepEqual(potFunds(context(mine({ usedMinor: 350001 }), kept())), { withheld: POT_PEOPLE_MESSAGES.withheld });
    assert.deepEqual(potFunds(context(mine({ askLeftMinor: 0 }), kept())), { withheld: POT_PEOPLE_MESSAGES.withheld }, "my ask left disagrees");
    assert.deepEqual(potFunds(context(pot({ custody: null }))), { withheld: POT_PEOPLE_MESSAGES.unknown });
    assert.equal(potFunds(context(pot({ kind: "bill", custody: null }))), null);
  });
});

describe("money back out: who may", () => {
  test("the holder gives back to anyone in the group with money in, themselves included, never more than is in the pot", () => {
    const ctx = context(mine(), kept());
    assert.deepEqual(returnsFor(ctx, potFunds(ctx)), ["refund"]);
    assert.deepEqual(recipientsFor(ctx, potFunds(ctx)).map((r) => [r.id, r.name, r.creditedMinor, r.maxMinor]), [
      [ME, "You", 100000, 100000], [BOB, "Bob", 200000, 200000], [CAT, "Cat", 50000, 50000],
    ], "nobody no longer in the group, as they can't be named for certain");
    const spent = context(mine({ usedMinor: 150000 }), kept(230000));
    assert.deepEqual(recipientsFor(spent, potFunds(spent)).map((r) => r.maxMinor), [100000, 150000, 50000], "held to what's in the pot");
    assert.equal(RETURN_NAMES.refund, "Give money back");
  });

  test("nobody else gives back; nothing on a closed or empty pot, or one with nobody's money in", () => {
    const bob = context(held({ usedMinor: 10000, remainingMinor: 1190000, askLeftMinor: 290000 }), [event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: BOB })]);
    assert.deepEqual(returnsFor(bob, potFunds(bob)), []);
    const closed = context(mine({ closed: true }), kept());
    assert.deepEqual(returnsFor(closed, potFunds(closed)), []);
    const empty = context(mine({ usedMinor: 0, remainingMinor: 1200000, askLeftMinor: 200000 }));
    assert.deepEqual(returnsFor(empty, potFunds(empty)), []);
    // Everything spent: credit stays, but there's nothing in the pot to give back.
    const gone = context(mine({ usedMinor: 0 }), kept(380000));
    assert.deepEqual([returnsFor(gone, potFunds(gone)), recipientsFor(gone, potFunds(gone))], [[], []]);
  });

  test("each person takes out or spends what they hold of a pot each keeps, and nothing once they hold none", () => {
    const ctx = context(saved(), savings());
    assert.deepEqual(returnsFor(ctx, potFunds(ctx)), ["withdraw", "spend"]);
    assert.deepEqual(recipientsFor(ctx, potFunds(ctx)), []);
    const none = context(pot({ usedMinor: 300000, remainingMinor: 900000 }), [event({ action: "contribute", actorId: BOB, amountMinor: 300000 })]);
    assert.deepEqual(returnsFor(none, potFunds(none)), []);
    assert.deepEqual([RETURN_NAMES.withdraw, RETURN_NAMES.spend], ["Take money out", "Spend from my part"]);
  });

  test("a history that doesn't add up offers nothing, and says so to whoever it would have; funds read for another version or plan count for nothing", () => {
    const off = context(mine({ usedMinor: 350001 }), kept());
    assert.deepEqual(returnsFor(off, potFunds(off)), []);
    assert.equal(returnsWithheld(off, potFunds(off)), true);
    assert.equal(returnsWithheld(context(saved(), []), potFunds(context(saved(), []))), true, "a pot each keeps");
    const notMine = context(held({ usedMinor: 5000 }));
    assert.equal(returnsWithheld(notMine, potFunds(notMine)), false, "someone else holds it: nothing was theirs to give back");
    const fine = context(mine(), kept());
    assert.equal(returnsWithheld(fine, potFunds(fine)), false);
    assert.equal(returnsWithheld(context(mine({ closed: true, usedMinor: 350001 }), kept()), { withheld: "x" }), false, "closed");

    const older = potFunds(context(mine(), kept()));
    const newer = detailContext(G, { version: 8, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [...kept()].reverse(), plan: mine(), items: null }, group());
    assert.deepEqual(returnsFor(newer, older), [], "read against another version");
    assert.deepEqual(returnReview(newer, older, draft("refund", { memberId: BOB, amount: "10" }), money, TODAY), { error: RETURN_MESSAGES.unavailable });
    assert.deepEqual(returnsFor(newer, potFunds(newer)), ["refund"], "its own funds stand");
    const other = potFunds(context(mine({ id: OTHER_POT }), kept().map((e) => ({ ...e, itemId: OTHER_POT }))));
    assert.deepEqual(returnsFor(fine, other), [], "another plan's");
  });
});

describe("money back out: the form", () => {
  test("a refund: who can get what back, picked by the person, never for them", () => {
    const ctx = context(mine(), kept());
    const form = returnForm(ctx, potFunds(ctx), draft("refund"), money);
    assert.deepEqual([form.heading, form.amountLabel], ["Give money back", "Amount to give back"]);
    assert.deepEqual(form.recipients, [{ id: ME, label: "You · R 1000,00 in" }, { id: BOB, label: "Bob · R 2000,00 in" }, { id: CAT, label: "Cat · R 500,00 in" }]);
    assert.deepEqual(form.limits, [
      "You hold R 3500,00 for the pot. Give back up to what someone has in, and no more than is in the pot.", "Kitty only records it: hand the money over yourself.",
    ]);
    assert.equal(newReturnDraft("refund").memberId, null);
    assert.equal(returnForm(ctx, potFunds(ctx), draft("refund", { memberId: BOB }), money).limits[1], "Up to R 2000,00 to Bob.");
  });

  test("taking out or spending: what the caller holds", () => {
    const ctx = context(saved(), savings());
    const out = returnForm(ctx, potFunds(ctx), draft("withdraw"), money);
    assert.deepEqual([out.heading, out.amountLabel, out.recipients], ["Take money out", "Amount to take out", null]);
    assert.deepEqual(out.limits, ["You hold R 4400,00 of the pot's money. Take out up to that.", "Kitty only records it: no money moves."]);
    assert.equal(returnForm(ctx, potFunds(ctx), draft("spend"), money).limits[0], "You hold R 4400,00 of the pot's money. Spend up to that.");
  });
});

describe("money back out: the review", () => {
  test("a refund: the exact amount to whom, what's left them, in the pot, to go and asked; only recorded, against the version on screen", () => {
    const ctx = context(mine(), kept());
    const r = reviewOf(ctx, draft("refund", { memberId: BOB, amount: "500" }));
    assert.deepEqual(r.request, { kind: "refund", body: { version: 7, memberId: BOB, amountMinor: 50000, date: TODAY, note: null } });
    assert.deepEqual([r.planId, r.currency, r.amountMinor, r.amountText, r.shares, r.recipient], [POT, "ZAR", 50000, "R 500,00", null, { id: BOB, name: "Bob" }]);
    assert.equal(r.heading, "Give R 500,00 back to Bob from Cape Town trip");
    assert.deepEqual(r.consequences, [
      "This records that you gave Bob R 500,00 back from the money you hold for the pot.",
      "Bob's money in goes from R 2000,00 to R 1500,00.",
      "R 3000,00 will be left in the pot.",
      "To go for the goal of R 12000,00 will be R 8700,00.",
      "Bob will have R 500,00 of the R 2000,00 asked still to put in.",
      "Kitty moves no money: hand it to Bob yourself. No expense is recorded and nobody owes anything.",
    ]);
    assert.equal(r.summary, `Check before saving: Give R 500,00 back to Bob from Cape Town trip. Amount: R 500,00 (ZAR). ${r.consequences.join(" ")}`);
  });

  test("a refund up to what they have in, and no more than is in the pot; a minor unit more is refused", () => {
    const ctx = context(mine(), kept());
    assert.deepEqual(errorOf(ctx, draft("refund", { memberId: BOB, amount: "2000,01" })), { error: "Bob has R 2000,00 in. Give back up to that." });
    assert.equal(reviewOf(ctx, draft("refund", { memberId: BOB, amount: "2000" })).consequences[1], "Bob's money in goes from R 2000,00 to R 0,00.");
    const spent = context(mine({ usedMinor: 150000 }), kept(230000));
    assert.deepEqual(errorOf(spent, draft("refund", { memberId: BOB, amount: "1500,01" })), { error: "The pot has R 1500,00 in it. Give back up to that." });
    assert.equal(reviewOf(spent, draft("refund", { memberId: BOB, amount: "1500" })).consequences[2], "Nothing will be left in the pot.");
  });

  test("a refund to nobody, someone with nothing in or no longer in the group, or of nothing, is refused before anything is built", () => {
    const ctx = context(mine(), kept());
    for (const memberId of [null, GONE, id(0xd9)]) {
      assert.deepEqual(errorOf(ctx, draft("refund", { memberId, amount: "10" })), { error: RETURN_MESSAGES.recipient }, String(memberId));
    }
    for (const amount of ["", "0", "abc", "-5", "1,234"]) {
      assert.deepEqual(errorOf(ctx, draft("refund", { memberId: BOB, amount })), { error: RETURN_MESSAGES.amount }, JSON.stringify(amount));
    }
  });

  test("giving my own money back to myself says so", () => {
    const r = reviewOf(context(mine(), kept()), draft("refund", { memberId: ME, amount: "1000" }));
    assert.equal(r.heading, "Give R 1000,00 back to yourself from Cape Town trip");
    assert.deepEqual(r.recipient, { id: ME, name: "you" });
    assert.deepEqual(r.consequences, [
      "This records that you took R 1000,00 of your own money back out of the money you hold for the pot.",
      "Your money in goes from R 1000,00 to R 0,00.",
      "R 2500,00 will be left in the pot.",
      "To go for the goal of R 12000,00 will be R 9200,00.",
      "You will have R 2000,00 of the R 2000,00 asked still to put in.",
      "Kitty moves no money: no expense is recorded and nobody owes anything.",
    ]);
  });

  test("a pot with no goal or ask says nothing of either", () => {
    const ctx = context(mine({ targetMinor: null, remainingMinor: null, askPerMemberMinor: null, askLeftMinor: null }), kept());
    const r = reviewOf(ctx, draft("refund", { memberId: CAT, amount: "500" }));
    assert.doesNotMatch(r.summary, /goal|asked/);
    assert.equal(r.consequences.length, 4);
  });

  test("taking out: what I hold and what's left mine, in the pot and to go; only recorded", () => {
    const ctx = context(saved(), savings());
    const r = reviewOf(ctx, draft("withdraw", { amount: "400" }));
    assert.deepEqual(r.request, { kind: "withdraw", body: { version: 7, amountMinor: 40000, date: TODAY, note: null } });
    assert.equal(r.heading, "Take R 400,00 out of Cape Town trip");
    assert.deepEqual(r.consequences, [
      "You hold R 4400,00 of the pot's money: R 4000,00 of it will be left yours.",
      "R 6000,00 will be left in the pot.",
      "To go for the goal of R 12000,00 will be R 6000,00.",
      "This records that you took your own money back. Kitty moves no money: no expense is recorded and nobody owes anything.",
    ]);
    assert.equal("recipient" in r, false);
    assert.equal(recipientStale(r, []), false);
    assert.deepEqual(errorOf(ctx, draft("withdraw", { amount: "4400,01" })), { error: "You hold R 4400,00. Take out up to that." });
    assert.equal(reviewOf(ctx, draft("withdraw", { amount: "4400" })).consequences[0], "You hold R 4400,00 of the pot's money: this takes out all of it.");
  });

  test("spending my part: a new purchase, never an expense or a debt, pledges apart", () => {
    const ctx = context(saved({ pledgedMinor: 5000 }), [...savings(), event({ action: "pledge", actorId: CAT, amountMinor: 5000 })]);
    const r = reviewOf(ctx, draft("spend", { amount: "4400" }));
    assert.deepEqual(r.request, { kind: "spend", body: { version: 7, amountMinor: 440000, date: TODAY, note: null, expenseId: null, pooled: true } });
    assert.equal(r.heading, "Spend R 4400,00 from your part of Cape Town trip");
    assert.deepEqual(r.consequences, [
      "You hold R 4400,00 of the pot's money: this spends all of it.",
      "R 2000,00 will be left in the pot.",
      "To go for the goal of R 12000,00 will be R 10000,00.",
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      "Pledges (R 50,00) aren't money in the pot, so they can't be spent.",
    ]);
    assert.deepEqual(errorOf(ctx, draft("spend", { amount: "4400,01" })), { error: "You hold R 4400,00. Spend up to that." });
  });

  test("only what this pot allows: the wrong kind, a closed pot or someone else's says so, with nothing to confirm", () => {
    const each = context(saved(), savings());
    assert.deepEqual(errorOf(each, draft("refund", { memberId: BOB, amount: "10" })), { error: RETURN_MESSAGES.unavailable });
    const holder = context(mine(), kept());
    assert.deepEqual(errorOf(holder, draft("withdraw", { amount: "10" })), { error: RETURN_MESSAGES.unavailable });
    assert.deepEqual(errorOf(holder, draft("spend", { amount: "10" })), { error: RETURN_MESSAGES.unavailable }, "the holder spends with the pot's own Spend");
    assert.deepEqual(errorOf(context(mine({ closed: true }), kept()), draft("refund", { memberId: BOB, amount: "10" })), { error: RETURN_MESSAGES.closed });
  });

  test("a recipient who left or was renamed since the review must be confirmed again", () => {
    const ctx = context(mine(), kept());
    const r = reviewOf(ctx, draft("refund", { memberId: BOB, amount: "10" }));
    assert.equal(recipientStale(r, ctx.members), false);
    assert.equal(recipientStale(r, ctx.members.filter((m) => m.id !== BOB)), true, "left");
    assert.equal(recipientStale(r, ctx.members.map((m) => (m.id === BOB ? { ...m, name: "Robert" } : m))), true, "renamed");
  });

  test("nothing in the pot's figures or funds changes", () => {
    const ctx = context(mine(), kept());
    const before = JSON.stringify(ctx);
    reviewOf(ctx, draft("refund", { memberId: BOB, amount: "500" }));
    assert.equal(JSON.stringify(ctx), before);
  });
});

// Correcting an entry -----------------------------------------------------------------------------------------------------

const fixesOf = (ctx) => correctionsFor(ctx, potFunds(ctx), money).map((c) => [c.id, c.kind, c.amountMinor, c.date, c.label, c.blocked]);
const fixOf = (ctx, entryId) => {
  const r = correctionReview(ctx, potFunds(ctx), entryId, money);
  assert.ok(!("error" in r), `no review: ${r.error}`);
  return r;
};
const fixErrorOf = (ctx, entryId) => correctionReview(ctx, potFunds(ctx), entryId, money);
const HELD_BACK = "Reversing it would leave less than nothing in the pot: money spent or given back since depends on it. Reverse that first.";
const SPENT_SINCE = "You've taken out or spent some of it since. Reverse that first.";

describe("correcting an entry: which", () => {
  test("a pot I keep: my own deposit and spending, newest first; nobody else's, no pledge, nothing reversed or reversing", () => {
    const history = kept();
    const undone = event({ action: "deposit", actorId: ME, amountMinor: 40000, memberId: ME, reversed: true });
    const ctx = context(mine({ pledgedMinor: 20000 }), [
      ...history, undone, event({ action: "reverse", actorId: ME, amountMinor: 0, sourceId: undone.id }), event({ action: "pledge", actorId: ME, amountMinor: 20000 }),
    ]);
    assert.deepEqual(fixesOf(ctx), [
      [history[4].id, "spend", 30000, "2026-12-05", "You spent R 300,00 from it · 5 Dec 2026", null],
      [history[0].id, "deposit", 100000, "2026-12-05", "You added R 1000,00 · 5 Dec 2026", null],
    ]);
    assert.equal(correctionsWithheld(ctx, potFunds(ctx)), false);
  });

  test("a pot Bob keeps: only my deposit; Cat's deposit and Bob's spending are theirs to reverse", () => {
    const mineIn = event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: BOB });
    const ctx = context(held({ usedMinor: 13000, remainingMinor: 1185000, askLeftMinor: 290000 }), [
      mineIn, event({ action: "deposit", actorId: CAT, amountMinor: 5000, memberId: BOB }), event({ action: "spend", actorId: BOB, amountMinor: 2000 }),
    ]);
    assert.deepEqual(fixesOf(ctx), [[mineIn.id, "deposit", 10000, "2026-12-05", "You added R 100,00 · 5 Dec 2026", null]]);
  });

  test("a pot each keeps: my own contribution, withdrawal and spending, each with what depends on it", () => {
    const history = savings();
    assert.deepEqual(fixesOf(context(saved(), history)), [
      [history[3].id, "spend", 60000, "2026-12-05", "You spent R 600,00 from it · 5 Dec 2026", null],
      [history[0].id, "contribute", 500000, "2026-12-05", "You added R 5000,00 · 5 Dec 2026", SPENT_SINCE],
    ]);
  });

  test("closed, a history that doesn't add up, or funds read for another version: nothing, and only a history that doesn't add up says so", () => {
    const closed = context(mine({ closed: true }), kept());
    assert.deepEqual([fixesOf(closed), correctionsWithheld(closed, potFunds(closed))], [[], false]);
    assert.deepEqual(fixErrorOf(closed, closed.activity[0].id), { error: CORRECTION_MESSAGES.closed });

    const off = context(mine({ usedMinor: 350001 }), kept());
    assert.deepEqual([fixesOf(off), correctionsWithheld(off, potFunds(off))], [[], true]);
    assert.deepEqual(fixErrorOf(off, off.activity[0].id), { error: CORRECTION_MESSAGES.unavailable });
    const notMine = context(held({ usedMinor: 5000 }), [event({ action: "deposit", actorId: BOB, amountMinor: 1000, memberId: BOB })]);
    assert.equal(correctionsWithheld(notMine, potFunds(notMine)), false, "nothing of mine to correct");

    const older = potFunds(context(mine(), kept()));
    const newer = detailContext(G, { version: 8, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [...kept()].reverse(), plan: mine(), items: null }, group());
    assert.deepEqual(correctionsFor(newer, older, money), [], "read against another version");
    assert.deepEqual(correctionReview(newer, older, newer.activity[0].id, money), { error: CORRECTION_MESSAGES.unavailable });
  });

  test("anything that can't be named or accounted for exactly isn't listed: an ID seen twice, a date that isn't real, an expense on a deposit, a refund to someone gone, savings with no goal", () => {
    const twice = event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: ME });
    const dup = context(mine({ usedMinor: 2000, remainingMinor: 1198000, askLeftMinor: 199000, askPerMemberMinor: 200000 }),
      [twice, { ...twice, actorId: BOB }]);
    assert.deepEqual(fixesOf(dup), []);
    const plain = (over) => context(mine({ usedMinor: 1000, remainingMinor: 1199000, askLeftMinor: 199000 }), [event({ action: "deposit", actorId: ME, amountMinor: 1000, memberId: ME, ...over })]);
    assert.equal(fixesOf(plain({})).length, 1, "the case it's checked against is listed");
    assert.deepEqual(fixesOf(plain({ date: "2026-02-30" })), [], "not a real date");
    assert.deepEqual(fixesOf(plain({ sourceId: id(0xe1) })), [], "a deposit naming an expense");
    const gone = context(mine({ usedMinor: 340000, remainingMinor: 830000 }), [...kept(), event({ action: "refund", actorId: ME, amountMinor: 10000, memberId: GONE })]);
    assert.ok(!fixesOf(gone).some(([, kind]) => kind === "refund"), "a refund to someone no longer in the group");
    const goalless = context(pot({ targetMinor: null, remainingMinor: null, usedMinor: 1000 }), [event({ amountMinor: 1000 })]);
    assert.notEqual(potFunds(goalless).withheld, POT_PEOPLE_MESSAGES.withheld);
    assert.deepEqual(fixesOf(goalless), [], "savings with no goal to hold a reversal to");
  });

  test("only what's listed can be reviewed: nothing picked, someone else's, or an ID that isn't there", () => {
    const ctx = context(mine(), kept());
    assert.deepEqual(fixErrorOf(ctx, null), { error: CORRECTION_MESSAGES.pick });
    assert.deepEqual(fixErrorOf(ctx, ctx.activity.find((e) => e.actorId === BOB).id), { error: CORRECTION_MESSAGES.unavailable });
    assert.deepEqual(fixErrorOf(ctx, id(0xfff)), { error: CORRECTION_MESSAGES.unavailable });
  });
});

describe("correcting an entry: a pot one holder keeps", () => {
  test("my own deposit to a pot I keep: the entry, who it affects, and my money in, the pot, to go and my ask after, exactly", () => {
    const history = kept();
    const ctx = context(mine(), history);
    const r = fixOf(ctx, history[0].id);
    assert.deepEqual(r.request, { kind: "reverse", body: { version: 7, entryId: history[0].id, note: null } });
    assert.deepEqual([r.planId, r.currency, r.amountMinor, r.amountText, r.shares, "recipient" in r], [POT, "ZAR", 100000, "R 1000,00", null, false]);
    assert.equal(r.heading, "Reverse the R 1000,00 you added on 5 Dec 2026");
    assert.deepEqual(r.consequences, [
      "On 5 Dec 2026 you recorded adding R 1000,00 to Cape Town trip, which you hold.",
      "It affects only you.",
      "Your money in goes from R 1000,00 to R 0,00.",
      "In the pot goes from R 3500,00 to R 2500,00.",
      "To go for the goal of R 12000,00 goes from R 8200,00 to R 9200,00.",
      "You will have R 2000,00 of the R 2000,00 asked still to put in.",
      CORRECTION_MESSAGES.kept,
    ]);
    assert.equal(r.summary, `Check before saving: ${r.heading}. Amount: R 1000,00 (ZAR). ${r.consequences.join(" ")}`);
  });

  test("my spending from a pot I keep: back in the pot, what's to go untouched", () => {
    const history = kept();
    const r = fixOf(context(mine(), history), history[4].id);
    assert.equal(r.heading, "Reverse the R 300,00 you spent on 5 Dec 2026");
    assert.deepEqual(r.consequences, [
      "On 5 Dec 2026 you recorded spending R 300,00 from the money you hold for Cape Town trip.",
      "It affects only you.",
      "In the pot goes from R 3500,00 to R 3800,00.",
      CORRECTION_MESSAGES.kept,
    ]);
  });

  test("a refund I gave Bob: his money in back up, said to affect him, and confirmed again if he leaves or is renamed", () => {
    const refund = event({ action: "refund", actorId: ME, amountMinor: 50000, memberId: BOB });
    const ctx = context(mine({ usedMinor: 300000, remainingMinor: 870000 }), [...kept(), refund]);
    assert.deepEqual(fixesOf(ctx)[0], [refund.id, "refund", 50000, "2026-12-05", "You gave R 500,00 back to Bob · 5 Dec 2026", null]);
    const r = fixOf(ctx, refund.id);
    assert.equal(r.heading, "Reverse the R 500,00 you gave back to Bob on 5 Dec 2026");
    assert.deepEqual(r.consequences, [
      "On 5 Dec 2026 you recorded giving R 500,00 back to Bob from the money you hold for Cape Town trip.",
      "It affects you and Bob.",
      "Bob's money in goes from R 1500,00 to R 2000,00.",
      "In the pot goes from R 3000,00 to R 3500,00.",
      "To go for the goal of R 12000,00 goes from R 8700,00 to R 8200,00.",
      "All of the R 2000,00 asked stays in.",
      CORRECTION_MESSAGES.kept,
    ]);
    assert.deepEqual(r.recipient, { id: BOB, name: "Bob" });
    assert.equal(recipientStale(r, ctx.members), false);
    assert.equal(recipientStale(r, ctx.members.filter((m) => m.id !== BOB)), true, "left");
    assert.equal(recipientStale(r, ctx.members.map((m) => (m.id === BOB ? { ...m, name: "Robert" } : m))), true, "renamed");
  });

  test("my deposit to a pot Bob keeps: said to affect him as its holder", () => {
    const mineIn = event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: BOB });
    const r = fixOf(context(held({ usedMinor: 10000, remainingMinor: 1190000, askLeftMinor: 290000 }), [mineIn]), mineIn.id);
    assert.deepEqual(r.consequences.slice(0, 4), [
      "On 5 Dec 2026 you recorded adding R 100,00 to Cape Town trip, for Bob to hold.",
      "It affects you and Bob, who holds the pot.",
      "Your money in goes from R 100,00 to R 0,00.",
      "In the pot goes from R 100,00 to R 0,00.",
    ]);
  });

  test("depended on: a refund to me since, money spent since, or a reversed refund that would take the pot past its goal", () => {
    const given = event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: BOB });
    const refunded = context(held({ usedMinor: 4000, remainingMinor: 1196000, askLeftMinor: 296000 }),
      [given, event({ action: "refund", actorId: BOB, amountMinor: 6000, memberId: ME })]);
    const BACK = "Money was given back to you from it since. Reverse that refund first.";
    assert.deepEqual(fixesOf(refunded).map((f) => f[5]), [BACK]);
    assert.deepEqual(fixErrorOf(refunded, given.id), { error: BACK });

    const putIn = event({ action: "deposit", actorId: ME, amountMinor: 10000, memberId: ME });
    const spent = context(mine({ usedMinor: 2000, remainingMinor: 1190000, askPerMemberMinor: null, askLeftMinor: null }),
      [putIn, event({ action: "spend", actorId: ME, amountMinor: 8000 })]);
    assert.deepEqual(fixesOf(spent).map((f) => [f[1], f[5]]), [["spend", null], ["deposit", HELD_BACK]]);
    assert.deepEqual(fixErrorOf(spent, putIn.id), { error: HELD_BACK });

    const refund = event({ action: "refund", actorId: ME, amountMinor: 4000, memberId: BOB });
    const full = context(mine({ targetMinor: 10000, usedMinor: 10000, remainingMinor: 0, askPerMemberMinor: null, askLeftMinor: null }), [
      event({ action: "deposit", actorId: BOB, amountMinor: 10000, memberId: ME }), refund, event({ action: "deposit", actorId: BOB, amountMinor: 4000, memberId: ME }),
    ]);
    assert.deepEqual(fixErrorOf(full, refund.id), { error: "Reversing it would put more in the pot than its goal of R 100,00." });
  });
});

describe("correcting an entry: a pot each person keeps their own part of", () => {
  test("my spending: back into what I hold and the pot, to go down by as much", () => {
    const history = savings();
    const r = fixOf(context(saved(), history), history[3].id);
    assert.equal(r.heading, "Reverse the R 600,00 you spent on 5 Dec 2026");
    assert.deepEqual(r.request.body, { version: 7, entryId: history[3].id, note: null });
    assert.deepEqual(r.consequences, [
      "On 5 Dec 2026 you recorded spending R 600,00 from your part of Cape Town trip.",
      "It affects only you.",
      "What you hold goes from R 4400,00 to R 5000,00.",
      "In the pot goes from R 6400,00 to R 7000,00.",
      "To go for the goal of R 12000,00 goes from R 5600,00 to R 5000,00.",
      CORRECTION_MESSAGES.kept,
    ]);
  });

  test("my withdrawal reversed, then my contribution once nothing's taken out of it", () => {
    const putIn = event({ action: "contribute", actorId: ME, amountMinor: 5000 });
    const out = event({ action: "withdraw", actorId: ME, amountMinor: 2000 });
    const ctx = context(pot({ usedMinor: 3000, remainingMinor: 1197000 }), [putIn, out]);
    assert.deepEqual(fixesOf(ctx).map((f) => [f[1], f[5]]), [["withdraw", null], ["contribute", SPENT_SINCE]]);
    assert.deepEqual(fixOf(ctx, out.id).consequences, [
      "On 5 Dec 2026 you recorded taking R 20,00 out of Cape Town trip.",
      "It affects only you.",
      "What you hold goes from R 30,00 to R 50,00.",
      "In the pot goes from R 30,00 to R 50,00.",
      "To go for the goal of R 12000,00 goes from R 11970,00 to R 11950,00.",
      CORRECTION_MESSAGES.kept,
    ]);
    // As the ledger answers once the withdrawal is reversed.
    const after = context(pot({ usedMinor: 5000, remainingMinor: 1195000 }), [putIn, { ...out, reversed: true }, event({ action: "reverse", actorId: ME, amountMinor: 0, sourceId: out.id })]);
    assert.deepEqual(fixesOf(after).map((f) => [f[0], f[5]]), [[putIn.id, null]]);
    assert.deepEqual(fixOf(after, putIn.id).consequences.slice(0, 4), [
      "On 5 Dec 2026 you recorded adding R 50,00 of your own to Cape Town trip.",
      "It affects only you.",
      "What you hold goes from R 50,00 to R 0,00.",
      "In the pot goes from R 50,00 to R 0,00.",
    ]);
  });

  test("a reversal that would take the pot past its goal, and a contribution spent since, are held back", () => {
    const out = event({ action: "withdraw", actorId: ME, amountMinor: 3000 });
    const ctx = context(pot({ targetMinor: 10000, usedMinor: 10000, remainingMinor: 0 }), [
      event({ action: "contribute", actorId: ME, amountMinor: 10000 }), out, event({ action: "contribute", actorId: BOB, amountMinor: 3000 }),
    ]);
    assert.deepEqual(fixesOf(ctx).map((f) => [f[1], f[5]]), [
      ["withdraw", "Reversing it would put more in the pot than its goal of R 100,00."], ["contribute", SPENT_SINCE],
    ]);
    assert.deepEqual(fixErrorOf(ctx, out.id), { error: "Reversing it would put more in the pot than its goal of R 100,00." });
  });

  test("spending linked to an expense: said so, and that the expense stays as it is", () => {
    const linked = event({ action: "spend", actorId: ME, amountMinor: 1000, sourceId: id(0xe1) });
    const ctx = context(pot({ usedMinor: 4000, remainingMinor: 1196000 }), [event({ amountMinor: 5000 }), linked]);
    assert.equal(fixesOf(ctx)[0][4], "You spent R 10,00 from it, linked to an expense · 5 Dec 2026");
    const r = fixOf(ctx, linked.id);
    assert.ok(r.consequences.includes(CORRECTION_MESSAGES.linked));
    assert.deepEqual(r.request.body, { version: 7, entryId: linked.id, note: null }, "only the entry: nothing about the expense is sent");
  });
});

describe("correcting an entry: nothing changes", () => {
  test("listing and reviewing leave the pot's figures and history as they were", () => {
    const ctx = context(mine(), kept());
    const before = JSON.stringify(ctx);
    correctionsFor(ctx, potFunds(ctx), money);
    fixOf(ctx, ctx.activity.at(-1).id);
    assert.equal(JSON.stringify(ctx), before);
  });

  test("a currency the app can't show is said in minor units, never guessed at", () => {
    const putIn = event({ amountMinor: 700 });
    const ctx = context(pot({ usedMinor: 700, remainingMinor: 1199300 }), [putIn], { currency: "XTS" });
    assert.equal(fixesOf(ctx)[0][4], "You added 700 XTS minor units · 5 Dec 2026");
    assert.equal(fixOf(ctx, putIn.id).heading, "Reverse the 700 XTS minor units you added on 5 Dec 2026");
  });
});

describe("linking a purchase to a pot each person keeps", () => {
  const E = id(0xe30);
  /** One of the group's expenses: R 100,00 I paid, for me alone, on the 3rd. */
  const bought = (over = {}) => ({
    id: E, description: "Tent pegs", category: "travel", currency: "ZAR", amountMinor: 10000, occurredOn: "2026-12-03",
    payers: [{ memberId: ME, amountMinor: 10000 }], split: { method: "equal", participants: [] }, shares: [{ memberId: ME, amountMinor: 10000 }],
    version: 2, createdBy: ME, createdAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", fxRate: null, fxRateDate: null,
    fxRateSource: null, convertedAmountMinor: null, planId: null, ...over,
  });

  test("up to what the history says I hold (PlanWriter.HeldBy), and nothing once I hold none", () => {
    const ctx = context(saved(), savings());
    assert.deepEqual(linkScope(ctx, potFunds(ctx)), { kind: "spend", limit: 440000 });
    assert.equal(linkWithheld(ctx, potFunds(ctx)), false);
    const none = context(pot({ usedMinor: 300000, remainingMinor: 900000 }), [event({ action: "contribute", actorId: BOB, amountMinor: 300000 })]);
    assert.equal(linkScope(none, potFunds(none)), null);
    assert.equal(linkWithheld(none, potFunds(none)), false, "it adds up: I just hold none");
  });

  test("a history that doesn't add up, or funds read for another version: nothing offered, and said so; closed says nothing", () => {
    const off = context(saved({ usedMinor: 640001 }), savings());
    assert.equal(linkScope(off, potFunds(off)), null);
    assert.equal(linkWithheld(off, potFunds(off)), true);
    assert.deepEqual(linkReview(off, potFunds(off), bought(), money), { error: LINK_MESSAGES.unavailable });
    const older = potFunds(context(saved(), savings()));
    const newer = detailContext(G, { version: 8, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [...savings()].reverse(), plan: saved(), items: null }, group());
    assert.equal(linkScope(newer, older), null, "read against another version");
    const closed = context(saved({ closed: true, usedMinor: 640001 }), savings());
    assert.equal(linkScope(closed, potFunds(closed)), null);
    assert.equal(linkWithheld(closed, potFunds(closed)), false);
  });

  test("the review: what I hold and keep, what's to go after, no new expense, nobody owing", () => {
    const ctx = context(saved(), savings());
    const r = linkReview(ctx, potFunds(ctx), bought(), money);
    assert.equal(r.heading, "Spend R 100,00 from Cape Town trip");
    assert.deepEqual(r.consequences, [
      "\"Tent pegs\", 3 Dec 2026: paid by you.",
      "You hold R 4400,00 of the pot's money: R 4300,00 of it will be left yours.",
      "To go for the goal of R 12000,00 will be R 5700,00.",
      "No new expense is recorded: the purchase already in the group's expenses is paid from the money you hold. It was yours alone, so nobody owes anything for it.",
    ]);
    assert.deepEqual(r.request, { kind: "spend", body: { version: 7, amountMinor: 10000, date: "2026-12-03", note: null, expenseId: E, pooled: false } });
    const all = bought({ amountMinor: 440000, payers: [{ memberId: ME, amountMinor: 440000 }], shares: [{ memberId: ME, amountMinor: 440000 }] });
    assert.equal(linkReview(ctx, potFunds(ctx), all, money).consequences[1], "You hold R 4400,00 of the pot's money: this spends all of it.");
    const over = bought({ amountMinor: 440001, payers: [{ memberId: ME, amountMinor: 440001 }], shares: [{ memberId: ME, amountMinor: 440001 }] });
    assert.deepEqual(linkReview(ctx, potFunds(ctx), over, money), { error: "You hold R 4400,00. Pick a purchase up to that." });
  });

  test("a purchase a spend here already counts isn't offered; once that spend is reversed it is", () => {
    const linked = event({ action: "spend", actorId: ME, amountMinor: 10000, sourceId: E });
    const ctx = context(saved({ usedMinor: 630000, remainingMinor: 570000 }), [...savings(), linked]);
    const list = purchaseList(ctx, potFunds(ctx), [bought()], new Set(), money);
    assert.deepEqual([list.options, list.notShown], [[], "Not shown: 1 already counted here."]);
    const undone = context(saved(), [...savings(), { ...linked, reversed: true }, event({ action: "reverse", actorId: ME, amountMinor: 0, sourceId: linked.id })]);
    assert.deepEqual(purchaseList(undone, potFunds(undone), [bought()], new Set(), money).options.map((o) => o.id), [E]);
  });

  test("nothing in the pot's figures or funds changes", () => {
    const ctx = context(saved(), savings());
    const funds = potFunds(ctx);
    const before = JSON.stringify([ctx, [...funds.people]]);
    purchaseList(ctx, funds, [bought()], new Set(), money);
    linkReview(ctx, funds, bought(), money);
    assert.equal(JSON.stringify([ctx, [...funds.people]]), before);
  });
});

test("plain Node loads the model: nothing but types imported", () => {
  const source = readFileSync(new URL("../src/plans/potPeopleModel.ts", import.meta.url), "utf8");
  assert.deepEqual(source.match(/^import .*$/gm), ['import type { DetailContext, Fact } from "./planActions";']);
  for (const file of ["potReturnModel.ts", "potCorrectionModel.ts", "linkedPurchaseModel.ts"]) {
    const code = readFileSync(new URL(`../src/plans/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m, file);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/, file);
  }
});
