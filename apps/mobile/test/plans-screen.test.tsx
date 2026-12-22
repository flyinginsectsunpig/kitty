import type { PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { router, useLocalSearchParams } from "expo-router";
import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { AccessibilityInfo, BackHandler, Dimensions, Text } from "react-native";
import Plans from "../src/app/(app)/(tabs)/plans";
import { setWidth, unbroken } from "../src/groups/HouseholdFridge";
import { HomeNextUp } from "../src/home/NextUp";
import { readCache, writeCache } from "../src/offline/cache";
import { readJson, writeJson } from "../src/offline/storage";
import { createPlanReactions, FEED_MESSAGES, localDay, planFeed, PLANS_CACHE, type FeedRow, type SaveSignal } from "../src/plans/planFeed";
import { PlansScreen } from "../src/plans/PlansScreen";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
// The moment's one light haptic (modules/kitty-moment): its native edge, recorded.
jest.mock("../modules/kitty-moment", () => ({ lightTap: jest.fn() }));
const tap = (jest.requireMock("../modules/kitty-moment") as { lightTap: jest.Mock }).lightTap;
const hidden = { includeHiddenElements: true };

const USER = "test-user"; // render-app's signed-in user
const FLAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TRIP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const POWER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const CAPE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const SHOP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
const FOOD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const GONE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9";
const ME = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const MILK = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
const R = (minor: number) => formatMoney(minor, "ZAR");
const slow = 10_000;

const resource = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: POWER, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: null,
  monthly: false, estimated: false, claimedBy: ME, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const mine = (plan: PlanResource, over: Record<string, unknown> = {}) =>
  ({ groupId: FLAT, groupName: "17 Acacia Rd", groupKind: "household", currency: "ZAR", needsYou: true, plan, ...over });
const capePlan = (over: Partial<PlanResource> = {}) => resource({ id: CAPE, kind: "pot", title: "Cape Town trip", custody: "members", claimedBy: null,
  targetMinor: 1200000, usedMinor: 720000, remainingMinor: 480000, askPerMemberMinor: 400000, askLeftMinor: 240000, ...over });
const shopPlan = (over: Partial<PlanResource> = {}) =>
  resource({ id: SHOP, kind: "list", title: "Shopping", claimedBy: null, targetMinor: null, remainingMinor: null, itemCount: 9, itemsLeft: 6, ...over });
const power = () => mine(resource());
const cape = (over: Partial<PlanResource> = {}) => mine(capePlan(over), { groupId: TRIP, groupName: "Cape crew" });
const shop = () => mine(shopPlan());
const food = () => mine(resource({ id: FOOD, kind: "budget", title: "Groceries", claimedBy: null, targetMinor: 300000, usedMinor: 210000, remainingMinor: 90000,
  dueOn: "2026-12-01", budgetPeriod: "monthly" }), { needsYou: false });
/** The approved design's plans; sent in an order no rule here would pick, so nothing can re-sort them unnoticed. */
const design = () => [cape(), shop(), power(), food()];

const LABELS = {
  power: `Electricity, 17 Acacia Rd, ${R(124000)}, Claimed`,
  cape: `Cape Town trip, Cape crew, ${R(720000)} of ${R(1200000)}, 60% funded, ${R(240000)}, Your part left`,
  shop: "Shopping, 17 Acacia Rd, 6 items, Open list",
  food: `Groceries, 17 Acacia Rd · This month, ${R(90000)}, Left of ${R(300000)}`,
};

/**
 * /me/plans and what the Plans tab opens: `down` drops every request, `status` answers /me/plans so, `hold` keeps it
 * waiting. The Cape Town pot's details and contributions are the ledger's own, at `cape` and `capeVersion`.
 */
function plansServer(plans: unknown[] = design()) {
  const state = {
    plans, down: false, status: 200, hold: null as Promise<void> | null, groups: [{ id: FLAT, name: "17 Acacia Rd", baseCurrency: "ZAR", memberCount: 2, myNet: [] }],
    cape: capePlan(), capeVersion: 4, capeActivity: [] as unknown[],
  };
  const reach = () => {
    if (state.down) throw new TypeError("Network request failed");
  };
  const capeDetail = () => ({ version: state.capeVersion, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: state.capeActivity, plan: state.cape, items: null });
  const routes: Record<string, Handler> = {
    "GET /me/plans": async () => {
      await state.hold;
      reach();
      return state.status === 200 ? json(200, state.plans) : json(state.status, { code: "server_error" });
    },
    "GET /groups": async () => (reach(), json(200, state.groups)),
    [`GET /groups/${FLAT}/plans/${SHOP}`]: async () => (reach(), json(200, {
      version: 3, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan: shopPlan(),
      items: [{ id: MILK, text: "Milk", quantity: 1, estimatedPriceMinor: null, addedById: ME, position: 0, ticked: false }],
    })),
    [`GET /groups/${TRIP}`]: async () => (reach(), json(200, {
      id: TRIP, name: "Cape crew", baseCurrency: "ZAR", colour: null, kind: "standard", coordinatorMemberId: null,
      members: [{ id: ME, displayName: "Alice", userId: ME, isPlaceholder: false, paymentDetails: null }],
    })),
    [`GET /groups/${TRIP}/plans/${CAPE}`]: async () => (reach(), json(200, capeDetail())),
    [`POST /groups/${TRIP}/plans/${CAPE}/contributions`]: async (req) => {
      reach();
      const { version, amountMinor } = await req.json();
      if (version !== state.capeVersion) return json(409, { code: "plan_changed" });
      const was = state.cape;
      state.cape = { ...was, usedMinor: was.usedMinor + amountMinor, remainingMinor: was.remainingMinor! - amountMinor,
        askLeftMinor: Math.max(0, was.askLeftMinor! - amountMinor) };
      state.capeVersion += 1;
      return json(200, capeDetail());
    },
  };
  const ledger = fakeLedger(routes);
  return { ...ledger, state, reads: () => ledger.calls.filter((c) => c.method === "GET" && c.path === "/me/plans").length };
}

/** Where History was sent: the group, and what Activity was asked to show. */
function ActivityStub() {
  const { id, show, plan } = useLocalSearchParams<{ id: string; show?: string; plan?: string }>();
  return <Text>{`Activity ${id} ${show ?? "-"} ${plan ?? "-"}`}</Text>;
}

/** Where a plan's details handed over to the group's focused editor: the group, the action, the plan and its month. */
function EditorStub() {
  const { id, action, plan, month } = useLocalSearchParams<{ id: string; action?: string; plan?: string; month?: string }>();
  return <Text>{`Editor ${id} ${action ?? "-"} ${plan ?? "-"} ${month ?? "-"}`}</Text>;
}

const queue = createPlanReactions({ money: { format: formatMoney } });
const opened = jest.fn();
const started = jest.fn();
const routes = {
  "(app)/(tabs)/plans": Plans,
  "(app)/(tabs)/home": () => <HomeNextUp />,
  "(app)/reacting": () => <PlansScreen reactions={queue} />,
  "(app)/callbacks": () => <PlansScreen onOpenPlan={opened} onStartPlan={started} />,
  "(app)/board": () => <PlansScreen />,
  "(app)/groups/[id]/planning": EditorStub,
  "(app)/groups/[id]/activity": ActivityStub,
};

let announced: string[];
let backs: Parameters<typeof BackHandler.addEventListener>[1][];
beforeEach(() => {
  announced = [];
  backs = [];
  opened.mockReset();
  started.mockReset();
  tap.mockReset();
  while (queue.take(USER));
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  // Android's back button, as React Native runs it: the newest listener first, until one handles it.
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    backs.push(handler);
    return { remove: () => void (backs = backs.filter((h) => h !== handler)) };
  });
});
afterEach(() => jest.restoreAllMocks());

