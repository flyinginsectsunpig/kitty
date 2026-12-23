import { createLedgerClient } from "@kitty/api-client";
import { describe, expect, test } from "vitest";
import {
  PLAN_DRAFT_MESSAGES as M, confirmPlanDraft, parsePlanCard, parsePlanDraftTicket, planCardLines, planDraftKind, planDraftOf, planDraftReducer, planDraftRequest,
  planDraftStart, reviewPlanDraft, type PlanDraftReview, type PlanDraftState, type PlanDraftTicket,
} from "../src/plan-draft";
import type { PlainDraft } from "../src/plain-entry";

const G = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const SAM = "33333333-3333-4333-8333-333333333333";
const POT = "aaaaaaaa-0000-4000-8000-000000000001";
const LIST = "aaaaaaaa-0000-4000-8000-000000000002";
const OP = "dddddddd-0000-4000-8000-000000000001";

const billCard = { kind: "bill", action: "create", planId: null, title: "Water", currency: "ZAR", amountMinor: 35000, dueOn: "2026-12-25", custody: null, item: null };
const potCard = { kind: "pot", action: "contribute", planId: POT, title: "Holiday", currency: "ZAR", amountMinor: 50000, dueOn: null, custody: "members", item: null };
const listCard = { kind: "list", action: "add_item", planId: LIST, title: "Woolies", currency: null, amountMinor: null, dueOn: null, custody: null, item: { text: "bread", quantity: 2 } };

const card = (plan: unknown, over: Partial<PlainDraft> = {}): PlainDraft => ({
  intent: "planning", groupId: G, planningMemberId: ME, planning: null, plan, issues: [], members: [], groups: [{ id: G, name: "Flat 4B" }], parsed: null, ...over,
});

const resource = (id: string, over: Record<string, unknown>) => ({
  id, kind: "pot", title: "Holiday", category: "other", targetMinor: 200000, usedMinor: 0, remainingMinor: 200000, dueOn: null, monthly: false, estimated: false,
  claimedBy: null, holderId: null, closed: false, custody: "members", pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null, budgetPeriod: null,
  budgetEndsOn: null, ...over,
});
const detail = (plan: object, over: Record<string, unknown> = {}) => ({ version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan, activity: [], missingRates: 0, items: null, ...over });
const GROUP = {
  id: G, name: "Flat 4B", baseCurrency: "ZAR", colour: null, kind: "household", coordinatorMemberId: null,
  members: [
    { id: ME, displayName: "Zee", userId: "user-me", isPlaceholder: false, paymentDetails: null },
    { id: SAM, displayName: "Sam", userId: "user-sam", isPlaceholder: false, paymentDetails: "FNB 123" },
  ],
};

type Reply = { status: number; body?: unknown } | "network";
type Call = { method: string; path: string; key: string | null; body: unknown };

/** The ledger over a fake network: "METHOD /path" routes, anything else 404. A route may answer "network" to drop the call. */
function ledger(routes: Record<string, (body: unknown) => Reply | Promise<Reply>>) {
  const calls: Call[] = [];
  const client = createLedgerClient("http://ledger.test", async () => "token", async (req) => {
    const path = new URL(req.url).pathname;
    const text = req.method === "GET" ? "" : await req.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({ method: req.method, path, key: req.headers.get("Idempotency-Key"), body });
    const reply = (await routes[`${req.method} ${path}`]?.(body)) ?? { status: 404, body: { code: "not_found" } };
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }, () => "ffffffff-0000-4000-8000-000000000000");
  return { client, calls, writes: () => calls.filter((c) => c.method !== "GET") };
}

const base = (over: Record<string, (body: unknown) => Reply | Promise<Reply>> = {}) => ({
  "GET /me": () => ({ status: 200, body: { id: "user-me", displayName: "Zee", email: null } }),
  [`GET /groups/${G}`]: () => ({ status: 200, body: GROUP }),
  [`GET /groups/${G}/plans`]: () => ({ status: 200, body: { version: 4, currency: "ZAR", month: "2026-12", household: true, coordinatorId: null, meId: ME, plans: [], missingRates: 0 } }),
  [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 200, body: detail(resource(POT, {})) }),
  [`GET /groups/${G}/plans/${LIST}`]: () => ({ status: 200, body: detail(resource(LIST, { kind: "list", title: "Woolies", custody: null, targetMinor: null }), { version: 9 }) }),
  ...over,
});

