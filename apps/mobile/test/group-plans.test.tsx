import Plans from "../src/app/(app)/(tabs)/plans";
import { FEED_MESSAGES } from "../src/plans/planFeed";
import { localToday, stagePlanDraft, type PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { router, useLocalSearchParams } from "expo-router";
import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { Alert, Dimensions, StyleSheet, Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Activity from "../src/app/(app)/groups/[id]/activity";
import Overview from "../src/app/(app)/groups/[id]/index";
import Members from "../src/app/(app)/groups/[id]/members";
import Planning from "../src/app/(app)/groups/[id]/planning";
import { COMMAND_MESSAGES } from "../src/groups/PlanEditor";
import { peopleLabel } from "../src/plans/PlanPeople";
import { writeCache } from "../src/offline/cache";
import { HISTORY_MESSAGES, HISTORY_READS } from "../src/groups/PlanHistory";
import { PLANS_CACHE } from "../src/plans/planFeed";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, group, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));

const USER = "test-user"; // render-app's signed-in user
const OTHER = "44444444-4444-4444-8444-444444444444";
const POWER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const FOOD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const SHOP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
const TRIP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const GYM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
const R = (minor: number) => formatMoney(minor, "ZAR");
const hidden = { includeHiddenElements: true };

/** Where the Plans tab was opened, and for which plan; or for starting one, in which group. */
function PlansTab() {
  const { groupId, planId, start } = useLocalSearchParams<{ groupId?: string; planId?: string; start?: string }>();
  return (
    <>
      <Text>{`Plans tab ${groupId ?? "-"} ${planId ?? "-"}`}</Text>
      {start !== undefined && <Text>{`Start a plan in ${start}`}</Text>}
    </>
  );
}

const routes = {
  "(app)/(tabs)/plans": PlansTab,
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": Overview,
  "(app)/groups/[id]/activity": Activity,
  "(app)/groups/[id]/planning": () => <Text>The planning board</Text>,
  "(app)/groups/[id]/settle": () => null,
  "(app)/groups/[id]/members": () => null,
};

const resource = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: POWER, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: null,
  monthly: false, estimated: false, claimedBy: ME, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const power = resource();
const food = resource({ id: FOOD, kind: "budget", title: "Groceries", claimedBy: null, targetMinor: 300000, usedMinor: 210000, remainingMinor: 90000,
  dueOn: "2026-12-01", budgetPeriod: "monthly" });
const shop = resource({ id: SHOP, kind: "list", title: "Shopping", claimedBy: null, targetMinor: null, remainingMinor: null, itemCount: 9, itemsLeft: 6 });
const trip = resource({ id: TRIP, kind: "pot", title: "Holiday", custody: "members", claimedBy: null, targetMinor: 1200000, usedMinor: 720000,
  remainingMinor: 480000, askPerMemberMinor: 400000, askLeftMinor: 240000 });
const gym = resource({ id: GYM, title: "Gym", claimedBy: null });

const mine = (plan: PlanResource, needsYou: boolean, over: Record<string, unknown> = {}) =>
  ({ groupId: G, groupName: "Flat 4B", groupKind: "casual", currency: "ZAR", needsYou, plan, ...over });
/** As the ledger sends them: needs-you first, another group's plan in the middle. */
const feed = () => [mine(trip, true), mine(shop, true), mine(gym, true, { groupId: OTHER, groupName: "Gym crew" }), mine(power, true), mine(food, false)];

const LABELS = {
  power: `Electricity, Bill, Flat 4B, ${R(124000)}, Claimed, needs you`,
  food: `Groceries, Budget, Flat 4B · This month, ${R(90000)}, Left of ${R(300000)}, 70% spent`,
  shop: "Shopping, List, Flat 4B, 6 items, Open list, needs you",
  trip: `Holiday, Pot, Flat 4B, ${R(720000)} of ${R(1200000)}, 60% funded, ${R(240000)}, Your part left, needs you`,
};

/** The Overview's own reads, /me/plans as `state` says (`down` drops it like no signal), and the group as `kind`. */
function server(kind: "casual" | "household" = "casual", plans: unknown[] = feed(), extra: Record<string, Handler> = {}) {
  const state = { plans: plans as unknown[], status: 200, down: false };
  const routes: Record<string, Handler> = groupRoutes({
    [`GET /groups/${G}`]: () => json(200, { ...group, kind, coordinatorMemberId: kind === "household" ? ME : null }),
    [`GET /groups/${G}/balances`]: () =>
      json(200, { currencies: [{ currency: "ZAR", members: [{ memberId: ME, netMinor: -5000 }, { memberId: SAM, netMinor: 5000 }], transfers: [{ fromMemberId: ME, toMemberId: SAM, amountMinor: 5000 }] }], converted: null }),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
    ...Object.fromEntries([power, food, trip, shop].map((plan) => [
      `GET /groups/${G}/plans/${plan.id}`,
      () => json(200, {
        version: 5, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan,
        items: plan.id === SHOP ? [{ id: GYM, text: "Tea", quantity: 1, estimatedPriceMinor: null, addedById: ME, position: 0, ticked: false }] : null,
      }),
    ])),
    "GET /me/plans": async () => {
      if (state.down) throw new TypeError("Network request failed");
      return state.status === 200 ? json(200, state.plans) : json(state.status, { code: "server_error" });
    },
    ...extra,
  });
  const ledger = fakeLedger(routes);
  return { ...ledger, state, reads: () => ledger.calls.filter((c) => c.path === "/me/plans").length };
}

const planRows = () =>
  screen.getAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => /^(Electricity|Groceries|Shopping|Holiday|Gym), /.test(l));
const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());

