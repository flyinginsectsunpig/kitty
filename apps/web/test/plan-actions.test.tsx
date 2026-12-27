import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { revalidatePath } from "next/cache";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { confirmPlanAction, reviewPlanAction } from "@/app/plans/money-actions";
import { ActionForm, ActionReviewPanel, PlanActions } from "@/components/plans/PlanActions";
import { PlanDetail } from "@/components/plans/PlanDetail";
import { getLedger } from "@/lib/ledger";
import { detailList } from "@/lib/list-actions";
import {
  ACTION_MESSAGES as M, actionContext, actionReducer, actionsFor, detailActions, idleActions, newDraft, parseActionTicket, parseDraft, payDefault, reviewAction,
  sameRequest, sharePreview, type ActionCheck, type ActionContext, type ActionDraft, type ActionEvent, type ActionReview, type ActionState, type ActionTicket,
} from "@/lib/plan-actions";
import { planDetailView } from "@/lib/plan-feed";

vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const POT = "aaaaaaaa-0000-4000-8000-000000000001";
const BILL = "aaaaaaaa-0000-4000-8000-000000000002";
const ME = "c0000000-0000-4000-8000-000000000001";
const SAM = "c0000000-0000-4000-8000-000000000002";
const LERATO = "c0000000-0000-4000-8000-000000000003";
const ZOLA = "c0000000-0000-4000-8000-000000000004";
const TODAY = "2026-12-22";

const resource = (id: string, over: Partial<PlanResource>): PlanResource => ({
  id, kind: "bill", title: "Plan", category: "other", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null, monthly: false,
  estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null,
  budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const rent = resource(BILL, { title: "Rent", category: "rent", targetMinor: 500000, usedMinor: 100000, remainingMinor: 400000, dueOn: "2026-12-23" });
const housePot = resource(POT, { kind: "pot", title: "House pot", targetMinor: 200000, usedMinor: 50000, remainingMinor: 150000, custody: "members" });
const tripKitty = resource(POT, { kind: "pot", title: "Trip kitty", targetMinor: 100000, usedMinor: 30000, remainingMinor: 70000, custody: "holder", holderId: ME, pledgedMinor: 10000 });

const event = (id: string, action: string, actorId: string, amountMinor = 0, over: Partial<PlanResourceDetail["activity"][number]> = {}) =>
  ({ id, itemId: POT, action, actorId, amountMinor, date: "2026-12-20", sourceId: null, reversed: false, note: "", memberId: null, ...over });
const detail = (plan: PlanResource, over: Partial<PlanResourceDetail> = {}): PlanResourceDetail => ({
  version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan, activity: [], missingRates: 0, items: null, ...over,
});
const MEMBERS = [
  { id: ME, displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "FNB 123456" },
  { id: SAM, displayName: "Sam", userId: "u2", isPlaceholder: false, paymentDetails: "Capitec 987654" },
  { id: LERATO, displayName: "Lerato", userId: null, isPlaceholder: true, paymentDetails: "" },
];
const FLAT = { id: G1, name: "Flat 4B", baseCurrency: "ZAR", colour: "teal", kind: "household", coordinatorMemberId: ME, members: MEMBERS } as unknown as GroupDto;
const TRIP = { ...FLAT, kind: "casual" } as GroupDto;

const ctxOf = (plan: PlanResource, group: GroupDto = FLAT, over: Partial<PlanResourceDetail> = {}) => actionContext(G1, detail(plan, over), group) as ActionContext;
const flat = (text: string) => text.replace(/\s+/g, " ");
const draft = (kind: ActionDraft["kind"], amount: string, over: Partial<ActionDraft> = {}): ActionDraft => ({ ...newDraft(kind), amount, ...over });
const ok = (r: ReturnType<typeof reviewAction>) => {
  if (!r.ok) throw new Error(`Expected a review, got: ${r.error}`);
  return { ...r, shown: { ...r.shown, consequences: r.shown.consequences.map(flat), amountText: flat(r.shown.amountText) } };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 12));
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(getLedger).mockReset();
});
afterEach(() => vi.useRealTimers());