const ticket = (c: object, version = 4): PlanDraftTicket => ({ groupId: G, memberId: ME, operationId: OP, version, card: parsePlanCard(c)! });

/** What the ledger holds after each card lands: the bill made with the operation ID, or the card's pot or list. */
const water = resource(OP, { kind: "bill", title: "Water", targetMinor: 35000, dueOn: "2026-12-25", custody: null });
const holiday = resource(POT, {});
const woolies = resource(LIST, { kind: "list", title: "Woolies", custody: null, targetMinor: null });

/** A reply that waits until released: a request still out while another comes in. */
function hold() {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  return { release, after: (reply: Reply) => async () => (await held, reply) };
}

describe("the card, checked before anything is shown as actionable", () => {
  test("each shape the ai service sends, with IDs as the ledger writes them", () => {
    expect(parsePlanCard(billCard)).toEqual(billCard);
    expect(parsePlanCard({ ...potCard, planId: POT.toUpperCase() })).toEqual(potCard);
    expect(parsePlanCard({ ...listCard, item: { text: "  bread ", quantity: null } })).toEqual({ ...listCard, item: { text: "bread", quantity: null } });
  });

  test.each([
    ["a wrong pairing", { ...billCard, action: "contribute" }],
    ["a bill aimed at a plan", { ...billCard, planId: POT }],
    ["a pot without a plan ID", { ...potCard, planId: "p-holiday" }],
    ["no amount", { ...potCard, amountMinor: 0 }],
    ["a fraction of a cent", { ...billCard, amountMinor: 100.5 }],
    ["an amount as text", { ...billCard, amountMinor: "350" }],
    ["more than Kitty keeps", { ...billCard, amountMinor: 10_000_000_001 }],
    ["a made-up currency", { ...billCard, currency: "XQQ" }],
    ["a date that isn't one", { ...billCard, dueOn: "2026-02-30" }],
    ["an unknown custody", { ...potCard, custody: "bank" }],
    ["money on a list item", { ...listCard, amountMinor: 100, currency: "ZAR" }],
    ["an empty item", { ...listCard, item: { text: "  ", quantity: null } }],
    ["a long item", { ...listCard, item: { text: "x".repeat(121), quantity: null } }],
    ["control characters", { ...listCard, item: { text: "bread\u0007", quantity: null } }],
    ["no quantity worth having", { ...listCard, item: { text: "bread", quantity: 0 } }],
    ["too many", { ...listCard, item: { text: "bread", quantity: 10000 } }],
    ["an empty title", { ...potCard, title: " " }],
    ["a kind Kitty doesn't confirm", { ...billCard, kind: "budget" }],
    ["nothing", null],
    ["a list", [billCard]],
  ])("refuses %s", (_, raw) => {
    expect(parsePlanCard(raw)).toBeNull();
  });

  test("an older card opens Planning as before; a newer one is confirmed here; a malformed one is refused, never treated as the older kind", () => {
    const legacy = card(undefined, { planning: { kind: "bill", title: "Water", amountMinor: 35000, currency: "ZAR", dueOn: null, itemId: null } });
    delete legacy.plan;
    expect(planDraftKind(legacy)).toBe("legacy");
    expect(planDraftKind(card(billCard))).toBe("plan");
    expect(planDraftKind(card({ ...billCard, amountMinor: -1 }, { planning: legacy.planning }))).toBe("invalid");
    expect(planDraftKind(card(null))).toBe("invalid");
    expect(planDraftKind({ ...card(billCard), intent: "expense" })).toBeNull();
    expect(planDraftOf(card(billCard, { planningMemberId: "m-me" }))).toBeNull();
    expect(planDraftOf(card(billCard, { groupId: null }))).toBeNull();
  });

  test("in words, money exact in the card's currency, with what it means", () => {
    expect(planCardLines(parsePlanCard(billCard)!)[0]).toMatch(/^Add bill · Water · R\s350,00 · due 2026-12-25$/);
    expect(planCardLines(parsePlanCard(potCard)!)).toEqual([expect.stringMatching(/^Add to pot · Holiday · R\s500,00$/), "Record only funds you hold. Kitty cannot verify or move them."]);
    expect(planCardLines(parsePlanCard(listCard)!)).toEqual(["Add to list · Woolies · bread ×2"]);
  });

  test("the request is built from the card and the version only", () => {
    expect(planDraftRequest(parsePlanCard(billCard)!, 4)).toEqual({
      kind: "create", body: { kind: "bill", title: "Water", targetMinor: 35000, dueOn: "2026-12-25", monthly: false, estimated: false, version: 4 },
    });
    expect(planDraftRequest(parsePlanCard(potCard)!, 7)).toEqual({ kind: "contribute", planId: POT, body: { amountMinor: 50000, version: 7 } });
    expect(planDraftRequest(parsePlanCard(listCard)!, 9)).toEqual({ kind: "add_item", planId: LIST, body: { text: "bread", quantity: 2, version: 9 } });
  });

  test("a ticket back from the browser is parsed again: anything off is refused", () => {
    expect(parsePlanDraftTicket(ticket(potCard, 7))).toEqual(ticket(potCard, 7));
    expect(parsePlanDraftTicket({ ...ticket(potCard), operationId: "again" })).toBeNull();
    expect(parsePlanDraftTicket({ ...ticket(potCard), version: -1 })).toBeNull();
    expect(parsePlanDraftTicket({ ...ticket(potCard), card: { ...potCard, amountMinor: 1e30 } })).toBeNull();
  });
});