const pressBack = () =>
  act(async () => {
    for (const handler of [...backs].reverse()) if (handler({} as never)) return;
  });
const planRows = () =>
  screen.getAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => /^(Electricity|Cape Town trip|Shopping|Groceries), /.test(l));
const refresh = () => act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());

describe("the feed", () => {
  test("Needs you, then On track, in the ledger's order, as designed", async () => {
    await renderApp(routes, plansServer().client, "/plans");
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(planRows()).toEqual([LABELS.cape, LABELS.shop, LABELS.power, LABELS.food]);
    expect(screen.getByRole("header", { name: "Plans" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Needs you, 3 plans" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "On track" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start a plan" })).toBeTruthy();
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect(screen.getByTestId("pot-bar")).toBeTruthy();
    expect(screen.getByText("Open list ›")).toBeTruthy();
  });

  test("says it's loading, then shows the plans", async () => {
    const server = plansServer();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    await renderApp(routes, server.client, "/plans");
    expect(await screen.findByLabelText("Loading your plans")).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByRole("button", { name: LABELS.shop })).toBeTruthy();
    expect(screen.queryByLabelText("Loading your plans")).toBeNull();
  });

  test("no plans yet: says so, with Start a plan still there", async () => {
    await renderApp(routes, plansServer([]).client, "/plans");
    expect(await screen.findByText(FEED_MESSAGES.empty)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start a plan" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: /^Needs you/ })).toBeNull();
  });

  test("pull to refresh reads the ledger again and shows what changed", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/plans");
    await screen.findByRole("button", { name: LABELS.cape });
    server.state.plans = [food()];
    await refresh();
    await waitFor(() => expect(planRows()).toEqual([LABELS.food]));
    expect(screen.queryByRole("header", { name: /^Needs you/ })).toBeNull();
  });
});

