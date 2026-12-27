import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { isUuid, type ListItem, type PlanResource, type PlanResourceDetail } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { revalidatePath } from "next/cache";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addListItem, confirmListCheckout, readListItems, reviewListCheckout, tickListItem } from "@/app/plans/list-actions";
import { ListCheckout, ShopForm, ShopReviewPanel } from "@/components/plans/ListCheckout";
import { PlanDetail } from "@/components/plans/PlanDetail";
import { AddItem, ItemList, PlanListItems } from "@/components/plans/PlanListItems";
import { getLedger } from "@/lib/ledger";
import {
  LIST_MESSAGES as M, addReducer, budgetsFor, detailList, idleAdd, idleShop, itemAdd, listContext, listReducer, listState, newShop, nextStep, parseListTicket,
  parseShopDraft, parseShopTicket, reviewShop, sameShop, shopBlocked, shopReducer, snapshotOf, type AddEvent, type AddState, type ListContext, type ListEvent,
  type ListState, type ListTicket, type ShopCheck, type ShopDraft, type ShopEvent, type ShopOutcome, type ShopReview, type ShopState, type ShopTicket,
} from "@/lib/list-actions";
import { planDetailView } from "@/lib/plan-feed";

vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const LIST = "aaaaaaaa-0000-4000-8000-000000000010";
const GROCERIES = "aaaaaaaa-0000-4000-8000-000000000011";
const HOLIDAY = "aaaaaaaa-0000-4000-8000-000000000012";
const NOVEMBER = "aaaaaaaa-0000-4000-8000-000000000013";
const BREAD = "b0000000-0000-4000-8000-000000000001";
const MILK = "b0000000-0000-4000-8000-000000000002";
const EGGS = "b0000000-0000-4000-8000-000000000003";
const ME = "c0000000-0000-4000-8000-000000000001";
const SAM = "c0000000-0000-4000-8000-000000000002";
const LERATO = "c0000000-0000-4000-8000-000000000003";
const OP = "dddddddd-0000-4000-8000-000000000001";
const TODAY = "2026-12-22";

const resource = (id: string, over: Partial<PlanResource>): PlanResource => ({
  id, kind: "bill", title: "Plan", category: "other", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null, monthly: false,
  estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null,
  budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const shopping = resource(LIST, { kind: "list", title: "Weekly shop", category: "groceries", itemCount: 3, itemsLeft: 1 });
const groceries = resource(GROCERIES, { kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, usedMinor: 120000, remainingMinor: 180000, dueOn: "2026-12-01", monthly: true, budgetPeriod: "monthly" });
const holiday = resource(HOLIDAY, { kind: "budget", title: "Holiday food", category: "groceries", targetMinor: 100000, usedMinor: 110000, remainingMinor: -10000, dueOn: "2026-12-15", budgetPeriod: "until", budgetEndsOn: "2027-01-10" });
const november = resource(NOVEMBER, { kind: "budget", title: "November groceries", category: "groceries", targetMinor: 200000, usedMinor: 0, remainingMinor: 200000, dueOn: "2026-11-01", budgetPeriod: "monthly" });
const PLANS = [shopping, groceries, holiday, november];

const item = (id: string, text: string, position: number, ticked: boolean, over: Partial<ListItem> = {}): ListItem =>
  ({ id, text, quantity: null, estimatedPriceMinor: null, addedById: SAM, position, ticked, ...over });
// Bread and Milk ticked, Eggs not: a partial selection, out of order as the ledger may send it.
const ITEMS = [item(EGGS, "Eggs", 3, false), item(BREAD, "Bread", 1, true), item(MILK, "Milk", 2, true, { quantity: 2, estimatedPriceMinor: 3000 })];
const event = (id: string, action: string, over: Partial<PlanResourceDetail["activity"][number]> = {}) =>
  ({ id, itemId: LIST, action, actorId: ME, amountMinor: 0, date: TODAY, sourceId: null, reversed: false, note: "", memberId: null, ...over });
const detail = (over: Partial<PlanResourceDetail> = {}): PlanResourceDetail => ({
  version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan: shopping, activity: [], missingRates: 0, items: ITEMS, ...over,
});
const withItems = (version: number, change: (items: ListItem[]) => ListItem[], over: Partial<PlanResourceDetail> = {}) => detail({ version, items: change(ITEMS), ...over });
const ticking = (id: string, ticked: boolean) => (items: ListItem[]) => items.map((i) => (i.id === id ? { ...i, ticked } : i));

const MEMBERS = [
  { id: ME, displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "FNB 123456" },
  { id: SAM, displayName: "Sam", userId: "u2", isPlaceholder: false, paymentDetails: "Capitec 987654" },
  { id: LERATO, displayName: "Lerato", userId: null, isPlaceholder: true, paymentDetails: "" },
];
const FLAT = { id: G1, name: "Flat 4B", baseCurrency: "ZAR", colour: "teal", kind: "household", coordinatorMemberId: ME, members: MEMBERS } as unknown as GroupDto;
const TRIP = { ...FLAT, kind: "casual" } as GroupDto;

const ctxOf = (over: Partial<PlanResourceDetail> = {}, group: GroupDto = FLAT, plans: PlanResource[] | null = PLANS) => listContext(G1, detail(over), group, plans) as ListContext;
const flat = (text: string) => text.replace(/\s+/g, " ");
const shop = (amount: string, over: Partial<ShopDraft> = {}): ShopDraft => ({ ...newShop(), amount, tickedIds: [BREAD, MILK], ...over });
const ok = (r: ReturnType<typeof reviewShop>) => {
  if (!r.ok) throw new Error(`Expected a review, got: ${r.error}`);
  return r;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 12));
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(getLedger).mockReset();
});
afterEach(() => vi.useRealTimers());