describe("review: read only, as the person, against the group now", () => {
  test("a bill reads the person, the group and the board, and keeps the board's version and one new operation ID", async () => {
    const l = ledger(base());
    const r = await reviewPlanDraft(l.client, card(billCard), () => OP.toUpperCase());
    expect(r).toEqual({ ok: true, review: { ticket: ticket(billCard, 4), groupName: "Flat 4B", lines: planCardLines(parsePlanCard(billCard)!) } });
    expect(l.writes()).toEqual([]);
    expect(l.calls.map((c) => c.path).sort()).toEqual(["/groups/" + G, `/groups/${G}/plans`, "/me"].sort());
  });

  test("a pot or list is read by its exact ID; its version is the one confirmed", async () => {
    const l = ledger(base());
    const pot = await reviewPlanDraft(l.client, card(potCard), () => OP);
    expect(pot.ok && pot.review.ticket.version).toBe(7);
    const list = await reviewPlanDraft(l.client, card(listCard), () => OP);
    expect(list.ok && list.review.ticket.version).toBe(9);
    expect(l.calls.map((c) => c.path)).toContain(`/groups/${G}/plans/${LIST}`);
    expect(l.writes()).toEqual([]);
  });

  test.each([
    ["closed", { closed: true }],
    ["renamed", { title: "Holiday 2027" }],
    ["another kind", { kind: "budget" }],
    ["held differently", { custody: "holder" }],
  ])("a pot %s since the draft is refused", async (_, over) => {
    const l = ledger(base({ [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 200, body: detail(resource(POT, over)) }) }));
    expect(await reviewPlanDraft(l.client, card(potCard), () => OP)).toEqual({ ok: false, reason: "closed", message: M.closed });
  });

  test("a reply about another plan is never taken as this one", async () => {
    const l = ledger(base({ [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 200, body: detail(resource(LIST, {})) }) }));
    expect(await reviewPlanDraft(l.client, card(potCard), () => OP)).toMatchObject({ ok: false, reason: "closed" });
  });

  test("a removed or departed member, someone else's card, or a group gone: refused, and nothing about the group shown", async () => {
    const removed = ledger(base({ [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, members: GROUP.members.slice(1) } }) }));
    expect(await reviewPlanDraft(removed.client, card(billCard), () => OP)).toEqual({ ok: false, reason: "gone", message: M.gone });
    const other = ledger(base());
    expect(await reviewPlanDraft(other.client, card(billCard, { planningMemberId: SAM }), () => OP)).toMatchObject({ ok: false, reason: "gone" });
    const gone = ledger(base({ [`GET /groups/${G}`]: () => ({ status: 404 }) }));
    expect(await reviewPlanDraft(gone.client, card(potCard), () => OP)).toMatchObject({ ok: false, reason: "gone" });
    const plan404 = ledger(base({ [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 403 }) }));
    expect(await reviewPlanDraft(plan404.client, card(potCard), () => OP)).toMatchObject({ ok: false, reason: "closed" });
  });

  test("a group whose currency changed refuses the card's amount", async () => {
    const l = ledger(base({ [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, baseCurrency: "EUR" } }) }));
    expect(await reviewPlanDraft(l.client, card(billCard), () => OP)).toEqual({ ok: false, reason: "currency", message: M.currency });
  });

  test("no connection says so, and a malformed draft reads nothing at all", async () => {
    const off = ledger(base({ "GET /me": () => "network" }));
    expect(await reviewPlanDraft(off.client, card(billCard), () => OP)).toEqual({ ok: false, reason: "offline", message: M.offline });
    const l = ledger(base());
    expect(await reviewPlanDraft(l.client, card({ ...billCard, title: "" }), () => OP)).toEqual({ ok: false, reason: "invalid", message: M.invalid });
    expect(l.calls).toEqual([]);
  });
});