describe("the group's plans on its Overview", () => {
  test("a casual group: its own plans only, in the ledger's order, below the balance and the round buttons", async () => {
    await renderApp(routes, server().client, `/groups/${G}`);
    expect(await screen.findByRole("button", { name: LABELS.trip })).toBeTruthy();
    expect(planRows()).toEqual([LABELS.trip, LABELS.shop, LABELS.power, LABELS.food]);
    expect(screen.queryByText("Gym")).toBeNull(); // another group's plan never shows here
    expect(screen.getByRole("header", { name: "Plans" })).toBeTruthy();
    expect(screen.queryByText("Our household")).toBeNull();
    const order = screen.getAllByText(/^(You owe Sam|Settle up|At the table|Plans)$/).map((t) => t.props.children);
    expect(order).toEqual(["Settle up", "You owe Sam", "Settle up", "At the table", "Plans"]); // the first is the tab
    expect(screen.getAllByTestId("pot-bar", hidden)).toHaveLength(2); // the pot's and the budget's
    expect(screen.queryAllByTestId("pot-bar")).toHaveLength(0); // pictures: the rows' labels say how far
  });

  test("a household: the fridge first, bills, budgets, lists then pots, each with its figure", async () => {
    await renderApp(routes, server("household").client, `/groups/${G}`);
    expect(await screen.findByRole("button", { name: LABELS.power })).toBeTruthy();
    expect(planRows()).toEqual([LABELS.power, LABELS.food, LABELS.shop, LABELS.trip]);
    expect(screen.getByRole("header", { name: "Our household" })).toBeTruthy();
    // Under the big answer, before the card with Settle up on it and the round buttons.
    const order = screen.getAllByText(/^(Our household|You owe Sam|Settle up|At the table)$/).map((t) => t.props.children);
    expect(order).toEqual(["Settle up", "You owe Sam", "Our household", "Settle up", "At the table"]); // the first is the tab
    expect(screen.getByText(`Left of ${R(300000)}`)).toBeTruthy();
    expect(screen.getByText("Bill · Needs you")).toBeTruthy();
    expect(screen.getByText("Budget")).toBeTruthy();
    expect(screen.queryByText("Gym")).toBeNull();
    // The fridge: each plan held up by a magnet, with the planner sitting on top; pictures only, never read out.
    expect(screen.getAllByTestId("fridge-magnet", hidden)).toHaveLength(4);
    expect(screen.getByTestId("fridge-kitty", hidden)).toBeTruthy();
    expect(screen.queryByTestId("fridge-kitty")).toBeNull();
    expect(screen.queryByTestId(/^budget-/, hidden)).toBeNull(); // 70% spent: Kitty stays on the fridge
  });

  test("a household's fridge: Kitty asleep on top, a magnet on every note, Start a plan its pill; one plan or none is still the fridge", async () => {
    for (const plans of [[mine(power, true)], []]) {
      await renderApp(routes, server("household", plans).client, `/groups/${G}`);
      const fridge = await screen.findByTestId("household-fridge");
      if (plans.length > 0) expect(await within(fridge).findByRole("button", { name: LABELS.power })).toBeTruthy();
      else expect(await within(fridge).findByText("No open plans in this group yet.")).toBeTruthy();
      expect(screen.queryAllByTestId("fridge-magnet", hidden)).toHaveLength(plans.length); // no made-up notes
      expect(within(fridge).getAllByTestId("fridge-kitty", hidden)).toHaveLength(1);
      // The only way to start one here, on the fridge, not a row as well.
      expect(screen.getAllByRole("link", { name: /^Start a plan/ })).toHaveLength(1);
      expect(within(fridge).getByRole("link", { name: "Start a plan" }).props.accessibilityHint).toBe("A pot, budget, bill or list in Flat 4B");
      expect(screen.queryByText("Kitty")).toBeNull(); // its badge is a picture
      await screen.unmount();
    }
  });

  test("a household's fridge says when its plans can't be read, still offering Start a plan, and reloading fills it", async () => {
    const s = server("household");
    s.state.status = 500;
    await renderApp(routes, s.client, `/groups/${G}`);
    const fridge = await screen.findByTestId("household-fridge");
    expect(await within(fridge).findByText("Couldn't load this group's plans.")).toBeTruthy();
    expect(within(fridge).getByRole("link", { name: "Start a plan" })).toBeTruthy();
    s.state.status = 200;
    await fireEvent.press(within(fridge).getByRole("button", { name: "Reload plans" }));
    expect(await screen.findByRole("button", { name: LABELS.power })).toBeTruthy();
    expect(screen.getAllByTestId("fridge-magnet", hidden)).toHaveLength(4);
  });

  test("the fridge is drawn to its measured size, and only the paper tilts: what's written on it stays level", async () => {
    await renderApp(routes, server("household").client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.power });
    expect(screen.queryByTestId("fridge-art", hidden)).toBeNull(); // nothing drawn before it's measured
    await fireEvent(screen.getByTestId("fridge-cabinet"), "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 560 } } });
    await fireEvent(screen.getByTestId("fridge-freezer"), "layout", { nativeEvent: { layout: { x: 14, y: 24, width: 268, height: 150 } } });
    expect(screen.getByTestId("fridge-art", hidden)).toBeTruthy();
    const papers = screen.getAllByTestId("fridge-paper", hidden);
    expect(papers).toHaveLength(4);
    for (const paper of papers) expect(StyleSheet.flatten(paper.props.style).transform).toEqual([{ rotate: expect.stringMatching(/^-?\d+(\.\d+)?deg$/) }]);
    const notes = screen.getAllByRole("button").filter((b) => LABELS.power === b.props.accessibilityLabel || /^(Groceries|Shopping|Holiday), /.test(String(b.props.accessibilityLabel)));
    expect(notes).toHaveLength(4);
    for (const note of notes) expect(StyleSheet.flatten(note.props.style)?.transform).toBeUndefined();
    for (const text of [`Left of ${R(300000)}`, R(124000), "Bill · Needs you"]) expect(StyleSheet.flatten(screen.getByText(text).props.style).transform).toBeUndefined();
  });

  test("a casual group's rows have no fridge; a budget at 90% has Kitty peeking over its tin, over it covering its eyes, the same as on Plans", async () => {
    const near = { ...food, usedMinor: 285000, remainingMinor: 15000 };
    const over = { ...food, id: GYM, title: "Eating out", usedMinor: 330000, remainingMinor: -30000 };
    for (const kind of ["casual", "household"] as const) {
      await renderApp(routes, server(kind, [mine(near, false), mine(over, false)]).client, `/groups/${G}`);
      expect(await screen.findByRole("button", { name: `Groceries, Budget, Flat 4B · This month, ${R(15000)}, Left of ${R(300000)}, 95% spent` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Eating out, Budget, Flat 4B · This month, ${R(30000)}, Over ${R(300000)}, 100% spent` })).toBeTruthy();
      expect(screen.getAllByTestId("budget-peek", hidden)).toHaveLength(1);
      expect(screen.getAllByTestId("budget-cover", hidden)).toHaveLength(1);
      expect(screen.queryAllByTestId("fridge-kitty", hidden)).toHaveLength(kind === "household" ? 1 : 0);
      await screen.unmount();
    }
  });

  test("pressing a plan opens that group's plan on the Plans tab", async () => {
    const { app } = await renderApp(routes, server("household").client, `/groups/${G}`);
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.shop }));
    expect(await screen.findByText(`Plans tab ${G} ${SHOP}`)).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("the plan settings stay a tap away, for the group's type, coordinator and reminders; the board is gone", async () => {
    for (const kind of ["casual", "household"] as const) {
      const { app } = await renderApp(routes, server(kind).client, `/groups/${G}`);
      await screen.findByRole("link", { name: /^All plans/ });
      expect(screen.queryByRole("link", { name: /^Planning board/ })).toBeNull();
      await fireEvent.press(screen.getByRole("link", { name: /^Plan settings/ }));
      expect(await screen.findByText("The planning board")).toBeTruthy(); // the route, as stubbed here
      expect(app.getPathname()).toBe(`/groups/${G}/planning`);
      await screen.unmount();
    }
    const { app } = await renderApp(routes, server().client, `/groups/${G}`);
    expect(screen.queryByText("Plan together")).toBeNull(); // the old link card is gone
    await fireEvent.press(await screen.findByRole("link", { name: /^All plans/ }));
    expect(await screen.findByText("Plans tab - -")).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("Start a plan deals the cards on Plans with this group chosen", async () => {
    const { app } = await renderApp(routes, server("household").client, `/groups/${G}`);
    await fireEvent.press(await screen.findByRole("link", { name: /^Start a plan/ }));
    expect(await screen.findByText(`Start a plan in ${G}`)).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("Plans history opens the group's Activity on its Plans filter", async () => {
    const { app } = await renderApp(routes, server().client, `/groups/${G}`);
    await fireEvent.press(await screen.findByRole("link", { name: /^Plans history/ }));
    expect(await screen.findByRole("radio", { name: "Plans", checked: true })).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${G}/activity`);
    expect(screen.queryByRole("header", { name: /^History of/ })).toBeNull(); // every plan's, not one
  });

  test("offline: the plans from the phone's copy and the way to start one; history and settings wait for a connection", async () => {
    const network = jest.requireMock("expo-network");
    network.getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    try {
      await writeCache(USER, PLANS_CACHE, [mine(power, true)]);
      const s = server();
      s.state.down = true;
      await renderApp(routes, s.client, `/groups/${G}`);
      expect(await screen.findByRole("button", { name: LABELS.power })).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("link", { name: /^Plans history/ })).toBeNull());
      expect(screen.queryByRole("link", { name: /^Plan settings/ })).toBeNull();
      expect(screen.getByRole("link", { name: /^Start a plan/ })).toBeTruthy();
      expect(screen.getByRole("link", { name: /^All plans/ })).toBeTruthy();
    } finally {
      network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
    }
  });

  test("no plans in this group, even with others elsewhere: says so, with the way to start one", async () => {
    await renderApp(routes, server("household", [mine(gym, true, { groupId: OTHER, groupName: "Gym crew" })]).client, `/groups/${G}`);
    expect(await screen.findByText("No open plans in this group yet.")).toBeTruthy();
    expect(planRows()).toEqual([]);
    expect(screen.getByRole("link", { name: /^All plans/ })).toBeTruthy();
  });

  test("pull to refresh reads the plans again with the rest of the page", async () => {
    const s = server();
    await renderApp(routes, s.client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.trip });
    s.state.plans = [mine(food, false)];
    await refresh();
    await waitFor(() => expect(planRows()).toEqual([LABELS.food]));
  });

  test("no connection: this account's saved copy, saying it's from then", async () => {
    await writeCache(USER, PLANS_CACHE, [mine(power, true)]);
    const s = server();
    s.state.down = true;
    await renderApp(routes, s.client, `/groups/${G}`);
    expect(await screen.findByRole("button", { name: LABELS.power })).toBeTruthy();
    expect(screen.getByText(/^Plans saved at \d{2}:\d{2}, while offline$/)).toBeTruthy();
    expect(screen.getByTestId("group-plans-stale").props.accessibilityLiveRegion).toBe("polite"); // said, not only shown
    s.state.down = false;
    await refresh();
    await waitFor(() => expect(planRows()).toEqual([LABELS.trip, LABELS.shop, LABELS.power, LABELS.food]));
    expect(screen.queryByText(/^Plans saved at/)).toBeNull();
  });

  test("another account's copy is never shown", async () => {
    await writeCache("bob", PLANS_CACHE, feed());
    const s = server();
    s.state.down = true;
    await renderApp(routes, s.client, `/groups/${G}`);
    expect(await screen.findByText("Couldn't load this group's plans.")).toBeTruthy();
    expect(planRows()).toEqual([]);
  });

  test("the ledger failing: says so quietly, the rest of the page stays, and reloading works", async () => {
    const s = server();
    s.state.status = 500;
    await renderApp(routes, s.client, `/groups/${G}`);
    expect(await screen.findByText("Couldn't load this group's plans.")).toBeTruthy();
    expect(screen.getByText("You owe Sam")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull(); // the page's own errors keep the alert
    s.state.status = 200;
    await fireEvent.press(screen.getByRole("button", { name: "Reload plans" }));
    expect(await screen.findByRole("button", { name: LABELS.trip })).toBeTruthy();
  });

  test("a failed read after a good one keeps the plans, saying they may be out of date", async () => {
    const s = server();
    await renderApp(routes, s.client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.trip });
    s.state.status = 500;
    await refresh();
    expect(await screen.findByText(/^Plans may be out of date\./)).toBeTruthy();
    expect(planRows()).toEqual([LABELS.trip, LABELS.shop, LABELS.power, LABELS.food]);
  });

  test("a pot its holder spent from: funded by what was put in, as the ledger's to go says, with what's held apart; never 20%", async () => {
    // Sam keeps it: R3000 put in toward R12000 and R500 spent, as the ledger reads it (R2500 held, R9000 to go).
    const kept = { ...trip, custody: "holder" as const, holderId: SAM, usedMinor: 250000, remainingMinor: 900000, askPerMemberMinor: null, askLeftMinor: null };
    const label = `Holiday, Pot, Flat 4B, ${R(300000)} of ${R(1200000)} · ${R(250000)} held, 25% funded, ${R(900000)}, To go`;
    for (const kind of ["casual", "household"] as const) {
      await renderApp(routes, server(kind, [mine(kept, false)]).client, `/groups/${G}`);
      expect(await screen.findByRole("button", { name: label })).toBeTruthy();
      expect(screen.queryByLabelText(/20% funded/)).toBeNull();
      expect(screen.getByText("To go")).toBeTruthy();
      await screen.unmount();
    }
  });

  test("only reads: nothing is written", async () => {
    const s = server("household");
    await renderApp(routes, s.client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.trip });
    await refresh();
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

describe("the group's plans on any phone and at any text size", () => {
  const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  /** The phone `width` points across with its text at `fontScale` (1 is 100%), as when it's turned or its settings change. */
  const phone = (width: number, fontScale: number) =>
    act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
  afterEach(() => act(async () => Dimensions.set(usual)));

  const fridgeOrder = [LABELS.power, LABELS.food, LABELS.shop, LABELS.trip];
  /** How many notes each of the fridge's rows has. */
  const across = () => screen.getAllByTestId("fridge-row").map((r) => within(r).getAllByRole("button").length);
  const tilts = () =>
    screen.getAllByTestId("fridge-paper", hidden).map((p) => Math.abs(parseFloat((StyleSheet.flatten(p.props.style).transform as { rotate: string }[])[0]!.rotate)));
  /** Whether a casual row's figure is under its title rather than on the right. */
  const under = (name: string | RegExp) =>
    within(within(screen.getByRole("button", { name })).getByTestId("plan-words")).queryByTestId("plan-figure") !== null;
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } });

  const big = resource({ id: GYM, title: "Rates", claimedBy: null, targetMinor: 9876543210, remainingMinor: 9876543210 });
  const BIG = /^R\s98\s765\s432,10$/;
  const BIG_ROW = /^Rates, Bill, Flat 4B, R\s98\s765\s432,10/;

  test("the fridge: two notes across on a regular phone, one across at 160-200% text or on a narrow phone, following every change", async () => {
    await phone(390, 1);
    await renderApp(routes, server("household").client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.power });
    expect(across()).toEqual([2, 2]);
    expect(Math.max(...tilts())).toBe(2);
    for (const [width, scale] of [[390, 1.6], [390, 2], [320, 1], [320, 2]] as const) {
      await phone(width, scale);
      expect({ width, scale, across: across() }).toEqual({ width, scale, across: [1, 1, 1, 1] });
      expect(planRows()).toEqual(fridgeOrder); // the same order, only stacked
      expect(Math.max(...tilts())).toBeLessThanOrEqual(1); // a door-wide note leans less, clear of the handle
    }
    await phone(390, 1);
    expect(across()).toEqual([2, 2]);
    // Once measured, the fridge's own width decides.
    await fireEvent(screen.getByTestId("fridge-cabinet"), "layout", layout(280));
    expect(across()).toEqual([1, 1, 1, 1]);
    await fireEvent(screen.getByTestId("fridge-cabinet"), "layout", layout(320));
    expect(across()).toEqual([2, 2]);
    expect(planRows()).toEqual(fridgeOrder);
  });

  test("the fridge: a long amount or a one-word name too wide for half the door puts each note across it, digits kept together", async () => {
    await phone(390, 1);
    await renderApp(routes, server("household", [mine(power, true), mine(big, false)]).client, `/groups/${G}`);
    expect((await screen.findByText(BIG)).props.numberOfLines).toBeUndefined(); // the door's width is room enough at full size
    expect(across()).toEqual([1, 1]);
    expect(screen.getByRole("button", { name: BIG_ROW })).toBeTruthy();
    await phone(320, 2);
    expect(screen.getByText(BIG).props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true }); // smaller, never split or cut
    expect(screen.getByText(R(124000)).props.numberOfLines).toBeUndefined();
    await screen.unmount();

    await phone(390, 1);
    const named = resource({ ...power, title: "Electricityandwaterandrates" });
    await renderApp(routes, server("household", [mine(named, true), mine(food, false)]).client, `/groups/${G}`);
    await screen.findByText("Electricityandwaterandrates");
    expect(across()).toEqual([1, 1]);
    await screen.unmount();

    await renderApp(routes, server("household", [mine(power, true), mine(food, false)]).client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.power });
    expect(across()).toEqual([2]); // a pair that fits stays side by side
  });

  test("on the fridge each plan is one button read out whole, kind and all; paper, magnet, mark, Kitty and bar are never touched or read", async () => {
    const near = { ...food, usedMinor: 285000, remainingMinor: 15000 };
    await renderApp(routes, server("household", [mine(power, true), mine(near, false), mine(trip, true)]).client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.power });
    for (const id of ["fridge-paper", "fridge-magnet", "fridge-mark", "fridge-kitty", "budget-peek", "pot-bar"]) {
      const drawn = screen.getAllByTestId(id, hidden);
      expect({ id, read: screen.queryAllByTestId(id).length, drawn: drawn.length > 0 }).toEqual({ id, read: 0, drawn: true });
      for (const d of drawn) expect({ id, touch: d.props.pointerEvents }).toEqual({ id, touch: "none" });
    }
    const nearLabel = `Groceries, Budget, Flat 4B · This month, ${R(15000)}, Left of ${R(300000)}, 95% spent`;
    expect(planRows()).toEqual([LABELS.power, nearLabel, LABELS.trip]);
    for (const name of [LABELS.power, nearLabel, LABELS.trip]) {
      const note = screen.getByRole("button", { name });
      expect(note.props.accessible).toBe(true); // its words are read as the one label, not one by one
      expect(note.props.accessibilityHint).toBe("Opens it on Plans");
    }
  });

  test("a household whose refresh failed keeps its notes and says, out loud too, they may be out of date", async () => {
    const s = server("household");
    await renderApp(routes, s.client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.power });
    expect(screen.queryByTestId("group-plans-stale")).toBeNull();
    s.state.status = 500;
    await refresh();
    const stale = await screen.findByTestId("group-plans-stale");
    expect(stale.props.children).toMatch(/^Plans may be out of date\./);
    expect(stale.props.accessibilityLiveRegion).toBe("polite");
    expect(planRows()).toEqual(fridgeOrder);
    expect(within(screen.getByTestId("household-fridge")).getByRole("link", { name: "Start a plan" })).toBeTruthy();
  });

  test("a casual group's row keeps its figure on the right while it fits whole, else under the title, following the phone and its own width", async () => {
    await phone(390, 1);
    await renderApp(routes, server("casual", [mine(trip, true), mine(big, false), mine(food, false)]).client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.trip });
    expect([under(LABELS.trip), under(LABELS.food), under(BIG_ROW)]).toEqual([false, false, true]);
    expect(screen.getByText(BIG).props.numberOfLines).toBeUndefined();

    await phone(320, 2);
    expect([under(LABELS.trip), under(LABELS.food), under(BIG_ROW)]).toEqual([true, true, true]);
    expect(screen.getByText(BIG).props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });

    await phone(360, 2);
    expect(under(LABELS.trip)).toBe(true);
    await fireEvent(screen.getByRole("button", { name: LABELS.trip }), "layout", layout(700)); // a row measured wide, as on a tablet
    expect(under(LABELS.trip)).toBe(false);

    await phone(390, 1);
    expect([under(LABELS.food), under(BIG_ROW)]).toEqual([false, true]);
    expect(planRows()).toEqual([LABELS.trip, LABELS.food]); // the ledger's order; the big bill's label starts "Rates"
  });

  test("a casual group's marks and bars are pictures; each row is one button with its kind in its label", async () => {
    await renderApp(routes, server().client, `/groups/${G}`);
    await screen.findByRole("button", { name: LABELS.trip });
    for (const id of ["plan-line-mark", "pot-bar"]) {
      const drawn = screen.getAllByTestId(id, hidden);
      expect({ id, read: screen.queryAllByTestId(id).length, drawn: drawn.length > 0 }).toEqual({ id, read: 0, drawn: true });
    }
    for (const mark of screen.getAllByTestId("plan-line-mark", hidden)) expect(mark.props.pointerEvents).toBe("none");
    expect(planRows()).toEqual([LABELS.trip, LABELS.shop, LABELS.power, LABELS.food]);
    for (const name of [LABELS.trip, LABELS.shop, LABELS.power, LABELS.food]) expect(screen.getByRole("button", { name }).props.accessible).toBe(true);
  });
});