describe("the list, from the list, its group and its plans just read", () => {
  test("items in the list's order with their words, quantity and rough price; people named as the group names them, nothing else about them", () => {
    const ctx = ctxOf();
    expect(ctx).toMatchObject({ groupId: G1, planId: LIST, title: "Weekly shop", category: "groceries", currency: "ZAR", meId: ME, household: true });
    expect(ctx.list.version).toBe(7);
    expect(ctx.list.items.map((i) => [i.text, i.quantity, i.detail && flat(i.detail), i.ticked])).toEqual([
      ["Bread", null, null, true], ["Milk", 2, "× 2 · about R 30,00", true], ["Eggs", null, null, false],
    ]);
    expect(ctx.members).toEqual([{ id: ME, name: "you" }, { id: SAM, name: "Sam" }, { id: LERATO, name: "Lerato" }]);
    expect(JSON.stringify(ctx)).not.toMatch(/FNB|Capitec|u1|u2|isPlaceholder|addedById/);
  });

  test("open budgets with the ledger's own figures; only those covering the day are offered, and none is picked", () => {
    const ctx = ctxOf();
    expect(ctx.budgets!.map((b) => [b.title, b.period, b.leftText && flat(b.leftText)])).toEqual([
      ["Groceries", "monthly", "R 1 800,00 left of R 3 000,00"], ["Holiday food", "until", "R 100,00 over R 1 000,00"], ["November groceries", "monthly", "R 2 000,00 left of R 2 000,00"],
    ]);
    expect(budgetsFor(ctx.budgets, TODAY).map((b) => b.id)).toEqual([GROCERIES, HOLIDAY]);
    expect(budgetsFor(ctx.budgets, "2027-01-11").map((b) => b.id)).toEqual([]);
    expect(newShop().budgetId).toBeNull();
    expect(ctxOf({}, FLAT, null).budgets).toBeNull();
  });

  test("another group, a caller no longer in it, a currency moved on, a closed list or any other plan: no shopping", () => {
    expect(listContext(G2, detail(), FLAT, PLANS)).toEqual({ problem: "gone" });
    expect(listContext(G1, detail(), { ...FLAT, members: MEMBERS.slice(1) } as GroupDto, PLANS)).toEqual({ problem: "gone" });
    expect(listContext(G1, detail(), { ...FLAT, baseCurrency: "USD" }, PLANS)).toEqual({ problem: "currency" });
    expect(listContext(G1, detail({ plan: groceries }), FLAT, PLANS)).toEqual({ problem: "unsupported" });
    expect(detailList(G1, detail(), { ...FLAT, baseCurrency: "USD" }, PLANS, TODAY)).toEqual({ notice: M.currency });
    expect(detailList(G1, detail({ plan: { ...shopping, closed: true } }), FLAT, PLANS, TODAY)).toBeNull();
    expect(detailList(G1, detail(), FLAT, PLANS, TODAY)).toMatchObject({ today: TODAY, ctx: { planId: LIST } });
    expect(snapshotOf(detail({ plan: groceries }))).toBeNull();
    expect(snapshotOf(detail({ items: [...ITEMS, { ...item(EGGS, "x", 4, false), id: "not-an-id" }] }))!.items).toHaveLength(3);
  });
});

describe("adding and ticking: checked before anything is sent", () => {
  test("an item's words, and a quantity or rough price only when given, within the ledger's limits and in the group's currency", () => {
    expect(itemAdd({ text: "  Rooibos ", quantity: "", price: "" }, "ZAR")).toEqual({ ok: true, add: { text: "Rooibos" } });
    expect(itemAdd({ text: "Milk", quantity: "2", price: "29,99" }, "ZAR")).toEqual({ ok: true, add: { text: "Milk", quantity: 2, estimatedPriceMinor: 2999 } });
    expect(itemAdd({ text: " ", quantity: "", price: "" }, "ZAR")).toMatchObject({ ok: false, field: "text" });
    expect(itemAdd({ text: "x".repeat(121), quantity: "", price: "" }, "ZAR")).toMatchObject({ ok: false, field: "text" });
    for (const quantity of ["0", "10000", "1.5", "two"]) expect(itemAdd({ text: "Milk", quantity, price: "" }, "ZAR")).toEqual({ ok: false, field: "quantity", error: M.quantity });
    for (const price of ["-1", "abc", "1.234"]) expect(itemAdd({ text: "Milk", quantity: "", price }, "ZAR")).toEqual({ ok: false, field: "price", error: M.price });
  });

  test("a tick is to the state wanted: already so is done, an item gone or changed back since is never sent over", () => {
    const none = new Set<string>();
    expect(nextStep(detail(), { kind: "tick", itemId: EGGS, ticked: true }, none)).toEqual({ kind: "send" });
    expect(nextStep(detail(), { kind: "tick", itemId: BREAD, ticked: true }, none)).toEqual({ kind: "done" });
    expect(nextStep(withItems(8, (i) => i.filter((x) => x.id !== EGGS)), { kind: "tick", itemId: EGGS, ticked: true }, none)).toEqual({ kind: "conflict", message: M.itemGone });
    // It landed, and someone unticked it since: theirs stands.
    expect(nextStep(detail({ activity: [event("e9", "tick_item")] }), { kind: "tick", itemId: EGGS, ticked: true }, new Set(["e9"]))).toEqual({ kind: "conflict", message: M.changed });
    expect(nextStep(detail({ activity: [event("E9", "add_item")] }), { kind: "add", add: { text: "Tea" } }, new Set(["e9"]))).toEqual({ kind: "done" });
    expect(nextStep(detail(), { kind: "add", add: { text: "Tea" } }, new Set(["e9"]))).toEqual({ kind: "send" });
  });

  test("a ticket from the browser: an operation ID and the version it was made at, nothing else", () => {
    expect(parseListTicket({ operationId: OP.toUpperCase(), seen: 7 })).toEqual({ operationId: OP, seen: 7 });
    for (const bad of [null, {}, { operationId: "op-1", seen: 7 }, { operationId: OP, seen: -1 }, { operationId: OP, seen: 1.5 }, { operationId: OP }]) expect(parseListTicket(bad)).toBeNull();
  });
});