describe("what's offered, from the plan and its group just read", () => {
  test("the caller is 'you', people are named as the group names them, and nothing else about them comes along", () => {
    const ctx = ctxOf(rent);
    expect(ctx).toMatchObject({ groupId: G1, planId: BILL, version: 7, currency: "ZAR", meId: ME, household: true });
    expect(ctx.members).toEqual([{ id: ME, name: "you" }, { id: SAM, name: "Sam" }, { id: LERATO, name: "Lerato" }]);
    expect(JSON.stringify(ctx)).not.toMatch(/FNB|Capitec|u1|u2|isPlaceholder|paymentDetails/);
  });

  test("another group, a caller no longer in it, a currency moved on, or a budget or list: no actions", () => {
    expect(actionContext(G2, detail(rent), FLAT)).toEqual({ problem: "gone" });
    expect(actionContext(G1, detail(rent), { ...FLAT, members: MEMBERS.slice(1) } as GroupDto)).toEqual({ problem: "gone" });
    expect(actionContext(G1, detail(rent), { ...FLAT, baseCurrency: "USD" })).toEqual({ problem: "currency" });
    expect(actionContext(G1, detail(resource(BILL, { kind: "budget" })), FLAT)).toEqual({ problem: "unsupported" });
    expect(actionContext(G1, detail(resource(BILL, { kind: "list" })), FLAT)).toEqual({ problem: "unsupported" });
    expect(actionContext(G1, detail(rent, { version: -1 }), FLAT)).toEqual({ problem: "failed" });
    expect(detailActions(G1, detail(rent), { ...FLAT, baseCurrency: "USD" }, TODAY)).toEqual({ notice: M.currency });
    expect(detailActions(G1, detail(resource(BILL, { kind: "budget" })), FLAT, TODAY)).toBeNull();
    expect(detailActions(G1, detail(rent), FLAT, TODAY)).toMatchObject({ today: TODAY, ctx: { planId: BILL } });
  });

  test("a pot takes money while it's short and pledges always; only its holder spends, and only what's held", () => {
    expect(actionsFor(ctxOf(housePot))).toEqual(["contribute", "pledge"]);
    expect(actionsFor(ctxOf(tripKitty))).toEqual(["contribute", "pledge", "spend"]);
    expect(actionsFor(ctxOf({ ...tripKitty, holderId: SAM }))).toEqual(["contribute", "pledge"]);
    expect(actionsFor(ctxOf({ ...tripKitty, usedMinor: 0 }))).toEqual(["contribute", "pledge"]);
    expect(actionsFor(ctxOf({ ...housePot, usedMinor: 200000, remainingMinor: 0 }))).toEqual(["pledge"]);
    expect(actionsFor(ctxOf({ ...housePot, closed: true }))).toEqual([]);
  });

  test("a bill is paid while some is left, or while it's an estimate; a paid or closed one takes nothing", () => {
    expect(actionsFor(ctxOf(rent))).toEqual(["pay"]);
    expect(actionsFor(ctxOf({ ...rent, usedMinor: 500000, remainingMinor: 0 }))).toEqual([]);
    expect(actionsFor(ctxOf({ ...rent, usedMinor: 500000, remainingMinor: 0, estimated: true }))).toEqual(["pay"]);
    expect(actionsFor(ctxOf({ ...rent, closed: true }))).toEqual([]);
  });

  test("a payment starts split, by the group's default, whenever someone else is in it; alone, as the payer's own", () => {
    expect(payDefault(ctxOf(rent))).toBe("split");
    expect(payDefault(ctxOf(rent, TRIP))).toBe("split");
    expect(payDefault(ctxOf(rent, { ...FLAT, members: MEMBERS.slice(0, 1) } as GroupDto))).toBe("mine");
    expect(payDefault(ctxOf(housePot))).toBe("mine");
  });
});