describe("the feed on any phone and at any text size", () => {
  const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  /** The phone `width` points across with its text at `fontScale` (1 is 100%), as when it's turned or its settings change. */
  const phone = (width: number, fontScale: number) =>
    act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
  afterEach(() => act(async () => Dimensions.set(usual)));
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 80 } } });
  const PAD = 16; // the screen's padding, each side
  const WIDTHS = [320, 360, 393, 430];
  const SCALES = [1, 1.6, 2];

  const FAMILY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1";
  const RATES = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc2";
  const HOLIDAY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc3";
  /** As reported: a goal of R 1 234 567,00 with nothing in yet. */
  const family = () => mine(capePlan({ id: FAMILY, title: "Family Trip", targetMinor: 123456700, usedMinor: 0, remainingMinor: 123456700,
    askPerMemberMinor: null, askLeftMinor: null }), { groupId: TRIP, groupName: "Cape crew" });
  /** A long estimate, due in a year that isn't this one. */
  const rates = (amount = 9876543210) =>
    mine(resource({ id: RATES, title: "Rates and taxes", targetMinor: amount, remainingMinor: amount, estimated: true, dueOn: "2099-12-24" }));
  /** A budget till a date, over a long limit. */
  const holiday = () => mine(resource({ id: HOLIDAY, kind: "budget", title: "Holiday spending", claimedBy: null, targetMinor: 123456789,
    usedMinor: 200000000, remainingMinor: -76543211, budgetPeriod: "until", budgetEndsOn: "2099-03-31" }), { needsYou: false });
  const every = () => [...design(), family(), rates(), holiday()];
  const rowsOf = (plans: unknown[]) => {
    const feed = planFeed(plans as never, { money: { format: formatMoney }, today: localDay(new Date()) });
    return [...feed.needsYou, ...feed.onTrack];
  };

  /**
   * Where `row`'s figure is drawn (on the right as designed, under the subtitle, or below the whole line), and every word or
   * whole figure that would have to split there: wider than its room at `scale` and not kept whole on one line.
   */
  function placed(row: FeedRow, rowWidth: number, scale: number) {
    const button = screen.getByRole("button", { name: row.label });
    const words = within(button).getByTestId("feed-words");
    const place = within(button).queryByTestId("feed-below") ? "below" : within(words).queryByTestId("feed-figure") ? "under" : "beside";
    const note = row.note === null ? null : row.kind === "list" ? `${row.note} ›` : row.note;
    const amount = row.amount === null ? 0 : setWidth(row.amount, 16) * scale;
    const end = Math.min(rowWidth * 0.45, Math.max(amount, note === null ? 0 : setWidth(note, 14) * scale));
    const room = {
      beside: { words: rowWidth - 40 - 24 - end, figure: rowWidth * 0.45 },
      under: { words: rowWidth - 52, figure: rowWidth - 52 },
      below: { words: rowWidth - 52, figure: rowWidth },
    }[place];
    const texts = [
      { text: row.title, natural: unbroken(row.title, 16), room: room.words },
      { text: row.subtitle, natural: unbroken(row.subtitle, 14), room: place === "below" ? rowWidth : room.words },
      ...(row.amount === null ? [] : [{ text: row.amount, natural: setWidth(row.amount, 16), room: room.figure }]),
      ...(note === null ? [] : [{ text: note, natural: unbroken(note, 14), room: room.figure }]),
    ];
    const split = texts.filter(({ text, natural, room }) => {
      const kept = within(button).getByText(text).props;
      return natural * scale > room && !(kept.numberOfLines === 1 && kept.adjustsFontSizeToFit === true);
    }).map((t) => t.text);
    return { place, split };
  }

  test("320-430 points at 100%, 160% and 200%: every row's words and whole figures fit where they're put, compact as designed at 100%", async () => {
    const plans = every();
    const rows = rowsOf(plans);
    await phone(393, 1);
    await renderApp(routes, plansServer(plans).client, "/plans");
    await screen.findByRole("button", { name: LABELS.cape });
    for (const width of WIDTHS) {
      for (const scale of SCALES) {
        await phone(width, scale);
        for (const row of rows) {
          const { place, split } = placed(row, width - 2 * PAD, scale);
          expect({ width, scale, row: row.title, split }).toEqual({ width, scale, row: row.title, split: [] });
          if (scale === 1) expect({ width, row: row.title, place }).toEqual({ width, row: row.title, place: "beside" });
        }
        // The same rows, read out the same, in the ledger's order.
        expect(screen.getAllByRole("button").map((b) => b.props.accessibilityLabel).filter((l) => rows.some((r) => r.label === l))).toEqual(rows.map((r) => r.label));
      }
    }
  }, slow);

  test("as reported, 393 points at 160%: Family Trip's progress and figure go under its title, whole, and back beside at 100%", async () => {
    const [trip] = rowsOf([family()]);
    expect(trip!.subtitle).toBe(`${R(0)} of ${R(123456700)}`);
    await phone(393, 1);
    await renderApp(routes, plansServer([family(), rates()]).client, "/plans");
    await screen.findByRole("button", { name: trip!.label });
    expect(placed(trip!, 361, 1)).toEqual({ place: "beside", split: [] });

    await phone(393, 1.6);
    expect(placed(trip!, 361, 1.6)).toEqual({ place: "under", split: [] });
    for (const text of [trip!.subtitle, R(123456700), "To go"]) expect(screen.getByText(text).props.numberOfLines).toBeUndefined(); // full size, never cut
    await phone(393, 2);
    expect(placed(trip!, 361, 2).place).toBe("under");
    await phone(320, 2);
    expect(placed(trip!, 288, 2).place).toBe("under");
    // Rates' figure won't fit whole beside its tile at 320 points and 200%: it and its group take the whole row.
    const [bill] = rowsOf([rates()]);
    expect(placed(bill!, 288, 2)).toEqual({ place: "below", split: [] });
    expect(within(screen.getByRole("button", { name: bill!.label })).getByTestId("feed-below")).toBeTruthy();

    // Once measured, the row's own width decides, as on a tablet.
    await phone(393, 1.6);
    await fireEvent(screen.getByRole("button", { name: trip!.label }), "layout", layout(700));
    expect(placed(trip!, 700, 1.6).place).toBe("beside");
    await fireEvent(screen.getByRole("button", { name: trip!.label }), "layout", layout(361));
    expect(placed(trip!, 361, 1.6).place).toBe("under");
    await phone(430, 1);
    await fireEvent(screen.getByRole("button", { name: trip!.label }), "layout", layout(398));
    expect(placed(trip!, 398, 1)).toEqual({ place: "beside", split: [] });
  }, slow);

  test("a figure too long for even the whole row at 200% is kept whole on one line, smaller, its exact value read out", async () => {
    const plans = [rates(Number.MAX_SAFE_INTEGER)];
    const [bill] = rowsOf(plans);
    await phone(320, 2);
    await renderApp(routes, plansServer(plans).client, "/plans");
    expect(await screen.findByRole("button", { name: bill!.label })).toBeTruthy();
    expect(bill!.label).toContain(R(Number.MAX_SAFE_INTEGER));
    expect(placed(bill!, 288, 2)).toEqual({ place: "below", split: [] });
    expect(screen.getByText(R(Number.MAX_SAFE_INTEGER)).props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
    expect(screen.getByText("Claimed · Estimate · 24 Dec 2099").props.numberOfLines).toBeUndefined(); // words still wrap between them
    await phone(430, 1);
    expect(screen.getByText(R(Number.MAX_SAFE_INTEGER)).props.numberOfLines).toBeUndefined();
  });
});