describe("confirm: one request, its operation ID as ID and key, at the reviewed version", () => {
  test.each([
    ["a bill", billCard, `/groups/${G}/plans`, { id: OP, version: 4, kind: "bill", title: "Water", targetMinor: 35000, dueOn: "2026-12-25", monthly: false, estimated: false }, water],
    ["a pot contribution", potCard, `/groups/${G}/plans/${POT}/contributions`, { id: OP, version: 4, amountMinor: 50000 }, holiday],
    ["a list item", listCard, `/groups/${G}/plans/${LIST}/items`, { id: OP, version: 4, text: "bread", quantity: 2 }, woolies],
  ])("%s", async (_, c, path, body, plan) => {
    const planId = plan.id;
    const l = ledger(base({ [`POST ${path}`]: () => ({ status: 200, body: detail(plan) }) }));
    const outcome = await confirmPlanDraft(l.client, ticket(c), false);
    expect(outcome).toMatchObject({ kind: "done", groupId: G, planId });
    expect(l.writes()).toEqual([{ method: "POST", path, key: OP, body }]);
  });

  test("a board changed since the review is never written over: check again", async () => {
    const l = ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => ({ status: 409, body: { code: "plan_changed" } }) }));
    expect(await confirmPlanDraft(l.client, ticket(potCard), false)).toEqual({ kind: "stale", message: M.stale });
  });

  test("no answer: the retry sends the very same request; a conflict then that is this one landing is done", async () => {
    let tries = 0;
    const l = ledger(base({
      [`POST /groups/${G}/plans/${POT}/contributions`]: () => (++tries === 1 ? "network" : { status: 409, body: { code: "plan_changed" } }),
      [`GET /groups/${G}/plans/${POT}`]: () => ({ status: 200, body: detail(holiday, { activity: tries ? [{ id: OP, actorId: ME, amountMinor: 50000 }] : [] }) }),
    }));
    expect(await confirmPlanDraft(l.client, ticket(potCard), false)).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await confirmPlanDraft(l.client, ticket(potCard), true)).toMatchObject({ kind: "done", planId: POT });
    const [first, second] = l.writes();
    expect(second).toEqual(first);
  });

  test("a bill retried after it landed finds the plan made with its operation ID", async () => {
    const l = ledger(base({
      [`POST /groups/${G}/plans`]: () => ({ status: 409, body: { code: "plan_changed" } }),
      [`GET /groups/${G}/plans/${OP}`]: () => ({ status: 200, body: detail(water) }),
    }));
    expect(await confirmPlanDraft(l.client, ticket(billCard), true)).toMatchObject({ kind: "done", planId: OP });
  });

  test.each([
    ["a bill under its ID that isn't the one sent", billCard, `/groups/${G}/plans`, OP, detail({ ...water, title: "Rates" })],
    ["a bill under its ID in another currency", billCard, `/groups/${G}/plans`, OP, detail(water, { currency: "EUR" })],
    ["its ID on someone else's contribution", potCard, `/groups/${G}/plans/${POT}/contributions`, POT, detail(holiday, { activity: [{ id: OP, actorId: SAM, amountMinor: 50000 }] })],
    ["its ID on another amount", potCard, `/groups/${G}/plans/${POT}/contributions`, POT, detail(holiday, { activity: [{ id: OP, actorId: ME, amountMinor: 1 }] })],
    ["its ID on another item", listCard, `/groups/${G}/plans/${LIST}/items`, LIST, detail(woolies, { items: [{ id: OP, text: "milk", quantity: 2, addedById: ME }] })],
    ["its ID on someone else's item", listCard, `/groups/${G}/plans/${LIST}/items`, LIST, detail(woolies, { items: [{ id: OP, text: "bread", quantity: 2, addedById: SAM }] })],
    ["the plan read as another member", potCard, `/groups/${G}/plans/${POT}/contributions`, POT, detail(holiday, { meId: SAM, activity: [{ id: OP, actorId: ME, amountMinor: 50000 }] })],
  ])("a retry is never called saved on %s", async (_, c, path, planId, read) => {
    const l = ledger(base({
      [`POST ${path}`]: () => ({ status: 409, body: { code: "plan_changed" } }),
      [`GET /groups/${G}/plans/${planId}`]: () => ({ status: 200, body: read }),
    }));
    expect(await confirmPlanDraft(l.client, ticket(c), true)).toEqual({ kind: "refused", message: M.refused });
  });

  test("a retry finds its item, added by this member, still on the list", async () => {
    const l = ledger(base({
      [`POST /groups/${G}/plans/${LIST}/items`]: () => ({ status: 409, body: { code: "plan_changed" } }),
      [`GET /groups/${G}/plans/${LIST}`]: () => ({ status: 200, body: detail(woolies, { items: [{ id: OP.toUpperCase(), text: "bread", quantity: 2, addedById: ME }] }) }),
    }));
    expect(await confirmPlanDraft(l.client, ticket(listCard), true)).toMatchObject({ kind: "done", planId: LIST });
  });

  test.each([
    ["another plan", detail(resource(LIST, {}))],
    ["another person", detail(holiday, { meId: SAM })],
    ["another currency", detail(holiday, { currency: "EUR" })],
  ])("a saved reply about %s is never this card saved", async (_, reply) => {
    const l = ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => ({ status: 200, body: reply }) }));
    expect(await confirmPlanDraft(l.client, ticket(potCard), false)).toEqual({ kind: "refused", message: M.refused });
  });

  test("a second tap while the first is out sends nothing more", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const l = ledger(base({ [`POST /groups/${G}/plans/${LIST}/items`]: async () => (await held, { status: 200, body: detail(woolies) }) }));
    const a = confirmPlanDraft(l.client, ticket(listCard), false);
    const b = confirmPlanDraft(l.client, ticket(listCard), false);
    expect(b).toBe(a);
    release();
    expect(await a).toMatchObject({ kind: "done" });
    expect(l.writes()).toHaveLength(1);
    // Once answered, the same ticket may go again (a retry), still as the same request.
    await confirmPlanDraft(l.client, ticket(listCard), true);
    expect(l.writes()[1]).toEqual(l.writes()[0]);
  });

  test("the same operation ID with anything else changed, while the first is out, is refused and sends nothing", async () => {
    const h = hold();
    const l = ledger(base({ [`POST /groups/${G}/plans/${LIST}/items`]: h.after({ status: 200, body: detail(woolies) }) }));
    const first = confirmPlanDraft(l.client, ticket(listCard), false);
    const changed = [
      { ...ticket(listCard), version: 5 },
      { ...ticket(listCard), memberId: SAM },
      ticket({ ...listCard, item: { text: "milk", quantity: 2 } }),
      ticket(potCard),
    ].map((t) => confirmPlanDraft(l.client, t, false));
    changed.forEach((p) => expect(p).not.toBe(first));
    // The same ticket in other letters is the same ticket: it waits for the first.
    expect(confirmPlanDraft(l.client, { ...ticket(listCard), operationId: OP.toUpperCase(), memberId: ME.toUpperCase() }, true)).toBe(first);
    h.release();
    expect(await Promise.all(changed)).toEqual(changed.map(() => ({ kind: "refused", message: M.invalid })));
    expect(await first).toMatchObject({ kind: "done", planId: LIST });
    expect(l.writes()).toHaveLength(1);

    // Cleared once answered: a changed ticket is then a request of its own, checked as itself.
    expect(await confirmPlanDraft(l.client, { ...ticket(listCard), memberId: SAM }, false)).toEqual({ kind: "gone", message: M.gone });
    expect(l.writes()).toHaveLength(1);
  });

  test("another client's confirm of the same ticket never waits for, or hears, this one: each checks its own caller", async () => {
    const h = hold();
    const mine = ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: h.after({ status: 200, body: detail(holiday) }) }));
    const sams = ledger(base({
      "GET /me": () => ({ status: 200, body: { id: "user-sam", displayName: "Sam", email: null } }),
      [`POST /groups/${G}/plans/${POT}/contributions`]: () => ({ status: 200, body: detail(holiday, { meId: SAM }) }),
    }));
    const a = confirmPlanDraft(mine.client, ticket(potCard), false);
    const b = confirmPlanDraft(sams.client, ticket(potCard), false);
    expect(b).not.toBe(a);
    expect(await b).toEqual({ kind: "gone", message: M.gone }); // answered while the first is still out
    expect(sams.writes()).toEqual([]);
    h.release();
    expect(await a).toMatchObject({ kind: "done", planId: POT });
    expect(mine.writes()).toHaveLength(1);
  });

  test("the same person on another client sends their own request: the ledger's answer to it is the one they hear", async () => {
    const h = hold();
    const first = ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: h.after({ status: 200, body: detail(holiday) }) }));
    const second = ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => ({ status: 409, body: { code: "request_in_progress" } }) }));
    const a = confirmPlanDraft(first.client, ticket(potCard), false);
    expect(await confirmPlanDraft(second.client, ticket(potCard), false)).toEqual({ kind: "uncertain", message: M.busy });
    // The very same request, same key: the ledger, not this client, settles which one counts.
    expect(second.writes()).toEqual([{ method: "POST", path: `/groups/${G}/plans/${POT}/contributions`, key: OP, body: { id: OP, version: 4, amountMinor: 50000 } }]);
    h.release();
    expect(await a).toMatchObject({ kind: "done" });
  });

  test("someone no longer in the group sends nothing", async () => {
    const l = ledger(base({ [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, members: GROUP.members.slice(1) } }) }));
    expect(await confirmPlanDraft(l.client, ticket(potCard), false)).toEqual({ kind: "gone", message: M.gone });
    expect(l.writes()).toEqual([]);
  });

  test("a person whose place in the group was replaced since the review sends nothing, on a first try or a retry", async () => {
    const rejoined = { ...GROUP, members: [{ ...GROUP.members[0]!, id: "44444444-4444-4444-8444-444444444444" }, GROUP.members[1]!] };
    const l = ledger(base({ [`GET /groups/${G}`]: () => ({ status: 200, body: rejoined }) }));
    expect(await confirmPlanDraft(l.client, ticket(potCard), false)).toEqual({ kind: "gone", message: M.gone });
    expect(await confirmPlanDraft(l.client, ticket(potCard), true)).toEqual({ kind: "gone", message: M.gone });
    expect(l.writes()).toEqual([]);
  });

  test("a group that keeps another currency now is never sent the card's amount; a list item has no amount to check", async () => {
    const l = ledger(base({
      [`GET /groups/${G}`]: () => ({ status: 200, body: { ...GROUP, baseCurrency: "EUR" } }),
      [`POST /groups/${G}/plans/${LIST}/items`]: () => ({ status: 200, body: detail(woolies, { currency: "EUR" }) }),
    }));
    expect(await confirmPlanDraft(l.client, ticket(billCard), false)).toEqual({ kind: "refused", message: M.currency });
    expect(await confirmPlanDraft(l.client, ticket(potCard), true)).toEqual({ kind: "refused", message: M.currency });
    expect(l.writes()).toEqual([]);
    expect(await confirmPlanDraft(l.client, ticket(listCard), false)).toMatchObject({ kind: "done" });
  });

  test("a ticket changed on the way back is refused before anything is read", async () => {
    const l = ledger(base());
    expect(await confirmPlanDraft(l.client, { ...ticket(potCard), card: { ...potCard, planId: "x" } }, false)).toEqual({ kind: "refused", message: M.invalid });
    expect(l.calls).toEqual([]);
  });

  test("the ledger's answers, in Kitty's words", async () => {
    const answer = (reply: Reply) => ledger(base({ [`POST /groups/${G}/plans/${POT}/contributions`]: () => reply }));
    expect(await confirmPlanDraft(answer({ status: 422, body: { code: "invalid" } }).client, ticket(potCard), false)).toEqual({ kind: "refused", message: M.refused });
    expect(await confirmPlanDraft(answer({ status: 409, body: { code: "request_in_progress" } }).client, ticket(potCard), false)).toEqual({ kind: "uncertain", message: M.busy });
    expect(await confirmPlanDraft(answer({ status: 404 }).client, ticket(potCard), false)).toEqual({ kind: "gone", message: M.gone });
    expect(await confirmPlanDraft(answer({ status: 500 }).client, ticket(potCard), false)).toEqual({ kind: "uncertain", message: M.uncertain });
  });
});

