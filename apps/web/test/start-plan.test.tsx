import { readFileSync } from "node:fs";
import type { LedgerClient } from "@kitty/api-client";
import { isUuid } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { confirmStart, reviewStart } from "@/app/plans/actions";
import { Dealer, Dealt, PlanFields, ReviewPanel, StartPlan } from "@/components/plans/StartPlan";
import { revalidatePath } from "next/cache";
import { getLedger } from "@/lib/ledger";
import {
  ASK_NOTE, checkForm, closedStart, ESTIMATE_NOTE, LIST_NOTE, MESSAGES, MONTHLY_NOTE, NEW_GROUP, newForm, parseForm, parseTicket, PEOPLE_NOTE, startGroups,
  startReducer, type StartAction, type StartForm, type StartGroup, type StartResult, type StartReview, type StartState, type StartTicket,
} from "@/lib/start-plan";

vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const STRANGER = "99999999-9999-4999-8999-999999999999";
const TODAY = "2026-12-22";

/** GET /groups as the ledger lists them: a household in rand and a trip in euro. */
const LISTED = [
  { id: G1, name: "Flat 4B", baseCurrency: "ZAR", kind: "household", memberCount: 2, myNet: [], createdAt: "2026-01-01T00:00:00Z", colour: null, coordinatorMemberId: null },
  { id: G2, name: "Cape trip", baseCurrency: "EUR", kind: "casual", memberCount: 4, myNet: [], createdAt: "2026-01-01T00:00:00Z", colour: null, coordinatorMemberId: null },
];
const GROUPS: StartGroup[] = startGroups(LISTED);