describe("the review: exact amounts, each person's part, and who owes whom", () => {
  test("adding to a pot: exact minor units, dated today, at the version read; no expense and no debt", () => {
    const r = ok(reviewAction(ctxOf(housePot), draft("contribute", "1 234,56"), TODAY));
    expect(r.request).toEqual({ kind: "contribute", body: { version: 7, amountMinor: 123456, date: TODAY, note: null } });
    expect(r.shown.amountText).toBe("R 1 234,56");
    expect(r.shown.consequences).toEqual([
      "Each person keeps what they put in: this records it as yours, in the pot.",
      "The pot will have R 1 734,56 of R 2 000,00.",
      "No expense is recorded and nobody owes anything.",
    ]);
    expect(reviewAction(ctxOf(housePot), draft("contribute", "1 500,01"), TODAY)).toMatchObject({ ok: false, field: "amount", error: expect.stringMatching(/^Only R\s1\s500,00 is still to go/) });
  });

  test("a pledge is a promise, never money, and says which pledge of yours it replaces", () => {
    const before = ctxOf(housePot, FLAT, { activity: [event("e2", "pledge", SAM, 5000), event("e1", "pledge", ME, 20000)] });
    const r = ok(reviewAction(before, draft("pledge", "300"), TODAY));
    expect(r.request).toEqual({ kind: "pledge", body: { version: 7, amountMinor: 30000, note: null } });
    expect(r.shown.consequences).toEqual(["A promise, not money: nothing is paid and nobody owes anything.", "It replaces your pledge of R 200,00."]);
    expect(reviewAction(before, draft("pledge", "2 000,01"), TODAY)).toMatchObject({ ok: false, field: "amount" });
  });

  test("the holder spends only what's held, from the pot's money, never as an expense: nobody owes anything", () => {
    const r = ok(reviewAction(ctxOf(tripKitty), draft("spend", "300"), TODAY));
    expect(r.request).toEqual({ kind: "spend", body: { version: 7, amountMinor: 30000, date: TODAY, note: null, expenseId: null, pooled: true } });
    expect(r.shown.consequences).toEqual([
      "You hold R 300,00: this spends all of it, and nothing will be left in the pot.",
      "Paid from the money you hold for the pot: no expense is recorded and nobody owes anything.",
      "Pledges (R 100,00) aren't money in the pot, so they can't be spent.",
      "The goal stays R 1 000,00.",
    ]);
    expect(reviewAction(ctxOf(tripKitty), draft("spend", "300,01"), TODAY)).toMatchObject({ ok: false, field: "amount" });
    // Someone else's pot to hold: not theirs to spend.
    expect(reviewAction(ctxOf({ ...tripKitty, holderId: SAM }), draft("spend", "10"), TODAY)).toEqual({ ok: false, field: null, error: M.unavailable });
  });

  test("a bill paid in part says what's left; paid in full says so; never more than is left", () => {
    const part = ok(reviewAction(ctxOf(rent), draft("pay", "1 000"), TODAY));
    expect(part.request).toEqual({ kind: "pay", body: { version: 7, amountMinor: 100000, date: TODAY, note: null, expenseId: null, pooled: false, weights: null } });
    expect(part.shown.consequences).toEqual(["R 3 000,00 will be left to pay.", "Recorded as an expense you paid, for you alone. Nobody owes anything."]);
    expect(ok(reviewAction(ctxOf(rent), draft("pay", "4 000"), TODAY)).shown.consequences[0]).toBe("That pays the bill in full.");
    expect(reviewAction(ctxOf(rent), draft("pay", "4 000,01"), TODAY)).toMatchObject({ ok: false, field: "amount", error: expect.stringMatching(/^Only R\s4\s000,00 is left to pay/) });
    // An estimate can be paid past.
    const estimate = ctxOf({ ...rent, estimated: true, targetMinor: 85000, usedMinor: 90000, remainingMinor: -5000 });
    expect(ok(reviewAction(estimate, draft("pay", "50"), TODAY)).shown.consequences[0]).toBe("Paid so far will be R 950,00 of an estimated R 850,00.");
  });

  test("household money: no expense, nobody owes; only a household has it", () => {
    const r = ok(reviewAction(ctxOf(rent), draft("pay", "500", { paidAs: "household" }), TODAY));
    expect(r.request.body).toMatchObject({ pooled: true, weights: null, expenseId: null });
    expect(r.shown.consequences[1]).toBe("Paid from household money: no expense is recorded and nobody owes anything.");
    expect(reviewAction(ctxOf(rent, TRIP), draft("pay", "500", { paidAs: "household" }), TODAY)).toEqual({ ok: false, field: null, error: M.household });
  });

  test("a household split by shares: each exact part as the ledger rounds it, adding up to the payment, sent as those very shares", () => {
    const r = ok(reviewAction(ctxOf(rent), draft("pay", "100", { paidAs: "split", shares: { [ME]: "2" } }), TODAY));
    expect(r.shown.shares!.map((l) => [l.name, l.weight, l.minor])).toEqual([["you", 2, 5000], ["Sam", 1, 2500], ["Lerato", 1, 2500]]);
    expect(r.request.body).toMatchObject({ pooled: false, weights: { [ME]: 2, [SAM]: 1, [LERATO]: 1 } });
    expect(r.shown.consequences.slice(1)).toEqual(["Recorded as an expense you paid, split by shares between you, Sam and Lerato.", "Sam and Lerato will each owe you their part."]);
    // A cent that won't divide goes in the ledger's member order, and nothing is lost.
    const odd = ok(reviewAction(ctxOf(rent), draft("pay", "100,01", { paidAs: "split" }), TODAY));
    expect(odd.shown.shares!.map((l) => l.minor)).toEqual([3334, 3334, 3333]);
    expect(odd.shown.shares!.reduce((t, l) => t + l.minor, 0)).toBe(10001);
    expect(flat(odd.shown.summary)).toContain("You: R 33,34 · 1 share. Sam: R 33,34 · 1 share. Lerato: R 33,33 · 1 share.");
  });

  test("a casual group splits equally; shares that aren't whole numbers from 1 to 1000 are asked for again", () => {
    const r = ok(reviewAction(ctxOf(rent, TRIP), draft("pay", "90", { paidAs: "split", shares: { [ME]: "5" } }), TODAY));
    expect(r.shown.shares!.map((l) => [l.weight, l.minor])).toEqual([[null, 3000], [null, 3000], [null, 3000]]);
    expect(r.request.body).toMatchObject({ weights: { [ME]: 1, [SAM]: 1, [LERATO]: 1 } });
    expect(r.shown.consequences[1]).toBe("Recorded as an expense you paid, split equally between you, Sam and Lerato.");
    for (const bad of ["0", "1.5", "1001", "", "two"]) {
      expect(reviewAction(ctxOf(rent), draft("pay", "90", { paidAs: "split", shares: { [SAM]: bad } }), TODAY)).toEqual({ ok: false, field: "shares", error: M.shares });
    }
  });

  test("amounts are read exactly in the group's currency, or asked for again", () => {
    for (const bad of ["", "abc", "0", "-5", "1.234", "12,345"]) expect(reviewAction(ctxOf(rent), draft("pay", bad), TODAY)).toEqual({ ok: false, field: "amount", error: M.amount });
    expect(reviewAction(ctxOf({ ...rent, estimated: true }), draft("pay", "100 000 000,01"), TODAY)).toEqual({ ok: false, field: "amount", error: M.big });
    expect(reviewAction(ctxOf({ ...rent, closed: true }), draft("pay", "10"), TODAY)).toEqual({ ok: false, field: null, error: M.closed });
  });

  test("the parts show as the shares are typed, only once every share and the amount can be read", () => {
    const ctx = ctxOf(rent);
    expect(sharePreview(ctx, draft("pay", "100", { paidAs: "split", shares: { [SAM]: "3" } }))!.map((l) => l.minor)).toEqual([2000, 6000, 2000]);
    expect(sharePreview(ctx, draft("pay", "", { paidAs: "split" }))).toBeNull();
    expect(sharePreview(ctx, draft("pay", "100", { paidAs: "split", shares: { [SAM]: "0" } }))).toBeNull();
    expect(sharePreview(ctxOf(rent, TRIP), draft("pay", "100", { paidAs: "split" }))).toBeNull();
  });
});