describe("offline and errors", () => {
  test("saves a copy for this account only", async () => {
    await renderApp(routes, plansServer().client, "/plans");
    await screen.findByRole("button", { name: LABELS.cape });
    await waitFor(async () => expect((await readCache<unknown[]>(USER, PLANS_CACHE))?.data).toHaveLength(4));
    expect(await readCache("bob", PLANS_CACHE)).toBeNull();
  });

  test("no connection: the last copy, saying when it's from", async () => {
    await writeCache(USER, PLANS_CACHE, design());
    const server = plansServer();
    server.state.down = true;
    await renderApp(routes, server.client, "/plans");
    expect(await screen.findByText(/^Offline · last updated \d{2}:\d{2}$/)).toBeTruthy();
    expect(planRows()).toEqual([LABELS.cape, LABELS.shop, LABELS.power, LABELS.food]);

    server.state.down = false;
    await refresh();
    await waitFor(() => expect(screen.queryByText(/^Offline · last updated/)).toBeNull());
  });

  test("another account's copy is never shown; trying again once back online works", async () => {
    await writeCache("bob", PLANS_CACHE, design());
    const server = plansServer();
    server.state.down = true;
    await renderApp(routes, server.client, "/plans");
    expect(await screen.findByText(FEED_MESSAGES.offline)).toBeTruthy();
    expect(planRows()).toEqual([]);
    server.state.down = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
  });

  test("the ledger failing: why, with the last copy when there is one", async () => {
    const server = plansServer();
    server.state.status = 500;
    await renderApp(routes, server.client, "/plans");
    expect(await screen.findByText(FEED_MESSAGES.failed)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(planRows()).toEqual([]);

    await writeCache(USER, PLANS_CACHE, [food()]);
    await refresh();
    expect(await screen.findByRole("button", { name: LABELS.food })).toBeTruthy();
    expect(screen.getByText(FEED_MESSAGES.failed)).toBeTruthy();
  });
});

describe("opening plans", () => {
  test("a list opens right here, and Back to Plans comes back to a fresh feed", async () => {
    const server = plansServer();
    const { app } = await renderApp(routes, server.client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.shop }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: LABELS.cape })).toBeNull();
    expect(app.getPathname()).toBe("/plans");
    const before = server.reads();
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    await waitFor(() => expect(server.reads()).toBe(before + 1));
  });

  test("Android's back closes the list and stays on Plans", async () => {
    const { app } = await renderApp(routes, plansServer().client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.shop }));
    await screen.findByRole("checkbox", { name: "Milk" });
    await pressBack();
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Milk" })).toBeNull();
    expect(app.getPathname()).toBe("/plans");
  });

  test("a pot opens its details right here, and Back to Plans comes back to a fresh feed", async () => {
    const server = plansServer();
    const { app } = await renderApp(routes, server.client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(screen.getByText("Pot · Cape crew")).toBeTruthy();
    expect(screen.getByLabelText(`Cape Town trip, Open, ${R(720000)} of ${R(1200000)}, 60% funded`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add money" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: LABELS.cape })).toBeNull();
    expect(app.getPathname()).toBe("/plans");
    const before = server.reads();
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Cape Town trip" })).toBeNull();
    await waitFor(() => expect(server.reads()).toBe(before + 1));
  });

  test("a pot I keep and spent from: the feed and its details say the same 25% funded, with what's held apart", async () => {
    // R3000 put in toward R12000 and R500 of it spent, as the ledger answers both reads: R2500 held, R9000 to go.
    const kept = { custody: "holder" as const, holderId: ME, usedMinor: 250000, remainingMinor: 900000, askPerMemberMinor: null, askLeftMinor: null };
    const server = plansServer([cape(kept)]);
    server.state.cape = capePlan(kept);
    await renderApp(routes, server.client, "/plans");
    const row = `Cape Town trip, Cape crew, ${R(300000)} of ${R(1200000)} · ${R(250000)} held, 25% funded, ${R(900000)}, To go`;
    expect(await screen.findByRole("button", { name: row })).toBeTruthy();
    expect(screen.getByText(`${R(300000)} of ${R(1200000)} · ${R(250000)} held`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: row }));
    expect(await screen.findByLabelText(`Cape Town trip, Open, ${R(300000)} of ${R(1200000)}, 25% funded`)).toBeTruthy();
    expect(screen.getByLabelText(`In the pot: ${R(250000)}`)).toBeTruthy();
    expect(screen.getByLabelText(`To go: ${R(900000)}`)).toBeTruthy();
    expect(screen.getByText(`${R(50000)} spent from it still counts towards the goal. ${R(250000)} is held now.`)).toBeTruthy();
    expect(screen.queryByLabelText(/20% funded/)).toBeNull();
  });

  test("Android's back closes a plan's details and stays on Plans", async () => {
    const { app } = await renderApp(routes, plansServer().client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    await screen.findByRole("header", { name: "Cape Town trip" });
    await pressBack();
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Cape Town trip" })).toBeNull();
    expect(app.getPathname()).toBe("/plans");
  });

  test.each([
    ["a pot", LABELS.cape, TRIP, CAPE, () => screen.findByRole("header", { name: "Cape Town trip" })],
    ["a list", LABELS.shop, FLAT, SHOP, () => screen.findByRole("checkbox", { name: "Milk" })],
  ] as const)("History on %s opens that group's Activity on its Plans filter for that plan, and back is the same open plan", async (_, label, group, plan, inPlan) => {
    const server = plansServer();
    const { app } = await renderApp(routes, server.client, "/plans");
    expect(screen.queryByRole("button", { name: "History" })).toBeNull(); // not on the feed
    await fireEvent.press(await screen.findByRole("button", { name: label }));
    await inPlan();
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText(`Activity ${group} plans ${plan}`)).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${group}/activity`);
    await act(async () => router.back());
    expect(await inPlan()).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
  });

  test("without callbacks, a plan opens its details right here: the retired planning board is never opened for it", async () => {
    const { app } = await renderApp(routes, plansServer().client, "/board");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    expect(app.getPathname()).toBe("/board");
    expect(screen.queryByText(/^Editor /)).toBeNull();
  });

  test("a group's Start a plan deals the cards with that group chosen, once; another group's ID or a bad one chooses nothing", async () => {
    const server = plansServer();
    const { app } = await renderApp(routes, server.client, `/plans?start=${FLAT}`);
    expect(await screen.findByRole("header", { name: "What are we planning?" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Pot: Save up together" }));
    expect(await screen.findByRole("radio", { name: "17 Acacia Rd", selected: true })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(server.calls.filter((c) => c.method !== "GET")).toEqual([]); // nothing sent before it's reviewed and confirmed
    // Put away, they stay away: reading the feed again doesn't deal them again.
    await fireEvent(screen.getByTestId("sheet"), "requestClose");
    await fireEvent.press(screen.getByRole("button", { name: "Start a plan" }));
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
    await refresh();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
    await screen.unmount();

    await renderApp(routes, plansServer().client, `/plans?start=${TRIP}`); // not among my groups: nothing is chosen for me
    await fireEvent.press(await screen.findByRole("button", { name: "Pot: Save up together" }));
    expect(await screen.findByRole("radio", { name: "17 Acacia Rd", selected: false })).toBeTruthy();
    await screen.unmount();

    await renderApp(routes, plansServer().client, "/plans?start=not-a-group");
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
  });

  test("what details can't do hands over to the group's focused editor, by the plan's own IDs and month, and back is the same plan", async () => {
    const server = plansServer();
    // My own pledge on the pot: no native correction reverses a pledge, so it's handed over.
    server.state.cape = capePlan({ pledgedMinor: 5000 });
    server.state.capeActivity = [{ id: "eeeeeeee-eeee-4eee-8eee-000000000001", itemId: CAPE, action: "pledge", actorId: ME, amountMinor: 5000, date: "2026-12-02",
      sourceId: null, reversed: false, note: "", memberId: null, listItemId: null }];
    const { app } = await renderApp(routes, server.client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    await screen.findByRole("header", { name: "Cape Town trip" });
    expect(screen.queryByRole("button", { name: /^Stop monthly bills/ })).toBeNull(); // not a monthly bill
    await fireEvent.press(screen.getByRole("button", { name: /^Reverse an entry/ }));
    expect(await screen.findByText(`Editor ${TRIP} reverse ${CAPE} 2026-12`)).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${TRIP}/planning`);
    expect(server.calls.filter((c) => c.method !== "GET")).toEqual([]);
    await act(async () => router.back());
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("details and Start a plan go to the callbacks when given", async () => {
    await renderApp(routes, plansServer().client, "/callbacks");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    expect(opened).toHaveBeenCalledWith({ groupId: TRIP, planId: CAPE, kind: "pot" });
    await fireEvent.press(screen.getByRole("button", { name: "Start a plan" }));
    expect(started).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull(); // no cards here
    // A list still opens right here.
    await fireEvent.press(screen.getByRole("button", { name: LABELS.shop }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  test("Start a plan deals Kitty's cards right here, over the feed; Android's back puts them away and stays on Plans", async () => {
    const { app } = await renderApp(routes, plansServer().client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
    expect(await screen.findByRole("header", { name: "What are we planning?" })).toBeTruthy();
    for (const card of ["Pot: Save up together", "Budget: Keep spending in check", "Bill: Share something due", "List: Shop together"]) {
      expect(screen.getByRole("button", { name: card })).toBeTruthy();
    }
    expect(planRows()).toEqual([LABELS.cape, LABELS.shop, LABELS.power, LABELS.food]); // the feed stays underneath
    await fireEvent.press(screen.getByRole("button", { name: "Pot: Save up together" }));
    expect(await screen.findByRole("radio", { name: "17 Acacia Rd" })).toBeTruthy(); // my groups, from the ledger
    await fireEvent(screen.getByTestId("sheet"), "requestClose");
    await pressBack();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    // A row still opens as before.
    await fireEvent.press(screen.getByRole("button", { name: LABELS.shop }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
  });

  test("Start a plan with no groups yet: a new group is already chosen", async () => {
    const server = plansServer([]);
    server.state.groups = [];
    await renderApp(routes, server.client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
    await fireEvent.press(await screen.findByRole("button", { name: "List: Shop together" }));
    expect(await screen.findByRole("radio", { name: "New group", selected: true })).toBeTruthy();
    expect(screen.getByLabelText("Group name")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Table, Casual", checked: true })).toBeTruthy();
  });
});

describe("a target from Home", () => {
  test("a list opens once, and coming back doesn't open it again", async () => {
    await renderApp(routes, plansServer().client, `/plans?groupId=${FLAT}&planId=${SHOP}`);
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    await refresh();
    expect(screen.queryByRole("checkbox", { name: "Milk" })).toBeNull();
  });

  test("any other plan opens its details once, right here", async () => {
    const { app } = await renderApp(routes, plansServer().client, `/plans?groupId=${TRIP}&planId=${CAPE}`);
    expect(await screen.findByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    await refresh();
    expect(screen.queryByRole("header", { name: "Cape Town trip" })).toBeNull();
  });

  test("a plan no longer there is said, over the feed", async () => {
    await renderApp(routes, plansServer().client, `/plans?groupId=${FLAT}&planId=${GONE}`);
    expect(await screen.findByText(FEED_MESSAGES.missing)).toBeTruthy();
    expect(screen.getByRole("button", { name: LABELS.cape })).toBeTruthy();
  });

  test("the right plan in the wrong group isn't it", async () => {
    await renderApp(routes, plansServer().client, `/plans?groupId=${TRIP}&planId=${SHOP}`);
    expect(await screen.findByText(FEED_MESSAGES.missing)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Milk" })).toBeNull();
  });
});

describe("Home's Next up", () => {
  test("what needs me from the same feed, in order; pressing one opens it on Plans", async () => {
    const { app } = await renderApp(routes, plansServer().client, "/home");
    expect(await screen.findByRole("header", { name: "Next up" })).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.props.accessibilityLabel)).toEqual([
      `Cape Town trip, Cape crew, Your part left, ${R(240000)}`,
      "Shopping, 17 Acacia Rd, Open list, 6 items",
      `Electricity, 17 Acacia Rd, Claimed, ${R(124000)}`,
    ]);
    await fireEvent.press(screen.getByRole("button", { name: "Shopping, 17 Acacia Rd, Open list, 6 items" }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("nothing needs me: nothing shown", async () => {
    const server = plansServer([food()]);
    await renderApp(routes, server.client, "/home");
    await waitFor(() => expect(server.reads()).toBe(1));
    await act(async () => {});
    expect(screen.queryByText("Next up")).toBeNull();
  });

  test("offline: from the same copy on the phone", async () => {
    await writeCache(USER, PLANS_CACHE, [power()]);
    const server = plansServer();
    server.state.down = true;
    await renderApp(routes, server.client, "/home");
    expect(await screen.findByRole("button", { name: `Electricity, 17 Acacia Rd, Claimed, ${R(124000)}` })).toBeTruthy();
  });
});

describe("reactions", () => {
  let n = 0;
  const op = () => `eeeeeeee-eeee-4eee-8eee-${String(++n).padStart(12, "0")}`;
  const contribution = (over: Partial<Extract<SaveSignal, { action: "contribution" }>> = {}): SaveSignal => ({
    action: "contribution", user: USER, groupId: TRIP, operationId: op(), currency: "ZAR", amountMinor: 180000,
    plan: capePlan({ usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 }), ...over,
  });
  const confirm = (signal: SaveSignal) => act(async () => void queue.confirm(signal));
  /** The account's goal marks on the phone, once the claim in flight has written them. */
  const marksOf = async (user: string) => {
    for (let i = 0; i < 20; i++) {
      const marks = await readJson<string[]>(`kitty:${user}:plan-moments`);
      if (marks) return marks;
      await act(async () => {});
    }
    return null;
  };
  const drawn = `Cape Town trip, Cape crew, ${R(900000)} of ${R(1200000)}, 75% funded, ${R(60000)}, Your part left`;

  test("a contribution: the pencil draws the new part, the ledger's figures show at once, and Kitty comes back", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r)); // the read after the save waits

    const signal = contribution();
    await confirm(signal);
    expect(screen.getByTestId("pot-bar-drawing")).toBeTruthy();
    expect(screen.getByTestId("pot-bar-new")).toBeTruthy();
    expect(screen.getByTestId("pencil-kitty")).toBeTruthy();
    expect(screen.getByTestId("header-kitty-away")).toBeTruthy();
    expect(screen.getByRole("button", { name: drawn })).toBeTruthy(); // never hidden behind the drawing
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`]);
    // The coin drops into the pot's bowl and its fill rises: a picture in the tile, apart from the figures, never read out.
    expect(screen.getByTestId("coin-drop", hidden)).toBeTruthy();
    expect(screen.getByTestId("bowl-fill", hidden)).toBeTruthy();
    expect(screen.queryByTestId("coin-drop")).toBeNull();
    expect(screen.getByText(R(60000))).toBeTruthy(); // the ledger's new figure, as text, at once
    expect(screen.queryByTestId("fish-confetti", hidden)).toBeNull(); // not its goal
    expect(tap).toHaveBeenCalledTimes(1); // one light haptic for the confirmed save

    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 4000 });
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect(screen.queryByTestId("coin-drop", hidden)).toBeNull();
    expect(screen.getByTestId("pot-bar")).toBeTruthy();

    server.state.plans = [cape({ usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 })];
    await act(async () => release());
    server.state.hold = null;
    await refresh();
    await waitFor(() => expect(planRows()).toEqual([drawn]));
    expect(screen.queryByTestId("pencil-kitty")).toBeNull(); // a refresh never replays it
    await confirm(signal); // nor does its reply reported again
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect(announced).toHaveLength(1);
    expect(tap).toHaveBeenCalledTimes(1);
  }, slow);

  test("animations removed: nothing moves, the bar is just full, and reaching the goal takes Kitty's glasses off a moment", async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    await act(async () => {});
    const full = { usedMinor: 1200000, remainingMinor: 0, askLeftMinor: 0 };
    server.state.plans = [cape(full), shop(), power(), food()]; // saved on the ledger
    await confirm(contribution({ amountMinor: 480000, plan: capePlan(full) }));
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect(screen.queryByTestId("pot-bar-drawing")).toBeNull();
    expect(screen.getByTestId("pot-bar")).toBeTruthy();
    expect(screen.getByTestId("header-kitty-cheering")).toBeTruthy();
    expect(screen.getByRole("button", { name: `Cape Town trip, Cape crew, ${R(1200000)} of ${R(1200000)}, 100% funded, ${R(1200000)}, Goal reached` })).toBeTruthy();
    expect(announced).toEqual([`${R(480000)} added · Cape Town trip reached its goal.`]);
    // No coin dropping and no confetti: the end state only. The goal is still marked, so it never throws confetti later.
    expect(screen.queryByTestId("coin-drop", hidden)).toBeNull();
    expect(await marksOf("test-user")).toEqual([`${TRIP}:${CAPE}`]);
    expect(screen.queryByTestId("fish-confetti", hidden)).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1); // a haptic isn't motion
    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 3000 });
  }, slow);

  test("reaching a pot's goal throws fish confetti once, ever: not for its retried answer, a second crossing, or after a restart", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    const full = { usedMinor: 1200000, remainingMinor: 0, askLeftMinor: 0 };
    server.state.plans = [cape(full), shop(), power(), food()];
    const reach = contribution({ amountMinor: 480000, plan: capePlan(full) });
    await confirm(reach);
    expect(await screen.findByTestId("fish-confetti", hidden)).toBeTruthy();
    expect(screen.queryByTestId("fish-confetti")).toBeNull(); // a picture only
    expect(await readJson("kitty:test-user:plan-moments")).toEqual([`${TRIP}:${CAPE}`]); // the pot's IDs, nothing else
    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 4000 });
    expect(screen.queryByTestId("fish-confetti", hidden)).toBeNull();

    await confirm(reach); // its answer reported again: nothing at all
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    // Below the goal after a refund, then crossing it again: the pencil and glasses-off Kitty, but no confetti.
    await confirm(contribution({ amountMinor: 1000, plan: capePlan(full) }));
    expect(screen.getByTestId("pencil-kitty")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByTestId("fish-confetti", hidden)).toBeNull();
    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 4000 });
    expect(tap).toHaveBeenCalledTimes(2);
    await screen.unmount();

    // Opened again later: the mark is still on the phone.
    await renderApp(routes, plansServer([cape(full)]).client, "/reacting");
    await screen.findByRole("button", { name: /^Cape Town trip, / });
    await confirm(contribution({ amountMinor: 2000, plan: capePlan(full) }));
    expect(screen.getByTestId("pencil-kitty")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByTestId("fish-confetti", hidden)).toBeNull();
  }, slow);

  test("goal marks are per account: another account's mark on this phone doesn't stop mine", async () => {
    await writeJson("kitty:bob:plan-moments", [`${TRIP}:${CAPE}`]);
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    const full = { usedMinor: 1200000, remainingMinor: 0, askLeftMinor: 0 };
    await confirm(contribution({ amountMinor: 480000, plan: capePlan(full) }));
    expect(await screen.findByTestId("fish-confetti", hidden)).toBeTruthy();
    expect(await readJson("kitty:bob:plan-moments")).toEqual([`${TRIP}:${CAPE}`]);
  }, slow);

  test("a save confirmed while another page is over the feed plays once back on it, never out of sight", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    await act(async () => router.push(`/groups/${TRIP}/activity`));
    expect(await screen.findByText(`Activity ${TRIP} - -`)).toBeTruthy();
    server.state.plans = [cape({ usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 }), shop(), power(), food()];
    await confirm(contribution());
    await act(async () => {});
    expect(screen.queryByTestId("pencil-kitty", hidden)).toBeNull();
    expect(announced).toEqual([]);
    expect(tap).not.toHaveBeenCalled();

    await act(async () => router.back());
    expect(await screen.findByTestId("pencil-kitty")).toBeTruthy();
    expect(screen.getByRole("button", { name: drawn })).toBeTruthy();
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`]);
    expect(tap).toHaveBeenCalledTimes(1);
  }, slow);

  test("another account's save never plays here", async () => {
    await renderApp(routes, plansServer().client, "/reacting");
    await screen.findByRole("button", { name: LABELS.cape });
    await confirm(contribution({ user: "bob" }));
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect(announced).toEqual([]);
    expect(screen.getByRole("button", { name: LABELS.cape })).toBeTruthy(); // bob's figures never shown either
    expect(tap).not.toHaveBeenCalled();
  });

  test("a bill paid in full gets its PAID stamp on its bell, never over its amount", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.power });
    const paid = resource({ usedMinor: 124000, remainingMinor: 0 });
    server.state.plans = [cape(), shop(), mine(paid), food()];
    await confirm({ action: "payment", user: USER, groupId: FLAT, operationId: op(), plan: paid });
    expect(screen.getByTestId("paid-stamp", hidden)).toBeTruthy();
    expect(screen.queryByTestId("paid-stamp")).toBeNull(); // a picture: the row says Paid
    expect(screen.getByRole("button", { name: `Electricity, 17 Acacia Rd, ${R(124000)}, Paid` })).toBeTruthy();
    expect(screen.getByTestId("header-kitty")).toBeTruthy(); // the bill's own moment: Kitty stays up top
    expect(screen.queryByTestId("torn-stub", hidden)).toBeNull();
    expect(announced).toEqual(["Electricity is paid."]);
    expect(tap).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("paid-stamp", hidden)).toBeNull(), { timeout: 3000 });
  }, slow);

  test("part of a bill paid: its bell rings once and a torn stub shows; no stamp, and the ledger's figures at once", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.power });
    const part = resource({ usedMinor: 24000, remainingMinor: 100000 });
    server.state.plans = [cape(), shop(), mine(part), food()];
    await confirm({ action: "payment", user: USER, groupId: FLAT, operationId: op(), plan: part });
    expect(screen.getByTestId("bell-ringing", hidden)).toBeTruthy();
    expect(screen.getByTestId("torn-stub", hidden)).toBeTruthy();
    expect(screen.queryByTestId("paid-stamp", hidden)).toBeNull();
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect(screen.getByRole("button", { name: `Electricity, 17 Acacia Rd, ${R(100000)}, Claimed` })).toBeTruthy();
    expect(announced).toEqual(["Payment recorded on Electricity."]);
    expect(tap).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("torn-stub", hidden)).toBeNull(), { timeout: 3000 });
    expect(screen.queryByTestId("bell-ringing", hidden)).toBeNull();
  }, slow);

  test("animations removed: the bell doesn't swing, the stub and the stamp are just there a moment", async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await screen.findByRole("button", { name: LABELS.power });
    await act(async () => {});
    const part = resource({ usedMinor: 24000, remainingMinor: 100000 });
    await confirm({ action: "payment", user: USER, groupId: FLAT, operationId: op(), plan: part });
    expect(screen.queryByTestId("bell-ringing", hidden)).toBeNull();
    expect(screen.getByTestId("bell-still", hidden)).toBeTruthy();
    expect(screen.getByTestId("torn-stub", hidden)).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("torn-stub", hidden)).toBeNull(), { timeout: 3000 });

    const paid = resource({ usedMinor: 124000, remainingMinor: 0 });
    await confirm({ action: "payment", user: USER, groupId: FLAT, operationId: op(), plan: paid });
    expect(screen.getByTestId("paid-stamp", hidden)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(2);
  }, slow);

  test("a budget at 90% spent has Kitty peeking over its tin; over its limit, covering its eyes; under 90%, nothing", async () => {
    const budget = (used: number, remaining: number, id = FOOD, title = "Groceries") =>
      mine(resource({ id, kind: "budget", title, claimedBy: null, targetMinor: 300000, usedMinor: used, remainingMinor: remaining, budgetPeriod: "monthly" }), { needsYou: false });
    const RENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
    const OUT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6";
    const server = plansServer([budget(210000, 90000), budget(270000, 30000, RENT, "Rent"), budget(330000, -30000, OUT, "Eating out")]);
    await renderApp(routes, server.client, "/plans");
    expect(await screen.findByRole("button", { name: `Rent, 17 Acacia Rd · This month, ${R(30000)}, Left of ${R(300000)}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Eating out, 17 Acacia Rd · This month, ${R(30000)}, Over ${R(300000)}` })).toBeTruthy();
    expect(screen.getAllByTestId("budget-peek", hidden)).toHaveLength(1);
    expect(screen.getAllByTestId("budget-cover", hidden)).toHaveLength(1);
    expect(screen.queryByTestId(/^budget-/)).toBeNull(); // pictures only: the rows say how much
    expect(tap).not.toHaveBeenCalled(); // a state, not a moment
  });

  test("money added in a pot's details: nothing on the tap or review; the pencil draws it once back on the feed, once", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    await fireEvent.press(await screen.findByRole("button", { name: "Add money" }));
    await fireEvent.changeText(screen.getByLabelText("Amount to add"), "1800");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    const heading = `Add ${R(180000)} to Cape Town trip`;
    await fireEvent.press(await screen.findByRole("button", { name: `Confirm: ${heading}` }));
    expect(await screen.findByText(`Saved: ${heading}.`)).toBeTruthy();
    expect(server.state.cape.usedMinor).toBe(900000);
    expect(announced).toEqual([]); // waits for the feed
    expect(queue.has(USER)).toBe(true);

    server.state.plans = [cape({ usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 }), shop(), power(), food()];
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByTestId("pencil-kitty")).toBeTruthy();
    expect(screen.getByTestId("pot-bar-new")).toBeTruthy();
    expect(screen.getByTestId("header-kitty-away")).toBeTruthy();
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`]);
    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 4000 });
    await waitFor(() => expect(planRows()).toContain(drawn));
    await refresh();
    expect(screen.queryByTestId("pencil-kitty")).toBeNull(); // a refresh never replays it
    expect(announced).toHaveLength(1);
    expect(tap).toHaveBeenCalledTimes(1); // with the moment, not on the tap or the review
  }, slow);

  test("money added in a pot's details that the ledger refused as stale: no moment, no haptic, back on the feed", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.cape }));
    await fireEvent.press(await screen.findByRole("button", { name: "Add money" }));
    await fireEvent.changeText(screen.getByLabelText("Amount to add"), "1800");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    server.state.capeVersion = 9; // someone else changed the pot meanwhile
    await fireEvent.press(await screen.findByRole("button", { name: `Confirm: Add ${R(180000)} to Cape Town trip` }));
    await waitFor(() => expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(server.state.cape.usedMinor).toBe(720000);
    expect(queue.has(USER)).toBe(false);
    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByRole("button", { name: LABELS.cape })).toBeTruthy();
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect(screen.queryByTestId("coin-drop", hidden)).toBeNull();
    expect(announced).toEqual([]);
    expect(tap).not.toHaveBeenCalled();
  }, slow);

  test("added to a list while it's open: Kitty scribbles once back on the feed, then returns to the header", async () => {
    const server = plansServer();
    await renderApp(routes, server.client, "/reacting");
    await fireEvent.press(await screen.findByRole("button", { name: LABELS.shop }));
    await screen.findByRole("checkbox", { name: "Milk" });
    const added = shopPlan({ itemCount: 10, itemsLeft: 7 });
    server.state.plans = [cape(), mine(added), power(), food()];
    await confirm({ action: "list-add", user: USER, groupId: FLAT, operationId: op(), plan: added });
    expect(announced).toEqual([]); // waits for the feed

    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    expect(await screen.findByTestId("list-scribble")).toBeTruthy();
    expect(screen.getByTestId("header-kitty-away")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shopping, 17 Acacia Rd, 7 items, Open list" })).toBeTruthy();
    expect(announced).toEqual(["Added to Shopping."]);
    await waitFor(() => expect(screen.getByTestId("header-kitty")).toBeTruthy(), { timeout: 3000 });
    expect(screen.queryByTestId("list-scribble")).toBeNull();
  }, slow);
});