const form = (over: Partial<StartForm> = {}): StartForm => ({ ...newForm(over.kind ?? "pot", GROUPS), ...over });
const flat = (text: string) => text.replace(/\s+/g, " ");
const facts = (r: { facts: { label: string; value: string }[] }) => r.facts.map((f) => `${f.label}: ${flat(f.value)}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 12));
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(getLedger).mockReset();
});
afterEach(() => vi.useRealTimers());

describe("checking the form", () => {
  test("my groups from the ledger, well formed only; a pot asks for a goal, an ask and a date in its group's own currency", () => {
    expect(GROUPS).toEqual([
      { id: G1, name: "Flat 4B", currency: "ZAR", kind: "household" },
      { id: G2, name: "Cape trip", currency: "EUR", kind: "casual" },
    ]);
    expect(startGroups([null, { id: "g1", name: "x", baseCurrency: "ZAR" }, { id: G1, name: 3 }, "x"])).toEqual([]);

    const trip = checkForm(form({ title: " Cape trip ", group: G2, category: "accommodation", amount: "1 234,50", ask: "300", date: "2027-03-01" }), { groups: GROUPS, today: TODAY });
    expect(trip.ok).toBe(true);
    if (!trip.ok) return;
    expect(trip.spec.plan).toEqual({ kind: "pot", title: "Cape trip", category: "accommodation", targetMinor: 123450, dueOn: "2027-03-01", monthly: false, estimated: false, askPerMemberMinor: 30000 });
    expect(trip.spec).toMatchObject({ groupId: G2, currency: "EUR", newGroup: false });
    const shown = facts(trip.spec);
    expect(shown[0]).toBe("Pot: Cape trip");
    expect(shown[1]).toMatch(/^Target: €\s?1 234,50$/);
    expect(shown[2]).toMatch(/^Asked of each person: €\s?300,00$/);
    expect(shown.slice(3)).toEqual(["Needed by: 1 Mar 2027", "Category: Accommodation", "Group: Cape trip (EUR)"]);
    expect(trip.spec.notes).toContain(ASK_NOTE);

    // With neither a goal nor an ask, neither is sent.
    const open = checkForm(form({ title: "Kitty", group: G1, category: "other" }), { groups: GROUPS, today: TODAY });
    expect(open.ok && open.spec.plan).toEqual({ kind: "pot", title: "Kitty", category: "other", targetMinor: null, dueOn: null, monthly: false, estimated: false });
  });

  test("a monthly estimated bill needs its first due date, and says what an estimate and a monthly bill are", () => {
    const bill = form({ kind: "bill", title: "Electricity", group: G1, category: "utilities", amount: "850", monthly: true, estimated: true });
    expect(checkForm(bill, { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { date: MESSAGES.firstDue } });
    const due = checkForm({ ...bill, date: "2027-01-05" }, { groups: GROUPS, today: TODAY });
    expect(due.ok).toBe(true);
    if (!due.ok) return;
    expect(due.spec.plan).toEqual({ kind: "bill", title: "Electricity", category: "utilities", targetMinor: 85000, dueOn: "2027-01-05", monthly: true, estimated: true });
    expect(facts(due.spec).slice(1, 3)).toEqual(["Estimated amount: R 850,00", "Every month: First due 5 Jan 2027"]);
    expect(due.spec.notes.slice(0, 2)).toEqual([ESTIMATE_NOTE, MONTHLY_NOTE]);
  });

  test("a groceries budget is monthly from this month, or until a day no earlier than this month", () => {
    const budget = form({ kind: "budget", title: "Groceries", group: G1, category: "groceries", amount: "3000" });
    const monthly = checkForm(budget, { groups: GROUPS, today: TODAY });
    expect(monthly.ok && monthly.spec.plan).toEqual({ kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, monthly: false, estimated: false, budgetPeriod: "monthly", budgetEndsOn: null, month: "2026-12" });
    expect(monthly.ok && facts(monthly.spec).slice(1, 3)).toEqual(["Limit: R 3 000,00", "For: Every month, from this month"]);
    expect(checkForm({ ...budget, period: "until", endsOn: "2026-11-30" }, { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { endsOn: MESSAGES.endsOn } });
    const until = checkForm({ ...budget, period: "until", endsOn: "2027-01-31" }, { groups: GROUPS, today: TODAY });
    expect(until.ok && until.spec.plan).toMatchObject({ budgetPeriod: "until", budgetEndsOn: "2027-01-31" });
  });

  test("a list takes no money, whatever was typed before the card changed", () => {
    const list = checkForm(form({ kind: "list", title: "Saturday shop", group: G1, category: "groceries", amount: "999", ask: "5", date: "2027-01-01" }), { groups: GROUPS, today: TODAY });
    expect(list.ok && list.spec.plan).toEqual({ kind: "list", title: "Saturday shop", category: "groceries", monthly: false, estimated: false });
    expect(list.ok && list.spec.notes[0]).toBe(LIST_NOTE);
  });

  test("everything wrong is said at once, each by its field; amounts wait for a group to read them in", () => {
    expect(checkForm(form({ amount: "abc" }), { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { title: MESSAGES.title, group: MESSAGES.group, category: MESSAGES.category } });
    const budget = form({ kind: "budget", title: "x".repeat(121), group: G1, category: "food" });
    expect(checkForm({ ...budget, amount: "0" }, { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { title: MESSAGES.title, amount: MESSAGES.limit } });
    expect(checkForm({ ...budget, title: "Food", amount: "100 000 000,01" }, { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { amount: MESSAGES.big } });
    expect(checkForm(form({ title: "Trip", group: G1, category: "food", ask: "-5", date: "2026-02-30" }), { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { ask: MESSAGES.ask, date: MESSAGES.date } });
    expect(checkForm(form({ title: "Trip", group: STRANGER, category: "food" }), { groups: GROUPS, today: TODAY })).toEqual({ ok: false, errors: { group: MESSAGES.groupGone } });
  });

  test("a new group needs a name and a currency Kitty takes, and says where its people come in", () => {
    const fresh = form({ title: "Rent", kind: "bill", amount: "9500", category: "rent", group: NEW_GROUP, groupKind: "household" });
    expect(checkForm({ ...fresh, currency: "XXX" }, { groups: [], today: TODAY })).toEqual({ ok: false, errors: { groupName: MESSAGES.groupName, currency: MESSAGES.currency } });
    const made = checkForm({ ...fresh, groupName: " Flat 5 " }, { groups: [], today: TODAY });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.spec).toMatchObject({ newGroup: true, groupId: null, groupName: "Flat 5", groupKind: "household", currency: "ZAR" });
    expect(facts(made.spec).at(-1)).toBe("New group: Flat 5 · Household · Fridge · ZAR");
    expect(made.spec.notes.at(-1)).toBe(PEOPLE_NOTE);
  });

  test("a new form chooses only a group of mine, a new group when I have none, and never a category", () => {
    expect(newForm("bill", GROUPS, G2.toUpperCase())).toMatchObject({ kind: "bill", group: G2, category: "" });
    expect(newForm("bill", GROUPS, STRANGER).group).toBe("");
    expect(newForm("bill", [], null).group).toBe(NEW_GROUP);
    expect(newForm("bill", null, G1).group).toBe("");
  });

  test("the server takes only a form and ticket shaped as this page sends them", () => {
    const good = form({ title: "Trip" });
    expect(parseForm(good)).toEqual(good);
    for (const bad of [null, [], "form", { ...good, kind: "loan" }, { ...good, title: "x".repeat(201) }, { ...good, monthly: "yes" }, { ...good, groupKind: "flat" }, { ...good, period: "weekly" }]) {
      expect(parseForm(bad)).toBeNull();
    }
    const ticket: StartTicket = { planId: G1, groupId: G2, version: 3, currency: "ZAR", today: TODAY };
    expect(parseTicket({ ...ticket, planId: G1.toUpperCase() })).toEqual(ticket);
    for (const bad of [{ ...ticket, planId: "p1" }, { ...ticket, version: -1 }, { ...ticket, version: 1.5 }, { ...ticket, today: "2026-13-01" }, null]) expect(parseTicket(bad)).toBeNull();
  });
});

describe("the cards' state", () => {
  const review = (over: Partial<StartReview> = {}): StartReview => ({
    kind: "pot", title: "Trip", groupName: "Flat 4B", groupKind: "household", currency: "ZAR", newGroup: false, facts: [], notes: [],
    ticket: { planId: G2, groupId: G1, version: 3, currency: "ZAR", today: TODAY }, ...over,
  });
  const run = (...actions: StartAction[]) => actions.reduce<StartState>(startReducer, closedStart(false));
  const picked: StartAction = { type: "pick", kind: "pot", groups: GROUPS, preset: G1 };
  const reviewed: StartAction = { type: "checked", form: form({ group: G1, title: "Trip" }), result: { ok: true, review: review() } };
  const sent = (result: StartResult): StartAction => ({ type: "sent", result });

  test("picking a card opens its form in the asked-for group; another card keeps what was typed", () => {
    const s = run(picked, { type: "change", patch: { title: "Trip" } }, { type: "pick", kind: "bill", groups: GROUPS, preset: null });
    expect(s).toMatchObject({ open: true, picked: "bill", review: null });
    expect(s.form).toMatchObject({ kind: "bill", title: "Trip", group: G1 });
  });

  test("one check and one send at a time: a second press while one is out changes nothing", () => {
    const checking = run(picked, { type: "check" });
    expect(checking.busy).toBe("checking");
    expect(startReducer(checking, { type: "check" })).toBe(checking);
    expect(startReducer(checking, { type: "close" })).toBe(checking);

    const sending = run(picked, reviewed, { type: "send" });
    expect(sending).toMatchObject({ busy: "sending", attempts: 1 });
    expect(startReducer(sending, { type: "send" })).toBe(sending);
    expect(startReducer(sending, { type: "edit" })).toBe(sending);
    expect(startReducer(sending, { type: "pick", kind: "list", groups: GROUPS, preset: null })).toBe(sending);
  });

  test("sent without an answer, it stays as it was: no editing, no other card, only sending it again or later", () => {
    const pending = run(picked, reviewed, { type: "send" }, sent({ kind: "uncertain", message: MESSAGES.uncertain }));
    expect(pending).toMatchObject({ pending: true, busy: null, message: MESSAGES.uncertain, attempts: 1 });
    expect(startReducer(pending, { type: "edit" })).toBe(pending);
    expect(startReducer(pending, { type: "change", patch: { title: "Other" } })).toBe(pending);
    expect(startReducer(pending, { type: "pick", kind: "list", groups: GROUPS, preset: null })).toMatchObject({ picked: "pot", review: pending.review, message: MESSAGES.uncertain });
    // Put away and dealt again, the same summary waits, and its next send is a retry.
    const later = run(picked, reviewed, { type: "send" }, sent({ kind: "uncertain", message: "" }), { type: "close" }, { type: "open" });
    expect(later).toMatchObject({ open: true, pending: true, review: pending.review });
    expect(startReducer(later, { type: "send" }).attempts).toBe(2);
  });

  test("confirmed, it's dealt; refused, changed or gone, it's back to the form with why", () => {
    const started = { groupId: G1, planId: G2, kind: "pot" as const, title: "Trip", groupName: "Flat 4B", groupKind: "household" as const, newGroup: false, href: `/plans?plan=${G2}` };
    const done = run(picked, reviewed, { type: "send" }, sent({ kind: "done", started }));
    expect(done).toMatchObject({ started, review: null, pending: false });
    expect(startReducer(done, { type: "close" })).toBe(done);

    expect(run(picked, reviewed, { type: "send" }, sent({ kind: "stale", message: MESSAGES.stale }))).toMatchObject({ review: null, message: MESSAGES.stale });
    expect(run(picked, reviewed, { type: "send" }, sent({ kind: "gone", message: MESSAGES.gone })).form).toMatchObject({ group: "" });
    // Not sent at all: the same summary stays, to confirm again.
    expect(run(picked, reviewed, { type: "send" }, sent({ kind: "unsent", message: "x" }))).toMatchObject({ review: { view: review() }, pending: false, message: "x" });
    const refused = run(picked, reviewed, { type: "send" }, sent({ kind: "refused", message: MESSAGES.invalid, errors: { amount: MESSAGES.target } }));
    expect(refused).toMatchObject({ review: null, errors: { amount: MESSAGES.target } });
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

const BOARD = { status: 200, data: { version: 7, currency: "ZAR", month: "2026-12", household: true, coordinatorId: null, meId: "m1", plans: [], missingRates: 0 } };
const detail = (planId: string, title: string) => ({
  version: 8, currency: "ZAR", month: "2026-12", meId: "m1", missingRates: 0, items: null, activity: [],
  plan: { id: planId, kind: "budget", title, category: "groceries", targetMinor: 300000, usedMinor: 0, remainingMinor: 300000, dueOn: null, monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null, budgetPeriod: "monthly", budgetEndsOn: null, itemCount: null, itemsLeft: null },
});
const groceries = form({ kind: "budget", title: "Groceries", group: G1, category: "groceries", amount: "3 000" });

describe("reviewing on the server", () => {
  test("an existing group's summary is checked against its board just read: its version, its currency, and IDs made once", async () => {
    const ledger = fakeLedger({ "GET /groups": { status: 200, data: LISTED }, "GET /groups/{groupId}/plans": BOARD });
    const result = await reviewStart({ form: groceries });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(facts(result.review)).toEqual(["Budget: Groceries", "Limit: R 3 000,00", "For: Every month, from this month", "Category: Groceries", "Group: Flat 4B (ZAR)"]);
    expect(result.review.ticket).toMatchObject({ groupId: G1, version: 7, currency: "ZAR", today: TODAY });
    expect(isUuid(result.review.ticket.planId)).toBe(true);
    expect(ledger.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /groups", "GET /groups/{groupId}/plans"]);
    expect(ledger.calls[1]!.options.params?.path).toEqual({ groupId: G1 });
    expect(ledger.posts()).toEqual([]);
  });

  test("a new group's summary needs nothing from the ledger, and its group and plan IDs are made for it", async () => {
    const ledger = fakeLedger({});
    const result = await reviewStart({ form: { ...groceries, group: NEW_GROUP, groupName: "Flat 5", currency: "EUR" } });
    expect(result.ok && result.review).toMatchObject({ newGroup: true, currency: "EUR", ticket: { version: null, currency: "EUR" } });
    expect(result.ok && isUuid(result.review.ticket.groupId) && result.review.ticket.groupId !== result.review.ticket.planId).toBe(true);
    expect(ledger.calls).toEqual([]);
  });

  test("anything but this page's form never reaches the ledger; a wrong one says what to fix, by field", async () => {
    expect(await reviewStart({ form: { ...groceries, kind: "loan" } })).toEqual({ ok: false, message: MESSAGES.invalid });
    expect(await reviewStart("nonsense")).toEqual({ ok: false, message: MESSAGES.invalid });
    expect(getLedger).not.toHaveBeenCalled();
    fakeLedger({ "GET /groups": { status: 200, data: LISTED } });
    expect(await reviewStart({ form: { ...groceries, amount: "" } })).toEqual({ ok: false, errors: { amount: MESSAGES.limit } });
  });

  test("a group left since, a currency changed under it, or a board that can't be read: each says so in Kitty's words", async () => {
    fakeLedger({ "GET /groups": { status: 200, data: LISTED }, "GET /groups/{groupId}/plans": { status: 403, error: { code: "forbidden", detail: "Member m9 is not in g1" } } });
    expect(await reviewStart({ form: groceries })).toEqual({ ok: false, gone: true, errors: { group: MESSAGES.gone } });
    fakeLedger({ "GET /groups": { status: 200, data: LISTED }, "GET /groups/{groupId}/plans": { status: 200, data: { ...BOARD.data, currency: "USD" } } });
    expect(await reviewStart({ form: groceries })).toEqual({ ok: false, message: MESSAGES.currencyChanged });
    fakeLedger({ "GET /groups": new TypeError("fetch failed") });
    expect(await reviewStart({ form: groceries })).toEqual({ ok: false, message: MESSAGES.offline });
    fakeLedger({ "GET /groups": { status: 200, data: LISTED }, "GET /groups/{groupId}/plans": { status: 500, error: { detail: "Npgsql timeout" } } });
    const failed = await reviewStart({ form: groceries });
    expect(failed).toEqual({ ok: false, message: MESSAGES.checkFailed });
    expect(JSON.stringify(failed)).not.toMatch(/Npgsql|m9/);
  });
});

describe("confirming on the server", () => {
  const PLAN = "aaaaaaaa-0000-4000-8000-000000000001";
  const NEW = "bbbbbbbb-0000-4000-8000-000000000002";
  const ticket: StartTicket = { planId: PLAN, groupId: G1, version: 7, currency: "ZAR", today: TODAY };
  const confirm = (over: { form?: unknown; ticket?: unknown; attempt?: number; from?: string } = {}) => confirmStart({ form: groceries, ticket, attempt: 0, from: "plans", ...over });
  const listed = { "GET /groups": { status: 200, data: LISTED } };

  test("one POST at the reviewed version, keyed by the plan's ID; then the pages are refreshed and the plan opens", async () => {
    const ledger = fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 201, data: detail(PLAN, "Groceries") } });
    const result = await confirm();
    expect(result).toEqual({ kind: "done", started: { groupId: G1, planId: PLAN, kind: "budget", title: "Groceries", groupName: "Flat 4B", groupKind: "household", newGroup: false, href: `/plans?plan=${PLAN}` } });
    const [post, ...more] = ledger.posts();
    expect(more).toEqual([]);
    expect(post!.options).toEqual({
      params: { path: { groupId: G1 } },
      body: { kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, monthly: false, estimated: false, budgetPeriod: "monthly", budgetEndsOn: null, month: "2026-12", id: PLAN, version: 7 },
      headers: { "Idempotency-Key": PLAN },
    });
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/plans"], [`/groups/${G1}`, "layout"]]);
    // From a group's tab it opens there.
    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 201, data: detail(PLAN, "Groceries") } });
    expect(await confirm({ from: "group" })).toMatchObject({ started: { href: `/groups/${G1}/planning?plan=${PLAN}` } });
  });

  test("a new group and its plan go together, keyed by the group's ID, and open in the new group with its People to add", async () => {
    const fresh = { ...groceries, group: NEW_GROUP, groupName: "Flat 5", groupKind: "household" as const, currency: "ZAR" };
    const ledger = fakeLedger({ "POST /groups/with-plan": { status: 201, data: { group: { id: NEW, name: "Flat 5", baseCurrency: "ZAR", kind: "household", members: [], colour: null, coordinatorMemberId: null }, plan: detail(PLAN, "Groceries") } } });
    const result = await confirm({ form: fresh, ticket: { ...ticket, groupId: NEW, version: null } });
    expect(result).toMatchObject({ kind: "done", started: { groupId: NEW, planId: PLAN, newGroup: true, href: `/groups/${NEW}/planning?plan=${PLAN}&fresh=1` } });
    expect(ledger.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /groups/with-plan"]);
    expect(ledger.calls[0]!.options.headers).toEqual({ "Idempotency-Key": NEW });
    expect(ledger.calls[0]!.options.body).toMatchObject({ group: { id: NEW, name: "Flat 5", baseCurrency: "ZAR", kind: "household" }, plan: { id: PLAN, version: 0, kind: "budget", targetMinor: 300000 } });
    expect(vi.mocked(revalidatePath).mock.calls).toContainEqual(["/groups"]);
  });

  test("no answer keeps it: sent again, it's the very same request with the same key, and saved once", async () => {
    const ledger = fakeLedger({ ...listed, "POST /groups/{groupId}/plans": [new TypeError("fetch failed"), { status: 502 }, { status: 201, data: detail(PLAN, "Groceries") }] });
    expect(await confirm()).toEqual({ kind: "uncertain", message: MESSAGES.uncertain });
    expect(await confirm({ attempt: 1 })).toEqual({ kind: "uncertain", message: MESSAGES.uncertain });
    expect(await confirm({ attempt: 2 })).toMatchObject({ kind: "done" });
    const [first, ...rest] = ledger.posts().map((p) => p.options);
    expect(rest).toEqual([first, first]);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  test("a board changed first is not saved: review again. On a retry it's read back, as it may be this very plan", async () => {
    const changed = { status: 409, error: { code: "plan_changed" } };
    let ledger = fakeLedger({ ...listed, "POST /groups/{groupId}/plans": changed });
    expect(await confirm()).toEqual({ kind: "stale", message: MESSAGES.stale });
    expect(ledger.calls.some((c) => c.path === "/groups/{groupId}/plans/{planId}")).toBe(false);

    ledger = fakeLedger({ ...listed, "POST /groups/{groupId}/plans": changed, "GET /groups/{groupId}/plans/{planId}": { status: 200, data: detail(PLAN, "Groceries") } });
    expect(await confirm({ attempt: 1 })).toMatchObject({ kind: "done", started: { planId: PLAN } });
    expect(ledger.calls.at(-1)!.options.params?.path).toEqual({ groupId: G1, planId: PLAN });

    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": changed, "GET /groups/{groupId}/plans/{planId}": { status: 404 } });
    expect(await confirm({ attempt: 1 })).toEqual({ kind: "stale", message: MESSAGES.stale });
    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 409, error: { code: "request_in_progress" } } });
    expect(await confirm()).toEqual({ kind: "uncertain", message: MESSAGES.busy });
  });

  test("refused, forbidden or failing, it says so in Kitty's words; only a refusal lets go of it", async () => {
    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 400, error: { code: "invalid", detail: "TargetMinor must be < 9e12 for m2" } } });
    const refused = await confirm();
    expect(refused).toEqual({ kind: "refused", message: MESSAGES.refused });
    expect(JSON.stringify(refused)).not.toMatch(/TargetMinor|m2/);
    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 403 } });
    expect(await confirm()).toEqual({ kind: "gone", message: MESSAGES.gone });
    fakeLedger({ ...listed, "POST /groups/{groupId}/plans": { status: 201 } });
    expect(await confirm()).toEqual({ kind: "uncertain", message: MESSAGES.uncertain });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("checked again before it's sent: a changed form, another group's ticket, a new currency or a lost group never post", async () => {
    let ledger = fakeLedger(listed);
    expect(await confirm({ form: { ...groceries, amount: "0" } })).toEqual({ kind: "refused", message: MESSAGES.invalid, errors: { amount: MESSAGES.limit } });
    expect(await confirm({ ticket: { ...ticket, groupId: G2 } })).toEqual({ kind: "refused", message: MESSAGES.invalid });
    expect(await confirm({ ticket: { ...ticket, version: null } })).toEqual({ kind: "refused", message: MESSAGES.invalid });
    expect(await confirm({ ticket: { ...ticket, planId: "not-an-id" } })).toEqual({ kind: "refused", message: MESSAGES.invalid });
    expect(await confirm({ attempt: -1 })).toEqual({ kind: "refused", message: MESSAGES.invalid });
    expect(ledger.posts()).toEqual([]);

    ledger = fakeLedger({ "GET /groups": { status: 200, data: [{ ...LISTED[0], baseCurrency: "USD" }] } });
    expect(await confirm()).toEqual({ kind: "stale", message: MESSAGES.currencyChanged });
    ledger = fakeLedger({ "GET /groups": { status: 200, data: [LISTED[1]] } });
    expect(await confirm()).toEqual({ kind: "gone", message: MESSAGES.gone });
    // Reviewed days ago: review again, as a budget's month may have moved on.
    expect(await confirm({ ticket: { ...ticket, today: "2026-12-18" } })).toEqual({ kind: "stale", message: MESSAGES.stale });
    expect(ledger.posts()).toEqual([]);
  });

  test("groups that can't be read: not sent the first time, and still unanswered on a retry", async () => {
    const ledger = fakeLedger({ "GET /groups": new TypeError("fetch failed") });
    expect(await confirm()).toEqual({ kind: "unsent", message: MESSAGES.offline });
    expect(await confirm({ attempt: 1 })).toEqual({ kind: "uncertain", message: MESSAGES.uncertain });
    expect(ledger.posts()).toEqual([]);
  });
});

const html = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const anchors = (markup: string) => [...markup.matchAll(/<a\b([^>]*)>(.*?)<\/a>/gs)].map((m) => ({ href: /href="([^"]*)"/.exec(m[1]!)?.[1], text: words(m[2]!) }));
const buttons = (markup: string) => [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => ({ attrs: m[1]!, text: words(m[2]!) }));

describe("the cards on the page", () => {
  const cards = (over: Partial<Parameters<typeof StartPlan>[0]> = {}) => html(<StartPlan groups={GROUPS} today={TODAY} from="plans" retryHref="/plans?start=1" {...over} />);

  test("put away, it's one button that says what it does; nothing to fill in or follow", () => {
    const markup = cards();
    expect(buttons(markup)).toEqual([expect.objectContaining({ text: "＋ Start a plan" })]);
    expect(markup).toMatch(/<button type="button" aria-expanded="false"[^>]*><span aria-hidden="true">＋<\/span> Start a plan<\/button>/);
    expect(markup).not.toMatch(/<(form|input|select|a)\b/);
  });

  test("dealt, orange Kitty over four card buttons in order, fanned, none picked, Kitty a picture only", () => {
    const markup = cards({ open: true });
    expect(markup).toMatch(/<section aria-labelledby="([^"]+)"[^>]*data-start-plan="cards"><div[^>]*><h2 id="\1" tabindex="-1"[^>]*>What are we planning\?<\/h2>/);
    expect(markup).toMatch(/<svg aria-hidden="true"[^>]*data-kitty="dealer"/);
    expect(markup).toMatch(/<ul[^>]*aria-label="Kinds of plan"/);
    const deck = buttons(markup).filter((b) => b.attrs.includes("data-card"));
    expect(deck.map((b) => b.text)).toEqual(["Pot Save up together", "Budget Keep spending in check", "Bill Share something due", "List Shop together"]);
    for (const b of deck) expect(b.attrs).toMatch(/type="button" aria-pressed="false"/);
    expect([...markup.matchAll(/--deg:(-?\d+)deg/g)].map((m) => Number(m[1]))).toEqual([-12, -4, 4, 12]);
    expect(markup).toMatch(/<p role="status" class="sr-only"><\/p>/);
    expect(markup).not.toMatch(/<(form|input|select|a)\b/);
  });

  test("the picked card is pressed, and none can be picked again while something's on its way", () => {
    const markup = html(<Dealer picked="bill" locked onPick={() => {}} />);
    const deck = buttons(markup);
    expect(deck.filter((b) => b.attrs.includes('aria-pressed="true"')).map((b) => b.text)).toEqual(["Bill Share something due"]);
    for (const b of deck) expect(b.attrs).toContain('aria-disabled="true"');
  });

  test("with motion reduced nothing is dealt or flies: every animation and transition waits for no-preference", () => {
    const css = readFileSync(new URL("../src/components/plans/dealer.module.css", import.meta.url), "utf8");
    const still = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "");
    expect(css).toMatch(/animation: deal/);
    expect(css).toMatch(/animation: fly/);
    expect(still).not.toMatch(/\b(animation|transition):/);
  });
});

describe("the form", () => {
  const fields = (f: StartForm, over: Partial<Parameters<typeof PlanFields>[0]> = {}) =>
    html(<PlanFields form={f} groups={GROUPS} errors={{}} message={null} checking={false} today={TODAY} retryHref="/plans?start=1" id="s" onChange={() => {}} onSubmit={() => {}} {...over} />);
  const labels = (markup: string) => [...markup.matchAll(/<label for="([^"]+)"[^>]*>(.*?)<\/label>/g)].map((m) => [m[1], words(m[2]!)]);

  test("a monthly estimated bill in a group: every field labelled, amounts in the group's currency, choices as radio buttons", () => {
    const markup = fields(form({ kind: "bill", group: G1, monthly: true, estimated: true }));
    expect(markup).toMatch(/<h3 id="s-form" tabindex="-1"[^>]*>New bill<\/h3>/);
    expect(labels(markup)).toEqual([["s-title", "Name"], ["s-group", "Which group?"], ["s-category", "What's it for?"], ["s-amount", "Estimated amount · ZAR"], ["s-date", "First due on"]]);
    expect(markup).toMatch(/<input id="s-title"[^>]*maxlength="120" placeholder="Electricity"/i);
    expect(markup).toMatch(/<input id="s-amount"[^>]*inputmode="decimal"/i);
    expect(markup).toMatch(/<input type="date" id="s-date"/);
    expect([...markup.matchAll(/<legend[^>]*>(.*?)<\/legend>/g)].map((m) => m[1])).toEqual(["How often?", "The amount is"]);
    expect(markup.match(/type="radio"/g)).toHaveLength(4);
    // No category is chosen for anyone: the placeholder can't be picked back.
    expect(markup).toMatch(/<option value="" disabled=""[^>]*>Choose what it&#x27;s for<\/option>/);
    expect(markup).toMatch(/<option value="11111111-1111-4111-8111-111111111111" selected="">Flat 4B · Fridge · ZAR<\/option>/);
    expect(buttons(markup).at(-1)).toMatchObject({ text: "Review" });
    expect(buttons(markup).at(-1)!.attrs).toContain('type="submit"');
  });

  test("what's wrong is listed first, linked to each field, and each field says so and points to its words", () => {
    const markup = fields(form({ kind: "budget", group: G1 }), { errors: { title: MESSAGES.title, amount: MESSAGES.limit } });
    expect(markup).toMatch(/<div tabindex="-1" role="alert"[^>]*><p[^>]*>2 things to fix:<\/p>/);
    expect(anchors(markup)).toEqual([{ href: "#s-title", text: MESSAGES.title }, { href: "#s-amount", text: MESSAGES.limit }]);
    expect(markup).toMatch(/<input id="s-title" aria-invalid="true" aria-describedby="s-title-error"/);
    expect(markup).toMatch(/<p id="s-title-error"[^>]*>Give it a name/);
    expect(markup).toMatch(/<input id="s-amount" aria-invalid="true" aria-describedby="s-amount-error"/);
    expect(markup).toMatch(/<select id="s-category" aria-describedby="s-category-hint"/);
  });

  test("no group yet: the amount waits for one; a new group asks its name, Table or Fridge and currency, and where people come in", () => {
    expect(words(fields(form({ kind: "pot" })))).toContain("Target (optional): choose a group first, as it's in the group's currency.");
    const fresh = fields(form({ kind: "pot", group: NEW_GROUP, currency: "EUR" }));
    expect(labels(fresh).map(([, l]) => l)).toEqual(["Name", "Which group?", "Group name", "Main currency", "What's it for?", "Target (optional) · EUR", "Ask each person (optional) · EUR", "Needed by (optional)"]);
    expect(fresh).toMatch(/<legend[^>]*>The new group<\/legend>/);
    expect(fresh.match(/<input type="radio"[^>]*name="kind"/g)).toHaveLength(2);
    expect(words(fresh)).toContain("placeholders for anyone not on Kitty yet, and an invite link, on the group's People page");
  });

  test("groups that couldn't be read: a new group can still be started, with a way to try again", () => {
    const markup = fields(form({ kind: "list" }), { groups: null });
    expect(markup).toMatch(/<select id="s-group" aria-describedby="s-groups"/);
    expect([...markup.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1])).toContain(NEW_GROUP);
    expect(anchors(markup)).toEqual([{ href: "/plans?start=1", text: "Try again" }]);
  });
});

describe("the summary and the deal", () => {
  const review: StartReview = {
    kind: "pot", title: "Cape trip", groupName: "Cape trip", groupKind: "casual", currency: "EUR", newGroup: false,
    facts: [{ label: "Pot", value: "Cape trip" }, { label: "Target", value: "€ 1 234,50" }], notes: [ASK_NOTE],
    ticket: { planId: G1, groupId: G2, version: 2, currency: "EUR", today: TODAY },
  };
  const panel = (over: Partial<Parameters<typeof ReviewPanel>[0]> = {}) =>
    html(<ReviewPanel review={review} pending={false} sending={false} message={null} id="s" onConfirm={() => {}} onEdit={() => {}} onLater={() => {}} {...over} />);

  test("every figure exactly, the currency said, and Confirm only when pressed, naming what it starts where", () => {
    const markup = panel();
    expect([...markup.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map((m) => `${m[1]}: ${m[2]}`)).toEqual(["Pot: Cape trip", "Target: € 1 234,50"]);
    expect(words(markup)).toContain("Every amount is in EUR, Cape trip's currency.");
    const [go, back] = buttons(markup);
    expect(go).toMatchObject({ text: "Confirm and start" });
    expect(go!.attrs).toMatch(/type="button"[^>]*aria-describedby="s-confirm"/);
    expect(markup).toMatch(/<p id="s-confirm" class="sr-only">Starts Cape trip in Cape trip.<\/p>/);
    expect(back).toMatchObject({ text: "Back to edit" });
    expect(markup).not.toMatch(/<(form|input|a)\b/);
  });

  test("on its way it can't be pressed again; unanswered, it can only go again as it was, or wait", () => {
    expect(buttons(panel({ sending: true })).map((b) => [b.text, b.attrs.includes('aria-disabled="true"')])).toEqual([["Starting…", true], ["Back to edit", true]]);
    const pending = panel({ pending: true, message: MESSAGES.uncertain });
    expect(buttons(pending).map((b) => b.text)).toEqual(["Send it again", "Not now"]);
    expect(pending).toMatch(new RegExp(`<p role="alert"[^>]*>${MESSAGES.uncertain.replaceAll("'", "&#x27;").replace(/[()]/g, "\\$&")}</p>`));
  });

  test("dealt only once confirmed: the card onto the group's Table or Fridge, a picture, and the way to open it", () => {
    const markup = html(<Dealt plan={{ groupId: G1, planId: G2, kind: "bill", title: "Rent", groupName: "Flat 4B", groupKind: "household", newGroup: false, href: `/plans?plan=${G2}` }} />);
    expect(markup).toMatch(/data-dealt="bill"><div aria-hidden="true"/);
    expect(words(markup)).toBe("Rent On the Fridge · Flat 4B Open it now");
    expect(anchors(markup)).toEqual([{ href: `/plans?plan=${G2}`, text: "Open it now" }]);
  });
});