describe("Activity's Plans filter", () => {
  const day = (ago: number) => {
    const d = new Date();
    d.setDate(d.getDate() - ago);
    return localToday(d);
  };
  const event = (id: string, itemId: string, action: string, actorId: string, amountMinor: number, ago: number, over: Record<string, unknown> = {}) => ({
    id: `eeeeeeee-eeee-4eee-8eee-${id.padStart(12, "0")}`, itemId, action, actorId, amountMinor, date: day(ago), sourceId: null, reversed: false, note: "",
    memberId: null, listItemId: null, ...over,
  });
  const away = resource({ ...trip, title: "Weekend away", closed: true, askLeftMinor: 0 });
  const histories: Record<string, unknown[]> = {
    [POWER]: [event("1", POWER, "pay", SAM, 124000, 0)],
    [TRIP]: [event("2", TRIP, "cancel", ME, 0, 1), event("3", TRIP, "contribute", ME, 50000, 1, { reversed: true })],
    [SHOP]: [event("4", SHOP, "add_item", SAM, 0, 3), event("5", SHOP, "list", SAM, 0, 3)],
  };
  const lines = {
    pay: `Sam paid ${R(124000)} for Electricity`,
    close: "You closed Weekend away",
    add: `You added ${R(50000)} to Weekend away`,
    item: "Sam added an item to Shopping",
    start: "Sam started Shopping",
  };
  const plansFor: Record<string, PlanResource> = { [POWER]: power, [TRIP]: away, [SHOP]: shop };

  /** The typed plan routes for the group; `fail` answers 500 there. Plus the group's own activity feed. */
  function history(over: Record<string, Handler> = {}) {
    const detail = (id: string) => () =>
      json(200, { version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan: plansFor[id], activity: histories[id], missingRates: 0, items: null });
    const ledger = fakeLedger(
      groupRoutes({
        [`GET /groups/${G}/activity`]: () =>
          json(200, [{ id: "a1", at: new Date().toISOString(), actorDisplayName: "Sam", actorUserId: "user-sam", entityType: "expense", entityId: "x", action: "created", before: null,
            after: { description: "Petrol", amountMinor: 60000, currency: "ZAR" } }]),
        [`GET /groups/${G}/plans`]: () =>
          json(200, { version: 7, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans: [power, away, shop], missingRates: 0 }),
        [`GET /groups/${G}/plans/${POWER}`]: detail(POWER),
        [`GET /groups/${G}/plans/${TRIP}`]: detail(TRIP),
        [`GET /groups/${G}/plans/${SHOP}`]: detail(SHOP),
        ...over,
      }),
    );
    return ledger;
  }
  const words = (n: unknown): string =>
    typeof n === "string" ? n : Array.isArray(n) ? n.map(words).join("") : (n as { props?: { children?: unknown } } | null)?.props ? words((n as { props: { children?: unknown } }).props.children) : "";
  const shown = async () => (await screen.findAllByTestId("activity-line")).map(words);
  const now = () => screen.queryAllByTestId("activity-line").map(words);
  const choosePlans = () => fireEvent.press(screen.getByRole("radio", { name: "Plans" }));

  test("Group activity stays the group's own feed, and plans aren't read until asked for", async () => {
    const { client, calls } = history();
    await renderApp(routes, client, `/groups/${G}/activity`);
    expect(await shown()).toEqual([`Sam added Petrol, ${R(60000)}`]);
    expect(screen.getByRole("radio", { name: "Group activity" }).props.accessibilityState).toMatchObject({ checked: true });
    expect(calls.filter((c) => c.path.startsWith(`/groups/${G}/plans`))).toEqual([]);
  });

  test("Plans: every plan's own history, closed ones included, newest day first, each entry once", async () => {
    const { client, calls } = history();
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toEqual([lines.pay, lines.close, lines.add, lines.item, lines.start]));
    expect(screen.getByRole("radio", { name: "Plans" }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.queryByText(/Petrol/)).toBeNull(); // the regular feed isn't mixed in
    expect(screen.getAllByText("Pot · Closed")).toHaveLength(1);
    expect(screen.getByText("Pot · Closed · Reversed")).toBeTruthy();
    expect(screen.getAllByText("List")).toHaveLength(2);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    // Read from the typed plan routes for this group only, and nothing written.
    expect(calls.filter((c) => c.path.includes("/plans")).map((c) => `${c.method} ${c.path}`).sort()).toEqual(
      [`GET /groups/${G}/plans`, `GET /groups/${G}/plans/${POWER}`, `GET /groups/${G}/plans/${SHOP}`, `GET /groups/${G}/plans/${TRIP}`].sort(),
    );
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);

    await fireEvent.press(screen.getByRole("radio", { name: "Group activity" }));
    await waitFor(() => expect(now()).toEqual([`Sam added Petrol, ${R(60000)}`]));
  });

  test("an entry that turns up twice, or under another plan, shows once", async () => {
    const pay = histories[POWER]![0]!;
    const { client } = history({
      [`GET /groups/${G}/plans/${SHOP}`]: () =>
        json(200, { version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan: shop, activity: [pay, ...histories[SHOP]!], missingRates: 0, items: [] }),
      [`GET /groups/${G}/plans/${POWER}`]: () =>
        json(200, { version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan: power, activity: [pay, pay], missingRates: 0, items: null }),
    });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toEqual([lines.pay, lines.close, lines.add, lines.item, lines.start]));
  });

  test("no plans yet: says so", async () => {
    const { client } = history({
      [`GET /groups/${G}/plans`]: () => json(200, { version: 0, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans: [], missingRates: 0 }),
    });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    expect(await screen.findByText("No plan history in this group yet.")).toBeTruthy();
  });

  test("the plans can't be read: why, and trying again works", async () => {
    let status = 500;
    const { client } = history({
      [`GET /groups/${G}/plans`]: () =>
        status === 200
          ? json(200, { version: 7, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans: [power], missingRates: 0 })
          : json(500, { code: "server_error" }),
    });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryAllByTestId("activity-line")).toHaveLength(0);
    status = 200;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(now()).toEqual([lines.pay]));
  });

  test("one plan's history failing: the rest shows, and it says one is missing", async () => {
    const { client } = history({ [`GET /groups/${G}/plans/${TRIP}`]: () => json(500, { code: "server_error" }) });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toEqual([lines.pay, lines.item, lines.start]));
    expect(screen.getByText(HISTORY_MESSAGES.partial(1))).toBeTruthy();
  });

  test("pull to refresh reads the plans' history again", async () => {
    const { client } = history();
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toHaveLength(5));
    histories[POWER] = [event("6", POWER, "claim", ME, 0, 0), ...histories[POWER]!];
    try {
      await refresh();
      await waitFor(() => expect(now()[0]).toBe("You claimed Electricity"));
    } finally {
      histories[POWER] = histories[POWER]!.slice(1);
    }
  });

  const detailOf = (plan: PlanResource, activity: unknown[]) =>
    json(200, { version: 7, currency: "ZAR", month: "2026-12", meId: ME, plan, activity, missingRates: 0, items: null });

  test("proof only on my own payment and what was paid to me, read only when asked, and asked who sees it before anything goes", async () => {
    const paidByMe = event("7", POWER, "pay", ME, 40000, 0);
    const paidToMe = event("8", TRIP, "refund", SAM, 5000, 0, { memberId: ME });
    const { client, calls } = history({
      [`GET /groups/${G}/plans/${POWER}`]: () => detailOf(power, [paidByMe, ...histories[POWER]!]),
      [`GET /groups/${G}/plans/${TRIP}`]: () => detailOf(away, [paidToMe, ...histories[TRIP]!]),
      [`GET /groups/${G}/documents/entry/${paidByMe.id}`]: () =>
        json(200, { version: 0, canUpload: true, canRespond: false, recipientId: null, status: "pending", responseVersion: 0, documents: [] }),
    });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      await renderApp(routes, client, `/groups/${G}/activity`);
      await shown();
      await choosePlans();
      await waitFor(() => expect(now()).toHaveLength(7));
      const mine = `You paid ${R(40000)} for Electricity, Today`;
      const proof = () => screen.queryAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => /^(Supporting proof|Refresh documents), /.test(l));
      // Not Sam's payment, nor my reversed contribution.
      expect(proof()).toEqual([`Supporting proof, ${mine}`, `Supporting proof, Sam refunded ${R(5000)} to you from Weekend away, Today`]);
      const documents = () => calls.filter((c) => c.path.includes("/documents/")).map((c) => `${c.method} ${c.path}`);
      expect(documents()).toEqual([]);

      await fireEvent.press(screen.getByRole("button", { name: `Supporting proof, ${mine}` }));
      expect(await screen.findByText("No files to show.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: `Share receipt with group, ${mine}` })).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: `Attach proof, ${mine}` }));
      expect(alert).toHaveBeenCalledWith("Upload for you only?", expect.any(String), expect.any(Array));
      expect(documents()).toEqual([`GET /groups/${G}/documents/entry/${paidByMe.id}`]);
      expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    } finally {
      alert.mockRestore();
    }
  });
  const board = (plans: PlanResource[]) =>
    json(200, { version: 7, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans, missingRates: 0 });
  /** More plans than are read at once, each with one payment today: only the ledger's order tells their entries apart. */
  const nine = Array.from({ length: 9 }, (_, i) => resource({ id: `cccccccc-cccc-4ccc-8ccc-${String(i + 1).padStart(12, "0")}`, title: `Plan ${i + 1}`, claimedBy: null }));
  const payment = (i: number) => event(String(100 + i), nine[i]!.id, "pay", SAM, 1000 * (i + 1), 0);
  const paid = (i: number) => `Sam paid ${R(1000 * (i + 1))} for Plan ${i + 1}`;
  const claim = event("6", POWER, "claim", ME, 0, 0);
  const lists = (calls: { path: string }[]) => calls.filter((c) => c.path === `/groups/${G}/plans`).length;
  /** Lets any answers already let go land, and anything they'd start, start. */
  const settle = () => act(() => new Promise<void>((done) => require("timers").setTimeout(done, 50))); // the router's harness fakes the global timers

  /** Holds each of the nine plans' history reads until it's let go, keeping count of how many were open at once. */
  function gate() {
    const open: { id: string; go: () => void }[] = [];
    const started: string[] = [];
    let most = 0;
    const handlers: Record<string, Handler> = {
      [`GET /groups/${G}/plans`]: () => board(nine),
      ...Object.fromEntries(nine.map((plan, i) => [`GET /groups/${G}/plans/${plan.id}`, async () => {
        started.push(plan.id);
        await new Promise<void>((go) => {
          open.push({ id: plan.id, go });
          most = Math.max(most, open.length);
        });
        return detailOf(plan, [payment(i)]);
      }])),
    };
    const letGo = (which: number) => act(async () => open.splice(which, 1)[0]!.go());
    const letAllGo = () => act(async () => open.splice(0).forEach((o) => o.go()));
    return { handlers, open, started, most: () => most, letGo, letAllGo };
  }

  test("at most four histories are read at once, and entries keep the ledger's order whichever answers first", async () => {
    expect(HISTORY_READS).toBe(4);
    const g = gate();
    const { client, calls } = history(g.handlers);
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(g.open).toHaveLength(4));
    for (let left = nine.length; left > 0; left--) {
      expect(g.open).toHaveLength(Math.min(4, left));
      await g.letGo(g.open.length - 1); // the newest one asked for answers first
      await waitFor(() => expect(g.open).toHaveLength(Math.min(4, left - 1)));
    }
    await waitFor(() => expect(now()).toEqual(nine.map((_, i) => paid(i))));
    expect(g.most()).toBe(4);
    expect(g.started).toEqual(nine.map((p) => p.id)); // asked for in the ledger's order, each once
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("more plans than are read at once: a failing or vanished one doesn't hold up the rest", async () => {
    const { client } = history({
      [`GET /groups/${G}/plans`]: () => board(nine),
      ...Object.fromEntries(nine.map((plan, i) => [
        `GET /groups/${G}/plans/${plan.id}`,
        () => (i === 1 ? json(500, { code: "server_error" }) : i === 4 ? json(404, { code: "not_found" }) : detailOf(plan, [payment(i)])),
      ])),
    });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toEqual([0, 2, 3, 5, 6, 7, 8].map(paid)));
    expect(screen.getByText(HISTORY_MESSAGES.partial(1))).toBeTruthy(); // the vanished one has nothing to show, not an error
  });

  test("an older read answering late never replaces a newer one", async () => {
    const held: (() => void)[] = [];
    const { client } = history({
      [`GET /groups/${G}/plans/${POWER}`]: async () => {
        if (held.length > 0) return detailOf(power, [claim, ...histories[POWER]!]);
        await new Promise<void>((go) => held.push(go));
        return detailOf(power, histories[POWER]!);
      },
    });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(held).toHaveLength(1));
    await refresh();
    const newer = ["You claimed Electricity", lines.pay, lines.close, lines.add, lines.item, lines.start];
    await waitFor(() => expect(now()).toEqual(newer));
    await act(async () => held[0]!());
    await settle();
    expect(now()).toEqual(newer);
  });

  test("switching to Group activity stops asking for more; opening Plans again reads afresh from the top", async () => {
    const g = gate();
    const { client, calls } = history(g.handlers);
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(g.open).toHaveLength(4));
    await fireEvent.press(screen.getByRole("radio", { name: "Group activity" }));
    await g.letAllGo();
    await settle();
    expect(g.started).toHaveLength(4); // the other five were never asked for
    expect(now()).toEqual([`Sam added Petrol, ${R(60000)}`]);

    await choosePlans();
    await waitFor(() => expect(g.open).toHaveLength(4));
    expect(lists(calls)).toBe(2);
    expect(g.started.slice(4)).toEqual(nine.slice(0, 4).map((p) => p.id));
    for (let left = nine.length; left > 0; left--) {
      await waitFor(() => expect(g.open).toHaveLength(Math.min(4, left)));
      await g.letGo(0);
    }
    await waitFor(() => expect(now()).toEqual(nine.map((_, i) => paid(i))));
    expect(g.started).toHaveLength(4 + nine.length);
  });

  test("leaving the screen stops asking for more", async () => {
    const g = gate();
    const { client } = history(g.handlers);
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(g.open).toHaveLength(4));
    await screen.unmount();
    await g.letAllGo();
    await settle();
    expect(g.started).toHaveLength(4);
  });

  test("opening Plans again after Group activity shows what's changed since", async () => {
    let extra: unknown[] = [];
    const { client, calls } = history({ [`GET /groups/${G}/plans/${POWER}`]: () => detailOf(power, [...extra, ...histories[POWER]!]) });
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await choosePlans();
    await waitFor(() => expect(now()).toEqual([lines.pay, lines.close, lines.add, lines.item, lines.start]));
    await fireEvent.press(screen.getByRole("radio", { name: "Group activity" }));
    await waitFor(() => expect(now()).toEqual([`Sam added Petrol, ${R(60000)}`]));
    extra = [claim];
    await choosePlans();
    await waitFor(() => expect(now()).toEqual(["You claimed Electricity", lines.pay, lines.close, lines.add, lines.item, lines.start]));
    expect(lists(calls)).toBe(2);
  });

  test("coming back to the Plans filter reads it again; coming back to Group activity reads no plans", async () => {
    let extra: unknown[] = [];
    const { client, calls } = history({ [`GET /groups/${G}/plans/${POWER}`]: () => detailOf(power, [...extra, ...histories[POWER]!]) });
    const leaveAndReturn = async () => {
      await act(async () => router.push(`/groups/${G}/planning`));
      await screen.findByText("The planning board");
      await act(async () => router.back());
    };
    await renderApp(routes, client, `/groups/${G}/activity`);
    await shown();
    await leaveAndReturn();
    await waitFor(() => expect(screen.queryByText("The planning board")).toBeNull());
    await settle();
    expect(lists(calls)).toBe(0);

    await choosePlans();
    await waitFor(() => expect(now()).toHaveLength(5));
    extra = [claim];
    await leaveAndReturn();
    await waitFor(() => expect(now()[0]).toBe("You claimed Electricity"));
    expect(lists(calls)).toBe(2);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

describe("History from an open plan, through the real routes", () => {
  const real = { ...routes, "(app)/(tabs)/plans": Plans };
  const POWER2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb06";
  const NOBODY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb99";
  const ev = (n: string, itemId: string, action: string, actorId: string, amountMinor: number, over: Record<string, unknown> = {}) => ({
    id: `eeeeeeee-eeee-4eee-8eee-${n.padStart(12, "0")}`, itemId, action, actorId, amountMinor, date: localToday(), sourceId: null, reversed: false,
    note: "", memberId: null, listItemId: null, ...over,
  });
  const detailOf = (plan: PlanResource, activity: unknown[]) => () =>
    json(200, {
      version: 5, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity, plan,
      items: plan.id === SHOP ? [{ id: GYM, text: "Tea", quantity: 1, estimatedPriceMinor: null, addedById: ME, position: 0, ticked: false }] : null,
    });
  const board = (plans: PlanResource[]) =>
    () => json(200, { version: 5, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, plans, missingRates: 0 });

  const CASES = [
    { kind: "bill", label: /^Electricity, Flat 4B/, plan: power, title: "Electricity", scope: "Bill", events: [ev("1", POWER, "pay", SAM, 124000)], lines: [`Sam paid ${R(124000)} for Electricity`] },
    { kind: "budget", label: /^Groceries, Flat 4B/, plan: food, title: "Groceries", scope: "Budget · December 2026", events: [ev("2", FOOD, "spend", ME, 5000)], lines: [`You spent ${R(5000)} from Groceries`] },
    { kind: "list", label: /^Shopping, Flat 4B/, plan: shop, title: "Shopping", scope: "List", events: [ev("3", SHOP, "add_item", SAM, 0)], lines: ["Sam added an item to Shopping"] },
    { kind: "pot", label: /^Holiday, Flat 4B/, plan: trip, title: "Holiday", scope: "Pot", events: [ev("4", TRIP, "contribute", ME, 50000)], lines: [`You added ${R(50000)} to Holiday`] },
  ];
  const petrol = [{ id: "a1", at: new Date().toISOString(), actorDisplayName: "Sam", actorUserId: "user-sam", entityType: "expense", entityId: "x", action: "created", before: null,
    after: { description: "Petrol", amountMinor: 60000, currency: "ZAR" } }];

  /** Every plan's detail with its own history, the group's list of them, and its regular feed: the app's reads, nothing more. */
  function withHistory(extra: Record<string, Handler> = {}) {
    return server("household", feed(), {
      [`GET /groups/${G}/activity`]: () => json(200, petrol),
      [`GET /groups/${G}/plans`]: board(CASES.map((c) => c.plan)),
      ...Object.fromEntries(CASES.map((c) => [`GET /groups/${G}/plans/${c.plan.id}`, detailOf(c.plan, c.events)])),
      ...extra,
    });
  }
  const words = (n: unknown): string =>
    typeof n === "string" ? n : Array.isArray(n) ? n.map(words).join("") : (n as { props?: { children?: unknown } } | null)?.props ? words((n as { props: { children?: unknown } }).props.children) : "";
  const shown = () => screen.queryAllByTestId("activity-line").map(words);
  const planPaths = (calls: { path: string }[]) => [...new Set(calls.filter((c) => c.path.startsWith(`/groups/${G}/plans`)).map((c) => c.path))];
  const listReads = (calls: { path: string }[]) => calls.filter((c) => c.path === `/groups/${G}/plans`).length;
  const settle = () => act(() => new Promise<void>((done) => require("timers").setTimeout(done, 50))); // the router's harness fakes the global timers
  const openPlan = async (label: RegExp, title: string) => {
    await fireEvent.press(await screen.findByRole("button", { name: label }));
    if (title === "Shopping") await screen.findByRole("checkbox", { name: "Tea" });
    else await screen.findByRole("header", { name: title });
  };

  test.each(CASES)("$kind: History opens that plan's own history on the Plans filter, and Back returns to the same open plan", async ({ label, plan, title, scope, lines }) => {
    const s = withHistory();
    const { app } = await renderApp(real, s.client, "/plans");
    await openPlan(label, title);
    expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${plan.id}`]);

    await fireEvent.press(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByRole("header", { name: `History of ${title}` })).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${G}/activity`);
    expect(screen.getByRole("radio", { name: "Plans" }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByRole("radio", { name: "Group activity" }).props.accessibilityState).toMatchObject({ checked: false });
    await waitFor(() => expect(shown()).toEqual(lines));
    expect(screen.getByTestId("plan-scope-detail").props.children).toBe(scope);
    expect(screen.queryByText(/Petrol/)).toBeNull();
    // Only that plan's own read: no list of the group's plans and no other plan's history (Group activity's own feed still loads, hidden).
    expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${plan.id}`]);
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("button", { name: "Back to Plans" })).toBeTruthy();
    if (title === "Shopping") expect(await screen.findByRole("checkbox", { name: "Tea" })).toBeTruthy();
    else expect(await screen.findByRole("header", { name: title })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("the feed has no History action; only an open plan does", async () => {
    await renderApp(real, withHistory().client, "/plans");
    await screen.findByRole("button", { name: /^Electricity, Flat 4B/ });
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
  });

  test("a clear way to every plan's history and to the regular activity, and the filters keep working", async () => {
    const s = withHistory();
    const { app } = await renderApp(real, s.client, "/plans");
    await openPlan(/^Holiday, Flat 4B/, "Holiday");
    await fireEvent.press(screen.getByRole("button", { name: "History" }));
    await waitFor(() => expect(shown()).toEqual([`You added ${R(50000)} to Holiday`]));
    expect(listReads(s.calls)).toBe(0);

    await fireEvent.press(screen.getByRole("button", { name: "Show all plans" }));
    await waitFor(() => expect(shown()).toEqual(["Sam paid " + R(124000) + " for Electricity", `You spent ${R(5000)} from Groceries`, "Sam added an item to Shopping", `You added ${R(50000)} to Holiday`]));
    expect(screen.queryByRole("button", { name: "Show all plans" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Plans" }).props.accessibilityState).toMatchObject({ checked: true });
    expect(listReads(s.calls)).toBe(1);

    await fireEvent.press(screen.getByRole("radio", { name: "Group activity" }));
    await waitFor(() => expect(shown()).toEqual([`Sam added Petrol, ${R(60000)}`]));
    await fireEvent.press(screen.getByRole("radio", { name: "Plans" }));
    await waitFor(() => expect(shown()).toHaveLength(4)); // every plan again, not the plan it was opened for
    expect(screen.queryByRole("header", { name: /^History of/ })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: "Holiday" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("choosing Group activity from one plan's history leaves the plan, and Plans then means all plans", async () => {
    const s = withHistory();
    await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${SHOP}`);
    await waitFor(() => expect(shown()).toEqual(["Sam added an item to Shopping"]));
    await fireEvent.press(screen.getByRole("radio", { name: "Group activity" }));
    await waitFor(() => expect(shown()).toEqual([`Sam added Petrol, ${R(60000)}`]));
    expect(screen.queryByRole("header", { name: /^History of/ })).toBeNull();
    await fireEvent.press(screen.getByRole("radio", { name: "Plans" }));
    await waitFor(() => expect(shown()).toHaveLength(4));
    expect(listReads(s.calls)).toBe(1);
  });

  test("pressing Plans while one plan is shown shows every plan", async () => {
    const s = withHistory();
    await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${POWER}`);
    await waitFor(() => expect(shown()).toHaveLength(1));
    await fireEvent.press(screen.getByRole("radio", { name: "Plans" }));
    await waitFor(() => expect(shown()).toHaveLength(4));
  });

  test("Plans with no plan named reads every plan, as before", async () => {
    const s = withHistory();
    await renderApp(real, s.client, `/groups/${G}/activity?show=plans`);
    await waitFor(() => expect(shown()).toHaveLength(4));
    expect(screen.getByRole("radio", { name: "Plans" }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.queryByRole("header", { name: /^History of/ })).toBeNull();
    expect(listReads(s.calls)).toBe(1);
  });

  describe("same-name plans in different months", () => {
    const nov = resource({ id: POWER, title: "Electricity", monthly: true, dueOn: "2026-11-15" });
    const dec = resource({ id: POWER2, title: "Electricity", monthly: true, dueOn: "2026-12-15" });
    const both = (extra: Record<string, Handler> = {}) =>
      withHistory({
        [`GET /groups/${G}/plans`]: board([nov, dec]),
        [`GET /groups/${G}/plans/${POWER}`]: detailOf(nov, [ev("11", POWER, "pay", SAM, 100000)]),
        [`GET /groups/${G}/plans/${POWER2}`]: detailOf(dec, [ev("12", POWER2, "pay", ME, 110000)]),
        ...extra,
      });

    test("each says which month it is, and switching the target replaces everything", async () => {
      const s = both();
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${POWER}`);
      await waitFor(() => expect(shown()).toEqual([`Sam paid ${R(100000)} for Electricity`]));
      expect(screen.getByTestId("plan-scope-detail").props.children).toBe("Bill · Due 15 Nov 2026");

      await act(async () => router.setParams({ plan: POWER2 }));
      await waitFor(() => expect(shown()).toEqual([`You paid ${R(110000)} for Electricity`]));
      expect(screen.getByTestId("plan-scope-detail").props.children).toBe("Bill · Due 15 Dec 2026");
      expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${POWER}`, `/groups/${G}/plans/${POWER2}`]);
      expect(listReads(s.calls)).toBe(0);
    });

    test("a slow read for the first plan never lands over the second", async () => {
      const held: (() => void)[] = [];
      const s = both({
        [`GET /groups/${G}/plans/${POWER}`]: async () => {
          await new Promise<void>((go) => held.push(go));
          return detailOf(nov, [ev("11", POWER, "pay", SAM, 100000)])();
        },
      });
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${POWER}`);
      await waitFor(() => expect(held).toHaveLength(1));
      await act(async () => router.setParams({ plan: POWER2 }));
      await waitFor(() => expect(shown()).toEqual([`You paid ${R(110000)} for Electricity`]));
      await act(async () => held[0]!());
      await settle();
      expect(shown()).toEqual([`You paid ${R(110000)} for Electricity`]);
      expect(screen.getByTestId("plan-scope-detail").props.children).toBe("Bill · Due 15 Dec 2026");
    });

    test("while the next plan loads, the last plan's lines are gone, not shown for it", async () => {
      const held: (() => void)[] = [];
      const s = both({
        [`GET /groups/${G}/plans/${POWER2}`]: async () => {
          await new Promise<void>((go) => held.push(go));
          return detailOf(dec, [ev("12", POWER2, "pay", ME, 110000)])();
        },
      });
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${POWER}`);
      await waitFor(() => expect(shown()).toHaveLength(1));
      await act(async () => router.setParams({ plan: POWER2 }));
      await waitFor(() => expect(held).toHaveLength(1));
      expect(shown()).toEqual([]);
      expect(screen.queryByTestId("plan-scope-detail")).toBeNull();
      await act(async () => held[0]!());
      await waitFor(() => expect(shown()).toEqual([`You paid ${R(110000)} for Electricity`]));
    });
  });

  describe("a target that can't be shown", () => {
    test.each([
      ["not an ID", "not-a-uuid"],
      ["an ID with more after it", `${POWER}/../${FOOD}`],
    ])("%s: says so, reads nothing, and shows no one else's history", async (_, plan) => {
      const s = withHistory();
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${encodeURIComponent(plan)}`);
      expect(await screen.findByText(HISTORY_MESSAGES.invalid)).toBeTruthy();
      await settle();
      expect(shown()).toEqual([]);
      expect(planPaths(s.calls)).toEqual([]);
      await fireEvent.press(screen.getByRole("button", { name: "Show all plans" }));
      await waitFor(() => expect(shown()).toHaveLength(4));
      expect(screen.queryByText(HISTORY_MESSAGES.invalid)).toBeNull();

      // A different malformed link must not leave the all-plans rows under the error.
      await act(async () => router.setParams({ plan: "invalid-again" }));
      expect(await screen.findByText(HISTORY_MESSAGES.invalid)).toBeTruthy();
      expect(shown()).toEqual([]);
    });

    test("a plan this group doesn't have (another group's, or gone): says so, asks for that one plan only, shows nothing", async () => {
      const s = withHistory();
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${NOBODY}`);
      expect(await screen.findByText(HISTORY_MESSAGES.absent)).toBeTruthy();
      expect(shown()).toEqual([]);
      expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${NOBODY}`]);
      expect(screen.queryByTestId("plan-scope-detail")).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Show all plans" }));
      await waitFor(() => expect(shown()).toHaveLength(4));
    });

    test("the ledger answering with a different plan than asked for isn't shown", async () => {
      const s = withHistory({ [`GET /groups/${G}/plans/${FOOD}`]: detailOf(power, [ev("9", POWER, "pay", SAM, 1000)]) });
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${FOOD}`);
      expect(await screen.findByText(HISTORY_MESSAGES.absent)).toBeTruthy();
      expect(shown()).toEqual([]);
    });

    test("a closed plan keeps its history, marked closed", async () => {
      const done = resource({ ...trip, title: "Holiday", closed: true, askLeftMinor: 0 });
      const s = withHistory({ [`GET /groups/${G}/plans/${TRIP}`]: detailOf(done, [ev("5", TRIP, "cancel", ME, 0), ev("4", TRIP, "contribute", ME, 50000)]) });
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${TRIP}`);
      await waitFor(() => expect(shown()).toEqual(["You closed Holiday", `You added ${R(50000)} to Holiday`]));
      expect(screen.getByTestId("plan-scope-detail").props.children).toBe("Pot · Closed");
      expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${TRIP}`]);
    });

    test("a failed read says why and offers to try again, and trying again reads that plan only", async () => {
      let status = 500;
      const s = withHistory({ [`GET /groups/${G}/plans/${SHOP}`]: () => (status === 200 ? detailOf(shop, [ev("3", SHOP, "add_item", SAM, 0)])() : json(status, { code: "server_error" })) });
      await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${SHOP}`);
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(shown()).toEqual([]);
      status = 200;
      await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(shown()).toEqual(["Sam added an item to Shopping"]));
      expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${SHOP}`]);
    });
  });

  test("pull to refresh reads only that plan again, and shows what changed", async () => {
    let more: unknown[] = [];
    const s = withHistory({ [`GET /groups/${G}/plans/${POWER}`]: () => detailOf(power, [...more, ...CASES[0]!.events])() });
    await renderApp(real, s.client, `/groups/${G}/activity?show=plans&plan=${POWER}`);
    await waitFor(() => expect(shown()).toHaveLength(1));
    more = [ev("6", POWER, "claim", ME, 0)];
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await waitFor(() => expect(shown()).toEqual(["You claimed Electricity", `Sam paid ${R(124000)} for Electricity`]));
    expect(s.calls.filter((c) => c.path === `/groups/${G}/plans/${POWER}`)).toHaveLength(2);
    expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${POWER}`]);
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("History from an open plan with a plan's namesake in the feed opens the one that was open", async () => {
    const s = withHistory({
      "GET /me/plans": () => json(200, [mine(resource({ id: POWER, title: "Electricity", monthly: true, dueOn: "2026-12-15" }), true), mine(resource({ id: POWER2, title: "Electricity", monthly: true, dueOn: "2027-01-15" }), true)]),
      [`GET /groups/${G}/plans/${POWER}`]: detailOf(resource({ id: POWER, title: "Electricity", monthly: true, dueOn: "2026-12-15" }), [ev("1", POWER, "pay", SAM, 1000)]),
      [`GET /groups/${G}/plans/${POWER2}`]: detailOf(resource({ id: POWER2, title: "Electricity", monthly: true, dueOn: "2027-01-15" }), [ev("2", POWER2, "pay", ME, 2000)]),
    });
    await renderApp(real, s.client, "/plans");
    const rows = await screen.findAllByRole("button", { name: /^Electricity, / });
    expect(rows).toHaveLength(2);
    await fireEvent.press(rows[1]!);
    await screen.findByRole("header", { name: "Electricity" });
    await fireEvent.press(screen.getByRole("button", { name: "History" }));
    await waitFor(() => expect(shown()).toEqual([`You paid ${R(2000)} for Electricity`]));
    expect(screen.getByTestId("plan-scope-detail").props.children).toBe("Bill · Due 15 Jan 2027");
    expect(planPaths(s.calls)).toEqual([`/groups/${G}/plans/${POWER2}`]);
  });
});

