import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { confirmBillAction, reviewBillAction } from "@/app/plans/bill-actions";
import { BillActions, BillReviewPanel, TotalForm } from "@/components/plans/BillActions";
import { PlanDetail } from "@/components/plans/PlanDetail";
import {
  BILL_MESSAGES as M, billContext, billOffers, billReducer, billSaved, detailBill, finaliseWithheld, idleBill, newBillDraft, parseBillDraft, parseBillTicket,
  reviewBill, sameBillRequest, type BillCheck, type BillContext, type BillDraft, type BillEvent, type BillReview, type BillState, type BillTicket,
} from "@/lib/bill-actions";
import { getLedger } from "@/lib/ledger";
import { actionsFor, detailActions, newDraft, reviewAction } from "@/lib/plan-actions";
import { planDetailView } from "@/lib/plan-feed";

vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const BILL = "aaaaaaaa-0000-4000-8000-000000000002";
const POT = "aaaaaaaa-0000-4000-8000-000000000001";
const ME = "c0000000-0000-4000-8000-000000000001";
const SAM = "c0000000-0000-4000-8000-000000000002";
const LERATO = "c0000000-0000-4000-8000-000000000003";
const TODAY = "2026-12-22";

const resource = (id: string, over: Partial<PlanResource>): PlanResource => ({
  id, kind: "bill", title: "Plan", category: "other", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null, monthly: false,
  estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null,
  budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
/** The household's monthly electricity: estimated at R 1 200,00, R 500,00 of it paid in part, January's bill. */
const electricity = resource(BILL, {
  title: "Electricity", category: "utilities", targetMinor: 120000, usedMinor: 50000, remainingMinor: 70000, dueOn: "2027-01-15", monthly: true, estimated: true,
});
const plumber = { ...electricity, title: "Plumber", monthly: false, dueOn: null };

const event = (id: string, action: string, actorId: string, amountMinor = 0) =>
  ({ id, itemId: BILL, action, actorId, amountMinor, date: "2026-12-20", sourceId: null, reversed: false, note: "", memberId: null });
const detail = (plan: PlanResource, over: Partial<PlanResourceDetail> = {}): PlanResourceDetail => ({
  version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan, activity: [], missingRates: 0, items: null, ...over,
});
const MEMBERS = [
  { id: ME, displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "FNB 123456" },
  { id: SAM, displayName: "Sam", userId: "u2", isPlaceholder: false, paymentDetails: "Capitec 987654" },
  { id: LERATO, displayName: "Lerato", userId: null, isPlaceholder: true, paymentDetails: "" },
];
/** A household I coordinate; one Sam coordinates; and a casual group, where nobody coordinates anything. */
const FLAT = { id: G1, name: "Flat 4B", baseCurrency: "ZAR", colour: "teal", kind: "household", coordinatorMemberId: ME, members: MEMBERS } as unknown as GroupDto;
const SAMS = { ...FLAT, coordinatorMemberId: SAM } as GroupDto;
const CASUAL = { ...FLAT, kind: "casual" } as GroupDto;
const WITHOUT_ME = { ...FLAT, members: MEMBERS.slice(1) } as GroupDto;

const ctxOf = (plan: PlanResource, group: GroupDto = FLAT, over: Partial<PlanResourceDetail> = {}) => billContext(G1, detail(plan, over), group) as BillContext;
const flat = (text: string) => text.replace(/\s+/g, " ");
const claim = newBillDraft("claim");
const release = newBillDraft("release");
const total = (text: string): BillDraft => ({ kind: "finalise", total: text });
const ok = (r: ReturnType<typeof reviewBill>) => {
  if (!r.ok) throw new Error(`Expected a review, got: ${r.error}`);
  return { ...r, shown: { ...r.shown, heading: flat(r.shown.heading), summary: flat(r.shown.summary), consequences: r.shown.consequences.map(flat), figures: r.shown.figures.map((f) => `${f.label}: ${flat(f.value)}`) } };
};

beforeEach(() => {
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(getLedger).mockReset();
});

describe("what a bill offers past paying it, from the bill and its group just read", () => {
  test("a claim on an open bill nobody holds; release and the total only for its claimant or the household's coordinator", () => {
    expect(billOffers(ctxOf(electricity, SAMS))).toEqual(["claim"]);
    expect(billOffers(ctxOf(electricity))).toEqual(["claim", "finalise"]);
    expect(billOffers(ctxOf({ ...electricity, claimedBy: ME }, SAMS))).toEqual(["release", "finalise"]);
    expect(billOffers(ctxOf({ ...electricity, claimedBy: SAM }, SAMS))).toEqual([]);
    expect(billOffers(ctxOf({ ...electricity, claimedBy: SAM }))).toEqual(["release", "finalise"]);
    // A coordinator only counts in a household.
    expect(billOffers(ctxOf({ ...electricity, claimedBy: SAM }, CASUAL))).toEqual([]);
  });

  test("a closed bill, a paid one or one that isn't an estimate: nothing to claim or confirm", () => {
    expect(billOffers(ctxOf({ ...electricity, closed: true }))).toEqual([]);
    const paid = resource(BILL, { title: "Rent", targetMinor: 500000, usedMinor: 500000, remainingMinor: 0 });
    expect(billOffers(ctxOf(paid))).toEqual([]);
    expect(billOffers(ctxOf({ ...paid, usedMinor: 100000, remainingMinor: 400000 }))).toEqual(["claim"]);
    expect(billOffers(ctxOf({ ...electricity, targetMinor: null }))).toEqual(["claim"]);
  });

  test("a repeating estimate whose month isn't clear from a real due date isn't confirmed, and says why", () => {
    for (const dueOn of [null, "2027-02-30", "15/01/2027"]) {
      const ctx = ctxOf({ ...electricity, claimedBy: ME, dueOn });
      expect(billOffers(ctx)).toEqual(["release"]);
      expect(finaliseWithheld(ctx)).toBe(true);
      expect(reviewBill(ctx, total("1 300"))).toEqual({ ok: false, field: null, error: M.monthly });
    }
    expect(finaliseWithheld(ctxOf({ ...electricity, claimedBy: SAM, dueOn: null }, SAMS))).toBe(false);
  });

  test("only a bill, in the group asked for, with the caller in it, in its currency, read for a real month", () => {
    expect(billContext(G1, detail(resource(POT, { kind: "pot" })), FLAT)).toEqual({ problem: "unsupported" });
    expect(billContext(G1, detail(electricity), WITHOUT_ME)).toEqual({ problem: "gone" });
    expect(billContext(G2, detail(electricity), FLAT)).toEqual({ problem: "gone" });
    expect(billContext(G1, detail(electricity), { ...FLAT, baseCurrency: "USD" })).toEqual({ problem: "currency" });
    expect(billContext(G1, detail(electricity, { month: "2026-13" }), FLAT)).toEqual({ problem: "failed" });
    expect(detailBill(G1, detail(resource(POT, { kind: "pot" })), FLAT)).toBeNull();
    const shown = detailBill(G1, detail(electricity), FLAT);
    expect(shown).toMatchObject({ ctx: { groupId: G1, planId: BILL, version: 7, month: "2026-12", coordinatorId: ME, household: true } });
    expect(JSON.stringify(shown)).not.toMatch(/FNB|Capitec|u1|u2|paymentDetails/);
  });
});

describe("the review: what it does, and a total's exact figures", () => {
  test("a claim moves no money, at the version and month read", () => {
    const r = ok(reviewBill(ctxOf(electricity), claim));
    expect(r.request).toEqual({ action: "claim", version: 7, month: "2026-12", amountMinor: 0, claimant: null });
    expect(r.shown.heading).toBe("You'll handle Electricity");
    expect(r.shown.consequences).toEqual([
      "Everyone in the group will see you're handling it.",
      "Claiming doesn't pay it. Nothing is paid or recorded, and nobody owes anything.",
      "Record a payment once it's paid.",
    ]);
    expect(r.shown.figures).toEqual([]);
    expect(reviewBill(ctxOf({ ...electricity, claimedBy: SAM }, SAMS), claim)).toEqual({ ok: false, field: null, error: M.unavailable });
    expect(reviewBill(ctxOf({ ...electricity, closed: true }), claim)).toEqual({ ok: false, field: null, error: M.closed });
  });

  test("a release says whose claim: your own, or as the coordinator someone else's", () => {
    const own = ok(reviewBill(ctxOf({ ...electricity, claimedBy: ME }, SAMS), release));
    expect(own.request).toEqual({ action: "release", version: 7, month: "2026-12", amountMinor: 0, claimant: ME });
    expect(own.shown.heading).toBe("Release your claim on Electricity");
    const theirs = ok(reviewBill(ctxOf({ ...electricity, claimedBy: SAM }), release));
    expect(theirs.request.claimant).toBe(SAM);
    expect(theirs.shown.heading).toBe("Release Sam's claim on Electricity");
    expect(theirs.shown.consequences[0]).toMatch(/^As the household's coordinator, you're letting go of Sam's claim/);
    expect(reviewBill(ctxOf({ ...electricity, claimedBy: SAM }, SAMS), release)).toEqual({ ok: false, field: null, error: M.unavailable });
  });

  test("a monthly bill's total: exact minor units, its month's bill alone, what's left after what's paid in part", () => {
    const r = ok(reviewBill(ctxOf(electricity), total("1 312,40")));
    expect(r.request).toEqual({ action: "finalise", version: 7, month: "2026-12", amountMinor: 131240, claimant: null });
    expect(r.shown.heading).toBe("The total of Electricity due 15 Jan 2027 is R 1 312,40");
    expect(r.shown.figures).toEqual(["Due: 15 Jan 2027", "Estimated: R 1 200,00", "Final total: R 1 312,40", "Paid so far: R 500,00", "Left to pay: R 812,40"]);
    expect(r.shown.consequences).toEqual([
      "R 812,40 will be left to pay.",
      "Only the bill due 15 Jan 2027 changes: the other months of Electricity keep their own figures.",
      "Later months stay as they are, estimates included: this total isn't carried into them.",
      "It stops being an estimate: payments can't go past the total after this.",
      "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay.",
    ]);
    expect(r.shown.currency).toBe("ZAR");
    expect(r.shown.summary).toMatch(/^Check before saving: The total of Electricity due 15 Jan 2027 is R 1 312,40\. Due: 15 Jan 2027\. Estimated: R 1 200,00\./);
  });

  test("a one-off's total names no month; exactly what's paid marks it paid", () => {
    const r = ok(reviewBill(ctxOf(plumber), total("500")));
    expect(r.shown.heading).toBe("Plumber's total is R 500,00");
    expect(r.shown.figures[0]).toBe("Estimated: R 1 200,00");
    expect(r.shown.consequences).toEqual([
      "That's all paid already, so the bill is marked paid.",
      "It stops being an estimate: payments can't go past the total after this.",
      "Nothing is paid or recorded, and nobody owes anything. Payments already recorded stay.",
    ]);
  });

  test("never below what's paid, never nothing, never past the ledger's limit, never for someone who can't", () => {
    const below = reviewBill(ctxOf(electricity), total("499,99"));
    expect(below).toMatchObject({ ok: false, field: "total" });
    expect(!below.ok && flat(below.error)).toBe("R 500,00 is paid already. Confirm a total of at least that.");
    for (const bad of ["", "abc", "0", "-5", "1.234"]) expect(reviewBill(ctxOf(electricity), total(bad))).toEqual({ ok: false, field: "total", error: M.amount });
    expect(reviewBill(ctxOf(electricity), total("100 000 000,01"))).toEqual({ ok: false, field: "total", error: M.big });
    expect(reviewBill(ctxOf(electricity, SAMS), total("1 300"))).toEqual({ ok: false, field: null, error: M.unavailable });
    expect(reviewBill(ctxOf({ ...electricity, estimated: false }), total("1 300"))).toEqual({ ok: false, field: null, error: M.unavailable });
    expect(reviewBill(ctxOf({ ...electricity, closed: true }), total("1 300"))).toEqual({ ok: false, field: null, error: M.closed });
  });
});

describe("a monthly estimate from the phone of the member who handles it", () => {
  test("claimed, paid in part, its total confirmed over what's paid, then paid off: closed to anything more", () => {
    // Sam coordinates: I'm a member, so what I'm offered past paying comes from my own claim alone.
    const fresh = { ...electricity, usedMinor: 0, remainingMinor: 120000 };
    expect(billOffers(ctxOf(fresh, SAMS))).toEqual(["claim"]);
    expect(actionsFor(ctxOf(fresh, SAMS))).toEqual(["pay"]);

    // Claimed, with R 900,00 paid from household money and a split: the total can't go under it.
    const claimed = { ...fresh, claimedBy: ME, usedMinor: 90000, remainingMinor: 30000 };
    expect(billOffers(ctxOf(claimed, SAMS))).toEqual(["release", "finalise"]);
    const confirmed = ok(reviewBill(ctxOf(claimed, SAMS), total("1312.40")));
    expect(confirmed.request).toMatchObject({ action: "finalise", amountMinor: 131240, claimant: null });
    expect(confirmed.shown.figures).toContain("Left to pay: R 412,40");
    expect(confirmed.shown.consequences).toContain("R 412,40 will be left to pay.");

    // Confirmed, it's no longer an estimate: exactly what's left pays it in full, as my own, and a cent more is refused.
    const final = { ...claimed, estimated: false, targetMinor: 131240, remainingMinor: 41240 };
    expect(billOffers(ctxOf(final, SAMS))).toEqual(["release"]);
    const rest = { ...newDraft("pay", "mine"), amount: "412.40" };
    const paid = reviewAction(ctxOf(final, SAMS), rest, TODAY);
    if (!paid.ok) throw new Error(paid.error);
    expect(paid.shown.consequences).toEqual(["That pays the bill in full.", "Recorded as an expense you paid, for you alone. Nobody owes anything."]);
    const over = reviewAction(ctxOf(final, SAMS), { ...rest, amount: "412.41" }, TODAY);
    expect(over.ok ? null : { field: over.field, error: flat(over.error) }).toEqual({ field: "amount", error: "Only R 412,40 is left to pay." });

    const closed = { ...final, usedMinor: 131240, remainingMinor: 0, closed: true };
    expect(actionsFor(ctxOf(closed, SAMS))).toEqual([]);
    expect(billOffers(ctxOf(closed, SAMS))).toEqual([]);
  });
});

describe("the server takes only what this page sends", () => {
  const ticket = { operationId: "dddddddd-0000-4000-8000-000000000001", groupId: G1, planId: BILL, request: { action: "finalise", version: 7, month: "2026-12", amountMinor: 131240, claimant: null } };

  test("a draft as this page makes it, and nothing else", () => {
    expect(parseBillDraft(total("1 312,40"))).toEqual(total("1 312,40"));
    expect(parseBillDraft(claim)).toEqual(claim);
    for (const bad of [null, [], "x", { kind: "pay", total: "" }, { kind: "claim", total: "100" }, { kind: "finalise", total: 100 }, { kind: "finalise", total: "1".repeat(41) }]) {
      expect(parseBillDraft(bad)).toBeNull();
    }
  });

  test("a ticket only as reviewed: a claim or release moves no money, a total is whole and within the limit, a release names a member", () => {
    expect(parseBillTicket({ ...ticket, operationId: ticket.operationId.toUpperCase() })).toEqual(ticket);
    const r = ticket.request;
    for (const bad of [
      { ...ticket, operationId: "op-1" },
      { ...ticket, planId: "rent" },
      { ...ticket, request: { ...r, action: "cancel" } },
      { ...ticket, request: { ...r, amountMinor: 0 } },
      { ...ticket, request: { ...r, amountMinor: 1.5 } },
      { ...ticket, request: { ...r, amountMinor: 10_000_000_001 } },
      { ...ticket, request: { ...r, month: "2026-13" } },
      { ...ticket, request: { ...r, version: -1 } },
      { ...ticket, request: { ...r, claimant: SAM } },
      { ...ticket, request: { ...r, memberId: SAM } },
      { ...ticket, request: { ...r, action: "claim" } },
      { ...ticket, request: { ...r, action: "release", amountMinor: 0, claimant: null } },
    ]) {
      expect(parseBillTicket(bad)).toBeNull();
    }
    expect(parseBillTicket({ ...ticket, request: { ...r, action: "release", amountMinor: 0, claimant: SAM.toUpperCase() } })!.request.claimant).toBe(SAM);
  });

  test("the same request only at the same version, month, total and claimant", () => {
    const a = parseBillTicket(ticket)!.request;
    expect(sameBillRequest(a, { ...a })).toBe(true);
    for (const b of [{ ...a, version: 8 }, { ...a, month: "2027-01" }, { ...a, amountMinor: 131241 }, { ...a, action: "claim" as const }]) expect(sameBillRequest(a, b)).toBe(false);
  });

  test("saved only once the ledger's own plan shows it, for the month sent, at a newer version", () => {
    const t = parseBillTicket(ticket)!;
    const plan = (item: object, over: object = {}) => ({ version: 8, month: "2026-12", items: [{ id: BILL.toUpperCase(), kind: "bill", amountMinor: 131240, estimated: false, claimedBy: null, ...item }], ...over });
    expect(billSaved(plan({}), t, ME)).toBe(true);
    expect(billSaved(plan({ estimated: true }), t, ME)).toBe(false);
    expect(billSaved(plan({ amountMinor: 131200 }), t, ME)).toBe(false);
    expect(billSaved(plan({}, { version: 7 }), t, ME)).toBe(false);
    expect(billSaved(plan({}, { month: "2027-01" }), t, ME)).toBe(false);
    expect(billSaved(plan({ id: POT }), t, ME)).toBe(false);
    const claimed = { ...t, request: { ...t.request, action: "claim" as const, amountMinor: 0 } };
    expect(billSaved(plan({ claimedBy: ME }), claimed, ME)).toBe(true);
    expect(billSaved(plan({ claimedBy: SAM }), claimed, ME)).toBe(false);
    expect(billSaved(null, t, ME)).toBe(false);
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
const reads = (plan: PlanResource | Reply[] = electricity, g: Reply = group()) => ({
  "GET /groups/{groupId}/plans/{planId}": Array.isArray(plan) ? plan : read(plan),
  "GET /groups/{groupId}": g,
});
const PLANNING = "POST /groups/{groupId}/planning";
/** The ledger's own plan after a write, with the bill as it then stands. */
const planReply = (item: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  status: 200,
  data: {
    version: 8, currency: "ZAR", month: "2026-12", household: true, coordinatorId: ME, meId: ME, reminders: false, activity: [], removedIds: [], missingRates: 0,
    items: [{ id: BILL, kind: "bill", title: "Electricity", category: "utilities", amountMinor: 120000, usedMinor: 50000, remainingMinor: 70000, dueOn: "2027-01-15", monthly: true, estimated: true, claimedBy: null, holderId: null, closed: false, ...item }],
    ...over,
  },
});

describe("reviewing on the server", () => {
  test("the bill and its group are read just now, as the caller; the summary comes with an operation ID made once, at the version and month read", async () => {
    const ledger = fakeLedger(reads());
    const result = await reviewBillAction({ groupId: G1, planId: BILL.toUpperCase(), draft: total("1 312,40") });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.review.ticket).toMatchObject({ groupId: G1, planId: BILL, request: { action: "finalise", version: 7, month: "2026-12", amountMinor: 131240 } });
    expect(isUuid(result.review.ticket.operationId)).toBe(true);
    expect(ledger.calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual(["GET /groups/{groupId}", "GET /groups/{groupId}/plans/{planId}"]);
    expect(ledger.posts()).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/FNB|Capitec|u1|u2|Bearer/);
  });

  test("checked against the fresh figures, not the page's: paid more since, the total must cover it", async () => {
    fakeLedger(reads({ ...electricity, usedMinor: 140000, remainingMinor: -20000 }));
    const r = await reviewBillAction({ groupId: G1, planId: BILL, draft: total("1 312,40") });
    expect(r).toMatchObject({ ok: false, field: "total" });
    expect(!r.ok && flat(r.message)).toBe("R 1 400,00 is paid already. Confirm a total of at least that.");
    fakeLedger(reads({ ...electricity, claimedBy: SAM }));
    expect(await reviewBillAction({ groupId: G1, planId: BILL, draft: claim })).toEqual({ ok: false, field: null, message: M.unavailable });
  });

  test("anything but two IDs and this page's draft never reaches the ledger", async () => {
    for (const input of [null, "x", { groupId: "g1", planId: BILL, draft: claim }, { groupId: G1, planId: `${BILL}/../members`, draft: claim }, { groupId: G1, planId: BILL, draft: { kind: "cancel", total: "" } }]) {
      expect(await reviewBillAction(input)).toEqual({ ok: false, message: M.invalid });
    }
    expect(getLedger).not.toHaveBeenCalled();
  });

  test("access revoked, no longer in the group, no connection or a failing ledger: each in Kitty's words", async () => {
    const review = () => reviewBillAction({ groupId: G1, planId: BILL, draft: claim });
    fakeLedger(reads([{ status: 403, error: { detail: "Member u2 is not in g1" } }]));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(electricity, group(WITHOUT_ME)));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(resource(BILL, { kind: "budget" })));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.unavailable });
    fakeLedger(reads([new TypeError("fetch failed")]));
    expect(await review()).toEqual({ ok: false, message: M.offline });
    fakeLedger(reads(electricity, { status: 500, error: { detail: "Npgsql timeout for u2" } }));
    const failed = await review();
    expect(failed).toEqual({ ok: false, message: M.failed });
    expect(JSON.stringify(failed)).not.toMatch(/Npgsql|u2/);
  });
});

describe("confirming on the server", () => {
  /** A review made by the server, as the page keeps it. */
  async function reviewed(d: BillDraft, plan: PlanResource = electricity, g: GroupDto = FLAT): Promise<BillTicket> {
    fakeLedger(reads(plan, group(g)));
    const r = (await reviewBillAction({ groupId: G1, planId: BILL, draft: d })) as Extract<BillCheck, { ok: true }>;
    if (!r.ok) throw new Error("Expected a review");
    return r.review.ticket;
  }
  const confirm = (ticket: BillTicket, draft: BillDraft, over: { retry?: unknown; groupId?: string; planId?: string; ticket?: unknown } = {}) =>
    confirmBillAction({ groupId: G1, planId: BILL, draft, ticket, retry: false, ...over });

  test("a claim: one PlanCommand at the version and month reviewed, keyed by its operation ID; then the pages are read again", async () => {
    const ticket = await reviewed(claim);
    const ledger = fakeLedger({ ...reads(), [PLANNING]: planReply({ claimedBy: ME }) });
    expect(await confirm(ticket, claim)).toEqual({ kind: "done", message: "Saved: you're handling Electricity." });
    const [post, ...more] = ledger.posts();
    expect(more).toEqual([]);
    expect(post!.path).toBe("/groups/{groupId}/planning");
    expect(post!.options).toEqual({
      params: { path: { groupId: G1 } },
      headers: { "Idempotency-Key": ticket.operationId },
      body: { id: ticket.operationId, version: 7, month: "2026-12", action: "claim", itemId: BILL, amountMinor: 0, monthly: false, estimated: false, pooled: false },
    });
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/plans"], [`/groups/${G1}`, "layout"]]);
  });

  test("the coordinator releases someone else's claim, and confirms the bill's total from estimate to actual", async () => {
    const releasing = await reviewed(release, { ...electricity, claimedBy: SAM });
    let ledger = fakeLedger({ ...reads({ ...electricity, claimedBy: SAM }), [PLANNING]: planReply({ claimedBy: null }) });
    expect(await confirm(releasing, release)).toEqual({ kind: "done", message: "Saved: you released Sam's claim on Electricity." });
    expect(ledger.posts()[0]!.options.body).toMatchObject({ action: "release", amountMinor: 0, itemId: BILL });

    const finalising = await reviewed(total("1 312,40"));
    ledger = fakeLedger({ ...reads(), [PLANNING]: planReply({ estimated: false, amountMinor: 131240, remainingMinor: 81240 }) });
    const done = await confirm(finalising, total("1 312,40"));
    expect(done.kind).toBe("done");
    expect(flat(done.message)).toBe("Saved: Electricity's total is R 1 312,40.");
    expect(ledger.posts().map((p) => p.options.body)).toEqual([
      { id: finalising.operationId, version: 7, month: "2026-12", action: "finalise", itemId: BILL, amountMinor: 131240, monthly: false, estimated: false, pooled: false },
    ]);
  });

  test("stale: the bill moved on, the coordinator changed, or the ledger says it changed first; nothing is saved, reviewed again", async () => {
    const ticket = await reviewed(release, { ...electricity, claimedBy: SAM });
    let ledger = fakeLedger(reads([read({ ...electricity, claimedBy: SAM }, { version: 8 })]));
    expect(await confirm(ticket, release)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
    // The same version, but someone else coordinates now: not theirs to release any more.
    ledger = fakeLedger(reads({ ...electricity, claimedBy: SAM }, group(SAMS)));
    expect(await confirm(ticket, release)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
    // The first time, a conflict is just someone else's change: nothing of this one is there yet, and nothing is read back.
    ledger = fakeLedger({ ...reads({ ...electricity, claimedBy: SAM }), [PLANNING]: { status: 409, error: { code: "plan_changed" } } });
    expect(await confirm(ticket, release)).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.calls.filter((c) => c.method === "GET")).toHaveLength(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("never below what's paid: a total that no longer covers it, or a forged one, is never sent", async () => {
    const ticket = await reviewed(total("600"));
    // Paid more since, in the same version as far as the page knows: reviewed again, not sent.
    let ledger = fakeLedger(reads({ ...electricity, usedMinor: 70000, remainingMinor: 50000 }));
    expect(await confirm(ticket, total("600"))).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
    // A ticket and draft made up together for less than what's paid.
    const forged = { ...ticket, request: { ...ticket.request, amountMinor: 40000 } };
    ledger = fakeLedger(reads());
    expect(await confirm(forged, total("400"))).toEqual({ kind: "stale", message: M.stale });
    expect(ledger.posts()).toEqual([]);
  });

  test("refused by the ledger it says so in Kitty's words, never the ledger's, and lets go of it", async () => {
    const ticket = await reviewed(claim);
    fakeLedger({ ...reads(), [PLANNING]: { status: 400, error: { code: "invalid", detail: "Sam's FNB 123456 already claimed it" } } });
    const refused = await confirm(ticket, claim);
    expect(refused).toEqual({ kind: "refused", message: M.refused });
    expect(JSON.stringify(refused)).not.toMatch(/FNB|Sam/);
    fakeLedger({ ...reads(), [PLANNING]: { status: 422 } });
    expect(await confirm(ticket, claim)).toEqual({ kind: "refused", message: M.refused });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("access revoked since the review: gone, never sent, first time or retry; forbidden by the ledger itself, gone too", async () => {
    const ticket = await reviewed(claim);
    for (const retry of [false, true]) {
      let ledger = fakeLedger(reads([{ status: 403 }]));
      expect(await confirm(ticket, claim, { retry })).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.posts()).toEqual([]);
      ledger = fakeLedger(reads(electricity, group(WITHOUT_ME)));
      expect(await confirm(ticket, claim, { retry })).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.posts()).toEqual([]);
      ledger = fakeLedger(reads(electricity, { status: 404 }));
      expect(await confirm(ticket, claim, { retry })).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.posts()).toEqual([]);
    }
    fakeLedger({ ...reads(), [PLANNING]: { status: 403 } });
    expect(await confirm(ticket, claim)).toEqual({ kind: "gone", message: M.gone });
  });

  test("no answer keeps it: sent again it's the very same command with the same key, even once the bill has moved on", async () => {
    const ticket = await reviewed(total("1 312,40"));
    const ledger = fakeLedger({
      "GET /groups/{groupId}/plans/{planId}": [read(electricity), read(electricity, { version: 8 }), read(electricity, { version: 8 })],
      "GET /groups/{groupId}": group(),
      [PLANNING]: [new TypeError("fetch failed"), { status: 502 }, planReply({ estimated: false, amountMinor: 131240 })],
    });
    expect(await confirm(ticket, total("1 312,40"))).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await confirm(ticket, total("1 312,40"), { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await confirm(ticket, total("1 312,40"), { retry: true })).toMatchObject({ kind: "done" });
    const [first, ...rest] = ledger.posts().map((p) => p.options);
    expect(rest).toEqual([first, first]);
    expect(first).toMatchObject({ headers: { "Idempotency-Key": ticket.operationId }, body: { version: 7, id: ticket.operationId, amountMinor: 131240 } });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  test("a retry's conflict is read back: this very entry there means it landed; not there, reviewed again; unreadable, still unanswered", async () => {
    const ticket = await reviewed(claim);
    const changed = { status: 409, error: { code: "plan_changed" } };
    let ledger = fakeLedger({ ...reads([read(electricity, { version: 8 }), read(electricity, { version: 8, activity: [event(ticket.operationId.toUpperCase(), "claim", ME)] })]), [PLANNING]: changed });
    expect(await confirm(ticket, claim, { retry: true })).toEqual({ kind: "done", message: "Saved: you're handling Electricity." });
    expect(ledger.calls.at(-1)).toMatchObject({ method: "GET", path: "/groups/{groupId}/plans/{planId}" });
    fakeLedger({ ...reads([read(electricity, { version: 8 }), read(electricity, { version: 8, activity: [event("e9", "claim", SAM)] })]), [PLANNING]: changed });
    expect(await confirm(ticket, claim, { retry: true })).toEqual({ kind: "stale", message: M.stale });
    fakeLedger({ ...reads([read(electricity, { version: 8 }), new TypeError("fetch failed")]), [PLANNING]: changed });
    expect(await confirm(ticket, claim, { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    fakeLedger({ ...reads(), [PLANNING]: { status: 409, error: { code: "request_in_progress" } } });
    expect(await confirm(ticket, claim)).toEqual({ kind: "uncertain", message: M.busy });
  });

  test("an answer without a body is no answer; one whose plan doesn't show the change is never called saved", async () => {
    const ticket = await reviewed(claim);
    fakeLedger({ ...reads(), [PLANNING]: { status: 200 } });
    expect(await confirm(ticket, claim)).toEqual({ kind: "uncertain", message: M.uncertain });
    fakeLedger({ ...reads(), [PLANNING]: { status: 401 } });
    expect(await confirm(ticket, claim)).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(revalidatePath).not.toHaveBeenCalled();
    fakeLedger({ ...reads(), [PLANNING]: planReply({ claimedBy: SAM }) });
    expect(await confirm(ticket, claim)).toEqual({ kind: "unconfirmed", message: M.unconfirmed });
    expect(revalidatePath).toHaveBeenCalledWith("/plans");
  });

  test("a ticket for another bill or group, a draft that isn't the one reviewed, or a missing flag never posts", async () => {
    const ticket = await reviewed(total("1 312,40"));
    vi.mocked(getLedger).mockClear();
    expect(await confirm(ticket, total("1 312,40"), { planId: POT })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, total("1 312,40"), { groupId: G2 })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, total("1 312,40"), { retry: "yes" })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, total("1 312,40"), { ticket: { ...ticket, request: { ...ticket.request, amountMinor: 0 } } })).toEqual({ kind: "refused", message: M.invalid });
    expect(getLedger).not.toHaveBeenCalled();
    const ledger = fakeLedger(reads());
    expect(await confirm(ticket, total("2 000"))).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(ticket, claim)).toEqual({ kind: "refused", message: M.invalid });
    expect(ledger.posts()).toEqual([]);
  });

  test("the bill can't be read: not sent the first time, and still unanswered on a retry", async () => {
    const ticket = await reviewed(claim);
    const ledger = fakeLedger(reads([new TypeError("fetch failed"), { status: 500 }]));
    expect(await confirm(ticket, claim)).toEqual({ kind: "unsent", message: M.offline });
    expect(await confirm(ticket, claim, { retry: true })).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(ledger.posts()).toEqual([]);
  });
});

describe("the section's state", () => {
  const review = { kind: "claim", heading: "You'll handle Electricity", figures: [], consequences: [], currency: "ZAR", summary: "", ticket: {} } as unknown as BillReview;
  const run = (...events: BillEvent[]) => events.reduce<BillState>(billReducer, idleBill());
  const opened: BillEvent = { type: "open", kind: "claim" };
  const checked: BillEvent = { type: "checked", draft: claim, result: { ok: true, review } };

  test("one check and one send at a time: a second press while one is out changes nothing", () => {
    const checking = run(opened, { type: "check" });
    expect(checking.busy).toBe("checking");
    expect(billReducer(checking, { type: "check" })).toBe(checking);
    expect(billReducer(checking, { type: "open", kind: "finalise" })).toBe(checking);
    const sending = run(opened, { type: "check" }, checked, { type: "send" });
    expect(sending.busy).toBe("sending");
    expect(billReducer(sending, { type: "send" })).toBe(sending);
    expect(billReducer(sending, { type: "edit" })).toBe(sending);
    expect(run(opened, { type: "send" }).busy).toBeNull();
  });

  test("sent without an answer it stays as it was: only sending it again or leaving it", () => {
    const pending = run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "uncertain", message: M.uncertain } });
    expect(pending).toMatchObject({ pending: true, busy: null, message: M.uncertain, review: { view: review } });
    expect(billReducer(pending, { type: "edit" })).toBe(pending);
    expect(billReducer(pending, { type: "close" })).toBe(pending);
    expect(billReducer(pending, { type: "check" })).toBe(pending);
    expect(billReducer(pending, { type: "open", kind: "finalise" })).toMatchObject({ open: "claim", review: { view: review }, message: M.uncertain });
    expect(billReducer(pending, { type: "send" }).busy).toBe("sending");
    expect(billReducer(pending, { type: "leave" })).toEqual(idleBill());
  });

  test("saved, put away with what was saved; unconfirmed, changed, refused or gone, each says why", () => {
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "done", message: "Saved" } })).toEqual({ ...idleBill(), saved: "Saved" });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "unconfirmed", message: M.unconfirmed } })).toEqual({ ...idleBill(), message: M.unconfirmed });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "stale", message: M.stale } })).toMatchObject({ review: null, message: M.stale, pending: false });
    expect(run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "unsent", message: M.offline } })).toMatchObject({ review: { view: review }, message: M.offline });
    const gone = run(opened, checked, { type: "send" }, { type: "sent", result: { kind: "gone", message: M.gone } });
    expect(gone).toEqual({ ...idleBill(), gone: M.gone });
    expect(billReducer(gone, opened)).toBe(gone);
  });

  test("a claim that can't be made says so by its button; a total's mistake is said by its field, and typed only on the form", () => {
    expect(run(opened, { type: "checked", draft: claim, result: { ok: false, error: M.unavailable, field: null } })).toEqual({ ...idleBill(), message: M.unavailable });
    const form = run({ type: "open", kind: "finalise" }, { type: "total", text: "499" });
    expect(form).toMatchObject({ open: "finalise", total: "499" });
    expect(billReducer(form, { type: "checked", draft: total("499"), result: { ok: false, error: "R 500,00 is paid already.", field: "total" } })).toMatchObject({ error: "R 500,00 is paid already.", message: null, open: "finalise" });
    expect(run(opened, { type: "total", text: "5" }).total).toBe("");
    expect(run({ type: "open", kind: "finalise" }, { type: "checked", draft: total("600"), result: { ok: true, review } }, { type: "total", text: "7" }).total).toBe("600");
  });
});