describe("the list's state", () => {
  const snap = (version: number, change: (items: ListItem[]) => ListItem[] = (i) => i) => snapshotOf(withItems(version, change))!;
  const ticket: ListTicket = { operationId: OP, seen: 7 };
  const run = (...events: ListEvent[]) => events.reduce<ListState>(listReducer, listState(snap(7)));
  const tickEggs: ListEvent = { type: "tick", itemId: EGGS, ticked: true, ticket };

  test("one tick per item at a time: a second press while it's out changes nothing; answered, the ledger's list shows", () => {
    const out = run(tickEggs);
    expect(out.ticks[EGGS]).toMatchObject({ ticked: true, sending: true, ticket });
    expect(listReducer(out, { ...tickEggs, ticked: false })).toBe(out);
    expect(listReducer(out, { type: "retry", itemId: EGGS })).toBe(out);
    expect(listReducer(out, { type: "leave", itemId: EGGS })).toBe(out);
    const done = listReducer(out, { type: "ticked", itemId: EGGS, result: { kind: "done", list: snap(8, ticking(EGGS, true)) } });
    expect(done).toMatchObject({ ticks: {}, message: null, list: { version: 8 } });
    expect(done.list.items.every((i) => i.ticked)).toBe(true);
  });

  test("an older read never replaces a newer one, and a tick for an item that's gone goes with it", () => {
    const newer = run({ type: "synced", list: snap(9) });
    expect(listReducer(newer, { type: "synced", list: snap(8, ticking(EGGS, true)) })).toBe(newer);
    const waiting = run(tickEggs, { type: "ticked", itemId: EGGS, result: { kind: "uncertain", message: M.uncertain } });
    const checkedOut = listReducer(waiting, { type: "synced", list: snap(10, (i) => i.filter((x) => x.id === EGGS ? false : true)) });
    expect(checkedOut.ticks).toEqual({});
  });

  test("unanswered, it keeps its ticket and stays as wanted: only sent again with that ticket, or left", () => {
    const waiting = run(tickEggs, { type: "ticked", itemId: EGGS, result: { kind: "uncertain", message: M.uncertain } });
    expect(waiting.ticks[EGGS]).toEqual({ ticked: true, ticket, sending: false, maybeSent: true, message: M.uncertain });
    expect(listReducer(waiting, { ...tickEggs, ticked: false, ticket: { operationId: "other", seen: 8 } })).toBe(waiting);
    expect(shopBlocked(waiting)).toBe(M.waiting);
    const again = listReducer(waiting, { type: "retry", itemId: EGGS });
    expect(again.ticks[EGGS]).toMatchObject({ sending: true, ticket });
    // Not sent this time, but the first may have gone: still unanswered.
    expect(listReducer(again, { type: "ticked", itemId: EGGS, result: { kind: "unsent", message: M.offline } }).ticks[EGGS]).toMatchObject({ sending: false, message: M.uncertain });
    expect(listReducer(waiting, { type: "leave", itemId: EGGS }).ticks).toEqual({});
    // Never sent at all: nothing is waiting.
    expect(run(tickEggs, { type: "ticked", itemId: EGGS, result: { kind: "unsent", message: M.offline } })).toMatchObject({ ticks: {}, message: M.offline });
  });

  test("someone changed it first: the wish is dropped, with why and the list as it is; gone, nothing more can be done", () => {
    const conflict = run(tickEggs, { type: "ticked", itemId: EGGS, result: { kind: "conflict", list: snap(8, ticking(BREAD, false)), message: M.listChanged } });
    expect(conflict).toMatchObject({ ticks: {}, message: M.listChanged, list: { version: 8 } });
    const gone = run(tickEggs, { type: "ticked", itemId: EGGS, result: { kind: "gone", message: M.gone } });
    expect(gone).toMatchObject({ ticks: {}, gone: M.gone });
    expect(listReducer(gone, { type: "synced", list: snap(9) })).toBe(gone);
    expect(listReducer(gone, tickEggs)).toBe(gone);
  });

  test("Done shopping waits for ticks to save, and needs something ticked", () => {
    expect(shopBlocked(run())).toBeNull();
    expect(shopBlocked(run(tickEggs))).toBe(M.waiting);
    expect(shopBlocked(listState(snap(7, (i) => i.map((x) => ({ ...x, ticked: false })))))).toBe(M.nothing);
  });

  test("an add: one at a time, unanswered it keeps its words and its ticket, sent again as itself or left", () => {
    const runAdd = (...events: AddEvent[]) => events.reduce<AddState>(addReducer, idleAdd());
    const typed: AddEvent = { type: "change", patch: { text: "Tea" } };
    const out = runAdd(typed, { type: "send", ticket });
    expect(addReducer(out, { type: "send", ticket: { operationId: "other", seen: 9 } })).toBe(out);
    expect(addReducer(out, { type: "change", patch: { text: "Coffee" } })).toBe(out);
    const waiting = addReducer(out, { type: "sent", result: { kind: "uncertain", message: M.uncertain } });
    expect(waiting).toMatchObject({ pending: true, busy: false, ticket, draft: { text: "Tea" }, message: M.uncertain });
    expect(addReducer(waiting, { type: "change", patch: { text: "Coffee" } })).toBe(waiting);
    // Sent again, it's the very ticket it went with, whatever new one is offered.
    expect(addReducer(waiting, { type: "send", ticket: { operationId: "other", seen: 9 } }).ticket).toEqual(ticket);
    expect(addReducer(waiting, { type: "leave" })).toEqual(idleAdd());
    expect(runAdd(typed, { type: "send", ticket }, { type: "sent", result: { kind: "done", list: null } })).toEqual({ ...idleAdd(), saved: "Added Tea." });
    expect(runAdd(typed, { type: "send", ticket }, { type: "sent", result: { kind: "refused", message: M.price, field: "price" } })).toMatchObject({ ticket: null, errors: { price: M.price }, message: null });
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
  const client = { GET: vi.fn(answer("GET")), POST: vi.fn(answer("POST")), PATCH: vi.fn(answer("PATCH")), PUT: vi.fn(answer("PUT")) } as unknown as LedgerClient;
  vi.mocked(getLedger).mockResolvedValue(client);
  return { calls, writes: () => calls.filter((c) => c.method !== "GET") };
}

const read = (d: PlanResourceDetail) => ({ status: 200, data: d });
const DETAIL = "GET /groups/{groupId}/plans/{planId}";
const TICK = "PATCH /groups/{groupId}/plans/{planId}/items/{itemId}";
const ADD = "POST /groups/{groupId}/plans/{planId}/items";
const CHECKOUT = "POST /groups/{groupId}/plans/{planId}/checkout";
const reads = (d: PlanResourceDetail | Reply[] = detail(), group: Reply = { status: 200, data: FLAT }) => ({
  [DETAIL]: Array.isArray(d) ? d : read(d),
  "GET /groups/{groupId}": group,
  "GET /groups/{groupId}/plans": { status: 200, data: { version: 7, currency: "ZAR", month: "2026-12", household: true, coordinatorId: ME, meId: ME, plans: PLANS, missingRates: 0 } },
});
const ticket: ListTicket = { operationId: OP, seen: 7 };
const tickEggs = (over: Record<string, unknown> = {}) => tickListItem({ groupId: G1, planId: LIST, itemId: EGGS, ticked: true, ticket, ...over });

describe("ticking on the server", () => {
  test("read just now as the caller, sent once at the version read, keyed by an ID made from the ticket; the list comes back", async () => {
    const ledger = fakeLedger({ ...reads(), [TICK]: read(withItems(8, ticking(EGGS, true))) });
    const result = await tickEggs({ itemId: EGGS.toUpperCase() });
    expect(result).toMatchObject({ kind: "done", list: { version: 8 } });
    if (result.kind === "done") expect(result.list!.items.find((i) => i.id === EGGS)!.ticked).toBe(true);
    const [patch, ...more] = ledger.writes();
    expect(more).toEqual([]);
    expect(patch!.options.params).toEqual({ path: { groupId: G1, planId: LIST, itemId: EGGS } });
    expect(patch!.options.body).toEqual({ version: 7, ticked: true, id: expect.any(String) });
    expect(isUuid(patch!.options.body!.id)).toBe(true);
    expect(patch!.options.headers).toEqual({ "Idempotency-Key": patch!.options.body!.id });
    expect(ledger.calls.filter((c) => c.method === "GET").map((c) => c.path).sort()).toEqual(["/groups/{groupId}", "/groups/{groupId}/plans/{planId}"]);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/plans"], [`/groups/${G1}`, "layout"]]);
    expect(JSON.stringify(result)).not.toMatch(/FNB|Capitec|addedById/);
  });

  test("no answer, then sent again: the very same request with the same key while the list hasn't moved", async () => {
    const ledger = fakeLedger({ ...reads([read(detail()), read(detail())]), [TICK]: [new TypeError("fetch failed"), read(withItems(8, ticking(EGGS, true)))] });
    expect(await tickEggs()).toEqual({ kind: "uncertain", message: M.uncertain });
    expect(await tickEggs()).toMatchObject({ kind: "done" });
    const [first, second] = ledger.writes().map((w) => w.options);
    expect(second).toEqual(first);
  });

  test("sent again once the list has moved: an earlier try found there means it landed, never applied twice", async () => {
    const first = fakeLedger({ ...reads(), [TICK]: new TypeError("fetch failed") });
    await tickEggs();
    const firstId = first.writes()[0]!.options.body!.id as string;
    // It landed, and Sam unticked Eggs since: Sam's change stands and nothing is sent.
    const later = fakeLedger(reads(withItems(9, (i) => i, { activity: [event(firstId.toUpperCase(), "tick_item")] })));
    expect(await tickEggs()).toMatchObject({ kind: "conflict", message: M.changed, list: { version: 9 } });
    expect(later.writes()).toEqual([]);
    // It never landed: sent at the version read now, under that version's own key.
    const again = fakeLedger({ ...reads(withItems(9, (i) => i)), [TICK]: read(withItems(10, ticking(EGGS, true))) });
    expect(await tickEggs()).toMatchObject({ kind: "done" });
    const [patch] = again.writes();
    expect(patch!.options.body).toMatchObject({ version: 9, ticked: true });
    expect(patch!.options.body!.id).not.toBe(firstId);
  });

  test("someone ticked it already: done, nothing sent; taken off by a shop: said so, nothing sent", async () => {
    let ledger = fakeLedger(reads(withItems(8, ticking(EGGS, true))));
    expect(await tickEggs()).toMatchObject({ kind: "done", list: { version: 8 } });
    expect(ledger.writes()).toEqual([]);
    ledger = fakeLedger(reads(withItems(8, (i) => i.filter((x) => x.id !== EGGS))));
    expect(await tickEggs()).toMatchObject({ kind: "conflict", message: M.itemGone });
    expect(ledger.writes()).toEqual([]);
  });

  test("a conflict: read back, and the list as it is now comes with why; one still running says to wait", async () => {
    const changed = { status: 409, error: { code: "plan_changed" } };
    let ledger = fakeLedger({ ...reads([read(detail()), read(withItems(8, ticking(BREAD, false)))]), [TICK]: changed });
    expect(await tickEggs()).toMatchObject({ kind: "conflict", message: M.listChanged, list: { version: 8 } });
    expect(ledger.writes()).toHaveLength(1);
    // Read back, it turns out someone ticked it in the meantime: as wanted.
    ledger = fakeLedger({ ...reads([read(detail()), read(withItems(8, ticking(EGGS, true)))]), [TICK]: changed });
    expect(await tickEggs()).toMatchObject({ kind: "done" });
    fakeLedger({ ...reads(), [TICK]: { status: 409, error: { code: "request_in_progress" } } });
    expect(await tickEggs()).toEqual({ kind: "uncertain", message: M.busy });
  });

  test("denied: not theirs any more, before or while it's sent, says so; the ledger's own words never reach the page", async () => {
    let ledger = fakeLedger(reads([{ status: 403, error: { detail: "Member u2 is not in g1" } }]));
    expect(await tickEggs()).toEqual({ kind: "gone", message: M.gone });
    ledger = fakeLedger(reads(detail(), { status: 200, data: { ...FLAT, members: MEMBERS.slice(1) } }));
    expect(await tickEggs()).toEqual({ kind: "gone", message: M.gone });
    expect(ledger.writes()).toEqual([]);
    fakeLedger({ ...reads(), [TICK]: { status: 403 } });
    expect(await tickEggs()).toEqual({ kind: "gone", message: M.gone });
    fakeLedger({ ...reads(), [TICK]: { status: 400, error: { detail: "Sam's FNB 123456 list is locked" } } });
    const refused = await tickEggs();
    expect(refused).toEqual({ kind: "refused", message: M.refused });
    expect(JSON.stringify(refused)).not.toMatch(/FNB|Sam/);
    ledger = fakeLedger(reads([new TypeError("fetch failed")]));
    expect(await tickEggs()).toEqual({ kind: "unsent", message: M.offline });
    ledger = fakeLedger(reads(detail({ plan: { ...shopping, closed: true } })));
    expect(await tickEggs()).toMatchObject({ kind: "refused", message: M.closed });
    expect(ledger.writes()).toEqual([]);
  });

  test("anything but this page's IDs, a ticket and a state never reaches the ledger", async () => {
    for (const input of [null, { ticket }, { groupId: "g1", planId: LIST, itemId: EGGS, ticked: true, ticket }, { groupId: G1, planId: LIST, itemId: "eggs", ticked: true, ticket },
      { groupId: G1, planId: LIST, itemId: EGGS, ticked: "yes", ticket }, { groupId: G1, planId: LIST, itemId: EGGS, ticked: true, ticket: { operationId: "op" } }]) {
      expect(await tickListItem(input)).toEqual({ kind: "refused", message: M.invalid });
    }
    expect(getLedger).not.toHaveBeenCalled();
  });
});

describe("adding on the server", () => {
  const add = (draft: Record<string, string>) => addListItem({ groupId: G1, planId: LIST, draft: { text: "", quantity: "", price: "", ...draft }, ticket });

  test("checked in the group's currency, sent once with what was given and an ID made from the ticket", async () => {
    const after = withItems(8, (i) => [...i, item("b0000000-0000-4000-8000-000000000004", "Rooibos", 4, false, { addedById: ME })]);
    const ledger = fakeLedger({ ...reads(), [ADD]: read(after) });
    expect(await add({ text: " Rooibos ", quantity: "2", price: "45" })).toMatchObject({ kind: "done", list: { version: 8 } });
    const [post] = ledger.writes();
    expect(post!.options.body).toEqual({ text: "Rooibos", quantity: 2, estimatedPriceMinor: 4500, version: 7, id: expect.any(String) });
    expect(post!.options.headers).toEqual({ "Idempotency-Key": post!.options.body!.id });
  });

  test("sent again after no answer: found among the list's entries, it's done, never added twice", async () => {
    const first = fakeLedger({ ...reads(), [ADD]: { status: 502 } });
    expect(await add({ text: "Rooibos" })).toEqual({ kind: "uncertain", message: M.uncertain });
    const id = first.writes()[0]!.options.body!.id as string;
    const later = fakeLedger(reads(withItems(8, (i) => i, { activity: [event(id, "add_item")] })));
    expect(await add({ text: "Rooibos" })).toMatchObject({ kind: "done", list: { version: 8 } });
    expect(later.writes()).toEqual([]);
  });

  test("what the ledger would refuse is said by its field and never sent", async () => {
    const ledger = fakeLedger(reads());
    expect(await add({ text: "Tea", price: "abc" })).toEqual({ kind: "refused", message: M.price, field: "price" });
    expect(await add({ text: "x".repeat(121) })).toEqual({ kind: "refused", message: M.text, field: "text" });
    expect(ledger.writes()).toEqual([]);
  });
});

describe("staying in step", () => {
  test("the list as it is now, read only, as the caller; one they've lost says so", async () => {
    const ledger = fakeLedger(reads(withItems(9, ticking(EGGS, true))));
    expect(await readListItems({ groupId: G1, planId: LIST })).toMatchObject({ ok: true, list: { version: 9 } });
    expect(ledger.writes()).toEqual([]);
    fakeLedger(reads([{ status: 404 }]));
    expect(await readListItems({ groupId: G1, planId: LIST })).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads([new TypeError("fetch failed")]));
    expect(await readListItems({ groupId: G1, planId: LIST })).toEqual({ ok: false, gone: false, message: M.offline });
  });
});

describe("Done shopping: the review", () => {
  test("only what's ticked goes, unticked stays; a household split by the shares given, exact parts adding up, sent as those very shares", () => {
    const r = ok(reviewShop(ctxOf(), shop("400", { shares: { [ME]: "2" } }), TODAY));
    expect(r.request).toEqual({
      version: 7, mode: "split", amountMinor: 40000, date: TODAY, tickedIds: [BREAD, MILK], budgetId: null, potId: null, weights: { [ME]: 2, [SAM]: 1, [LERATO]: 1 }, note: null,
    });
    expect(r.shown).toMatchObject({ items: ["Bread", "Milk × 2"], keeping: 1, keepingText: "1 item not ticked stays on the list.", destination: "Split by shares between you, Sam and Lerato" });
    expect(r.shown.shares!.map((l) => [l.name, l.weight, l.minor])).toEqual([["you", 2, 20000], ["Sam", 1, 10000], ["Lerato", 1, 10000]]);
    expect(r.shown.owing).toBe("You paid: Sam and Lerato will each owe you their part.");
    expect(r.shown.scope).toBe("No budget chosen: it's Groceries spending, so Groceries, this month's Groceries budget, counts it.");
    expect(flat(r.shown.summary)).toContain("Bought: Bread, Milk × 2. Split by shares between you, Sam and Lerato. You: R 200,00 · 2 shares.");
    for (const bad of ["0", "1.5", "1001", ""]) expect(reviewShop(ctxOf(), shop("400", { shares: { [SAM]: bad } }), TODAY)).toEqual({ ok: false, field: "shares", error: M.shares });
  });

  test("a household's shopper's own: no split and nobody owes; a casual group splits equally and has no such choice", () => {
    const own = ok(reviewShop(ctxOf(), shop("412,50", { paidAs: "household" }), TODAY));
    expect(own.request).toMatchObject({ mode: "household", amountMinor: 41250, weights: null, potId: null });
    expect(own.shown).toMatchObject({ shares: null, owing: "Recorded as your own household spending: nobody owes anything." });
    const trip = ctxOf({}, TRIP);
    expect(reviewShop(trip, shop("100", { paidAs: "household" }), TODAY)).toEqual({ ok: false, field: null, error: M.household });
    const equal = ok(reviewShop(trip, shop("100,01", { shares: { [ME]: "5" } }), TODAY));
    expect(equal.shown.shares!.map((l) => [l.weight, l.minor])).toEqual([[null, 3334], [null, 3334], [null, 3333]]);
    expect(equal.request.weights).toEqual({ [ME]: 1, [SAM]: 1, [LERATO]: 1 });
    expect(equal.shown.destination).toBe("Split equally between you, Sam and Lerato");
  });

  test("between two, one share each: the other owes exactly half, and the budget picked by name counts it alone", () => {
    const two = listContext(G1, detail(), { ...FLAT, members: MEMBERS.slice(0, 2) } as GroupDto, PLANS) as ListContext;
    const r = ok(reviewShop(two, shop("187.50", { budgetId: GROCERIES }), TODAY));
    expect(r.request).toMatchObject({ mode: "split", amountMinor: 18750, budgetId: GROCERIES, weights: { [ME]: 1, [SAM]: 1 } });
    expect(r.shown.shares!.map((l) => [l.name, l.weight, l.minor])).toEqual([["you", 1, 9375], ["Sam", 1, 9375]]);
    expect(r.shown).toMatchObject({
      destination: "Split by shares between you and Sam", owing: "You paid: Sam will owe you their part.",
      budget: "Groceries", scope: "Counts against Groceries only, as Groceries spending.", items: ["Bread", "Milk × 2"], keeping: 1,
    });
  });

  test("a budget only when picked, and only one covering the day; the shop counts in it alone", () => {
    const picked = ok(reviewShop(ctxOf(), shop("400", { budgetId: HOLIDAY }), TODAY));
    expect(picked.request.budgetId).toBe(HOLIDAY);
    expect(picked.shown).toMatchObject({ budget: "Holiday food", scope: "Counts against Holiday food only, as Groceries spending." });
    expect(reviewShop(ctxOf(), shop("400", { budgetId: NOVEMBER }), TODAY)).toEqual({ ok: false, field: "budget", error: M.budget });
    expect(reviewShop(ctxOf(), shop("400", { budgetId: GROCERIES }), TODAY)).toMatchObject({ ok: true });
  });

  test("what the shopper saw ticked must be what's ticked: anything else, they check the list again; nothing ticked, nothing to record", () => {
    expect(reviewShop(ctxOf(), shop("400", { tickedIds: [BREAD] }), TODAY)).toEqual({ ok: false, field: null, error: M.stale, stale: true });
    expect(reviewShop(ctxOf(), shop("400", { tickedIds: [BREAD, MILK, EGGS] }), TODAY)).toMatchObject({ ok: false, stale: true });
    const none = ctxOf({ items: ITEMS.map((i) => ({ ...i, ticked: false })) });
    expect(reviewShop(none, shop("400", { tickedIds: [] }), TODAY)).toEqual({ ok: false, field: null, error: M.nothing });
    for (const bad of ["", "abc", "0", "-5", "1.234"]) expect(reviewShop(ctxOf(), shop(bad), TODAY)).toEqual({ ok: false, field: "amount", error: M.amount });
    expect(reviewShop(ctxOf(), shop("100 000 000,01"), TODAY)).toEqual({ ok: false, field: "amount", error: M.big });
  });

  test("the server takes a draft and a ticket only as this page makes them: never from a pot, never a note", () => {
    const good = shop("400", { budgetId: GROCERIES, shares: { [ME]: "2" } });
    expect(parseShopDraft({ ...good, tickedIds: [BREAD.toUpperCase(), MILK] })).toEqual(good);
    for (const bad of [null, [], { ...good, paidAs: "pot" }, { ...good, amount: 400 }, { ...good, budgetId: "groceries" }, { ...good, tickedIds: [BREAD, BREAD] }, { ...good, tickedIds: "all" }, { ...good, shares: { [ME]: 2 } }]) {
      expect(parseShopDraft(bad)).toBeNull();
    }
    const request = ok(reviewShop(ctxOf(), good, TODAY)).request;
    const t = { operationId: OP, groupId: G1, planId: LIST, version: 7, today: TODAY, request };
    expect(parseShopTicket(t)).toEqual(t);
    for (const bad of [
      { ...t, version: 8 }, { ...t, operationId: "op" }, { ...t, request: { ...request, potId: GROCERIES } }, { ...t, request: { ...request, note: "for Sam" } },
      { ...t, request: { ...request, mode: "household" } }, { ...t, request: { ...request, tickedIds: [] } }, { ...t, request: { ...request, weights: { [ME]: 1001 } } },
      { ...t, request: { ...request, expenseId: null } }, { ...t, request: { ...request, amountMinor: 0 } },
    ]) {
      expect(parseShopTicket(bad)).toBeNull();
    }
    expect(sameShop(request, { ...request, tickedIds: [MILK, BREAD], weights: { [LERATO]: 1, [SAM]: 1, [ME]: 2 } })).toBe(true);
    expect(sameShop(request, { ...request, amountMinor: 40001 })).toBe(false);
  });

  test("on the server: the list, its group and its budgets read just now; the summary comes with an operation ID made once, nothing sent", async () => {
    const ledger = fakeLedger(reads());
    const result = await reviewListCheckout({ groupId: G1, planId: LIST.toUpperCase(), draft: shop("400", { budgetId: GROCERIES }) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.review.ticket).toMatchObject({ groupId: G1, planId: LIST, version: 7, today: TODAY, request: { tickedIds: [BREAD, MILK], budgetId: GROCERIES } });
    expect(isUuid(result.review.ticket.operationId)).toBe(true);
    expect(ledger.calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual(["GET /groups/{groupId}", "GET /groups/{groupId}/plans", "GET /groups/{groupId}/plans/{planId}"]);
    expect(ledger.writes()).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/FNB|Capitec|u1|u2|addedById/);
  });

  test("on the server: ticks that changed since, a list they've lost or no connection each say so, with the list as it is", async () => {
    const review = () => reviewListCheckout({ groupId: G1, planId: LIST, draft: shop("400") });
    fakeLedger(reads(withItems(8, ticking(EGGS, true))));
    expect(await review()).toMatchObject({ ok: false, message: M.stale, field: null, list: { version: 8 } });
    fakeLedger(reads([{ status: 403 }]));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger({ ...reads(), "GET /groups/{groupId}/plans": { status: 403 } });
    expect(await review()).toEqual({ ok: false, gone: true, message: M.gone });
    fakeLedger(reads(detail(), { status: 200, data: { ...FLAT, baseCurrency: "USD" } }));
    expect(await review()).toEqual({ ok: false, gone: true, message: M.currency });
    fakeLedger(reads([new TypeError("fetch failed")]));
    expect(await review()).toEqual({ ok: false, message: M.offline });
    for (const input of [null, { groupId: G1, planId: LIST, draft: { ...shop("400"), paidAs: "pot" } }, { groupId: "g1", planId: LIST, draft: shop("400") }]) {
      vi.mocked(getLedger).mockClear();
      expect(await reviewListCheckout(input)).toEqual({ ok: false, message: M.invalid });
      expect(getLedger).not.toHaveBeenCalled();
    }
  });
});

describe("Done shopping: confirming", () => {
  const draft = shop("400", { budgetId: GROCERIES });
  async function reviewed(d: ShopDraft = draft): Promise<ShopTicket> {
    fakeLedger(reads());
    const r = (await reviewListCheckout({ groupId: G1, planId: LIST, draft: d })) as Extract<ShopCheck, { ok: true }>;
    return r.review.ticket;
  }
  const confirm = (t: ShopTicket, over: { draft?: unknown; retry?: unknown; planId?: string } = {}) =>
    confirmListCheckout({ groupId: G1, planId: LIST, draft, ticket: t, retry: false, ...over });
  const shopped = (version: number) => read(withItems(version, (i) => i.filter((x) => !x.ticked)));

  test("one POST at the version reviewed, keyed by its operation ID, with exactly the ticked items; unticked stay, and the pages are read again", async () => {
    const t = await reviewed();
    const ledger = fakeLedger({ ...reads(), [CHECKOUT]: shopped(8) });
    const result = await confirm(t);
    expect(result).toMatchObject({ kind: "done", list: { version: 8 } });
    if (result.kind !== "done") return;
    expect(flat(result.message)).toBe("Shop recorded: R 400,00 for Weekly shop, counted against Groceries. Anything not ticked stays on the list.");
    expect(result.list!.items.map((i) => i.text)).toEqual(["Eggs"]);
    const [post, ...more] = ledger.writes();
    expect(more).toEqual([]);
    expect(post!.options).toEqual({
      params: { path: { groupId: G1, planId: LIST } },
      body: { version: 7, mode: "split", amountMinor: 40000, date: TODAY, tickedIds: [BREAD, MILK], budgetId: GROCERIES, potId: null, weights: { [ME]: 1, [SAM]: 1, [LERATO]: 1 }, note: null, id: t.operationId },
      headers: { "Idempotency-Key": t.operationId },
    });
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([["/plans"], [`/groups/${G1}`, "layout"]]);
  });

  test("the list moved on since the review, someone ticked more, or the budget closed: not sent, checked again", async () => {
    const t = await reviewed();
    let ledger = fakeLedger(reads(withItems(8, ticking(EGGS, true))));
    expect(await confirm(t)).toMatchObject({ kind: "stale", message: M.stale, list: { version: 8 } });
    ledger = fakeLedger({ ...reads(), "GET /groups/{groupId}/plans": { status: 200, data: { version: 7, currency: "ZAR", month: "2026-12", household: true, coordinatorId: ME, meId: ME, plans: [shopping], missingRates: 0 } } });
    expect(await confirm(t)).toMatchObject({ kind: "stale" });
    expect(ledger.writes()).toEqual([]);
    vi.mocked(getLedger).mockClear();
    expect(await confirm({ ...t, today: "2026-12-18" })).toEqual({ kind: "stale", message: M.stale, list: null });
    expect(getLedger).not.toHaveBeenCalled();
  });

  test("no answer keeps it: sent again it's the very same shop with the same key, even once the list has moved", async () => {
    const t = await reviewed();
    const ledger = fakeLedger({ ...reads([read(detail()), read(detail({ version: 8 })), read(detail({ version: 8 }))]), [CHECKOUT]: [new TypeError("fetch failed"), { status: 502 }, shopped(9)] });
    expect(await confirm(t)).toEqual({ kind: "uncertain", message: M.shopUncertain });
    expect(await confirm(t, { retry: true })).toEqual({ kind: "uncertain", message: M.shopUncertain });
    expect(await confirm(t, { retry: true })).toMatchObject({ kind: "done" });
    const [first, ...rest] = ledger.writes().map((w) => w.options);
    expect(rest).toEqual([first, first]);
    expect(first!.body).toMatchObject({ version: 7, id: t.operationId });
  });

  test("a retry's conflict is read back: this very shop there means it landed; not there, checked again", async () => {
    const t = await reviewed();
    const changed = { status: 409, error: { code: "plan_changed" } };
    const mine = event(t.operationId.toUpperCase(), "checkout", { amountMinor: 40000 });
    let ledger = fakeLedger({ ...reads([read(detail({ version: 8 })), read(withItems(8, (i) => i.filter((x) => !x.ticked), { activity: [mine] }))]), [CHECKOUT]: changed });
    expect(await confirm(t, { retry: true })).toMatchObject({ kind: "done", list: { version: 8 } });
    expect(ledger.calls.at(-1)).toMatchObject({ method: "GET", path: "/groups/{groupId}/plans/{planId}" });
    ledger = fakeLedger({ ...reads([read(detail({ version: 8 })), read(detail({ version: 8 }))]), [CHECKOUT]: changed });
    expect(await confirm(t, { retry: true })).toMatchObject({ kind: "stale", message: M.stale });
    fakeLedger({ ...reads(), [CHECKOUT]: { status: 409, error: { code: "request_in_progress" } } });
    expect(await confirm(t)).toEqual({ kind: "uncertain", message: M.busy });
  });

  test("denied or refused, it says so in Kitty's words; access lost since the review is never sent, first time or retry", async () => {
    const t = await reviewed();
    fakeLedger({ ...reads(), [CHECKOUT]: { status: 400, error: { detail: "Sam's FNB 123456 budget is over" } } });
    const refused = await confirm(t);
    expect(refused).toEqual({ kind: "refused", message: M.refused });
    expect(JSON.stringify(refused)).not.toMatch(/FNB|Sam/);
    fakeLedger({ ...reads(), [CHECKOUT]: { status: 403 } });
    expect(await confirm(t)).toEqual({ kind: "gone", message: M.gone });
    for (const retry of [false, true]) {
      let ledger = fakeLedger(reads([{ status: 404 }]));
      expect(await confirm(t, { retry })).toEqual({ kind: "gone", message: M.gone });
      ledger = fakeLedger(reads(detail(), { status: 200, data: { ...FLAT, members: MEMBERS.slice(1) } }));
      expect(await confirm(t, { retry })).toEqual({ kind: "gone", message: M.gone });
      expect(ledger.writes()).toEqual([]);
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("a ticket for another list, a draft that isn't the one reviewed, or a missing flag never posts", async () => {
    const t = await reviewed();
    vi.mocked(getLedger).mockClear();
    expect(await confirm(t, { planId: GROCERIES })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(t, { retry: "yes" })).toEqual({ kind: "refused", message: M.invalid });
    expect(getLedger).not.toHaveBeenCalled();
    const ledger = fakeLedger(reads());
    expect(await confirm(t, { draft: { ...draft, amount: "500" } })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(t, { draft: { ...draft, tickedIds: [BREAD] } })).toEqual({ kind: "refused", message: M.invalid });
    expect(await confirm(t, { draft: { ...draft, budgetId: null } })).toEqual({ kind: "refused", message: M.invalid });
    expect(ledger.writes()).toEqual([]);
  });

  test("the list can't be read: not sent the first time, and still unanswered on a retry", async () => {
    const t = await reviewed();
    const ledger = fakeLedger(reads([new TypeError("fetch failed"), { status: 500 }]));
    expect(await confirm(t)).toEqual({ kind: "unsent", message: M.offline });
    expect(await confirm(t, { retry: true })).toEqual({ kind: "uncertain", message: M.shopUncertain });
    expect(ledger.writes()).toEqual([]);
  });
});

describe("the shop's state", () => {
  const review = { heading: "Record", amountText: "R 10,00", currency: "ZAR", items: [], keeping: 0, keepingText: "", destination: "", shares: null, budget: null, scope: "", owing: "", summary: "", ticket: {} } as unknown as ShopReview;
  const run = (...events: ShopEvent[]) => events.reduce<ShopState>(shopReducer, idleShop());
  const checked: ShopEvent = { type: "checked", draft: shop("10"), result: { ok: true, review, list: snapshotOf(detail())! } };

  test("one check and one send at a time; unanswered it can't be edited or closed, only sent again or left", () => {
    const checking = run({ type: "open" }, { type: "check" });
    expect(shopReducer(checking, { type: "check" })).toBe(checking);
    expect(shopReducer(checking, { type: "close" })).toBe(checking);
    const sending = run({ type: "open" }, checked, { type: "send" });
    expect(shopReducer(sending, { type: "send" })).toBe(sending);
    expect(shopReducer(sending, { type: "edit" })).toBe(sending);
    const pending = shopReducer(sending, { type: "sent", result: { kind: "uncertain", message: M.shopUncertain } });
    expect(pending).toMatchObject({ pending: true, busy: null, review: { view: review } });
    for (const e of [{ type: "edit" }, { type: "close" }, { type: "check" }, { type: "change", patch: { amount: "99" } }] as ShopEvent[]) expect(shopReducer(pending, e)).toBe(pending);
    expect(shopReducer(pending, { type: "send" }).busy).toBe("sending");
    expect(shopReducer(pending, { type: "leave" })).toEqual(idleShop());
  });

  test("recorded, it's put away with what was recorded; changed or refused, back to the form with why; gone, closed", () => {
    const sent = (result: ShopOutcome) => run({ type: "open" }, checked, { type: "send" }, { type: "sent", result });
    expect(sent({ kind: "done", message: "Shop recorded", list: null })).toEqual({ ...idleShop(), saved: "Shop recorded" });
    expect(sent({ kind: "stale", message: M.stale, list: null })).toMatchObject({ review: null, message: M.stale, draft: { amount: "10" } });
    expect(sent({ kind: "unsent", message: M.offline })).toMatchObject({ review: { view: review }, message: M.offline });
    expect(sent({ kind: "gone", message: M.gone })).toEqual(idleShop());
    expect(run({ type: "open" }, { type: "checked", draft: shop("x"), result: { ok: false, error: M.amount, field: "amount" } })).toMatchObject({ errors: { amount: M.amount }, message: null });
    expect(run({ type: "open" }, { type: "checked", draft: shop("10"), result: { ok: false, error: M.budget, field: "budget" } }).errors).toEqual({ budget: M.budget });
  });
});

const html = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const buttons = (markup: string) => [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => ({ attrs: m[1]!, text: words(m[2]!) }));
const boxes = (markup: string) => [...markup.matchAll(/<input type="checkbox" id="([^"]+)"([^>]*)>/g)].map((m) => ({ id: m[1]!, checked: m[2]!.includes('checked=""') }));

describe("on the page", () => {
  test("each item a real checkbox labelled by its words, in the list's order; an add form with labelled fields; Done shopping ready", () => {
    const markup = html(<PlanListItems ctx={ctxOf()} today={TODAY} />);
    expect(markup).toMatch(/^<section aria-labelledby="([^"]+)"[^>]*data-list-items="[^"]+"><h3 id="\1"[^>]*>On the list<\/h3>/);
    expect(boxes(markup).map((b) => b.checked)).toEqual([true, true, false]);
    const labels = [...markup.matchAll(/<label for="([^"]+)"[^>]*>([^<]+)<\/label>/g)].map((m) => [m[1], m[2]]);
    expect(labels.slice(0, 3)).toEqual(boxes(markup).map((b, i) => [b.id, ["Bread", "Milk", "Eggs"][i]]));
    expect(words(markup)).toContain("× 2 · about R 30,00");
    expect(labels.slice(3).map(([, l]) => words(l!))).toEqual(["Item", "How many (optional)", "Rough price · ZAR (optional)"]);
    expect(words(markup)).toContain("2 items ticked. Record what you paid for them; anything not ticked stays on the list.");
    const open = buttons(markup).find((b) => b.text === "Done shopping")!;
    expect(open.attrs).not.toContain("aria-disabled");
    expect(markup).not.toMatch(/FNB|Capitec|addedById/);
  });

  test("nothing ticked, or a tick still saving: Done shopping says why and doesn't open", () => {
    const none = { ...ctxOf(), list: snapshotOf(withItems(7, (i) => i.map((x) => ({ ...x, ticked: false }))))! };
    const markup = html(<ListCheckout ctx={none} list={none.list} blocked={M.nothing} today={TODAY} onHold={() => {}} onChanged={() => {}} />);
    expect(words(markup)).toContain(M.nothing);
    expect(buttons(markup)[0]).toMatchObject({ text: "Done shopping", attrs: expect.stringContaining('aria-disabled="true"') });
  });

  test("a tick unanswered says so where it is, stays as wanted, and offers sending it again or leaving it; one saving is busy", () => {
    const base = listState(snapshotOf(detail())!);
    const waiting: ListState = { ...base, ticks: { [EGGS]: { ticked: true, ticket, sending: false, maybeSent: true, message: M.uncertain } } };
    const markup = html(<ItemList state={waiting} id="l" held={false} onTick={() => {}} onLeave={() => {}} />);
    expect(boxes(markup).map((b) => b.checked)).toEqual([true, true, true]);
    expect(markup).toMatch(/<p id="l-tick-[^"]+-note" role="alert"[^>]*>Kitty didn&#x27;t confirm it/);
    expect(buttons(markup).map((b) => b.text)).toEqual(["Tick Eggs again", "Leave it: I'll check the list"]);
    const sending = html(<ItemList state={{ ...base, ticks: { [EGGS]: { ...waiting.ticks[EGGS]!, sending: true } } }} id="l" held={false} onTick={() => {}} onLeave={() => {}} />);
    expect(sending).toMatch(/<li[^>]*aria-busy="true"[^>]*data-item="b0000000-0000-4000-8000-000000000003"/);
    expect(words(sending)).toContain("Saving…");
  });

  test("an add unanswered keeps its words, read only, to send again or leave", () => {
    const pending: AddState = { ...idleAdd(), draft: { text: "Tea", quantity: "", price: "" }, ticket, pending: true, message: M.uncertain };
    const refs = { text: null, quantity: null, price: null };
    const markup = html(<AddItem state={pending} id="a" currency="ZAR" held={false} refs={refs} onSubmit={() => {}} onChange={() => {}} onLeave={() => {}} />);
    expect(markup).toMatch(/<input id="a-add-text" readonly=""[^>]*value="Tea"/i);
    expect(buttons(markup).map((b) => b.text)).toEqual(["Send it again", "Leave it: I'll check the list"]);
    expect(markup).toMatch(/role="alert"[^>]*>Kitty didn&#x27;t confirm it/);
  });

  test("the shop's form: what's bought and what stays, the total in the group's currency, shares in a household, and only budgets covering today", () => {
    const ctx = ctxOf();
    const form = (c: ListContext, draft: ShopDraft) =>
      html(<ShopForm ctx={c} draft={draft} state={{ ...idleShop(), draft }} today={TODAY} id="s" refs={{ heading: null, amount: null, shares: null, budget: null }} onSubmit={() => {}} onChange={() => {}} onShare={() => {}} onCancel={() => {}} />);
    const markup = form(ctx, shop("400", { shares: { [ME]: "2" } }));
    expect(words(markup)).toContain("Bought, and taken off the list Bread Milk × 2 1 item not ticked stays on the list.");
    expect(markup).toMatch(/<label for="s-amount"[^>]*>Total paid · ZAR<\/label>/);
    const radios = (name: string) => [...markup.matchAll(/<input type="radio"[^>]*>/g)]
      .filter(([r]) => r.includes(`name="s-${name}"`))
      .map(([r]) => [/value="([^"]*)"/.exec(r)?.[1], r.includes('checked=""')]);
    expect(radios("paid")).toEqual([["split", true], ["household", false]]);
    expect(words(markup)).toContain("Split by shares Household: I paid");
    expect(words(markup)).toContain("You R 200,00 Sam R 100,00 Lerato R 100,00");
    expect(radios("budget")).toEqual([["", true], [GROCERIES, false], [HOLIDAY, false]]);
    expect(words(markup)).toContain("Groceries R 1 800,00 left of R 3 000,00");
    expect(markup).not.toContain("November");
    const casual = form(ctxOf({}, TRIP), shop("400"));
    expect(casual).not.toMatch(/name="s-paid"/);
    expect(words(casual)).toContain("Split equally between you, Sam and Lerato.");
  });

  test("the review: the exact total, each part, the budget, what's bought, what stays; one confirm described by all of it", () => {
    const r = ok(reviewShop(ctxOf(), shop("400", { shares: { [ME]: "2" }, budgetId: GROCERIES }), TODAY));
    const view: ShopReview = { ...r.shown, ticket: {} as ShopTicket };
    const panel = (over: Partial<Parameters<typeof ShopReviewPanel>[0]> = {}) =>
      html(<ShopReviewPanel review={view} pending={false} sending={false} message={null} id="s" onConfirm={() => {}} onEdit={() => {}} onLeave={() => {}} {...over} />);
    const markup = panel();
    const text = words(markup);
    expect(text).toContain("Record R 400,00 for Weekly shop Total R 400,00 Your part · 2 shares R 200,00 Sam's part · 1 share R 100,00 Lerato's part · 1 share R 100,00 Budget Groceries");
    expect(text).toContain("Bought, and taken off the list Bread Milk × 2");
    expect(text).toContain("1 item not ticked stays on the list.");
    expect(text).toContain("Every amount is in ZAR.");
    expect(markup).toMatch(/<p id="s-confirm" class="sr-only">Check before recording: Record R\s400,00 for Weekly shop\./);
    expect(buttons(markup).map((b) => b.text)).toEqual(["Confirm and record", "Back to edit"]);
    expect(buttons(markup)[0]!.attrs).toContain('aria-describedby="s-confirm"');
    expect(buttons(panel({ pending: true, message: M.shopUncertain })).map((b) => b.text)).toEqual(["Send it again", "Leave it: I'll check the list"]);
    expect(buttons(panel({ sending: true }))[0]).toMatchObject({ text: "Recording…", attrs: expect.stringContaining('aria-disabled="true"') });
  });

  test("in a list's details: its items to tick in place of the read-only list; a closed list or a currency moved on is only shown", () => {
    const view = planDetailView(detail(), { groupId: G1, groupName: "Flat 4B", needsYou: false, names: { [ME]: "Thandi", [SAM]: "Sam" }, today: TODAY, href: `/plans?plan=${LIST}` });
    const props = { view, back: "/plans", backLabel: "All plans", board: `/groups/${G1}/planning?view=board` };
    const live = html(<PlanDetail {...props} list={detailList(G1, detail(), FLAT, PLANS, TODAY)} />);
    expect(boxes(live)).toHaveLength(3);
    expect(live.indexOf("data-list-items")).toBeLessThan(live.indexOf("Latest"));
    expect(live).toContain("data-list-checkout");
    const moved = html(<PlanDetail {...props} list={{ notice: M.currency }} />);
    expect(moved).toMatch(/<p role="note"[^>]*>This group&#x27;s currency changed/);
    expect(moved).not.toMatch(/<(input|form)\b/);
    expect(words(moved)).toContain("Bread");
    expect(html(<PlanDetail {...props} list={null} />)).not.toMatch(/<(input|form|button)\b/);
  });
});