describe("the card's steps", () => {
  const review: PlanDraftReview = { ticket: ticket(potCard), groupName: "Flat 4B", lines: [] };
  const run = (...events: Parameters<typeof planDraftReducer>[1][]) => events.reduce<PlanDraftState>(planDraftReducer, planDraftStart);

  test("Confirm only after a review; a second Confirm while sending, or once done, does nothing", () => {
    expect(run({ type: "confirm" })).toEqual(planDraftStart);
    const sending = run({ type: "check" }, { type: "checked", result: { ok: true, review } }, { type: "confirm" });
    expect(sending).toEqual({ step: "sending", review, retry: false });
    expect(planDraftReducer(sending, { type: "confirm" })).toBe(sending);
    const done = planDraftReducer(sending, { type: "sent", outcome: { kind: "done", groupId: G, planId: POT, message: "Saved" } });
    expect(done).toEqual({ step: "done", groupId: G, planId: POT, message: "Saved" });
    expect(planDraftReducer(done, { type: "confirm" })).toBe(done);
    expect(planDraftReducer(done, { type: "check" })).toBe(done);
  });

  test("no answer keeps the review: Try again is a retry of the same ticket", () => {
    const uncertain = run({ type: "check" }, { type: "checked", result: { ok: true, review } }, { type: "confirm" }, { type: "sent", outcome: { kind: "uncertain", message: M.uncertain } });
    expect(uncertain).toEqual({ step: "uncertain", review, message: M.uncertain });
    expect(planDraftReducer(uncertain, { type: "check" })).toBe(uncertain); // never a new operation ID while one may have landed
    expect(planDraftReducer(uncertain, { type: "confirm" })).toEqual({ step: "sending", review, retry: true });
  });

  test("stale or offline may check again; gone, refused or malformed may not", () => {
    const stale = run({ type: "check" }, { type: "checked", result: { ok: true, review } }, { type: "confirm" }, { type: "sent", outcome: { kind: "stale", message: M.stale } });
    expect(planDraftReducer(stale, { type: "check" })).toEqual({ step: "checking" });
    const offline = run({ type: "check" }, { type: "checked", result: { ok: false, reason: "offline", message: M.offline } });
    expect(planDraftReducer(offline, { type: "check" })).toEqual({ step: "checking" });
    for (const reason of ["invalid", "gone", "closed", "currency"] as const) {
      const final = run({ type: "check" }, { type: "checked", result: { ok: false, reason, message: M[reason] } });
      expect(final).toEqual({ step: "problem", message: M[reason], final: true });
      expect(planDraftReducer(final, { type: "check" })).toBe(final);
    }
  });
});