describe("the group's plans page, where a household lands", () => {
  const page = { ...routes, "(app)/groups/[id]/planning": Planning };
  const item = (over: Record<string, unknown> = {}) => ({
    id: POWER, kind: "bill", title: "Electricity", category: "utilities", amountMinor: 124000, usedMinor: 40000, remainingMinor: 84000, dueOn: "2026-12-15",
    monthly: true, estimated: false, claimedBy: null, holderId: null, closed: false, ...over,
  });
  const entry = (n: string, action: string, actorId: string, over: Record<string, unknown> = {}) => ({
    id: `eeeeeeee-eeee-4eee-8eee-${n.padStart(12, "0")}`, itemId: POWER, action, actorId, amountMinor: 40000, date: "2026-12-03", sourceId: null,
    reversed: false, note: "", memberId: null, ...over,
  });
  /** The ledger's planning read and command for G: a stale version is 409; a key seen before replays; a write bumps it. */
  function planningServer(kind: "casual" | "household", start: Record<string, unknown>) {
    const board = {
      current: { version: 3, month: "2026-12", currency: "ZAR", household: kind === "household", coordinatorId: kind === "household" ? ME : null, meId: ME,
        reminders: false, items: [] as unknown[], activity: [] as unknown[], removedIds: [] as string[], missingRates: 0, ...start },
      seen: new Map<string, Response>(),
    };
    const s = server(kind, feed(), {
      [`GET /groups/${G}/planning`]: () => json(200, board.current),
      [`POST /groups/${G}/planning`]: async (req) => {
        const body = await req.json();
        const key = req.headers.get("Idempotency-Key")!;
        const seen = board.seen.get(key);
        if (seen) return seen.clone();
        const answer = body.version !== board.current.version ? json(409, { code: "plan_changed" }) : json(200, (board.current = { ...board.current, version: board.current.version + 1 }));
        board.seen.set(key, answer.clone());
        return answer;
      },
    });
    return { ...s, board, commands: () => s.calls.filter((c) => c.method === "POST" && c.path === `/groups/${G}/planning`) };
  }

  test("a household lands on its plans first, then its plan settings: no tabs, no board, no second history", async () => {
    const s = planningServer("household", {});
    await renderApp(page, s.client, `/groups/${G}/planning`);
    expect(await screen.findByRole("header", { name: "Our household" })).toBeTruthy();
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(planRows()).toEqual([LABELS.power, LABELS.food, LABELS.shop, LABELS.trip]); // the fridge's order
    const order = screen.getAllByText(/^(Our household|Plan settings)$/).map((t) => t.props.children);
    expect(order).toEqual(["Our household", "Plan settings"]);
    for (const tab of ["Upcoming", "Collections", "Budgets", "Goals", "History"]) expect(screen.queryByText(tab)).toBeNull();
    expect(screen.queryByRole("link", { name: /^Plan settings/ })).toBeNull(); // already here
    expect(screen.getByRole("link", { name: /^Plans history/ })).toBeTruthy();
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("a plan on it opens its details on Plans; coming back reads the plans again", async () => {
    const s = planningServer("household", {});
    const { app } = await renderApp(page, s.client, `/groups/${G}/planning`);
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.food }));
    expect(await screen.findByText(`Plans tab ${G} ${FOOD}`)).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    const reads = s.reads();
    await act(async () => router.back());
    await screen.findByRole("header", { name: "Plan settings" });
    await waitFor(() => expect(s.reads()).toBeGreaterThan(reads));
  });

  test("Kitty's draft from a sentence: every field shown to change, all of it checked, then one command; Cancel saves nothing", async () => {
    const s = planningServer("casual", {});
    stagePlanDraft(G, { kind: "bill", title: "Water", amountMinor: 45000, currency: "ZAR", dueOn: "2026-12-28", itemId: null }, ME);
    await renderApp(page, s.client, `/groups/${G}/planning`);
    expect(await screen.findByRole("header", { name: "Add bill · Water" })).toBeTruthy();
    expect(screen.getByText(COMMAND_MESSAGES.draft)).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Plan settings" })).toBeNull(); // on its own
    expect(screen.getByLabelText("Name").props.value).toBe("Water");
    expect(screen.getByLabelText("Amount · ZAR").props.value).toMatch(/^450[.,]00$/);
    await fireEvent.changeText(screen.getByLabelText("Amount · ZAR"), "480");
    await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
    expect(s.commands()).toHaveLength(0);
    expect(screen.getByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByText("Amount · ZAR: 480")).toBeTruthy();
    expect(screen.getByText("Due date · YYYY-MM-DD (optional): 2026-12-28")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Add bill · Water" }));
    expect(await screen.findByText("Saved to the group.")).toBeTruthy();
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(s.commands()).toHaveLength(1);
    const [sent] = s.commands();
    expect(sent!.body).toMatchObject({ action: "bill", title: "Water", amountMinor: 48000, dueOn: "2026-12-28", version: 3, month: "2026-12" });
    expect(sent!.headers.get("Idempotency-Key")).toBe(sent!.body.id);
    await screen.unmount();

    // Put away: nothing goes, and the draft isn't offered again.
    const t = planningServer("casual", {});
    stagePlanDraft(G, { kind: "bill", title: "Water", amountMinor: 45000, currency: "ZAR", dueOn: null, itemId: null }, ME);
    await renderApp(page, t.client, `/groups/${G}/planning`);
    await fireEvent.press(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(t.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("what Start a plan doesn't make: collecting in advance with Sam holding it, every field checked first, one command", async () => {
    const s = planningServer("casual", {});
    await renderApp(page, s.client, `/groups/${G}/planning`);
    expect(await screen.findByRole("header", { name: "More ways to plan" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add goal" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Collect in advance" }));
    expect(await screen.findByRole("header", { name: "Collect in advance · Flat 4B" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Zee", selected: true })).toBeTruthy(); // the caller, until someone else is picked
    await fireEvent.changeText(screen.getByLabelText("Name"), "Braai");
    await fireEvent.changeText(screen.getByLabelText("Amount · ZAR"), "600");
    await fireEvent.press(screen.getByRole("radio", { name: "Sam" }));
    await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
    expect(screen.getByText("Collector: Sam")).toBeTruthy();
    expect(s.commands()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Collect in advance · Braai" }));
    expect(await screen.findByText("Saved to the group.")).toBeTruthy();
    expect(s.commands().map((c) => c.body)).toEqual([expect.objectContaining({ action: "collection", title: "Braai", memberId: SAM, amountMinor: 60000, version: 3 })]);
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
  });

  test("a draft for someone else, another currency or another group is never opened", async () => {
    const s = planningServer("casual", {});
    stagePlanDraft(G, { kind: "bill", title: "Water", amountMinor: 45000, currency: "EUR", dueOn: null, itemId: null }, ME);
    await renderApp(page, s.client, `/groups/${G}/planning`);
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: /^Add bill/ })).toBeNull();
    await screen.unmount();
    stagePlanDraft(G, { kind: "bill", title: "Water", amountMinor: 45000, currency: "ZAR", dueOn: null, itemId: null }, SAM);
    await renderApp(page, planningServer("casual", {}).client, `/groups/${G}/planning`);
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: /^Add bill/ })).toBeNull();
  });

  test("stopping a monthly bill, handed over by its details: its creator confirms it, one command against its month", async () => {
    const s = planningServer("casual", { items: [item()], activity: [entry("1", "bill", ME, { amountMinor: 124000 })] });
    await renderApp(page, s.client, `/groups/${G}/planning?action=stop&plan=${POWER}&month=2026-12`);
    expect(await screen.findByRole("header", { name: "Stop monthly bills · Electricity" })).toBeTruthy();
    expect(screen.getByText("Stop future occurrences. Existing bills stay in the group.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Stop monthly bills · Electricity" }));
    expect(await screen.findByText("Saved to the group.")).toBeTruthy();
    expect(s.commands().map((c) => c.body)).toEqual([expect.objectContaining({ action: "stop", itemId: POWER, version: 3, month: "2026-12", amountMinor: 0 })]);
    expect(s.calls.find((c) => c.path === `/groups/${G}/planning` && c.method === "GET")!.search).toBe("?month=2026-12");
  });

  test("stopping a bill someone else made, not coordinating: said it can't be done, and nothing goes", async () => {
    const s = planningServer("casual", { items: [item()], activity: [entry("1", "bill", SAM, { amountMinor: 124000 })] });
    await renderApp(page, s.client, `/groups/${G}/planning?action=stop&plan=${POWER}`);
    expect(await screen.findByText(COMMAND_MESSAGES.unavailable)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review before saving" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: "Plan settings" })).toBeTruthy();
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("reversing a bill payment: only my own standing ones, picked, checked, then one command naming it", async () => {
    const minePaid = entry("2", "pay", ME, { note: "EFT" });
    const s = planningServer("casual", {
      items: [item({ monthly: false })],
      activity: [minePaid, entry("3", "pay", SAM), entry("4", "pay", ME, { reversed: true, amountMinor: 1000 })],
    });
    await renderApp(page, s.client, `/groups/${G}/planning?action=reverse&plan=${POWER}&month=2026-12`);
    expect(await screen.findByRole("header", { name: "Reverse · Electricity" })).toBeTruthy();
    const choices = screen.getAllByRole("radio").map((r) => r.props.accessibilityState);
    expect(choices).toHaveLength(1);
    await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
    expect(screen.getByText("Choose the entry to reverse.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: `2026-12-03 · Record payment · ${R(40000)} · EFT` }));
    await fireEvent.press(screen.getByRole("button", { name: "Review before saving" }));
    expect(screen.getByText(`2026-12-03 · Record payment · ${R(40000)} · EFT, recorded by Zee.`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Reverse · Electricity" }));
    expect(await screen.findByText("Saved to the group.")).toBeTruthy();
    expect(s.commands().map((c) => c.body)).toEqual([expect.objectContaining({ action: "reverse", itemId: POWER, sourceId: minePaid.id, version: 3 })]);
  });

  test("a link with a bad action, plan or month opens nothing and says so", async () => {
    for (const query of [`action=delete&plan=${POWER}`, "action=stop&plan=not-a-plan", `action=stop&plan=${POWER}&month=2026-13`]) {
      const s = planningServer("casual", { items: [item()], activity: [entry("1", "bill", ME)] });
      await renderApp(page, s.client, `/groups/${G}/planning?${query}`);
      expect(await screen.findByText("That link doesn't point to something Kitty can open here.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Review before saving" })).toBeNull();
      expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
      await screen.unmount();
    }
  });
});

describe("Overview through the real Plans route", () => {
  const real = { ...routes, "(app)/(tabs)/plans": Plans };
  test.each([
    ["casual", LABELS.trip, TRIP, "Holiday"],
    ["household", LABELS.power, POWER, "Electricity"],
    ["household", LABELS.food, FOOD, "Groceries"],
    ["household", LABELS.shop, SHOP, "Shopping"],
  ] as const)("%s opens %s without writing", async (kind, label, id, title) => {
    const s = server(kind);
    const { app } = await renderApp(real, s.client, `/groups/${G}`);
    await fireEvent.press(await screen.findByRole("button", { name: label }));
    if (id === SHOP) await screen.findByRole("checkbox", { name: "Tea" });
    else await screen.findByRole("header", { name: title });
    expect(app.getPathname()).toBe("/plans");
    expect([...new Set(s.calls.filter((c) => c.path.includes("/plans/")).map((c) => c.path))]).toEqual([`/groups/${G}/plans/${id}`]);
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test.each([
    ["casual", LABELS.trip, "Holiday"],
    ["household", LABELS.power, "Electricity"],
    ["household", LABELS.food, "Groceries"],
    ["household", LABELS.shop, "Shopping"],
  ] as const)("%s %s leads to Flat 4B's own People page and back to the plan, writing nothing", async (kind, label, title) => {
    const s = server(kind);
    const { app } = await renderApp({ ...real, "(app)/groups/[id]/members": Members }, s.client, `/groups/${G}`);
    await fireEvent.press(await screen.findByRole("button", { name: label }));
    await fireEvent.press(await screen.findByRole("button", { name: peopleLabel("Flat 4B") }));
    expect(await screen.findByRole("button", { name: "Invite someone" })).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${G}/members`);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: title })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("a vanished plan cannot open a namesake in another group", async () => {
    const s = server("household");
    await renderApp(real, s.client, `/groups/${G}`);
    const target = await screen.findByRole("button", { name: LABELS.shop });
    s.state.plans = [mine(shop, true, { groupId: OTHER, groupName: "Other household" })];
    await fireEvent.press(target);
    await screen.findByText(FEED_MESSAGES.missing);
    expect(s.calls.some((c) => c.path.includes("/plans/"))).toBe(false);
  });
});