describe("the server takes only what this page sends", () => {
  const request = { kind: "pay", body: { version: 7, amountMinor: 100000, date: TODAY, note: null, expenseId: null, pooled: false, weights: { [ME]: 1, [SAM]: 1 } } };
  const ticket = { operationId: "dddddddd-0000-4000-8000-000000000001", groupId: G1, planId: BILL, version: 7, today: TODAY, request };

  test("a draft as typed, and nothing else", () => {
    const good = draft("pay", "100", { paidAs: "split", shares: { [ME]: "2" } });
    expect(parseDraft(good)).toEqual(good);
    for (const bad of [null, [], "x", { ...good, kind: "withdraw" }, { ...good, paidAs: "theirs" }, { ...good, amount: 100 }, { ...good, amount: "1".repeat(41) }, { ...good, shares: [] }, { ...good, shares: { [ME]: 2 } }]) {
      expect(parseDraft(bad)).toBeNull();
    }
  });

  test("a ticket only as reviewed: never linked to an expense, never a note, never household money and a split at once", () => {
    expect(parseActionTicket({ ...ticket, operationId: ticket.operationId.toUpperCase() })).toEqual(ticket);
    const body = request.body;
    for (const bad of [
      { ...ticket, operationId: "op-1" },
      { ...ticket, version: 8 },
      { ...ticket, today: "2026-02-30" },
      { ...ticket, request: { ...request, kind: "withdraw" } },
      { ...ticket, request: { ...request, body: { ...body, expenseId: G2 } } },
      { ...ticket, request: { ...request, body: { ...body, note: "for Sam" } } },
      { ...ticket, request: { ...request, body: { ...body, pooled: true } } },
      { ...ticket, request: { ...request, body: { ...body, amountMinor: 0 } } },
      { ...ticket, request: { ...request, body: { ...body, amountMinor: 1.5 } } },
      { ...ticket, request: { ...request, body: { ...body, weights: { m1: 1 } } } },
      { ...ticket, request: { ...request, body: { ...body, weights: { [ME]: 1001 } } } },
      { ...ticket, request: { ...request, body: { ...body, memberId: SAM } } },
      { ...ticket, request: { kind: "spend", body: { ...body, weights: undefined, pooled: false } } },
    ]) {
      expect(parseActionTicket(bad)).toBeNull();
    }
  });

  test("the same request, whatever order a split's people come in", () => {
    const a = parseActionTicket(ticket)!.request;
    const b = parseActionTicket({ ...ticket, request: { ...request, body: { ...request.body, weights: { [SAM]: 1, [ME]: 1 } } } })!.request;
    expect(sameRequest(a, b)).toBe(true);
    expect(sameRequest(a, { ...b, body: { ...b.body, amountMinor: 100001 } } as typeof b)).toBe(false);
  });
});

describe("the actions' state", () => {
  const review = { kind: "pay", heading: "Pay", amountText: "R 10,00", currency: "ZAR", consequences: [], shares: null, summary: "", ticket: {} } as unknown as ActionReview;
  const run = (...events: ActionEvent[]) => events.reduce<ActionState>(actionReducer, idleActions());
  const opened: ActionEvent = { type: "open", draft: draft("pay", "10") };
  const checked: ActionEvent = { type: "checked", draft: draft("pay", "10"), result: { ok: true, review } };

  test("one check and one send at a time: a second press while one is out changes nothing", () => {
    const checking = run(opened, { type: "check" });
    expect(checking.busy).toBe("checking");
    expect(actionReducer(checking, { type: "check" })).toBe(checking);
    expect(actionReducer(checking, { type: "close" })).toBe(checking);
    const sending = run(opened, checked, { type: "send" });
    expect(sending.busy).toBe("sending");
    expect(actionReducer(sending, { type: "send" })).toBe(sending);
    expect(actionReducer(sending, { type: "edit" })).toBe(sending);
    expect(actionReducer(sending, { type: "open", draft: draft("pay", "99") })).toBe(sending);
    expect(run(opened, { type: "send" }).busy).toBeNull();
  });

  test("sent without an answer it stays as it was: no editing, no other action, only sending it again or leaving it", () => {
    const pending = run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "uncertain", message: M.uncertain } });
    expect(pending).toMatchObject({ pending: true, busy: null, message: M.uncertain, review: { view: review } });
    expect(actionReducer(pending, { type: "edit" })).toBe(pending);
    expect(actionReducer(pending, { type: "close" })).toBe(pending);
    expect(actionReducer(pending, { type: "change", patch: { amount: "99" } })).toBe(pending);
    expect(actionReducer(pending, { type: "check" })).toBe(pending);
    expect(actionReducer(pending, { type: "open", draft: draft("pay", "99") })).toMatchObject({ review: { view: review }, draft: { amount: "10" }, message: M.uncertain });
    expect(actionReducer(pending, { type: "send" }).busy).toBe("sending");
    expect(actionReducer(pending, { type: "leave" })).toEqual(idleActions());
  });

  test("saved, it's put away with what was saved; changed, refused or gone, each says why", () => {
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "done", message: "Saved" } })).toEqual({ ...idleActions(), saved: "Saved" });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "stale", message: M.stale } })).toMatchObject({ review: null, message: M.stale, draft: { amount: "10" } });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "unsent", message: M.offline } })).toMatchObject({ review: { view: review }, pending: false, message: M.offline });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "refused", message: M.refused } })).toMatchObject({ review: null, message: M.refused });
    const gone = run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "gone", message: M.gone } });
    expect(gone).toEqual({ ...idleActions(), gone: M.gone });
    expect(actionReducer(gone, opened)).toBe(gone);
    // What's wrong with a field is said by that field.
    expect(run(opened, { type: "checked", draft: draft("pay", "x"), result: { ok: false, error: M.amount, field: "amount" } })).toMatchObject({ errors: { amount: M.amount }, message: null });
    expect(run(opened, { type: "checked", draft: draft("pay", "x"), result: { ok: false, gone: true, message: M.gone } }).gone).toBe(M.gone);
  });
});

