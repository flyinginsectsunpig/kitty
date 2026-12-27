import type { LedgerClient } from "@kitty/api-client";
import type { MyPlan, PlanResource, PlanResourceDetail } from "@kitty/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import GroupLayout from "@/app/groups/[id]/(group)/layout";
import PlanningPage from "@/app/groups/[id]/(group)/planning/page";
import PlansPage from "@/app/plans/page";
import { Fridge } from "@/components/plans/Fridge";
import { PlanDetail } from "@/components/plans/PlanDetail";
import { PlanList } from "@/components/plans/Plans";
import { loadGroup } from "@/lib/group-context";
import { getLedger } from "@/lib/ledger";
import {
  ACTIVITY_SHOWN, allRows, cleanPlans, fridgeOrder, groupRows, localDay, PLAN_MESSAGES, planDetailView, planQuery, readMyPlans, readPlanDetail, splitFeed,
} from "@/lib/plan-feed";

vi.mock("@/auth/sign-out", () => ({ signOutEverywhere: vi.fn() }));
vi.mock("@/lib/user", () => ({ currentUser: vi.fn(async () => ({ name: "Thandi", email: "thandi@kitty.test" })) }));
vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn(), unwrap: (r: { data?: unknown }) => r.data }));
vi.mock("@/lib/group-context", () => ({ loadGroup: vi.fn() }));
// Where the browser is, and how wide: the group's scene reads both.
const nav = vi.hoisted(() => ({ pathname: "/", search: new URLSearchParams(), wide: false }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useSearchParams: () => nav.search, useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
vi.mock("@/hooks/useWide", () => ({ useWide: () => nav.wide }));
vi.mock("@/components/PlainEntry", () => ({ PlainEntry: () => null }));
// The old board is its own page's business: here it only has to be the one asked for.
vi.mock("@/app/groups/[id]/(group)/planning/PlanBoard", async () => {
  const { createElement } = await import("react");
  return {
    PlanBoard: ({ initialTab }: { initialTab?: string }) => createElement("div", { "data-board": initialTab }),
    PlanDraftHandoff: ({ groupId }: { groupId: string }) => createElement("i", { "data-handoff": groupId }),
  };
});

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const RENT = "aaaaaaaa-0000-4000-8000-000000000001";
const TRIP = "aaaaaaaa-0000-4000-8000-000000000002";
const POT = "aaaaaaaa-0000-4000-8000-000000000003";
const GROCERIES = "aaaaaaaa-0000-4000-8000-000000000004";
const SHOPPING = "aaaaaaaa-0000-4000-8000-000000000005";
const STRANGER = "aaaaaaaa-0000-4000-8000-000000000099";
const TODAY = "2026-12-22";

const resource = (id: string, over: Partial<PlanResource>): PlanResource => ({
  id, kind: "bill", title: "Plan", category: "other", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null, monthly: false,
  estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null,
  budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const rent = resource(RENT, { title: "Rent", category: "rent", targetMinor: 500000, usedMinor: 100000, remainingMinor: 400000, dueOn: "2026-12-23", monthly: true });
const trip = resource(TRIP, { kind: "pot", title: "Trip kitty", usedMinor: 7500, askLeftMinor: 2500 });
const pot = resource(POT, { kind: "pot", title: "House pot", targetMinor: 200000, usedMinor: 50000, remainingMinor: 150000, custody: "members" });
const groceries = resource(GROCERIES, { kind: "budget", title: "Groceries", category: "groceries", targetMinor: 300000, usedMinor: 330000, remainingMinor: -30000, monthly: true, budgetPeriod: "monthly" });
const shopping = resource(SHOPPING, { kind: "list", title: "Shopping", itemCount: 5, itemsLeft: 3 });

const flat = (plan: PlanResource, needsYou = false): MyPlan => ({ groupId: G1, groupName: "Flat 4B", groupKind: "household", currency: "ZAR", plan, needsYou });
/** In the ledger's order: what needs you first, from two groups, each in its own currency. */
const PLANS: MyPlan[] = [
  flat(rent, true),
  { groupId: G2, groupName: "Cape trip", groupKind: "casual", currency: "EUR", plan: trip, needsYou: true },
  flat(pot),
  flat(groceries),
  flat(shopping),
];

const event = (id: string, action: string, actorId: string, date: string, amountMinor = 0, over: Partial<PlanResourceDetail["activity"][number]> = {}) =>
  ({ id, itemId: RENT, action, actorId, amountMinor, date, sourceId: null, reversed: false, note: "", memberId: null, ...over });
const rentDetail = (over: Partial<PlanResourceDetail> = {}): PlanResourceDetail => ({
  version: 3, currency: "ZAR", month: "2026-12", meId: "m1", plan: rent, missingRates: 0, items: null,
  activity: [event("e1", "bill", "m2", "2026-12-01", 500000), event("e2", "pay", "m1", "2026-12-20", 100000), event("e3", "claim", "m3", "2026-12-10")],
  ...over,
});
const BREAD = "b0000000-0000-4000-8000-000000000001";
const MILK = "b0000000-0000-4000-8000-000000000002";
/** The shopping list, one item got and one still to get. */
const listDetail = () => rentDetail({
  plan: shopping,
  activity: [event("e4", "tick_item", "m2", "2026-12-21", 0, { itemId: SHOPPING })],
  items: [
    { id: MILK, text: "Milk", quantity: 2, estimatedPriceMinor: 3000, addedById: "m2", position: 2, ticked: false },
    { id: BREAD, text: "Bread", quantity: null, estimatedPriceMinor: null, addedById: "m1", position: 1, ticked: true },
  ],
});
const checkboxes = (markup: string) => [...markup.matchAll(/<input type="checkbox"[^>]*>/g)].map(([b]) => b.includes('checked=""'));
const MEMBERS = [
  { id: "m1", displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "FNB 123456" },
  { id: "m2", displayName: "Sam", userId: "u2", isPlaceholder: false, paymentDetails: "Capitec 987654" },
];
const FLAT = { id: G1, name: "Flat 4B", baseCurrency: "ZAR", members: MEMBERS, colour: "teal", kind: "household", coordinatorMemberId: "m1" };

type Reply = { status: number; data?: unknown; error?: unknown } | Error;
type Params = { params?: { path?: Record<string, string> } };
/** A ledger that answers by route, as openapi-fetch does; a thrown Error is no reply at all. */
function fakeLedger(routes: Record<string, Reply | ((o: Params) => Reply)>) {
  const GET = vi.fn(async (path: string, options: Params = {}) => {
    const route = routes[path];
    const reply = typeof route === "function" ? route(options) : route ?? { status: 500, error: { code: "unexpected" } };
    if (reply instanceof Error) throw reply;
    return { data: reply.data, error: reply.error, response: new Response(null, { status: reply.status }) };
  });
  return { GET, client: { GET } as unknown as LedgerClient };
}
const detailRoute = (answers: Record<string, Reply>) => (o: Params) => answers[`${o.params?.path?.groupId}/${o.params?.path?.planId}`] ?? { status: 404 };

const html = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
const anchors = (markup: string) =>
  [...markup.matchAll(/<a\b([^>]*)>(.*?)<\/a>/gs)].map((m) => ({ attrs: m[1]!, href: /href="([^"]*)"/.exec(m[1]!)?.[1]?.replaceAll("&amp;", "&"), text: words(m[2]!) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Midday in South Africa, as an instant, so the day is the same whatever zone the tests run in.
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("the server's planning day", () => {
  test("turns over at midnight in South Africa, not at midnight UTC or wherever the server is", () => {
    expect(localDay(new Date("2026-12-22T21:59:59.999Z"))).toBe("2026-12-22");
    expect(localDay(new Date("2026-12-22T22:00:00Z"))).toBe("2026-12-23");
    // Just after midnight UTC it has long been tomorrow in South Africa; just before midnight there, still today.
    expect(localDay(new Date("2026-12-23T00:30:00Z"))).toBe("2026-12-23");
    expect(localDay(new Date("2026-12-31T22:00:00Z"))).toBe("2027-01-01");
    expect(localDay(new Date("2028-02-28T22:00:00Z"))).toBe("2028-02-29");
  });

  test("a UTC container reads the South African day at midnight there", async () => {
    vi.setSystemTime(new Date("2026-12-22T22:00:00Z"));
    expect(localDay(new Date())).toBe("2026-12-23");
    // The Plans page dates its rows by that day: a bill due on the 23rd is now due today, not tomorrow.
    vi.mocked(getLedger).mockResolvedValue(fakeLedger({ "/me/plans": { status: 200, data: PLANS } }).client);
    const markup = html(await PlansPage({ searchParams: Promise.resolve({}) }));
    expect(words(markup)).toContain("Due today");
    expect(words(markup)).not.toContain("Due tomorrow");
  });
});

describe("the plans feed", () => {
  test("Needs you, then On track, each in the ledger's order and its own group's currency, never added up", () => {
    const feed = splitFeed(allRows(PLANS, TODAY));
    expect(feed.needsYou.map((r) => r.title)).toEqual(["Rent", "Trip kitty"]);
    expect(feed.onTrack.map((r) => r.title)).toEqual(["House pot", "Groceries", "Shopping"]);
    expect(feed.needsYou[1]!.amount).toMatch(/€\s?25,00/);
    expect(words(feed.needsYou[0]!.amount!)).toBe("R 4 000,00");
    expect(feed.needsYou.map((r) => r.href)).toEqual([`/plans?plan=${RENT}`, `/plans?plan=${TRIP}`]);
  });

  test("each kind shows the figure that matters to you, what it means, and a bar when there's a target", () => {
    const [rentRow, tripRow, potRow, budgetRow, listRow] = allRows(PLANS, TODAY).map((r) => ({ ...r, amount: r.amount && words(r.amount), subtitle: words(r.subtitle), note: r.note && words(r.note) }));
    expect(rentRow).toMatchObject({ kindName: "Bill", amount: "R 4 000,00", note: "Due tomorrow", bar: null, needsYou: true });
    expect(tripRow).toMatchObject({ kindName: "Pot", note: "Your part left", subtitle: "Cape trip", bar: null });
    expect(potRow).toMatchObject({ amount: "R 1 500,00", note: "To go", subtitle: "Flat 4B · R 500,00 of R 2 000,00", bar: { fraction: 0.25, percent: 25 }, barText: "25% funded" });
    expect(budgetRow).toMatchObject({ amount: "R 300,00", note: "Over R 3 000,00", subtitle: "Flat 4B · This month", bar: { fraction: 1, percent: 100 }, barText: "100% spent" });
    expect(listRow).toMatchObject({ kindName: "List", amount: "3 items", note: "Open list", bar: null });
  });

  test("anything it can't show is left out, and a plan listed twice shows once", () => {
    const broken = [null, { ...flat(rent), groupId: "" }, { ...flat(rent), plan: { ...rent, usedMinor: 1.5 } }, { ...flat(rent), needsYou: "yes" }];
    expect(cleanPlans([...broken, flat(rent), flat(rent, true)]).map((p) => p.needsYou)).toEqual([false]);
    expect(cleanPlans("not a list")).toEqual([]);
  });

  test("a group's page has that group's plans only, opening on its own tab; its fridge goes bills, budgets, lists, then pots", () => {
    const rows = groupRows(PLANS, G1, TODAY);
    expect(rows.map((r) => r.groupId)).toEqual([G1, G1, G1, G1]);
    expect(rows.map((r) => r.title)).not.toContain("Trip kitty");
    expect(rows[0]!.href).toBe(`/groups/${G1}/planning?plan=${RENT}`);
    expect(fridgeOrder(rows).map((r) => r.kind)).toEqual(["bill", "budget", "list", "pot"]);
    expect(groupRows(PLANS, G2, TODAY).map((r) => r.title)).toEqual(["Trip kitty"]);
  });

  test("an address opens a plan only by one whole UUID", () => {
    expect(planQuery(RENT.toUpperCase())).toBe(RENT);
    for (const value of [undefined, "", "rent", `${RENT}/x`, [RENT, POT], `${RENT} `]) expect(planQuery(value)).toBeNull();
  });
});

describe("reading the ledger", () => {
  test("the caller's plans come from /me/plans; failing, it says what to do in Kitty's words, never the ledger's", async () => {
    const ok = fakeLedger({ "/me/plans": { status: 200, data: [...PLANS, { broken: true }] } });
    expect(await readMyPlans(ok.client)).toEqual({ ok: true, plans: PLANS });
    expect(ok.GET).toHaveBeenCalledWith("/me/plans");

    const offline = fakeLedger({ "/me/plans": new TypeError("fetch failed") });
    expect(await readMyPlans(offline.client)).toEqual({ ok: false, error: PLAN_MESSAGES.offline });

    const refused = fakeLedger({ "/me/plans": { status: 500, error: { code: "boom", detail: "Sam owes R 500,00 on Rent" } } });
    const result = await readMyPlans(refused.client);
    expect(result).toEqual({ ok: false, error: PLAN_MESSAGES.failed });
    expect(JSON.stringify(result)).not.toMatch(/Sam|500/);
  });

  test("a plan gone or no longer the caller's says so; anything else asks to try again, without the ledger's detail", async () => {
    const read = (reply: Reply) => readPlanDetail(fakeLedger({ "/groups/{groupId}/plans/{planId}": reply }).client, G1, RENT);
    expect(await read({ status: 200, data: rentDetail() })).toEqual({ ok: true, detail: rentDetail() });
    expect(await read({ status: 404 })).toEqual({ ok: false, reason: "missing", error: PLAN_MESSAGES.missing });
    expect(await read({ status: 403 })).toEqual({ ok: false, reason: "revoked", error: PLAN_MESSAGES.revoked });
    expect(await read(new TypeError("fetch failed"))).toEqual({ ok: false, reason: "failed", error: PLAN_MESSAGES.offline });
    const failed = await read({ status: 500, error: { detail: "Sam's card was declined" } });
    expect(failed).toEqual({ ok: false, reason: "failed", error: PLAN_MESSAGES.detailFailed });
    // A reply about some other plan is never shown as this one.
    expect(await read({ status: 200, data: rentDetail({ plan: pot }) })).toMatchObject({ ok: false, reason: "failed" });
  });

  test("IDs that aren't UUIDs never reach the ledger", async () => {
    const ledger = fakeLedger({});
    expect(await readPlanDetail(ledger.client, "g1", RENT)).toMatchObject({ ok: false, reason: "missing" });
    expect(await readPlanDetail(ledger.client, G1, `${RENT}/../members`)).toMatchObject({ ok: false, reason: "missing" });
    expect(ledger.GET).not.toHaveBeenCalled();
  });
});

describe("a plan's details", () => {
  const ctx = { groupId: G1, groupName: "Flat 4B", needsYou: true, names: { m1: "Thandi", m2: "Sam" }, today: TODAY, href: `/plans?plan=${RENT}` };

  test("the facts behind the figure, and the latest entries first, naming people as the group does", () => {
    const view = planDetailView(rentDetail(), ctx);
    expect(view.facts.map((f) => `${f.label}: ${words(f.value)}`)).toEqual([
      "Amount: R 5 000,00", "Paid so far: R 1 000,00", "Left to pay: R 4 000,00", "Due: 23 Dec", "Repeats: Every month",
    ]);
    expect(view.activity.map((a) => `${a.date}: ${words(a.text)}`)).toEqual([
      "20 Dec: You paid R 1 000,00", "10 Dec: A former member said they'd handle it", "1 Dec: Sam started it",
    ]);
    expect(view).toMatchObject({ title: "Rent", needsYou: true, things: null, incomplete: null, closed: false });
  });

  test("only the latest entries, a list's items in its order, and a word when totals are incomplete", () => {
    const many = Array.from({ length: 14 }, (_, i) => event(`e${i}`, "tick_item", "m2", `2026-12-${String(i + 1).padStart(2, "0")}`));
    const items = [
      { id: "i2", text: "Milk", quantity: 2, estimatedPriceMinor: 3000, addedById: "m1", position: 2, ticked: false },
      { id: "i1", text: "Bread", quantity: null, estimatedPriceMinor: null, addedById: "m2", position: 1, ticked: true },
    ];
    const view = planDetailView(rentDetail({ plan: shopping, activity: many, items, missingRates: 2 }), ctx);
    expect(view.activity).toHaveLength(ACTIVITY_SHOWN);
    expect(view.activity[0]!.date).toBe("14 Dec");
    expect(view.things!.map((t) => [t.text, t.detail && words(t.detail), t.ticked])).toEqual([["Bread", null, true], ["Milk", "× 2 · about R 30,00", false]]);
    expect(view.incomplete).toMatch(/missing an exchange rate/);
  });

  test("read only: a way back, the title to land on, the board for changes, and nothing to press that would pretend to save", () => {
    const markup = html(<PlanDetail view={planDetailView(rentDetail(), ctx)} back="/plans" backLabel="All plans" board={`/groups/${G1}/planning?view=board`} group={`/groups/${G1}/planning?plan=${RENT}`} />);
    expect(markup).toMatch(/<h2 id="plan-[^"]+" tabindex="-1"[^>]*>Rent<\/h2>/);
    expect(markup).toMatch(new RegExp(`<article aria-labelledby="plan-${RENT}"`));
    const links = anchors(markup);
    expect(links[0]).toMatchObject({ href: "/plans", text: "All plans" });
    expect(links.map((l) => l.href)).toEqual(["/plans", `/groups/${G1}/planning?view=board`, `/groups/${G1}/planning?plan=${RENT}`]);
    expect(markup).not.toMatch(/<(button|form|input|select)\b/);
    expect(words(markup)).toContain("Needs you");
    // Drawings and bars are pictures; the words say it.
    for (const [svg] of markup.matchAll(/<svg\b[^>]*>/g)) expect(svg).toContain('aria-hidden="true"');
  });
});

describe("the list", () => {
  const feed = splitFeed(allRows(PLANS, TODAY));

  test("two labelled sections, Needs you first, each plan a link to its details, the open one marked", () => {
    const markup = html(<PlanList feed={feed} error={null} selected={POT} retryHref="/plans" />);
    const headings = [...markup.matchAll(/<h2 id="([^"]+)"[^>]*>(.*?)<\/h2>/g)].map((m) => [m[1], words(m[2]!)]);
    expect(headings).toEqual([["plans-needs-you", "Needs you 2"], ["plans-on-track", "On track 3"]]);
    expect(markup).toContain('<section aria-labelledby="plans-needs-you"');
    const links = anchors(markup);
    expect(links.map((l) => l.href)).toEqual([RENT, TRIP, POT, GROCERIES, SHOPPING].map((id) => `/plans?plan=${id}`));
    expect(links.filter((l) => l.attrs.includes('aria-current="page"')).map((l) => l.href)).toEqual([`/plans?plan=${POT}`]);
    // Each link reads as one: what it is, where, the figure and what it means.
    expect(links[0]!.text).toBe("Rent Flat 4B · Bill R 4 000,00 Due tomorrow");
    expect(links[2]!.text).toBe("House pot Flat 4B · R 500,00 of R 2 000,00 · Pot R 1 500,00 To go 25% funded");
  });

  test("on a group's page a row needn't name the group", () => {
    const markup = html(<PlanList feed={splitFeed(groupRows(PLANS, G1, TODAY))} error={null} selected={null} retryHref="/x" inGroup />);
    expect(anchors(markup)[0]!.text).toBe("Rent Bill R 4 000,00 Due tomorrow");
    expect(anchors(markup)[1]!.text).toBe("House pot R 500,00 of R 2 000,00 · Pot R 1 500,00 To go 25% funded");
    expect(anchors(markup)[2]!.text).toBe("Groceries This month · Budget R 300,00 Over R 3 000,00 100% spent");
  });

  test("no plans says so; plans that couldn't be read say so at once, with a way to try again", () => {
    expect(words(html(<PlanList feed={{ needsYou: [], onTrack: [] }} error={null} selected={null} retryHref="/plans" />))).toBe(PLAN_MESSAGES.empty);
    const failed = html(<PlanList feed={null} error={PLAN_MESSAGES.offline} selected={null} retryHref="/plans" />);
    expect(failed).toMatch(/role="alert"/);
    expect(words(failed)).toContain(PLAN_MESSAGES.offline);
    expect(anchors(failed)).toEqual([expect.objectContaining({ href: "/plans", text: "Try again" })]);
  });
});

describe("the fridge", () => {
  const rows = fridgeOrder(groupRows(PLANS, G1, TODAY));
  const fridge = (over: Partial<Parameters<typeof Fridge>[0]> = {}) =>
    html(<Fridge rows={rows} error={null} selected={null} groupName="Flat 4B" retryHref={`/groups/${G1}/planning`} {...over} />);
  const notesIn = (markup: string) => anchors(markup).filter((l) => l.attrs.includes("data-note"));
  const pill = { href: `/groups/${G1}/planning?start=1`, text: "Start a plan in Flat 4B" };
  // Beside a plan's details, where the Plans tab's own Start a plan isn't.
  beforeEach(() => {
    nav.search = new URLSearchParams({ plan: RENT });
  });
  afterEach(() => {
    nav.search = new URLSearchParams();
  });

  test("two doors with a silver handle each and Kitty asleep on the roof, all pictures; the freezer holds the first notes", () => {
    const markup = fridge();
    expect(markup).toMatch(/^<section aria-label="Flat 4B&#x27;s fridge"/);
    expect(markup).toMatch(/<div aria-hidden="true"[^>]*data-kitty="asleep"><svg/);
    expect([...markup.matchAll(/<span aria-hidden="true"[^>]*data-handle="(\w+)"/g)].map((m) => m[1])).toEqual(["freezer", "main"]);
    const [freezer, main] = markup.split('data-door="main"');
    expect(anchors(freezer!).map((l) => l.href)).toEqual([`/groups/${G1}/planning?plan=${RENT}`, `/groups/${G1}/planning?plan=${GROCERIES}`]);
    expect(notesIn(main!).map((l) => l.href)).toEqual([`/groups/${G1}/planning?plan=${SHOPPING}`, `/groups/${G1}/planning?plan=${POT}`]);
    expect(words(markup)).toContain("Kitty");
  });

  test("Start a plan is the pill at the main door's foot, after every note, naming its group to a screen reader", () => {
    const markup = fridge();
    const links = anchors(markup);
    expect(links.at(-1)).toMatchObject(pill);
    expect(links.at(-1)!.attrs).toContain("data-start-pill");
    expect(markup.indexOf("data-start-pill")).toBeGreaterThan(markup.indexOf('data-door="main"'));
    expect(markup).toMatch(/>Start a plan<span class="sr-only"> in Flat 4B<\/span><\/a>/);
    // Its own address can be given; otherwise it's the group's Plans tab with the cards out.
    expect(anchors(fridge({ startHref: `/plans?start=${G1}` })).at(-1)!.href).toBe(`/plans?start=${G1}`);
    // Beside the board too.
    nav.search = new URLSearchParams({ view: "board" });
    expect(anchors(fridge()).at(-1)).toMatchObject(pill);
  });

  test("on the Plans tab's own overview the pill isn't drawn: Start a plan is the button above the plans there", () => {
    for (const search of ["", "start=1"]) {
      nav.search = new URLSearchParams(search);
      const markup = fridge();
      expect(markup).not.toContain("data-start-pill");
      expect(words(markup)).not.toContain("Start a plan");
      expect(notesIn(markup)).toHaveLength(4);
    }
  });

  test("each note is a paper on a magnet in its kind's colour, read out as its words; only the paper tilts", () => {
    const markup = fridge({ selected: GROCERIES });
    const notes = notesIn(markup);
    expect(notes.map((n) => n.href)).toEqual([RENT, GROCERIES, SHOPPING, POT].map((id) => `/groups/${G1}/planning?plan=${id}`));
    expect(notes[0]!.text).toBe("Bill · Needs you Rent R 4 000,00 Due tomorrow");
    expect(notes[3]!.text).toBe("Pot House pot R 1 500,00 To go 25% funded");
    expect(notes.filter((n) => n.attrs.includes('aria-current="page"')).map((n) => n.href)).toEqual([`/groups/${G1}/planning?plan=${GROCERIES}`]);
    expect([...markup.matchAll(/<span aria-hidden="true"[^>]*data-magnet="(\w+)"/g)].map((m) => m[1])).toEqual(["bill", "budget", "list", "pot"]);
    expect([...markup.matchAll(/<span aria-hidden="true"[^>]*style="--tilt:([^"]+)"/g)].map((m) => m[1])).toEqual(["-2deg", "1.6deg", "1.2deg", "-1.7deg"]);
    for (const n of notes) expect(n.attrs).not.toMatch(/style=|tabindex/);
    expect(markup).not.toMatch(/<button\b/);
  });

  test("failing to load shows on the freezer door with a way to try again; none says so; the fridge stays a fridge", () => {
    const failed = fridge({ rows: null, error: PLAN_MESSAGES.offline });
    expect(failed).toMatch(/data-door="freezer"><div[^>]*role="alert"/);
    expect(anchors(failed)).toEqual([expect.objectContaining({ href: `/groups/${G1}/planning`, text: "Try again" }), expect.objectContaining(pill)]);
    expect(failed).toContain('data-kitty="asleep"');
    const empty = fridge({ rows: [] });
    expect(words(empty)).toContain("No open plans in this group yet.");
    // With none, Start a plan is the one thing to press.
    expect(anchors(empty)).toEqual([expect.objectContaining(pill)]);
    expect(empty.match(/data-handle=/g)).toHaveLength(2);
  });
});

describe("the Plans page", () => {
  const page = async (search: { plan?: string | string[]; start?: string }, routes: Parameters<typeof fakeLedger>[0]) => {
    const ledger = fakeLedger(routes);
    vi.mocked(getLedger).mockResolvedValue(ledger.client);
    return { markup: html(await PlansPage({ searchParams: Promise.resolve(search) })), GET: ledger.GET };
  };
  const mine = { "/me/plans": { status: 200, data: PLANS } };
  const detailCalls = (GET: ReturnType<typeof fakeLedger>["GET"]) => GET.mock.calls.filter(([path]) => path === "/groups/{groupId}/plans/{planId}");

  test("every group's plans, Needs you first, with how many need you on the left and the way back to your groups", async () => {
    const { markup } = await page({}, mine);
    expect(markup).toMatch(/<h1[^>]*>Plans<\/h1>/);
    expect(anchors(markup)[1]).toMatchObject({ href: "/groups" });
    const text = words(markup);
    expect(text).toContain("2 plans need you 3 on track");
    expect(text.indexOf("Needs you")).toBeLessThan(text.indexOf("On track"));
    expect(anchors(markup).filter((l) => l.href?.startsWith("/plans?plan="))).toHaveLength(5);
  });

  test("Start a plan comes first, put away; ?start= deals Kitty's cards. Only words reach the page, never the ledger's token", async () => {
    const groups = { "/groups": { status: 200, data: [FLAT] } };
    const closed = await page({}, { ...mine, ...groups });
    expect(closed.markup).toMatch(/<button type="button" aria-expanded="false"[^>]*data-start="">/);
    expect(closed.markup.indexOf("data-start=")).toBeLessThan(closed.markup.indexOf("plans-needs-you"));
    expect(closed.GET).toHaveBeenCalledWith("/groups");

    const open = await page({ start: G1 }, { ...mine, ...groups });
    expect(open.markup).toContain('data-start-plan="cards"');
    expect(open.markup.match(/data-card="(\w+)"/g)).toEqual(["pot", "budget", "bill", "list"].map((k) => `data-card="${k}"`));
    expect(open.markup).not.toMatch(/Bearer|token|FNB/i);

    // Even with no plans, or plans that couldn't be read, a plan can be started.
    const none = await page({}, { "/me/plans": { status: 500 } });
    expect(none.markup).toContain("data-start=");
    expect(words(none.markup)).toContain(PLAN_MESSAGES.failed);
  });

  test("?plan= opens one of your plans in place of the list, from its own group, naming only members' names", async () => {
    const { markup, GET } = await page({ plan: RENT.toUpperCase() }, {
      ...mine,
      "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data: rentDetail() } }),
      "/groups/{groupId}": { status: 200, data: FLAT },
    });
    expect(detailCalls(GET).map(([, o]) => o)).toEqual([{ params: { path: { groupId: G1, planId: RENT } } }]);
    expect(GET).not.toHaveBeenCalledWith("/groups");
    expect(markup).not.toContain("data-start");
    expect(markup).toMatch(/<h2 id="plan-[^"]+" tabindex="-1"[^>]*>Rent<\/h2>/);
    const links = anchors(markup).map((l) => l.href);
    expect(links).toContain("/plans");
    expect(links).toContain(`/groups/${G1}/planning?plan=${RENT}`);
    expect(links.filter((h) => h?.startsWith("/plans?plan="))).toEqual([]);
    expect(words(markup)).toContain("Sam started it");
    expect(markup).not.toMatch(/FNB|Capitec|thandi@|u2/);
    // A bill with money left to pay can be paid here, from the plan and its group just read.
    expect([...markup.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["pay"]);
    expect(markup.indexOf("data-plan-actions")).toBeLessThan(markup.indexOf("Latest"));
  });

  test("a household bill opens with its handling and invoices after its payments; never for someone no longer in the group", async () => {
    const routes = (data: PlanResourceDetail, group: object = FLAT) => ({
      ...mine,
      "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data } }),
      "/groups/{groupId}": { status: 200, data: group },
    });
    const billActions = (markup: string) => [...markup.matchAll(/data-bill-action="(\w+)"/g)].map((m) => m[1]);
    const { markup } = await page({ plan: RENT }, routes(rentDetail()));
    expect(billActions(markup)).toEqual(["claim"]);
    expect(markup.match(/>Invoices</g)).toHaveLength(1);
    expect(markup.indexOf("data-plan-actions")).toBeLessThan(markup.indexOf("data-bill-actions"));
    expect(markup.indexOf("data-bill-actions")).toBeLessThan(markup.indexOf("Latest"));
    // Paying in part, split by shares, is still the one payment action.
    expect([...markup.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["pay"]);
    expect(markup).not.toMatch(/FNB|Capitec|Bearer/);

    // Sam's claim: the household's coordinator may release it; anyone else only sees the invoices.
    const claimed = rentDetail({ plan: { ...rent, claimedBy: "m2" } });
    expect(billActions((await page({ plan: RENT }, routes(claimed))).markup)).toEqual(["release"]);
    const notMine = await page({ plan: RENT }, routes(claimed, { ...FLAT, coordinatorMemberId: "m2" }));
    expect(billActions(notMine.markup)).toEqual([]);
    expect(notMine.markup).toContain("data-bill-invoices");

    // Taken out of the group since: the bill shows, with nothing to change and no invoices.
    const removed = await page({ plan: RENT }, routes(rentDetail(), { ...FLAT, members: MEMBERS.slice(1) }));
    expect(removed.markup).toContain("data-plan-detail");
    expect(removed.markup).not.toMatch(/data-bill-actions|data-plan-actions|>Invoices</);
  });

  test("a plan in a group whose currency moved on says so instead of offering money actions; a budget offers none", async () => {
    const detail = (data: PlanResourceDetail) => ({ "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data } }) });
    const moved = await page({ plan: RENT }, { ...mine, ...detail(rentDetail()), "/groups/{groupId}": { status: 200, data: { ...FLAT, baseCurrency: "USD" } } });
    expect(moved.markup).not.toContain("data-action=");
    expect(words(moved.markup)).toContain("This group's currency changed.");
    const budget = await page({ plan: RENT }, { ...mine, ...detail(rentDetail({ plan: { ...groceries, id: RENT } })), "/groups/{groupId}": { status: 200, data: FLAT } });
    expect(budget.markup).toContain("data-plan-detail");
    expect(budget.markup).not.toMatch(/data-action=|data-plan-actions/);
  });

  test("a list opens with its items to tick, a way to add one and Done shopping, from the list and its group just read; a closed one is only shown", async () => {
    const routes = (data: PlanResourceDetail) => ({
      ...mine,
      "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${SHOPPING}`]: { status: 200, data } }),
      "/groups/{groupId}": { status: 200, data: FLAT },
    });
    const { markup, GET } = await page({ plan: SHOPPING }, routes(listDetail()));
    expect(detailCalls(GET).map(([, o]) => o)).toEqual([{ params: { path: { groupId: G1, planId: SHOPPING } } }]);
    expect(checkboxes(markup)).toEqual([true, false]);
    expect(words(markup)).toContain("Bread");
    expect(words(markup)).toContain("Milk × 2 · about R 30,00");
    expect(markup).toContain("data-add-item");
    expect(markup).toContain("data-list-checkout");
    expect(markup.indexOf("data-list-items")).toBeLessThan(markup.indexOf("Latest"));
    // Only words, figures and IDs reach the page: never who added what, payment details or the ledger's token.
    expect(markup).not.toMatch(/FNB|Capitec|thandi@|addedById|Bearer/);
    expect(markup).not.toContain("data-action=");

    const closed = await page({ plan: SHOPPING }, routes({ ...listDetail(), plan: { ...shopping, closed: true } }));
    const article = /<article\b.*<\/article>/s.exec(closed.markup)![0];
    expect(article).not.toMatch(/<(input|form|button)\b/);
    expect(words(article)).toContain("Bread");
  });

  test("a plan that isn't yours, or isn't an ID, is not there: the ledger is never asked for it", async () => {
    for (const plan of [STRANGER, "rent", [RENT, POT]]) {
      const { markup, GET } = await page({ plan }, { ...mine, "/groups/{groupId}/plans/{planId}": { status: 200, data: rentDetail() } });
      expect(words(markup)).toContain(PLAN_MESSAGES.missing);
      expect(detailCalls(GET)).toEqual([]);
      expect(anchors(markup).some((l) => l.href === "/plans" && l.text === "All plans")).toBe(true);
    }
  });

  test("a plan you've lost access to since, or that's gone, says so with the way back", async () => {
    const revoked = await page({ plan: RENT }, { ...mine, "/groups/{groupId}/plans/{planId}": { status: 403 } });
    expect(words(revoked.markup)).toContain(PLAN_MESSAGES.revoked);
    const gone = await page({ plan: RENT }, { ...mine, "/groups/{groupId}/plans/{planId}": { status: 404 } });
    expect(words(gone.markup)).toContain(PLAN_MESSAGES.missing);
    expect(gone.markup).toMatch(/role="alert"/);
  });

  test("when its group doesn't come back, or comes back as another, the plan doesn't open and nobody is named", async () => {
    const detail = { "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data: rentDetail() } }) };
    const strangers = { ...FLAT, id: G2, name: "Cape trip", members: [{ id: "m2", displayName: "Lerato", userId: "u9", isPlaceholder: false, paymentDetails: "" }] };
    for (const reply of [{ status: 200, data: strangers }, { status: 500 }, new TypeError("fetch failed")]) {
      const { markup } = await page({ plan: RENT }, { ...mine, ...detail, "/groups/{groupId}": reply });
      expect(words(markup)).toContain(PLAN_MESSAGES.detailFailed);
      expect(markup).not.toContain("data-plan-detail");
      expect(markup).not.toMatch(/Lerato|Sam|>Rent</);
      expect(anchors(markup).some((l) => l.href === "/plans" && l.text === "All plans")).toBe(true);
    }
  });

  test("when your plans can't be read it says so with a way to try again, and no plan opens", async () => {
    const list = await page({}, { "/me/plans": new TypeError("fetch failed") });
    expect(words(list.markup)).toContain(PLAN_MESSAGES.offline);
    expect(anchors(list.markup).some((l) => l.href === "/plans" && l.text === "Try again")).toBe(true);
    const detail = await page({ plan: RENT }, { "/me/plans": { status: 500 } });
    expect(words(detail.markup)).toContain(PLAN_MESSAGES.failed);
    expect(detailCalls(detail.GET)).toEqual([]);
  });
});

describe("the group's Plans tab", () => {
  const page = async (search: { plan?: string; view?: string; start?: string; fresh?: string }, routes: Parameters<typeof fakeLedger>[0]) => {
    const ledger = fakeLedger(routes);
    vi.mocked(loadGroup).mockResolvedValue({ ledger: ledger.client, group: FLAT, me: MEMBERS[0]!, nameOf: () => "" } as unknown as Awaited<ReturnType<typeof loadGroup>>);
    return { markup: html(await PlanningPage({ params: Promise.resolve({ id: G1 }), searchParams: Promise.resolve(search) })), GET: ledger.GET };
  };
  const mine = { "/me/plans": { status: 200, data: PLANS } };

  test("this group's plans, Needs you then On track, and the old tools a step away", async () => {
    const { markup } = await page({}, mine);
    const hrefs = anchors(markup).map((l) => l.href);
    expect(hrefs.slice(0, 4)).toEqual([RENT, POT, GROCERIES, SHOPPING].map((id) => `/groups/${G1}/planning?plan=${id}`));
    expect(words(markup)).not.toContain("Trip kitty");
    expect(hrefs.slice(4)).toEqual([`/groups/${G1}/planning?view=board`, `/groups/${G1}/planning?view=settings`, "/plans"]);
    expect(markup).toContain(`data-handoff="${G1}"`);
    expect(markup.indexOf("data-start=")).toBeLessThan(markup.indexOf("plans-needs-you"));
  });

  test("the old tools go by the names a person follows to them: More plan tools, then Plan board and Plan settings", async () => {
    const { markup } = await page({}, mine);
    expect(markup).toMatch(/<h2 id="plan-tools"[^>]*>More plan tools<\/h2>/);
    expect(markup.indexOf("plans-on-track")).toBeLessThan(markup.indexOf("plan-tools"));
    expect(anchors(markup).slice(4).map((l) => l.text)).toEqual([
      "Plan board Add bills and goals, record payments, history and receipts",
      "Plan settings Group type, coordinator and reminders",
      "All your plans Every group's plans",
    ]);
  });

  test("the fridge's Start a plan, ?start=, deals the cards here; a plan just started with a new group says where its people come in", async () => {
    const { markup } = await page({ start: "1" }, mine);
    expect(markup).toContain('data-start-plan="cards"');
    expect(markup.match(/data-card=/g)).toHaveLength(4);

    const routes = { ...mine, "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data: rentDetail() } }) };
    const fresh = await page({ plan: RENT, fresh: "1" }, routes);
    expect(fresh.markup.indexOf("data-new-group")).toBeLessThan(fresh.markup.indexOf("data-plan-detail"));
    expect(anchors(fresh.markup)[0]).toMatchObject({ href: `/groups/${G1}/members`, text: "Add people" });
    expect(words(fresh.markup)).toContain("a placeholder for anyone not on Kitty yet, and an invite link to share");
    expect((await page({ plan: RENT }, routes)).markup).not.toContain("data-new-group");
  });

  test("a plan opens beside the fridge from this group only, with the way back and the board for changes", async () => {
    const routes = { ...mine, "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${RENT}`]: { status: 200, data: rentDetail() } }) };
    const { markup } = await page({ plan: RENT }, routes);
    expect(markup).toMatch(/>Rent<\/h2>/);
    expect(anchors(markup).map((l) => l.href)).toEqual([`/groups/${G1}/planning`, `/groups/${G1}/planning?view=board`]);
    expect(words(markup)).toContain("Sam started it");
    // Paid here too, claimed and its invoices opened, and the board with its history and receipts still a link away.
    expect([...markup.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["pay"]);
    expect([...markup.matchAll(/data-bill-action="(\w+)"/g)].map((m) => m[1])).toEqual(["claim"]);
    expect(markup.match(/>Invoices</g)).toHaveLength(1);
    expect(markup.indexOf("data-bill-actions")).toBeLessThan(markup.indexOf("Latest"));
    expect(anchors(markup)[1]!.text).toBe("History, receipts and more on the plan board");

    // Another group's plan, asked for under this group, is just not there.
    const other = await page({ plan: TRIP }, routes);
    expect(other.GET.mock.calls.filter(([p]) => p === "/groups/{groupId}/plans/{planId}").map(([, o]) => o)).toEqual([{ params: { path: { groupId: G1, planId: TRIP } } }]);
    expect(words(other.markup)).toContain(PLAN_MESSAGES.missing);
    expect(other.markup).not.toContain("Trip kitty");
  });

  test("a list opens beside the fridge with its items to tick, a way to add one and Done shopping, as on Plans", async () => {
    const routes = { ...mine, "/groups/{groupId}/plans/{planId}": detailRoute({ [`${G1}/${SHOPPING}`]: { status: 200, data: listDetail() } }) };
    const { markup } = await page({ plan: SHOPPING }, routes);
    expect(markup).toMatch(/>Shopping<\/h2>/);
    expect(checkboxes(markup)).toEqual([true, false]);
    expect(markup).toContain("data-add-item");
    expect(markup).toContain("data-list-checkout");
    expect(anchors(markup).map((l) => l.href)).toEqual([`/groups/${G1}/planning`, `/groups/${G1}/planning?view=board`]);
    expect(markup).not.toMatch(/FNB|Capitec|addedById/);
    // A currency moved on: the list is shown, and says why it can't be changed here.
    vi.mocked(loadGroup).mockResolvedValue({ ledger: fakeLedger(routes).client, group: { ...FLAT, baseCurrency: "USD" }, me: MEMBERS[0]!, nameOf: () => "" } as unknown as Awaited<ReturnType<typeof loadGroup>>);
    const moved = html(await PlanningPage({ params: Promise.resolve({ id: G1 }), searchParams: Promise.resolve({ plan: SHOPPING }) }));
    expect(words(moved)).toContain("This group's currency changed.");
    expect(moved).not.toMatch(/<(input|form)\b/);
  });

  test("the board and the plan settings from before are still there, behind their own addresses", async () => {
    const routes = { "/groups/{groupId}/planning": { status: 200, data: { version: 1, items: [] } }, "/groups/{groupId}/expenses": { status: 200, data: { items: [] } } };
    const board = await page({ view: "board" }, routes);
    expect(board.markup).toContain('data-board="bill"');
    expect(anchors(board.markup)).toEqual([expect.objectContaining({ href: `/groups/${G1}/planning`, text: "Plans" })]);
    expect((await page({ view: "settings" }, routes)).markup).toContain('data-board="settings"');
  });
});

describe("going from one household to another and back", () => {
  const G3 = "33333333-3333-4333-8333-333333333333";
  const LEVY = "aaaaaaaa-0000-4000-8000-000000000006";
  const levy = resource(LEVY, { title: "Beach levy", targetMinor: 90000, remainingMinor: 90000, dueOn: "2026-12-30" });
  const BEACH = {
    id: G3, name: "Beach house", baseCurrency: "ZAR", colour: "sky", kind: "household", coordinatorMemberId: "b1",
    members: [{ id: "b1", displayName: "Thandi", userId: "u1", isPlaceholder: false, paymentDetails: "" }, { id: "b2", displayName: "Lerato", userId: "u3", isPlaceholder: false, paymentDetails: "" }],
  };
  const HOMES: MyPlan[] = [...PLANS, { groupId: G3, groupName: "Beach house", groupKind: "household", currency: "ZAR", plan: levy, needsYou: false }];
  const table = {
    "/me/plans": { status: 200, data: HOMES },
    "/groups/{groupId}/balances": { status: 200, data: { currencies: [], converted: null } },
    "/groups/{groupId}/expenses": { status: 200, data: { items: [] } },
    "/groups": { status: 200, data: [] },
    "/groups/{groupId}/activity": { status: 200, data: [] },
  };

  /** The group's whole frame at its Plans tab, as the browser lands on it: its layout's scene around its page. */
  const visit = async (group: typeof FLAT, search: { plan?: string }, wide: boolean, details: Record<string, Reply> = {}) => {
    const ledger = fakeLedger({ ...table, "/groups/{groupId}/plans/{planId}": detailRoute(details) });
    vi.mocked(loadGroup).mockResolvedValue({ ledger: ledger.client, group, me: group.members[0]!, nameOf: () => "" } as unknown as Awaited<ReturnType<typeof loadGroup>>);
    Object.assign(nav, { pathname: `/groups/${group.id}/planning`, search: new URLSearchParams(search), wide });
    const page = await PlanningPage({ params: Promise.resolve({ id: group.id }), searchParams: Promise.resolve(search) });
    const scene = await GroupLayout({ children: page, params: Promise.resolve({ id: group.id }) });
    const markup = html(scene);
    const fridge = /<div class="([^"]*)"><section aria-label="([^"]*)&#x27;s fridge"[^>]*>(.*?)<\/section>/s.exec(markup);
    const links = anchors(fridge?.[3] ?? "");
    const notes = links.filter((l) => l.attrs.includes("data-note"));
    return {
      pill: links.find((l) => l.attrs.includes("data-start-pill"))?.href ?? null,
      key: scene.key,
      markup,
      title: /<h1[^>]*>(.*?)<\/h1>/.exec(markup)?.[1],
      fridgeOf: fridge?.[2],
      fridgeHiddenOnPhone: fridge?.[1]?.split(" ").includes("hidden") ?? null,
      notes: notes.map((n) => n.href),
      marked: notes.filter((n) => n.attrs.includes('aria-current="page"')).map((n) => n.href),
      detail: /data-plan-detail="([^"]+)"/.exec(markup)?.[1] ?? null,
    };
  };
  const inFlat = (id: string) => `/groups/${G1}/planning?plan=${id}`;
  const rentOk: Record<string, Reply> = { [`${G1}/${RENT}`]: { status: 200, data: rentDetail() } };

  test.each([["desktop", true], ["phone", false]])("on a %s, each household has its own scene, fridge and plan, and Back leaves nothing selected", async (_, wide) => {
    // A, with Rent open: its fridge marks Rent beside Rent's details; a phone gives the details the page.
    const a = await visit(FLAT, { plan: RENT }, wide, rentOk);
    expect(a).toMatchObject({ key: G1, title: "Flat 4B", fridgeOf: "Flat 4B", detail: RENT, fridgeHiddenOnPhone: true, marked: [inFlat(RENT)] });
    expect(a.notes).toEqual([RENT, GROCERIES, SHOPPING, POT].map(inFlat));
    expect(a.pill).toBe(`/groups/${G1}/planning?start=1`);

    // B, still asking for A's Rent: a fresh scene, B's fridge only, nothing marked, and Rent is just not there.
    const b = await visit(BEACH, { plan: RENT }, wide);
    expect(b).toMatchObject({ key: G3, title: "Beach house", fridgeOf: "Beach house", detail: null, marked: [], pill: `/groups/${G3}/planning?start=1` });
    expect(b.notes).toEqual([`/groups/${G3}/planning?plan=${LEVY}`]);
    expect(words(b.markup)).toContain(PLAN_MESSAGES.missing);
    expect(words(b.markup)).not.toMatch(/Flat 4B|\bRent\b|Sam|Groceries|House pot/);
    expect(anchors(b.markup).filter((l) => l.attrs.includes("data-back")).map((l) => [l.href, l.text])).toEqual([[`/groups/${G3}/planning`, "Plans"]]);

    // B's own plan, since taken away: it says so and shows nothing of it.
    const revoked = await visit(BEACH, { plan: LEVY }, wide, { [`${G3}/${LEVY}`]: { status: 403 } });
    expect(revoked).toMatchObject({ key: G3, detail: null, fridgeHiddenOnPhone: true });
    expect(words(revoked.markup)).toContain(PLAN_MESSAGES.revoked);

    // Back to A's list: A's scene again, the fridge back on a phone, and no plan left selected from before.
    const back = await visit(FLAT, {}, wide);
    expect(back).toMatchObject({ key: G1, title: "Flat 4B", fridgeOf: "Flat 4B", detail: null, fridgeHiddenOnPhone: false, marked: [] });
    expect(words(back.markup)).not.toMatch(/Beach|Lerato|Levy/i);
    // One Start a plan on the overview: the button that deals the cards in place, never the fridge's pill as well.
    expect(back.pill).toBeNull();
    expect(back.markup.match(/data-start(-pill)?=/g)).toEqual(['data-start=']);
    expect(words(back.markup).match(/Start a plan/g)).toHaveLength(1);
  });

  test("when the ledger puts a plan in another group, this household shows nothing of it, whatever the plan read says", async () => {
    // B's address, A's plan, and a plan read that answers anyway: the feed says Rent is A's, so B won't show it.
    const b = await visit(BEACH, { plan: RENT }, true, { [`${G3}/${RENT}`]: { status: 200, data: rentDetail() } });
    expect(b).toMatchObject({ detail: null, marked: [] });
    expect(words(b.markup)).toContain(PLAN_MESSAGES.missing);
    expect(words(b.markup)).not.toMatch(/\bRent\b|Sam|R 4 000/);
  });

  test("a group that comes back as another is never read for a plan", async () => {
    const ledger = fakeLedger({ ...table, "/groups/{groupId}/plans/{planId}": detailRoute(rentOk) });
    vi.mocked(loadGroup).mockResolvedValue({ ledger: ledger.client, group: FLAT, me: MEMBERS[0]!, nameOf: () => "" } as unknown as Awaited<ReturnType<typeof loadGroup>>);
    const markup = html(await PlanningPage({ params: Promise.resolve({ id: G3 }), searchParams: Promise.resolve({ plan: RENT }) }));
    expect(words(markup)).toContain(PLAN_MESSAGES.missing);
    expect(markup).not.toMatch(/>Rent</);
    expect(ledger.GET.mock.calls.filter(([p]) => p === "/groups/{groupId}/plans/{planId}")).toEqual([]);
  });
});