const html = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const buttons = (markup: string) => [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => ({ attrs: m[1]!, text: words(m[2]!) }));

describe("on the page", () => {
  test("a labelled section with each thing to do as a real button, then the bill's invoices; nothing to send until one is pressed", () => {
    const markup = html(<BillActions ctx={ctxOf(electricity)} />);
    expect(markup).toMatch(/^<section aria-labelledby="([^"]+)"[^>]*data-bill-actions="[^"]+"><h3 id="\1" tabindex="-1"[^>]*>Handling and invoices<\/h3>/);
    expect(markup).toContain('<p role="status" class="sr-only">');
    expect(buttons(markup).map((b) => b.text)).toEqual(["I'll handle it", "Confirm the total", "Invoices"]);
    for (const b of buttons(markup).slice(0, 2)) expect(b.attrs).toMatch(/type="button" aria-pressed="false"/);
    expect([...markup.matchAll(/data-bill-action="(\w+)"/g)].map((m) => m[1])).toEqual(["claim", "finalise"]);
    expect(markup.indexOf("data-bill-invoices")).toBeGreaterThan(markup.indexOf('data-bill-action="finalise"'));
    expect(markup).not.toMatch(/<(form|input)\b/);
    // Someone else's claim, not the coordinator: only the invoices.
    expect(buttons(html(<BillActions ctx={ctxOf({ ...electricity, claimedBy: SAM }, SAMS)} />)).map((b) => b.text)).toEqual(["Invoices"]);
    // Which month's bill isn't clear: said why its total can't be confirmed.
    expect(words(html(<BillActions ctx={ctxOf({ ...electricity, claimedBy: ME, dueOn: null })} />))).toContain("its total can't be confirmed here");
  });

  test("the total's form: labelled in the group's currency, what it can't be less than and which month, and what's wrong tied to it", () => {
    const form = (state: BillState) =>
      html(<TotalForm ctx={ctxOf(electricity)} state={state} id="b" headingRef={null} totalRef={null} onSubmit={() => {}} onTotal={() => {}} onCancel={() => {}} />);
    const markup = form({ ...idleBill(), open: "finalise", total: "1 312,40" });
    expect(markup).toMatch(/<h4 id="b-form" tabindex="-1"[^>]*>Confirm the total<\/h4>/);
    expect(markup).toMatch(/<label for="b-total"[^>]*>Final total · ZAR<\/label><input id="b-total" inputMode="decimal"/);
    expect(flat(words(markup))).toContain("Estimated at R 1 200,00, with R 500,00 paid so far: the total can't be less than that.");
    expect(flat(words(markup))).toContain("This is the bill due 15 Jan 2027. Only its total is confirmed: the other months stay as they are.");
    expect(markup).toMatch(/<button type="submit"[^>]*>Review<\/button>/);
    const wrong = form({ ...idleBill(), open: "finalise", total: "499", error: "R 500,00 is paid already." });
    expect(wrong).toMatch(/<input id="b-total"[^>]*aria-invalid="true" aria-describedby="b-limit b-total-error"/);
    expect(form({ ...idleBill(), open: "finalise", busy: "checking" })).toMatch(/<button type="submit" aria-disabled="true"[^>]*>Checking…<\/button>/);
  });

  test("the review: exact figures in the currency, what follows, one confirm described by all of it; unanswered, only again or leave", () => {
    const r = reviewBill(ctxOf(electricity), total("1 312,40"));
    if (!r.ok) throw new Error(r.error);
    const view: BillReview = { ...r.shown, ticket: {} as BillTicket };
    const panel = (over: Partial<Parameters<typeof BillReviewPanel>[0]> = {}) =>
      html(<BillReviewPanel review={view} pending={false} sending={false} message={null} id="b" onConfirm={() => {}} onEdit={() => {}} onLeave={() => {}} {...over} />);
    const markup = panel();
    expect(markup).toMatch(/^<div role="group" aria-labelledby="b-review"[^>]*><h4 id="b-review" tabindex="-1"[^>]*>Check and confirm<\/h4>/);
    const text = flat(words(markup));
    expect(text).toContain("Due 15 Jan 2027 Estimated R 1 200,00 Final total R 1 312,40 Paid so far R 500,00 Left to pay R 812,40");
    expect(text).toContain("Every amount is in ZAR.");
    expect(text).toContain("It stops being an estimate");
    expect(markup).toMatch(/<p id="b-confirm" class="sr-only">Check before saving: The total of Electricity due 15 Jan 2027 is R\s1\s312,40\./);
    expect(buttons(markup).map((b) => b.text)).toEqual(["Confirm the total", "Back to edit"]);
    expect(buttons(markup)[0]!.attrs).toContain('aria-describedby="b-confirm"');
    expect(buttons(panel({ pending: true, message: M.uncertain })).map((b) => b.text)).toEqual(["Send it again", "Leave it: I'll check Latest"]);
    expect(buttons(panel({ sending: true }))[0]).toMatchObject({ text: "Saving…", attrs: expect.stringContaining('aria-disabled="true"') });

    const claiming = reviewBill(ctxOf(electricity), claim);
    if (!claiming.ok) throw new Error(claiming.error);
    const claimPanel = html(<BillReviewPanel review={{ ...claiming.shown, ticket: {} as BillTicket }} pending={false} sending={false} message={null} id="c" onConfirm={() => {}} onEdit={() => {}} onLeave={() => {}} />);
    expect(buttons(claimPanel).map((b) => b.text)).toEqual(["Confirm: I'll handle it", "Cancel"]);
    expect(words(claimPanel)).not.toContain("Every amount");
  });

  test("in a bill's details: its payments, then its handling and invoices, then Latest; one of each, and payments as they were", () => {
    const d = detail(electricity);
    const view = planDetailView(d, { groupId: G1, groupName: "Flat 4B", needsYou: true, names: { [ME]: "Thandi", [SAM]: "Sam" }, today: TODAY, href: `/plans?plan=${BILL}` });
    const markup = html(<PlanDetail view={view} back="/plans" backLabel="All plans" board="/b" actions={detailActions(G1, d, FLAT, TODAY)} bill={detailBill(G1, d, FLAT)} />);
    expect(markup.indexOf("data-plan-actions")).toBeLessThan(markup.indexOf("data-bill-actions"));
    expect(markup.indexOf("data-bill-actions")).toBeLessThan(markup.indexOf("Latest"));
    expect(buttons(markup).map((b) => b.text)).toEqual(["Record a payment", "I'll handle it", "Confirm the total", "Invoices"]);
    expect([...markup.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["pay"]);
    expect(markup).not.toMatch(/FNB|Capitec/);
    // Without its bill actions, nothing of them.
    expect(html(<PlanDetail view={view} back="/plans" backLabel="All plans" board="/b" />)).not.toContain("data-bill-actions");
  });
});