// The ledger, as openapi-fetch answers: by method and route; a list of replies answers in turn; a thrown Error is no reply.
type Reply = { status: number; data?: unknown; error?: unknown } | Error;
type Call = { method: string; path: string; options: { params?: { path?: Record<string, string> }; body?: Record<string, unknown>; headers?: Record<string, string> } };
function fakeLedger(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const answer = (method: string) => async (path: string, options: Call["options"] = {}) => {
    calls.push({ method, path, options: structuredClone(options) });
    const route = routes[`${method} ${path}`];
    const reply = (Array.isArray(route) ? route.shift() : route) ?? { status: 500 };
    if (reply instanceof Error) throw reply;
    return { data: reply.data, error: reply.error, response: new Response(null, { status: reply.status }) };
  };
  const client = { GET: vi.fn(answer("GET")), POST: vi.fn(answer("POST")) } as unknown as LedgerClient;
  vi.mocked(getLedger).mockResolvedValue(client);
  return { calls, posts: () => calls.filter((c) => c.method === "POST") };
}

const read = (plan: PlanResource, over: Partial<PlanResourceDetail> = {}) => ({ status: 200, data: detail(plan, over) });
const group = (g: GroupDto = FLAT) => ({ status: 200, data: g });
const reads = (plan: PlanResource | Reply[] = rent, g: Reply = group()) => ({
  "GET /groups/{groupId}/plans/{planId}": Array.isArray(plan) ? plan : read(plan),
  "GET /groups/{groupId}": g,
});
const PAYMENTS = "POST /groups/{groupId}/plans/{planId}/payments";
const split = draft("pay", "1 000", { paidAs: "split" });

describe("reviewing on the server", () => {
  test("the plan and its group are read just now, as the caller; the summary comes with an operation ID made once, at the version read", async () => {
    const ledger = fakeLedger(reads());
    const result = await reviewPlanAction({ groupId: G1, planId: BILL.toUpperCase(), draft: split });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.review.ticket).toMatchObject({ groupId: G1, planId: BILL, version: 7, today: TODAY });
    expect(isUuid(result.review.ticket.operationId)).toBe(true);
    expect(result.review.ticket.request.body).toMatchObject({ amountMinor: 100000, weights: { [ME]: 1, [SAM]: 1, [LERATO]: 1 } });
    expect(result.review.shares!.map((l) => l.minor)).toEqual([33334, 33333, 33333]);
    expect(ledger.calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual(["GET /groups/{groupId}", "GET /groups/{groupId}/plans/{planId}"]);
    expect(ledger.calls.every((c) => c.options.params?.path?.groupId === G1)).toBe(true);
    expect(ledger.posts()).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/FNB|Capitec|u1|u2/);
  });

  test("checked against the fresh figures, not the page's: what's left now is what can be paid", async () => {
    fakeLedger(reads({ ...rent, usedMinor: 450000, remainingMinor: 50000 }));
    expect(await reviewPlanAction({ groupId: G1, planId: BILL, draft: split })).toMatchObject({ ok: false, field: "amount", message: expect.stringMatching(/^Only R\s500,00 is left/) });
    fakeLedger(reads({ ...rent, usedMinor: 500000, remainingMinor: 0 }));
    expect(await reviewPlanAction({ groupId: G1, planId: BILL, draft: split })).toEqual({ ok: false, field: null, message: M.unavailable });
  });

  test("anything but two IDs and this page's draft never reaches the ledger", async () => {
    for (const input of [null, "x", { groupId: "g1", planId: BILL, draft: split }, { groupId: G1, planId: `${BILL}/../members`, draft: split }, { groupId: G1, planId: BILL, draft: { ...split, kind: "withdraw" } }]) {
      expect(await reviewPlanAction(input)).toEqual({ ok: false, message: M.invalid });
    }
    expect(getLedger).not.toHaveBeenCalled();
  });

  test("not theirs any more, a currency moved on, a list, no connection or a failing ledger: each in Kitty's words", async () => {
    const review = () => reviewPlanAction({ groupId: G1, planId: BILL, draft: split });
    fakeLedger(reads([{ status: 403, error: { detail: "Member u2 is not in g1" } }]));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(rent, { status: 404 }));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(rent, group({ ...FLAT, members: MEMBERS.slice(1) } as GroupDto)));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    // A group that comes back as another is never this plan's.
    fakeLedger(reads(rent, group({ ...FLAT, id: G2 })));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(rent, group({ ...FLAT, baseCurrency: "USD" })));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.currency });
    fakeLedger(reads(resource(BILL, { kind: "list" })));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.unavailable });
    fakeLedger(reads([new TypeError("fetch failed")]));
    expect(await review()).toEqual({ ok: false, message: M.offline });
    fakeLedger(reads(rent, { status: 500, error: { detail: "Npgsql timeout for u2" } }));
    const failed = await review();
    expect(failed).toEqual({ ok: false, message: M.failed });
    expect(JSON.stringify(failed)).not.toMatch(/Npgsql|u2/);
    // A reply about another plan is never acted on.
    fakeLedger(reads(resource(POT, { kind: "pot" })));
    expect(await review()).toEqual({ ok: false, message: M.failed });
  });
});

describe("confirming on the server", () => {
  /** A review made by the server, as the page keeps it. */
  async function reviewed(d: ActionDraft = split, plan: PlanResource = rent): Promise<ActionTicket> {
    fakeLedger(reads(plan));
    const r = (await reviewPlanAction({ groupId: G1, planId: plan.id, draft: d })) as Extract<ActionCheck, { ok: true }>;
    return r.review.ticket;
  }
  const confirm = (ticket: ActionTicket, over: { draft?: unknown; retry?: unknown; groupId?: string; planId?: string } = {}) =>
    confirmPlanAction({ groupId: G1, planId: ticket.planId, draft: split, ticket, retry: false, ...over });

  test("one POST at the version reviewed, keyed by its operation ID, with each person's exact shares; then the pages are read again", async () => {
    const ticket = await reviewed();
    const ledger = fakeLedger({ ...reads(), [PAYMENTS]: read({ ...rent, usedMinor: 200000, remainingMinor: 300000 }, { version: 8 }) });
    const result = await confirm(ticket);
    expect(result.kind).toBe("done");
    expect(flat(result.message)).toBe("Saved: you paid R 1 000,00 towards Rent.");
    const [post, ...more] = ledger.posts();
    expect(more).toEqual([]);
    expect(post).toMatchObject({ path: "/groups/{groupId}/plans/{planId}/payments" });
    expect(post!.options).toEqual({
      params: { path: { groupId: G1, planId: BILL } },
      body: { version: 7, amountMinor: 100000, date: TODAY, note: null, expenseId: null, pooled: false, weights: { [ME]: 1, [SAM]: 1, [LERATO]: 1 }, id: ticket.operationId },
      headers: { "Idempotency-Key": ticket.operationId },
    });
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/plans"], [`/groups/${G1}`, "layout"]]);
  });

  test("each action goes to its own route: adding, pledging and the holder's spending", async () => {
    for (const [d, route] of [[draft("contribute", "100"), "contributions"], [draft("pledge", "100"), "pledges"], [draft("spend", "100"), "spends"]] as const) {
      const ticket = await reviewed(d, tripKitty);
      const ledger = fakeLedger({ ...reads(tripKitty), [`POST /groups/{groupId}/plans/{planId}/${route}`]: read(tripKitty, { version: 8 }) });
      expect(await confirm(ticket, { draft: d })).toMatchObject({ kind: "done" });
      expect(ledger.posts().map((p) => [p.path, p.options.headers])).toEqual([[`/groups/{groupId}/plans/{planId}/${route}`, { "Idempotency-Key": ticket.operationId }]]);
    }
  });

  test("the plan moved on since the review, or its people changed: not sent, reviewed again", async () => {
    const ticket = await reviewed();
    let ledger = fakeLedger({ ...reads(rent), "GET /groups/{groupId}/plans/{planId}": read(rent, { version: 8 }) });
    expect(await confirm(ticket)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
    // Same version, but someone joined: the parts would differ from those confirmed.
    ledger = fakeLedger(reads(rent, group({ ...FLAT, members: [...MEMBERS, { id: ZOLA, displayName: "Zola", userId: "u4", isPlaceholder: false, paymentDetails: "" }] } as GroupDto)));
    expect(await confirm(ticket)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
    // Reviewed days ago: reviewed again before the ledger is asked anything.
    vi.mocked(getLedger).mockClear();
    expect(await confirm({ ...ticket, today: "2026-12-18" })).toEqual({ kind: "stale", message: M.stale });
    expect(getLedger).not.toHaveBeenCalled();
  });

  test("no answer keeps it: sent again it's the very same request with the same key, even once the plan has moved on", async () => {
    const ticket = await reviewed();
    const ledger = fakeLedger({
      "GET /groups/{groupId}/plans/{planId}": [read(rent), read(rent, { version: 8 }), read(rent, { version: 8 })],
      "GET /groups/{groupId}": group(),
      [PAYMENTS]: [new TypeError("fetch failed"), { status: 502 }, read(rent, { version: 9 })],
    });
    expect(await confirm(ticket)).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await confirm(ticket, { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await confirm(ticket, { retry: true })).toMatchObject({ kind: "done" });
    const [first, ...rest] = ledger.posts().map((p) => p.options);
    expect(rest).toEqual([first, first]);
    expect(first!.body).toMatchObject({ version: 7, id: ticket.operationId });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  test("a retry's conflict is read back: this very entry there means it landed; not there, reviewed again", async () => {
    const ticket = await reviewed();
    const changed = { status: 409, error: { code: "plan_changed" } };
    const mine = event(ticket.operationId.toUpperCase(), "pay", ME, 100000);
    let ledger = fakeLedger({ ...reads([read(rent, { version: 8 }), read(rent, { version: 8, activity: [mine] })]), [PAYMENTS]: changed });
    expect(await confirm(ticket, { retry: true })).toMatchObject({ kind: "done" });
    expect(ledger.calls.at(-1)).toMatchObject({ method: "GET", path: "/groups/{groupId}/plans/{planId}" });

    ledger = fakeLedger({ ...reads([read(rent, { version: 8 }), read(rent, { version: 8, activity: [event("e9", "pay", SAM, 5000)] })]), [PAYMENTS]: changed });
    expect(await confirm(ticket, { retry: true })).toEqual({ kind: "stale", message: M.stale });
    ledger = fakeLedger({ ...reads([read(rent, { version: 8 }), new TypeError("fetch failed")]), [PAYMENTS]: changed });
    expect(await confirm(ticket, { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    // The first time, a conflict is just someone else's change: nothing of this one is there yet.
    ledger = fakeLedger({ ...reads(), [PAYMENTS]: changed });
    expect(await confirm(ticket)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.calls.filter((c) => c.method === "GET")).toHaveLength(2);
    fakeLedger({ ...reads(), [PAYMENTS]: { status: 409, error: { code: "request_in_progress" } } });
    expect(await confirm(ticket)).toEqual({ kind: "uncertain", message: M.busy });
  });

  test("refused, forbidden or empty, it says so in Kitty's words; only a refusal lets go of it, and nothing is read again", async () => {
    const ticket = await reviewed();
    fakeLedger({ ...reads(), [PAYMENTS]: { status: 400, error: { code: "invalid", detail: "Sam's FNB 123456 is over the limit" } } });
    const refused = await confirm(ticket);
    expect(refused).toEqual({ kind: "refused", message: M.refused });
    expect(JSON.stringify(refused)).not.toMatch(/FNB|Sam/);
    fakeLedger({ ...reads(), [PAYMENTS]: { status: 403 } });
    expect(await confirm(ticket)).toEqual({ kind: "gone", message: M.gone });
    fakeLedger({ ...reads(), [PAYMENTS]: { status: 200 } });
    expect(await confirm(ticket)).toEqual({ kind: "uncertain", message: M.uncertain });
    fakeLedger({ ...reads(), [PAYMENTS]: { status: 401 } });
    expect(await confirm(ticket)).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("a ticket for another plan or group, a draft that isn't the one reviewed, or a missing flag never posts", async () => {
    const ticket = await reviewed();
    vi.mocked(getLedger).mockClear();
    expect(await confirm(ticket, { planId: POT })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, { groupId: G2 })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, { retry: "yes" })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm({ ...ticket, request: { ...ticket.request, body: { ...ticket.request.body, expenseId: G2 } } as ActionTicket["request"] })).toEqual({ kind: "refused", message: M.invalid });
    expect(getLedger).not.toHaveBeenCalled();
    const ledger = fakeLedger(reads());
    expect(await confirm(ticket, { draft: { ...split, amount: "2 000" } })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, { draft: { ...split, kind: "pledge" } })).toEqual({ kind: "refused", message: M.invalid });
    expect(ledger.posts()).toEqual([]);
  });

  test("access lost since the review: gone, and never sent, first time or retry", async () => {
    const ticket = await reviewed();
    for (const retry of [false, true]) {
      let ledger = fakeLedger(reads([{ status: 404 }]));
      expect(await confirm(ticket, { retry })).toEqual({ kind: "gone", message: M.gone });
      ledger = fakeLedger(reads(rent, group({ ...FLAT, members: MEMBERS.slice(1) } as GroupDto)));
      expect(await confirm(ticket, { retry })).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.posts()).toEqual([]);
    }
  });

  test("the plan can't be read: not sent the first time, and still unanswered on a retry", async () => {
    const ticket = await reviewed();
    const ledger = fakeLedger(reads([new TypeError("fetch failed"), { status: 500 }]));
    expect(await confirm(ticket)).toEqual({ kind: "unsent", message: M.offline });
    expect(await confirm(ticket, { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(ledger.posts()).toEqual([]);
  });
});

const html = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const buttons = (markup: string) => [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => ({ attrs: m[1]!, text: words(m[2]!) }));

describe("on the page", () => {
  test("a bill's one action and a holder's three, each a real button saying what it does; nothing offered, nothing drawn", () => {
    const bill = html(<PlanActions ctx={ctxOf(rent)} today={TODAY} />);
    expect(bill).toMatch(/^<section aria-labelledby="([^"]+)"[^>]*data-plan-actions="[^"]+"><h3 id="\1" tabindex="-1"[^>]*>Pay towards it<\/h3>/);
    expect(bill).toContain('<p role="status" class="sr-only">');
    expect(buttons(bill)).toEqual([expect.objectContaining({ text: "Record a payment" })]);
    expect(buttons(bill)[0]!.attrs).toMatch(/type="button" aria-pressed="false"/);
    expect(bill).not.toMatch(/<(form|input)\b/);
    expect(buttons(html(<PlanActions ctx={ctxOf(tripKitty)} today={TODAY} />)).map((b) => b.text)).toEqual(["Add money", "Pledge", "Spend from the pot"]);
    expect(html(<PlanActions ctx={ctxOf({ ...rent, closed: true })} today={TODAY} />)).toBe("");
  });

  test("in a plan's details the actions come under its figures and before Latest; a currency moved on says so instead", () => {
    const view = planDetailView(detail(rent), { groupId: G1, groupName: "Flat 4B", needsYou: true, names: { [ME]: "Thandi", [SAM]: "Sam" }, today: TODAY, href: `/plans?plan=${BILL}` });
    const props = { view, back: "/plans", backLabel: "All plans", board: `/groups/${G1}/planning?view=board` };
    const markup = html(<PlanDetail {...props} actions={detailActions(G1, detail(rent), FLAT, TODAY)} />);
    expect(markup.indexOf("Left to pay")).toBeLessThan(markup.indexOf("data-plan-actions"));
    expect(markup.indexOf("data-plan-actions")).toBeLessThan(markup.indexOf("Latest"));
    expect(markup).not.toMatch(/FNB|Capitec/);
    const moved = html(<PlanDetail {...props} actions={{ notice: M.currency }} />);
    expect(moved).toMatch(/<p role="note"[^>]*>This group&#x27;s currency changed/);
    expect(moved).not.toContain("data-plan-actions");
  });

  test("money actions and a list's shopping never meet: a list takes no money action, a pot or bill no list shopping", () => {
    const shop = resource(POT, { kind: "list", title: "Weekly shop", itemCount: 0, itemsLeft: 0 });
    expect(detailActions(G1, detail(shop, { items: [] }), FLAT, TODAY)).toBeNull();
    expect(detailList(G1, detail(shop, { items: [] }), FLAT, [], TODAY)).toMatchObject({ ctx: { planId: POT } });
    expect(detailList(G1, detail(rent), FLAT, [], TODAY)).toBeNull();
    const view = planDetailView(detail(rent), { groupId: G1, groupName: "Flat 4B", needsYou: true, names: {}, today: TODAY, href: `/plans?plan=${BILL}` });
    const markup = html(<PlanDetail view={view} back="/plans" backLabel="All plans" board="/b" actions={detailActions(G1, detail(rent), FLAT, TODAY)} list={null} />);
    expect(markup).toContain("data-plan-actions");
    expect(markup).not.toMatch(/data-list-items|data-list-checkout/);
  });

  test("a household's payment form: the amount labelled in its currency, who it's for as radio buttons, each person's shares and part", () => {
    const ctx = ctxOf(rent);
    const d = draft("pay", "100", { paidAs: "split", shares: { [ME]: "2" } });
    const form = (state: ActionState) =>
      html(<ActionForm ctx={ctx} draft={state.draft!} state={state} id="a" headingRef={null} amountRef={null} sharesRef={null} onSubmit={() => {}} onAmount={() => {}} onPaidAs={() => {}} onShare={() => {}} onCancel={() => {}} />);
    const markup = form({ ...idleActions(), draft: d });
    expect(markup).toMatch(/<h4 id="a-form" tabindex="-1"[^>]*>Record a payment<\/h4>/);
    expect(markup).toMatch(/<label for="a-amount"[^>]*>Amount · ZAR<\/label><input id="a-amount" inputMode="decimal"/);
    expect(words(markup)).toContain("R 4 000,00 left to pay.");
    const radios = [...markup.matchAll(/<input type="radio"[^>]*>/g)].map(([r]) => [/name="([^"]+)"/.exec(r)?.[1], /value="(\w+)"/.exec(r)?.[1], r.includes('checked=""')]);
    expect(radios).toEqual([["a-paid", "mine", false], ["a-paid", "split", true], ["a-paid", "household", false]]);
    expect(words(markup)).toContain("Just me Split by shares Household money");
    expect([...markup.matchAll(/<label for="a-share-([^"]+)"[^>]*>([^<]+)<\/label>/g)].map((m) => m[2])).toEqual(["You", "Sam", "Lerato"]);
    expect(words(markup)).toContain("You R 50,00 Sam R 25,00 Lerato R 25,00");
    expect([...markup.matchAll(/<input id="a-share-[^"]+"[^>]*value="(\d+)"/g)].map((m) => m[1])).toEqual(["2", "1", "1"]);
    expect(markup).toMatch(/<button type="submit"[^>]*>Review<\/button>/);

    // What's wrong is tied to its field, and the field says it's wrong.
    const wrong = form({ ...idleActions(), draft: { ...d, amount: "abc" }, errors: { amount: M.amount } });
    expect(wrong).toMatch(/<input id="a-amount"[^>]*aria-invalid="true" aria-describedby="a-limit a-amount-error"/);
    expect(wrong).toMatch(/<p id="a-amount-error"[^>]*>Enter an amount more than zero.<\/p>/);
    expect(form({ ...idleActions(), draft: d, busy: "checking" })).toMatch(/<button type="submit" aria-disabled="true"[^>]*>Checking…<\/button>/);
  });

  test("the review: exact amount, each part, what it does, and one confirm described by all of it; unanswered, only again or leave", () => {
    const r = ok(reviewAction(ctxOf(rent), draft("pay", "100,01", { paidAs: "split" }), TODAY));
    const review: ActionReview = { ...r.shown, ticket: {} as ActionTicket };
    const panel = (over: Partial<Parameters<typeof ActionReviewPanel>[0]> = {}) =>
      html(<ActionReviewPanel review={review} pending={false} sending={false} message={null} id="a" onConfirm={() => {}} onEdit={() => {}} onLeave={() => {}} {...over} />);
    const markup = panel();
    expect(markup).toMatch(/^<div role="group" aria-labelledby="a-review"[^>]*><h4 id="a-review" tabindex="-1"[^>]*>Check and confirm<\/h4>/);
    const text = words(markup);
    expect(text).toContain("Pay R 100,01 towards Rent Amount R 100,01 Your part · 1 share R 33,34 Sam's part · 1 share R 33,34 Lerato's part · 1 share R 33,33");
    expect(text).toContain("Every amount is in ZAR.");
    expect(text).toContain("Sam and Lerato will each owe you their part.");
    expect(markup).toMatch(/<p id="a-confirm" class="sr-only">Check before saving: Pay R\s100,01 towards Rent\./);
    expect(buttons(markup).map((b) => b.text)).toEqual(["Confirm the payment", "Back to edit"]);
    expect(buttons(markup)[0]!.attrs).toContain('aria-describedby="a-confirm"');
    expect(buttons(panel({ pending: true, message: M.uncertain })).map((b) => b.text)).toEqual(["Send it again", "Leave it: I'll check Latest"]);
    expect(panel({ pending: true, message: M.uncertain })).toMatch(/role="alert"[^>]*>Kitty didn&#x27;t confirm it/);
    expect(buttons(panel({ sending: true }))[0]).toMatchObject({ text: "Saving…", attrs: expect.stringContaining('aria-disabled="true"') });
  });
});
