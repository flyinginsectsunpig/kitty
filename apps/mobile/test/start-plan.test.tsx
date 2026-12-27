import { formatMoney } from "@kitty/money";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo, BackHandler, Dimensions, Share, StyleSheet, Text } from "react-native";
import Plans from "../src/app/(app)/(tabs)/plans";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Members from "../src/app/(app)/groups/[id]/members";
import { PEOPLE_MESSAGES, peopleLabel } from "../src/plans/PlanPeople";
import { PlansScreen } from "../src/plans/PlansScreen";
import { unbroken } from "../src/plans/planTextFit";
import {
  ASK_NOTE, CATEGORY_HINT, categoryName, countingNote, ESTIMATE_NOTE, MESSAGES, MONTHLY_NOTE, PLAN_CATEGORIES, type PlanCategory, type StartKind,
} from "../src/plans/startPlanModel";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

// Start a plan on the real Plans tab: Kitty's cards, the sheet, the summary and the ledger's answer, over the real typed
// plan client and startGroup against a fake ledger that keeps Idempotency-Keys and board versions as Kitty.Ledger does.

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
// The moment's one light haptic (modules/kitty-moment): its native edge, recorded.
jest.mock("../modules/kitty-moment", () => ({ lightTap: jest.fn() }));
const tap = (jest.requireMock("../modules/kitty-moment") as { lightTap: jest.Mock }).lightTap;

const network = jest.requireMock("expo-network");
let networkListeners: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void)[] = [];

const FLAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const HOME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const ME = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const R = (minor: number) => formatMoney(minor, "ZAR");
const EUR = (minor: number) => formatMoney(minor, "EUR");
/** Whitespace as the queries normalize it: the amount's no-break space is a plain one. */
const plain = (text: string) => text.replace(/\s+/g, " ").trim();
const slow = 15_000;
const CARD_NAMES = ["Pot: Save up together", "Budget: Keep spending in check", "Bill: Share something due", "List: Shop together"];
const hidden = { includeHiddenElements: true };

type Answer = { status: number; body?: unknown };
type Info = { name: string; baseCurrency: string; kind: string };
type Board = { version: number; currency: string; plans: Map<string, any> };

/** As the ledger makes it: a new pot is a collection kept by its creator, and an ask is all left, as nothing is in yet. */
const resource = (body: any) => ({
  id: body.id, kind: body.kind, title: String(body.title).trim(), category: body.category ?? "other", targetMinor: body.targetMinor ?? null, usedMinor: 0,
  remainingMinor: body.targetMinor ?? null, dueOn: body.dueOn ?? null, monthly: body.monthly, estimated: body.estimated, claimedBy: null,
  holderId: body.kind === "pot" ? ME : null, closed: false, custody: body.kind === "pot" ? "holder" : null, pledgedMinor: 0,
  askPerMemberMinor: body.askPerMemberMinor ?? null, askLeftMinor: body.askPerMemberMinor ?? null, budgetPeriod: body.budgetPeriod ?? null, budgetEndsOn: body.budgetEndsOn ?? null, itemCount: body.kind === "list" ? 0 : null,
  itemsLeft: body.kind === "list" ? 0 : null,
});

/**
 * My groups (Flat 4, casual; 17 Acacia Rd, a household), their boards, and what Start a plan sends. A write keyed as before
 * replays its stored answer; a plan at another version is 409 plan_changed; `member` false is being removed from every
 * group; `drop` loses the next write before ("before") or after ("after") it lands; `answer` scripts the next write's reply;
 * `hold` keeps writes waiting. `people` lists a group's members (just me unless set), and a name added on its People page
 * joins them; `feed` is /me/plans; `seed` puts a plan on a group's board.
 */
function startServer() {
  const state = {
    groups: [
      { id: FLAT, name: "Flat 4", baseCurrency: "ZAR", memberCount: 2, myNet: [], createdAt: "2026-01-01T00:00:00Z", colour: null, kind: "casual", coordinatorMemberId: null },
      { id: HOME, name: "17 Acacia Rd", baseCurrency: "ZAR", memberCount: 2, myNet: [], createdAt: "2026-01-01T00:00:00Z", colour: null, kind: "household", coordinatorMemberId: null },
    ] as unknown[],
    info: new Map<string, Info>([[FLAT, { name: "Flat 4", baseCurrency: "ZAR", kind: "casual" }], [HOME, { name: "17 Acacia Rd", baseCurrency: "ZAR", kind: "household" }]]),
    boards: new Map<string, Board>([[FLAT, { version: 4, currency: "ZAR", plans: new Map() }], [HOME, { version: 9, currency: "ZAR", plans: new Map() }]]),
    member: true,
    drop: null as "before" | "after" | null,
    answer: null as Answer | null,
    hold: null as Promise<void> | null,
    seen: new Map<string, Answer & { request: string }>(),
    applied: [] as any[],
    people: new Map<string, unknown[]>(),
    feed: [] as unknown[],
  };
  const routes: Record<string, Handler> = {};
  const gone = () => json(404, { status: 404, title: "not_found", code: "not_found" });
  const alice = { id: ME, displayName: "Alice", userId: ME, isPlaceholder: false, paymentDetails: null };
  const groupDto = (id: string) => {
    const g = state.info.get(id)!;
    return { id, name: g.name, baseCurrency: g.baseCurrency, colour: null, kind: g.kind, coordinatorMemberId: null, members: [...(state.people.get(id) ?? [alice])] };
  };
  const detail = (groupId: string, planId: string) => {
    const board = state.boards.get(groupId)!;
    const plan = board.plans.get(planId);
    return { version: board.version, currency: board.currency, month: "2026-12", meId: ME, missingRates: 0, activity: [], plan, items: plan.kind === "list" ? [] : null };
  };

  async function keyed(req: Request, run: (body: any) => Answer): Promise<Response> {
    const key = req.headers.get("Idempotency-Key") ?? "";
    const text = await req.text();
    if (state.hold) await state.hold;
    if (state.drop === "before") {
      state.drop = null;
      throw new TypeError("Network request failed");
    }
    if (state.answer) {
      const scripted = state.answer;
      state.answer = null;
      return json(scripted.status, scripted.body);
    }
    const seen = state.seen.get(key);
    const result = seen ? (seen.request === text ? seen : { request: text, status: 422, body: { code: "idempotency_key_reused" } }) : { request: text, ...run(JSON.parse(text)) };
    if (!seen) state.seen.set(key, result);
    if (state.drop === "after") {
      state.drop = null;
      throw new TypeError("Network request failed");
    }
    return json(result.status, result.body);
  }

  function servePlan(groupId: string, planId: string) {
    routes[`GET /groups/${groupId}/plans/${planId}`] = async () => (state.member ? json(200, detail(groupId, planId)) : gone());
  }

  function serveGroup(groupId: string) {
    routes[`GET /groups/${groupId}`] = async () => (state.member ? json(200, groupDto(groupId)) : gone());
    routes[`GET /groups/${groupId}/plans`] = async () => {
      if (!state.member) return gone();
      const board = state.boards.get(groupId)!;
      return json(200, { version: board.version, currency: board.currency, month: "2026-12", household: false, coordinatorId: null, meId: ME,
        plans: [...board.plans.values()], missingRates: 0 });
    };
    routes[`POST /groups/${groupId}/plans`] = (req) =>
      keyed(req, (body) => {
        if (!state.member) return { status: 404, body: { code: "not_found" } };
        const board = state.boards.get(groupId)!;
        if (body.version !== board.version || board.plans.has(body.id)) return { status: 409, body: { status: 409, title: "plan_changed", code: "plan_changed" } };
        board.version += 1;
        board.plans.set(body.id, resource(body));
        servePlan(groupId, body.id);
        state.applied.push(body);
        return { status: 201, body: detail(groupId, body.id) };
      });
    // The People page's Add by name: someone not on Kitty yet joins the group.
    routes[`POST /groups/${groupId}/members`] = (req) =>
      keyed(req, (body) => {
        const person = { id: `eeeeeeee-eeee-4eee-8eee-${String(state.seen.size).padStart(12, "0")}`, displayName: body.displayName, userId: null, isPlaceholder: true, paymentDetails: null };
        state.people.set(groupId, [...(state.people.get(groupId) ?? [alice]), person]);
        return { status: 201, body: person };
      });
  }

  routes["GET /me"] = async () => json(200, { id: ME, displayName: "Alice", email: null });
  routes["GET /me/plans"] = async () => json(200, state.feed);
  routes["GET /groups"] = async () => json(200, state.groups);
  routes["POST /groups/with-plan"] = (req) =>
    keyed(req, ({ group, plan }) => {
      if (state.boards.has(group.id)) return { status: 409, body: { status: 409, title: "already_exists", code: "already_exists" } };
      state.boards.set(group.id, { version: 1, currency: group.baseCurrency, plans: new Map([[plan.id, resource(plan)]]) });
      state.info.set(group.id, { name: group.name, baseCurrency: group.baseCurrency, kind: group.kind ?? "casual" });
      serveGroup(group.id);
      servePlan(group.id, plan.id);
      state.applied.push({ group, plan });
      return { status: 201, body: { group: groupDto(group.id), plan: detail(group.id, plan.id) } };
    });
  serveGroup(FLAT);
  serveGroup(HOME);

  const ledger = fakeLedger(routes);
  return {
    ...ledger,
    state,
    seed(groupId: string, body: any) {
      const plan = resource(body);
      state.boards.get(groupId)!.plans.set(plan.id, plan);
      servePlan(groupId, plan.id);
      return plan;
    },
    posts: () => ledger.calls.filter((c) => c.method === "POST"),
    reads: (path: string) => ledger.calls.filter((c) => c.method === "GET" && c.path === path).length,
  };
}

const started = jest.fn();
const routes = {
  "(app)/(tabs)/plans": Plans,
  "(app)/board": () => <PlansScreen />,
  "(app)/callbacks": () => <PlansScreen onStartPlan={started} />,
  "(app)/groups/[id]/planning": () => <Text>Planning board</Text>,
};

let announced: string[];
let backs: Parameters<typeof BackHandler.addEventListener>[1][];
beforeEach(() => {
  announced = [];
  backs = [];
  started.mockReset();
  networkListeners = [];
  tap.mockReset();
  network.addNetworkStateListener.mockImplementation((cb: (typeof networkListeners)[number]) => {
    networkListeners.push(cb);
    return { remove: () => void (networkListeners = networkListeners.filter((l) => l !== cb)) };
  });
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  // Android's back button, as React Native runs it: the newest listener first, until one handles it.
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    backs.push(handler);
    return { remove: () => void (backs = backs.filter((h) => h !== handler)) };
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  network.addNetworkStateListener.mockImplementation(() => ({ remove: () => {} }));
});

const pressBack = () =>
  act(async () => {
    for (const handler of [...backs].reverse()) if (handler({} as never)) return;
  });
/** Android's back while the sheet is up: React Native hands it to the sheet's Modal. */
const backOnSheet = () => fireEvent(screen.getByTestId("sheet"), "requestClose");
const connection = (up: boolean) => act(async () => networkListeners.forEach((l) => l({ isConnected: up, isInternetReachable: up })));
const cards = () => screen.getAllByRole("button", hidden).map((b) => String(b.props.accessibilityLabel)).filter((l) => CARD_NAMES.includes(l));
/** A card's place in the fan as drawn: its opacity and transforms (lift as dealt, raise when picked, turn). */
const cardStyle = (kind: string) => StyleSheet.flatten(screen.getByTestId(`card-${kind}`, hidden).props.style) as { opacity: number; transform: any[] };

async function openCards() {
  await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
  await screen.findByRole("header", { name: "What are we planning?" });
}

/** The category each test's person picks for its kind of plan, unless a test picks another. */
const PICKED: Record<StartKind, PlanCategory> = { pot: "transport", budget: "groceries", bill: "utilities", list: "groceries" };
const kindOf = (card: string) => card.split(":")[0]!.toLowerCase() as StartKind;
/** The summary's category lines, as read out: what it is, and what that does to the budgets. */
const counted = (kind: StartKind, category = PICKED[kind], period: "monthly" | "until" = "monthly") =>
  `Category: ${categoryName(category)}. ${countingNote(kind, category, period)}.`;
/** The summary's last line when it has an amount, read out with the rest: the currency it's in. */
const inCurrency = (code = "ZAR") => ` In ${code}, the group's currency.`;

/**
 * Picks a card and fills in its sheet: the name, then the group (by its name, or "New group"), then its category (the
 * kind's usual pick, another, or none when null), then anything else.
 */
async function fill(card: string, name: string, group: string | null, more: (() => Promise<void>) | null = null, category: PlanCategory | null = PICKED[kindOf(card)]) {
  await fireEvent.press(screen.getByRole("button", { name: card, ...hidden }));
  await fireEvent.changeText(await screen.findByLabelText("Name"), name);
  if (group !== null) await fireEvent.press(await screen.findByRole("radio", { name: group }));
  if (category !== null) await fireEvent.press(screen.getByRole("radio", { name: categoryName(category) }));
  if (more) await more();
}

const review = () => fireEvent.press(screen.getByRole("button", { name: "Review the plan" }));

describe("Kitty's cards", () => {
  test("four cards dealt in a slight fan; the picked one is raised; Android's back puts the sheet, then the cards, away", async () => {
    const { app } = await renderApp(routes, startServer().client, "/plans");
    await openCards();
    expect(screen.getByRole("button", { name: "Start a plan", expanded: true })).toBeTruthy();
    expect(cards()).toEqual(CARD_NAMES);
    expect(screen.getByTestId("header-kitty-away")).toBeTruthy(); // Kitty's come down to deal
    expect(screen.getByTestId("dealer-kitty", hidden).props.accessibilityElementsHidden).toBe(true);

    await fireEvent.press(screen.getByRole("button", { name: "Pot: Save up together" }));
    expect(await screen.findByRole("header", { name: "New pot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pot: Save up together", selected: true, ...hidden })).toBeTruthy();
    expect(cardStyle("pot").transform[1].translateY).toBe(-16);
    expect(cardStyle("bill").transform[1].translateY).toBe(0);

    await backOnSheet();
    expect(screen.queryByRole("header", { name: "New pot" })).toBeNull();
    expect(screen.getByRole("header", { name: "What are we planning?" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Bill: Share something due" }));
    expect(await screen.findByRole("header", { name: "New bill" })).toBeTruthy();
    await pressBack(); // the same, should the back button reach the screen
    expect(screen.queryByRole("header", { name: "New bill" })).toBeNull();

    await pressBack();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start a plan", expanded: false })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
  });

  test("animations removed: dealt at once, already in their slight fan; a plan dealt to its group still opens", async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    await renderApp(routes, startServer().client, "/plans");
    await act(async () => {});
    await openCards();
    const fan = ["pot", "budget", "bill", "list"].map((k) => {
      const { opacity, transform } = cardStyle(k);
      return { k, opacity, y: transform[0].translateY, turn: transform[2].rotate };
    });
    expect(fan).toEqual([
      { k: "pot", opacity: 1, y: 14, turn: "-12deg" },
      { k: "budget", opacity: 1, y: 3, turn: "-4deg" },
      { k: "bill", opacity: 1, y: 3, turn: "4deg" },
      { k: "list", opacity: 1, y: 14, turn: "12deg" },
    ]);

    await fill("List: Shop together", "Saturday shop", "Flat 4");
    await review();
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Saturday shop in Flat 4" }));
    expect(await screen.findByTestId("plan-dealt")).toBeTruthy();
    expect(await screen.findByText("Nothing on this list yet.", undefined, { timeout: 3000 })).toBeTruthy();
  }, slow);

  test("at large text and on a narrow phone: each card grows rather than cut its name, and the fan wraps", async () => {
    await renderApp(routes, startServer().client, "/plans");
    await openCards();
    for (const name of CARD_NAMES) {
      const { width, minWidth } = StyleSheet.flatten(screen.getByRole("button", { name }).props.style);
      expect([width, minWidth]).toEqual([undefined, 76]);
    }
    for (const name of ["Pot", "Budget", "Bill", "List"]) expect(screen.getByText(name).props.numberOfLines).toBeUndefined();
    expect(StyleSheet.flatten(screen.getByTestId("plan-dealer").props.style).flexWrap).toBe("wrap");
  });

  test("Start a plan still goes to the callback when given, with no cards", async () => {
    await renderApp(routes, startServer().client, "/callbacks");
    await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
    expect(started).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
  });
});

describe("an existing group", () => {
  test("the sheet, a summary to confirm, one create at the board's version; then dealt to its Table and opened", async () => {
    const server = startServer();
    const { app } = await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Weekend away", "Flat 4", async () => {
      expect(screen.getByText("Target (optional) · ZAR")).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Target (optional)"), "1500");
    });
    await review();
    expect(await screen.findByLabelText(plain(`Check before starting: Pot · Weekend away. Target ${R(150000)}. ${counted("pot")} In Flat 4 (ZAR).${inCurrency()}`))).toBeTruthy();
    expect(server.reads(`/groups/${FLAT}/plans`)).toBe(1); // the board's version, read just now
    expect(server.posts()).toHaveLength(0); // nothing sent before it's confirmed
    expect(screen.queryByTestId(/^dealt-/, hidden)).toBeNull(); // nor dealt
    expect(tap).not.toHaveBeenCalled();
    const feedReads = server.reads("/me/plans");

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Weekend away in Flat 4" }));
    const dealt = await screen.findByTestId("plan-dealt");
    expect(dealt.props.accessibilityLabel).toBe("Pot Weekend away dealt to the Table, Flat 4. Opening it.");
    expect(announced).toEqual(["Pot started: Weekend away, in Flat 4."]);
    // Only now, once the ledger confirmed it: the chosen card's own shape is dealt, with one light haptic.
    expect(screen.getByTestId("dealt-pot", hidden)).toBeTruthy();
    expect(screen.queryByTestId(/^dealt-(budget|bill|list)$/, hidden)).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);

    expect(await screen.findByRole("header", { name: "Weekend away" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    const [post] = server.posts();
    expect(post!.path).toBe(`/groups/${FLAT}/plans`);
    expect(post!.body).toEqual({
      kind: "pot", title: "Weekend away", category: "transport", targetMinor: 150000, dueOn: null, monthly: false, estimated: false, version: 4, id: post!.body.id,
    });
    expect(post!.headers.get("Idempotency-Key")).toBe(post!.body.id);
    expect(server.posts()).toHaveLength(1);
    expect(server.state.applied).toHaveLength(1);
    await waitFor(() => expect(server.reads("/me/plans")).toBeGreaterThan(feedReads)); // read again for it
  }, slow);

  test("a monthly budget in a household, on a Plans screen without callbacks: dealt to the Fridge, then its details right there", async () => {
    const server = startServer();
    const { app } = await renderApp(routes, server.client, "/board");
    await openCards();
    await fill("Budget: Keep spending in check", "Groceries", "17 Acacia Rd", async () => {
      await fireEvent.changeText(screen.getByLabelText("Limit"), "3000");
      expect(screen.getByRole("radio", { name: "Every month", selected: true })).toBeTruthy();
    });
    await review();
    expect(await screen.findByLabelText(plain(`Check before starting: Budget · Groceries. Limit ${R(300000)} a month, from this month. ${counted("budget")} In 17 Acacia Rd (ZAR).${inCurrency()}`))).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Groceries in 17 Acacia Rd" }));
    expect((await screen.findByTestId("plan-dealt")).props.accessibilityLabel).toBe("Budget Groceries dealt to the Fridge, 17 Acacia Rd. Opening it.");
    expect(await screen.findByRole("header", { name: "Groceries" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Plans" })).toBeTruthy();
    expect(screen.queryByText("Planning board")).toBeNull(); // the retired board is never where a new plan opens
    expect(app.getPathname()).toBe("/board");
    const d = new Date();
    expect(server.posts()[0]!.body).toMatchObject({ kind: "budget", category: "groceries", targetMinor: 300000, budgetPeriod: "monthly", budgetEndsOn: null, version: 9,
      month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` });
    expect(server.posts()[0]!.body).not.toHaveProperty("dueOn");
  }, slow);

  test("the category is the person's own pick: none to start, even named Groceries; asked for before anything is read; its counting said and sent", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Budget: Keep spending in check", "Groceries", "17 Acacia Rd", () => fireEvent.changeText(screen.getByLabelText("Limit"), "3000"), null);
    expect(screen.getByText("What's it for? (category)")).toBeTruthy();
    for (const c of PLAN_CATEGORIES) expect(screen.getByRole("radio", { name: categoryName(c), selected: false })).toBeTruthy();
    expect(screen.getByText(CATEGORY_HINT)).toBeTruthy();
    await review();
    expect(await screen.findByText(MESSAGES.category)).toBeTruthy();
    expect(server.reads(`/groups/${HOME}/plans`)).toBe(0); // refused before anything is read or sent
    expect(server.posts()).toHaveLength(0);

    // Picked: what it counts is said under it, a monthly budget's apart from an until one's.
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    expect(screen.getByRole("radio", { name: "Groceries", selected: true })).toBeTruthy();
    expect(screen.getByText(countingNote("budget", "groceries"))).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: "Until a date" }));
    expect(screen.getByText(countingNote("budget", "groceries", "until"))).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
    await review();
    expect(await screen.findByText("Category: Groceries")).toBeTruthy();
    expect(screen.getByText(countingNote("budget", "groceries"))).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Groceries in 17 Acacia Rd" }));
    expect(await screen.findByRole("header", { name: "Groceries" }, { timeout: 3000 })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body).toMatchObject({ kind: "budget", title: "Groceries", category: "groceries", budgetPeriod: "monthly" });
    expect(screen.getByLabelText("Category: Groceries")).toBeTruthy(); // as the ledger made it
  }, slow);

  test("a group's Start a plan: the cards with that group chosen, its currency at once, one create there once confirmed", async () => {
    const server = startServer();
    const { app } = await renderApp(routes, server.client, `/plans?start=${HOME}`);
    expect(await screen.findByRole("header", { name: "What are we planning?" })).toBeTruthy();
    await fill("Bill: Share something due", "Electricity", null);
    expect(await screen.findByRole("radio", { name: "17 Acacia Rd", selected: true })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Flat 4", selected: false })).toBeTruthy();
    expect(screen.queryByText("Amount: choose a group first, as it's in the group's currency.")).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Amount"), "1240");
    await review();
    expect(server.posts()).toHaveLength(0);
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Electricity in 17 Acacia Rd" }));
    expect(await screen.findByRole("header", { name: "Electricity" }, { timeout: 3000 })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(server.posts().map((p) => p.path)).toEqual([`/groups/${HOME}/plans`]);
    expect(server.posts()[0]!.body).toMatchObject({ kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, version: 9 });
  }, slow);

  test("checked in the group's currency before anything is sent", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Bill: Share something due", "Electricity", null);
    expect(screen.getByText("Amount: choose a group first, as it's in the group's currency.")).toBeTruthy();
    await review();
    expect(await screen.findByText(MESSAGES.group)).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: "Flat 4" }));
    expect(screen.getByText("Amount · ZAR")).toBeTruthy();
    await review();
    expect(await screen.findByText(MESSAGES.bill)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Amount"), "0");
    await review();
    expect(await screen.findByText(MESSAGES.bill)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Name"), " ");
    await review();
    expect(await screen.findByText(MESSAGES.title)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(server.reads(`/groups/${FLAT}/plans`)).toBe(0);
  });
});

describe("a new group with it", () => {
  test("Table or Fridge side by side, its description beneath, a currency; one start for both; dealt to the Fridge and the list opens", async () => {
    const server = startServer();
    server.state.groups = []; // no groups yet: a new one is already chosen
    const { app } = await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("List: Shop together", "Saturday shop", null, async () => {
      expect(await screen.findByRole("radio", { name: "New group", selected: true })).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Group name"), "Flat 4");
      expect(screen.getByRole("radio", { name: "Table, Casual", checked: true })).toBeTruthy();
      expect(screen.getByText("Expenses come first, and costs split equally.")).toBeTruthy();
      await fireEvent.press(screen.getByRole("radio", { name: "Fridge, Household" }));
      expect(screen.getByRole("radio", { name: "Fridge, Household", checked: true })).toBeTruthy();
      expect(screen.getByText("Plans come first, and costs split by shares, with everyone's share shown before anything is confirmed.")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Change currency" }));
      await fireEvent.press(screen.getByRole("radio", { name: "EUR" }));
    });
    await review();
    expect(await screen.findByLabelText(`Check before starting: List · Saturday shop. A shared list: no money changes hands. ${counted("list")} `
      + "In a new group: Flat 4 · Household · Fridge · EUR.")).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Saturday shop in the new group Flat 4" }));
    expect((await screen.findByTestId("plan-dealt")).props.accessibilityLabel).toBe("List Saturday shop dealt to the Fridge, Flat 4. Opening it.");
    expect(await screen.findByText("Nothing on this list yet.", undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Saturday shop" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");

    expect(server.posts().map((c) => c.path)).toEqual(["/groups/with-plan"]); // never a second write
    const [post] = server.posts();
    if (post === undefined) throw new Error("the start was never sent");
    const { body, headers } = post;
    expect(body.group).toEqual({ name: "Flat 4", baseCurrency: "EUR", kind: "household", id: body.group.id });
    expect(body.plan).toEqual({ kind: "list", title: "Saturday shop", category: "groceries", monthly: false, estimated: false, id: body.plan.id, version: 0 });
    expect(headers.get("Idempotency-Key")).toBe(body.group.id);
    expect(announced).toEqual(["List started: Saturday shop, in Flat 4."]);
  }, slow);

  test("Android's back on the list it opened comes back to the feed", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("List: Shop together", "Bring list", "New group", async () => {
      await fireEvent.changeText(screen.getByLabelText("Group name"), "Trip");
    });
    await review();
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Bring list in the new group Trip" }));
    expect(await screen.findByText("Nothing on this list yet.", undefined, { timeout: 3000 })).toBeTruthy();
    await pressBack();
    expect(await screen.findByRole("button", { name: "Start a plan", expanded: false })).toBeTruthy();
    expect(screen.queryByText("Nothing on this list yet.")).toBeNull();
  }, slow);
});

describe("a pot's ask of each person", () => {
  const ASK = "Ask each person (optional)";

  test("R12000 target, R3000 each in Flat 4: the ask apart from the target, no debt; an edit makes a new summary; one create, kept by me", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Cape Town trip", "Flat 4", async () => {
      expect(screen.getByText(`${ASK} · ZAR`)).toBeTruthy();
      expect(screen.getByText(ASK_NOTE)).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Target (optional)"), "12000");
      await fireEvent.changeText(screen.getByLabelText(ASK), "2500");
    });
    await review();
    expect(await screen.findByText(plain(`Asked of each person ${R(250000)}`))).toBeTruthy();

    // Back to change it: the summary shown is never the one sent.
    await fireEvent.press(screen.getByRole("button", { name: "Back to the plan" }));
    expect(screen.getByLabelText(ASK).props.value).toBe(R(250000));
    await fireEvent.changeText(screen.getByLabelText(ASK), "3000");
    await review();
    expect(await screen.findByLabelText(plain(
      `Check before starting: Pot · Cape Town trip. Target ${R(1200000)}. Asked of each person ${R(300000)}. ${ASK_NOTE}. ${counted("pot")} In Flat 4 (ZAR).${inCurrency()}`,
    ))).toBeTruthy();
    expect(screen.getByText(plain(`Target ${R(1200000)}`))).toBeTruthy();
    expect(screen.getByText(plain(`Asked of each person ${R(300000)}`))).toBeTruthy();
    expect(screen.getByText(ASK_NOTE)).toBeTruthy();
    expect(screen.queryByText(plain(`Asked of each person ${R(250000)}`))).toBeNull();
    expect(server.reads(`/groups/${FLAT}/plans`)).toBe(2);
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Cape Town trip in Flat 4" }));
    expect(await screen.findByRole("header", { name: "Cape Town trip" }, { timeout: 3000 })).toBeTruthy();
    const [post] = server.posts();
    expect(server.posts()).toHaveLength(1);
    expect(post!.path).toBe(`/groups/${FLAT}/plans`);
    expect(post!.body).toEqual({
      kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 300000,
      version: 4, id: post!.body.id,
    });
    expect(server.state.applied).toHaveLength(1);
    // The plan as the ledger made it: asked of each person, nothing counted in, kept by its creator.
    for (const fact of [`Asked of each person: ${R(300000)}`, `Your part left: ${R(300000)}`, "Kept by: You"]) expect(screen.getByLabelText(plain(fact))).toBeTruthy();
    // Who put in what, from that same answer: nothing in yet, and all of the ask left for the one person in the group.
    expect(screen.getByRole("header", { name: "Who put in what" })).toBeTruthy();
    expect(screen.getByText("Nothing put in yet.")).toBeTruthy();
    expect(screen.getByLabelText(plain(`You: Holds the pot's money: none in it now. ${R(300000)} of the ${R(300000)} asked still to put in.`))).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
  }, slow);

  test("an ask that isn't an amount is said before anything is read or sent; blank sends none; a bill never takes it", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Weekend away", "Flat 4", () => fireEvent.changeText(screen.getByLabelText(ASK), "0"));
    await review();
    expect(await screen.findByText(MESSAGES.ask)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText(ASK), "30,005"); // less than a cent
    await review();
    expect(await screen.findByText(MESSAGES.ask)).toBeTruthy();
    expect(server.reads(`/groups/${FLAT}/plans`)).toBe(0);
    expect(server.posts()).toHaveLength(0);

    await fireEvent.changeText(screen.getByLabelText("Target (optional)"), "1500");
    await fireEvent.changeText(screen.getByLabelText(ASK), "   ");
    await review();
    expect(await screen.findByLabelText(plain(`Check before starting: Pot · Weekend away. Target ${R(150000)}. ${counted("pot")} In Flat 4 (ZAR).${inCurrency()}`))).toBeTruthy();
    expect(screen.queryByText(ASK_NOTE)).toBeNull();

    // An ask typed on the pot, then a bill: it isn't shown, summarised or sent.
    await fireEvent.press(screen.getByRole("button", { name: "Back to the plan" }));
    await fireEvent.changeText(screen.getByLabelText(ASK), "3000");
    await backOnSheet();
    await fireEvent.press(screen.getByRole("button", { name: "Bill: Share something due" }));
    await fireEvent.changeText(await screen.findByLabelText("Amount"), "1240");
    expect(screen.queryByLabelText(ASK)).toBeNull();
    await review();
    // The pot's category stays as picked: a card changed never changes it for the person.
    expect(await screen.findByLabelText(plain(`Check before starting: Bill · Weekend away. Amount ${R(124000)}. No due date. ${counted("bill", "transport")} In Flat 4 (ZAR).${inCurrency()}`))).toBeTruthy();
    expect(screen.queryByText(ASK_NOTE)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Weekend away in Flat 4" }));
    expect(await screen.findByRole("header", { name: "Weekend away" }, { timeout: 3000 })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.body).toMatchObject({ kind: "bill", targetMinor: 124000 });
    expect(server.posts()[0]!.body).not.toHaveProperty("askPerMemberMinor");
  }, slow);

  test("in a new group, in its currency: one /groups/with-plan for the group and its pot with the ask, kept by me", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Cape Town trip", "New group", async () => {
      await fireEvent.changeText(screen.getByLabelText("Group name"), "Cape Town");
      await fireEvent.press(screen.getByRole("button", { name: "Change currency" }));
      await fireEvent.press(screen.getByRole("radio", { name: "EUR" }));
      expect(screen.getByText(`${ASK} · EUR`)).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Target (optional)"), "12000");
      await fireEvent.changeText(screen.getByLabelText(ASK), "3000");
    });
    await review();
    expect(await screen.findByLabelText(plain(
      `Check before starting: Pot · Cape Town trip. Target ${EUR(1200000)}. Asked of each person ${EUR(300000)}. ${ASK_NOTE}. ${counted("pot")} `
      + `In a new group: Cape Town · Casual · Table · EUR.${inCurrency("EUR")}`,
    ))).toBeTruthy();
    expect(screen.getByText("In EUR, the group's currency.")).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Cape Town trip in the new group Cape Town" }));
    expect(await screen.findByRole("header", { name: "Cape Town trip" }, { timeout: 3000 })).toBeTruthy();
    expect(server.posts().map((c) => c.path)).toEqual(["/groups/with-plan"]); // the group and its pot together, never two writes
    const { body, headers } = server.posts()[0]!;
    expect(body.group).toEqual({ name: "Cape Town", baseCurrency: "EUR", kind: "casual", id: body.group.id });
    expect(body.plan).toEqual({
      kind: "pot", title: "Cape Town trip", category: "transport", targetMinor: 1200000, dueOn: null, monthly: false, estimated: false, askPerMemberMinor: 300000,
      id: body.plan.id, version: 0,
    });
    expect(headers.get("Idempotency-Key")).toBe(body.group.id);
    expect(server.state.applied).toHaveLength(1);
    for (const fact of [`Asked of each person: ${EUR(300000)}`, `Your part left: ${EUR(300000)}`, "Kept by: You"]) expect(screen.getByLabelText(plain(fact))).toBeTruthy();
  }, slow);
});

describe("a household bill, monthly and estimated", () => {
  const BILL = "Bill: Share something due";
  const firstDue = "5 Jan 2027";

  test("once and exact to start; monthly needs its first due date; an estimate is said so; one create carrying exactly those choices", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill(BILL, "Electricity", "17 Acacia Rd", async () => {
      expect(screen.getByRole("radio", { name: "Just once", selected: true })).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Exact", selected: true })).toBeTruthy();
      expect(screen.getByText("Due on (optional)")).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Amount"), "1240");
      await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
      expect(screen.getByText("First due on")).toBeTruthy();
      expect(screen.queryByText("Due on (optional)")).toBeNull();
    });
    await review();
    expect(await screen.findByText(MESSAGES.firstDue)).toBeTruthy();
    expect(server.reads(`/groups/${HOME}/plans`)).toBe(0); // refused before anything is read or sent

    await fireEvent.press(screen.getByRole("radio", { name: "An estimate" }));
    expect(screen.getByText("Estimated amount · ZAR")).toBeTruthy();
    expect(screen.getByText(ESTIMATE_NOTE)).toBeTruthy();
    expect(screen.getByLabelText("Estimated amount").props.value).toBe(R(124000)); // what was typed stays
    await pickDate("First due on", "2027-01-05");
    await review();
    expect(await screen.findByLabelText(plain(
      `Check before starting: Bill · Electricity. Estimated ${R(124000)}. Every month, first due ${firstDue}. ${ESTIMATE_NOTE}. ${MONTHLY_NOTE}. ${counted("bill")} `
      + `In 17 Acacia Rd (ZAR).${inCurrency()}`,
    ))).toBeTruthy();
    expect(server.posts()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Electricity in 17 Acacia Rd" }));
    expect((await screen.findByTestId("plan-dealt")).props.accessibilityLabel).toBe("Bill Electricity dealt to the Fridge, 17 Acacia Rd. Opening it.");
    expect(await screen.findByRole("header", { name: "Electricity" }, { timeout: 3000 })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    const [post] = server.posts();
    expect(post!.path).toBe(`/groups/${HOME}/plans`);
    expect(post!.body).toEqual({
      kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true, version: 9, id: post!.body.id,
    });
    expect(server.state.applied).toHaveLength(1);
    for (const fact of [`Estimated bill: ${R(124000)}`, "Repeats: Every month"]) expect(screen.getByLabelText(plain(fact))).toBeTruthy();
  }, slow);

  test("back to once and exact: the date is optional again and the bill goes as one always did", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill(BILL, "Water", "Flat 4", async () => {
      await fireEvent.changeText(screen.getByLabelText("Amount"), "300");
      await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
      await fireEvent.press(screen.getByRole("radio", { name: "An estimate" }));
      await fireEvent.press(screen.getByRole("radio", { name: "Just once" }));
      await fireEvent.press(screen.getByRole("radio", { name: "Exact" }));
    });
    expect(screen.queryByText(ESTIMATE_NOTE)).toBeNull();
    await review();
    expect(await screen.findByLabelText(plain(`Check before starting: Bill · Water. Amount ${R(30000)}. No due date. ${counted("bill")} In Flat 4 (ZAR).${inCurrency()}`))).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Water in Flat 4" }));
    expect(await screen.findByTestId("plan-dealt")).toBeTruthy();
    expect(server.posts()[0]!.body).toEqual({
      kind: "bill", title: "Water", category: "utilities", targetMinor: 30000, dueOn: null, monthly: false, estimated: false, version: 4, id: server.posts()[0]!.body.id,
    });
  }, slow);

  test("in a new Fridge: one /groups/with-plan; a lost reply goes again exactly as it was, and both are made once", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill(BILL, "Electricity", "New group", async () => {
      await fireEvent.changeText(screen.getByLabelText("Group name"), "Flat 4");
      await fireEvent.press(screen.getByRole("radio", { name: "Fridge, Household" }));
      await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
      await fireEvent.press(screen.getByRole("radio", { name: "An estimate" }));
      await fireEvent.changeText(screen.getByLabelText("Estimated amount"), "1240");
      await pickDate("First due on", "2027-01-05");
    });
    await review();
    expect(await screen.findByLabelText(plain(
      `Check before starting: Bill · Electricity. Estimated ${R(124000)}. Every month, first due ${firstDue}. ${ESTIMATE_NOTE}. ${MONTHLY_NOTE}. ${counted("bill")} `
      + `In a new group: Flat 4 · Household · Fridge · ZAR.${inCurrency()}`,
    ))).toBeTruthy();
    server.state.drop = "after"; // it lands, and the reply is lost
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Electricity in the new group Flat 4" }));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(screen.queryByTestId("plan-dealt")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Send the same plan again" }));
    expect((await screen.findByTestId("plan-dealt")).props.accessibilityLabel).toBe("Bill Electricity dealt to the Fridge, Flat 4. Opening it.");
    const [a, b] = server.posts();
    expect(server.posts().map((c) => c.path)).toEqual(["/groups/with-plan", "/groups/with-plan"]);
    expect(b!.body).toEqual(a!.body);
    expect(b!.headers.get("Idempotency-Key")).toBe(a!.headers.get("Idempotency-Key"));
    expect(a!.body.plan).toEqual({
      kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, dueOn: "2027-01-05", monthly: true, estimated: true, id: a!.body.plan.id, version: 0,
    });
    expect(a!.body.group).toEqual({ name: "Flat 4", baseCurrency: "ZAR", kind: "household", id: a!.body.group.id });
    expect(server.state.applied).toHaveLength(1);
  }, slow);

  test("refused by the ledger: its reason, back on the form with the choices as they were, nothing kept", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill(BILL, "Electricity", "17 Acacia Rd", async () => {
      await fireEvent.press(screen.getByRole("radio", { name: "Every month" }));
      await fireEvent.press(screen.getByRole("radio", { name: "An estimate" }));
      await fireEvent.changeText(screen.getByLabelText("Estimated amount"), "1240");
      await pickDate("First due on", "2027-01-05");
    });
    await review();
    const reason = "Monthly bills need a first due date.";
    server.state.answer = { status: 400, body: { status: 400, title: "validation_failed", code: "validation_failed", detail: reason } };
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Electricity in 17 Acacia Rd" }));
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Every month", selected: true })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "An estimate", selected: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send the same plan again" })).toBeNull();
    expect(server.state.applied).toHaveLength(0);
  }, slow);
});

describe("when it goes wrong", () => {
  test("no answer: said; closing and coming back keeps it; sent again as it was; saved once", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Bill: Share something due", "Electricity", "Flat 4", () => fireEvent.changeText(screen.getByLabelText("Amount"), "1240"));
    await review();
    server.state.drop = "after"; // it lands, and the reply is lost
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Electricity in Flat 4" }));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send the same plan again" })).toBeTruthy();
    expect(screen.queryByTestId("plan-dealt")).toBeNull();
    expect(screen.queryByTestId("dealt-bill", hidden)).toBeNull(); // no answer: nothing dealt, no haptic
    expect(tap).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("button", { name: "Not now: keep it to send again" }));
    expect(screen.queryByRole("button", { name: "Send the same plan again" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "List: Shop together" })); // nothing new until it has an answer
    expect(await screen.findByRole("button", { name: "Send the same plan again" })).toBeTruthy();
    expect(screen.getByLabelText(plain(`Check before starting: Bill · Electricity. Amount ${R(124000)}. No due date. ${counted("bill")} In Flat 4 (ZAR).${inCurrency()}`))).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Send the same plan again" }));
    expect(await screen.findByTestId("plan-dealt")).toBeTruthy();
    expect(screen.getByTestId("dealt-bill", hidden)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1); // the retry's answer, once
    expect(await screen.findByRole("header", { name: "Electricity" }, { timeout: 3000 })).toBeTruthy();
    const [a, b] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(b!.body).toEqual(a!.body);
    expect(b!.headers.get("Idempotency-Key")).toBe(a!.headers.get("Idempotency-Key"));
    expect(server.state.applied).toHaveLength(1);
  }, slow);

  test("the group's plans changed first: not sent again on its own; the summary comes back to confirm at the new version", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("List: Shop together", "Saturday shop", "Flat 4");
    await review();
    await screen.findByRole("button", { name: "Confirm: start Saturday shop in Flat 4" });
    server.state.boards.get(FLAT)!.version = 5; // someone else's change

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Saturday shop in Flat 4" }));
    expect(await screen.findByText(MESSAGES.stale)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Confirm: start Saturday shop in Flat 4" })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.state.applied).toHaveLength(0);
    expect(screen.queryByTestId("dealt-list", hidden)).toBeNull(); // stale: nothing dealt
    expect(tap).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Saturday shop in Flat 4" }));
    expect(await screen.findByTestId("plan-dealt")).toBeTruthy();
    const [first, second] = server.posts();
    expect([first!.body.version, second!.body.version]).toEqual([4, 5]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(server.state.applied).toHaveLength(1);
  }, slow);

  test("no longer in the group: said, nothing saved, the group unchosen and my groups read again", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Weekend away", "Flat 4");
    const groupReads = server.reads("/groups");
    server.state.member = false;
    await review();
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Flat 4", selected: false })).toBeTruthy();
    await waitFor(() => expect(server.reads("/groups")).toBeGreaterThan(groupReads));

    // Removed between the summary and confirming: the ledger says so, and nothing is kept to send again.
    server.state.member = true;
    await fireEvent.press(screen.getByRole("radio", { name: "Flat 4" }));
    await review();
    const confirm = await screen.findByRole("button", { name: "Confirm: start Weekend away in Flat 4" });
    server.state.member = false;
    await fireEvent.press(confirm);
    expect(await screen.findByText(MESSAGES.gone)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send the same plan again" })).toBeNull();
    expect(server.state.applied).toHaveLength(0);
  }, slow);

  test("offline: said, and nothing sent", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Weekend away", "Flat 4");
    await review();
    const confirm = await screen.findByRole("button", { name: "Confirm: start Weekend away in Flat 4" });
    await connection(false);
    await fireEvent.press(confirm);
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy();
    expect(server.posts()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Send the same plan again" })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Back to the plan" }));
    await review();
    expect(await screen.findByText(MESSAGES.offline)).toBeTruthy(); // an existing group's board can't be read either
    expect(screen.getByText("You're offline: starting a plan needs a connection.", hidden)).toBeTruthy();
  });

  test("refused: the ledger's reason, back on the form, and nothing kept", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Budget: Keep spending in check", "Groceries", "Flat 4", () => fireEvent.changeText(screen.getByLabelText("Limit"), "3000"));
    await review();
    const reason = "A budget for this category already exists this month.";
    server.state.answer = { status: 400, body: { status: 400, title: "validation_failed", code: "validation_failed", detail: reason } };
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Groceries in Flat 4" }));
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.getByLabelText("Name").props.value).toBe("Groceries");
    expect(screen.queryByRole("button", { name: "Send the same plan again" })).toBeNull();
  });

  test("while it's out, back and closing do nothing, and a second tap sends nothing more", async () => {
    const server = startServer();
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("List: Shop together", "Saturday shop", "Flat 4");
    await review();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    const confirm = await screen.findByRole("button", { name: "Confirm: start Saturday shop in Flat 4" });
    await fireEvent.press(confirm);
    expect(screen.getByRole("button", { name: "Confirm: start Saturday shop in Flat 4", busy: true })).toBeTruthy();

    await backOnSheet();
    await pressBack();
    await fireEvent.press(confirm);
    expect(screen.getByRole("header", { name: "Check and start" })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);

    await act(async () => release());
    expect(await screen.findByTestId("plan-dealt")).toBeTruthy();
    await pressBack(); // nor while it's being dealt
    expect(await screen.findByText("Nothing on this list yet.", undefined, { timeout: 3000 })).toBeTruthy();
    expect(server.posts()).toHaveLength(1);
    expect(server.state.applied).toHaveLength(1);
  }, slow);
});

describe("the summary on any phone and at any text size", () => {
  const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  /** The phone `width` points across with its text at `fontScale` (1 is 100%), as when it's turned or its settings change. */
  const phone = (width: number, fontScale: number) =>
    act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
  afterEach(() => act(async () => Dimensions.set(usual)));
  const INSET = 17; // the sheet's border and its content's padding, each side
  const WIDTHS = [320, 360, 393, 430];
  const SCALES = [1, 1.6, 2];
  const TITLE = "Grandmother Wilhelmina's ninetieth birthday celebration weekend";
  /** The largest amount a plan takes (MAX_MINOR): R 100 000 000,00, the widest figure on a summary. */
  const MAX = 10_000_000_000;
  const ASK_EACH = 250_000_000;

  type Host = { type?: unknown; props: Record<string, unknown>; children?: (Host | string)[] | null };
  type Line = { text: string; size: number; props: Record<string, unknown> };
  /** Every run of text under `node` as it's set: its words, its size, and how it's kept to fit. */
  function lines(node: unknown, out: Line[] = []): Line[] {
    const host = node as Host;
    const kids = host.children ?? [];
    if (host.type === "Text" && kids.every((k) => typeof k === "string")) {
      out.push({ text: kids.join(""), size: (StyleSheet.flatten(host.props.style as never) as { fontSize?: number } | undefined)?.fontSize ?? 14, props: host.props });
      return out;
    }
    for (const k of kids) if (typeof k !== "string") lines(k, out);
    return out;
  }
  const kept = (props: Record<string, unknown>) => props.numberOfLines === 1 && props.adjustsFontSizeToFit === true;
  /**
   * Every line under `node` that would split a figure or a word at `scale` in `room` points: its widest stretch too wide,
   * neither kept whole on one line nor grown only as far as it fits.
   */
  const split = (node: unknown, scale: number, room: number) =>
    lines(node).filter(({ text, size, props }) => {
      const widest = unbroken(text, size);
      if (widest * scale <= room || kept(props)) return false;
      const most = props.maxFontSizeMultiplier as number | undefined;
      return !(most !== undefined && most < scale && widest * most <= room + 0.01);
    }).map((l) => l.text);
  const summaryView = () => screen.getByLabelText(/^Check before starting: /);
  /** What the summary shows, line by line, with whitespace as the queries normalize it. */
  const shown = () => lines(summaryView()).map((l) => plain(l.text));
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 200 } } });
  const target = () => screen.getByText(plain(`Target ${R(MAX)}`));

  test("the largest target and a big ask on a long-named pot, 320-430 points at 100%, 160% and 200%: each figure whole on its label's line, nothing missing, read out as shown, confirm and back in reach; the same when sent again", async () => {
    const server = startServer();
    await phone(393, 1);
    await renderApp(routes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", TITLE, "Flat 4", async () => {
      await fireEvent.changeText(screen.getByLabelText("Target (optional)"), "100000000");
      await fireEvent.changeText(screen.getByLabelText("Ask each person (optional)"), "2500000");
    });
    await review();
    await screen.findByLabelText(/^Check before starting: /);
    const said = summaryView().props.accessibilityLabel as string;
    expect(plain(said)).toBe(plain(
      `Check before starting: Pot · ${TITLE}. Target ${R(MAX)}. Asked of each person ${R(ASK_EACH)}. ${ASK_NOTE}. ${counted("pot")} In Flat 4 (ZAR).${inCurrency()}`,
    ));
    // Each figure on the line with its label, exactly; and nothing shown that isn't read out.
    const first = shown();
    expect(first).toEqual([
      "Check before starting", `Pot · ${TITLE}`, plain(`Target ${R(MAX)}`), plain(`Asked of each person ${R(ASK_EACH)}`), ASK_NOTE,
      `Category: ${categoryName("transport")}`, countingNote("pot", "transport", "monthly"), "In Flat 4 (ZAR)", "In ZAR, the group's currency.",
    ]);
    for (const text of first) expect(plain(said)).toContain(text);

    for (const width of WIDTHS) {
      for (const scale of SCALES) {
        await phone(width, scale);
        expect({ width, scale, split: split(summaryView(), scale, width - 2 * INSET) }).toEqual({ width, scale, split: [] });
        expect(summaryView().props.accessibilityLabel).toBe(said);
        expect(shown()).toEqual(first);
        expect(screen.getByRole("button", { name: `Confirm: start ${TITLE} in Flat 4` })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Back to the plan" })).toBeTruthy();
      }
    }
    // As designed at 100%: every line at full size.
    await phone(393, 1);
    expect(lines(summaryView()).filter((l) => l.props.numberOfLines !== undefined || l.props.maxFontSizeMultiplier !== undefined).map((l) => l.text)).toEqual([]);

    // Once measured, the summary's own width decides: a resized window too narrow for the figure at 200% grows it only as far
    // as it fits, still on its label's line and wrapping between words; room enough, as it is.
    await phone(320, 2);
    await fireEvent(summaryView(), "layout", layout(200));
    expect(split(summaryView(), 2, 200)).toEqual([]);
    expect(target().props.numberOfLines).toBeUndefined();
    expect(target().props.maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(target().props.maxFontSizeMultiplier).toBeLessThan(2);
    await fireEvent(summaryView(), "layout", layout(700));
    expect(target().props.maxFontSizeMultiplier).toBeUndefined();
    await fireEvent(summaryView(), "layout", layout(320 - 2 * INSET));
    expect(split(summaryView(), 2, 320 - 2 * INSET)).toEqual([]);
    expect(summaryView().props.accessibilityLabel).toBe(said);

    // No answer: the same summary, whole and read out the same, with sending it again and Not now in reach.
    server.state.drop = "after";
    await fireEvent.press(screen.getByRole("button", { name: `Confirm: start ${TITLE} in Flat 4` }));
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(summaryView().props.accessibilityLabel).toBe(said);
    expect(shown()).toEqual(first);
    expect(split(summaryView(), 2, 320 - 2 * INSET)).toEqual([]);
    expect(screen.getByRole("button", { name: "Not now: keep it to send again" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same plan again" }));
    expect(await screen.findByRole("header", { name: TITLE }, { timeout: 3000 })).toBeTruthy();
    const [a, b] = server.posts();
    expect(server.posts()).toHaveLength(2);
    expect(b!.body).toEqual(a!.body);
    expect(a!.body).toMatchObject({ kind: "pot", title: TITLE, targetMinor: MAX, askPerMemberMinor: ASK_EACH });
    expect(server.state.applied).toHaveLength(1);
  }, slow);
});

describe("the plan's people, on its group's real People page", () => {
  const peopleRoutes = {
    ...routes,
    "(app)/groups/[id]/_layout": GroupLayout,
    "(app)/groups/[id]/members": Members,
    "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  };
  const person = (id: string, displayName: string) => ({ id, displayName, userId: id, isPlaceholder: false, paymentDetails: null });
  const alice = person(ME, "Alice");
  const bob = person("cccccccc-cccc-4ccc-8ccc-ccccccccccc2", "Bob");
  const carol = person("cccccccc-cccc-4ccc-8ccc-ccccccccccc3", "Carol");

  test("a new group's pot: just me, then its own People page; a name added there; back on the same pot with its people read again", async () => {
    const share = jest.spyOn(Share, "share");
    const server = startServer();
    const { app } = await renderApp(peopleRoutes, server.client, "/plans");
    await openCards();
    await fill("Pot: Save up together", "Cape Town trip", "New group", () => fireEvent.changeText(screen.getByLabelText("Group name"), "Cape Town"));
    await review();
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Cape Town trip in the new group Cape Town" }));
    expect(await screen.findByRole("header", { name: "Cape Town trip" }, { timeout: 3000 })).toBeTruthy();
    const groupId = server.posts()[0]!.body.group.id;
    expect(screen.getByRole("header", { name: "People" })).toBeTruthy();
    expect(screen.getByText(PEOPLE_MESSAGES.alone("Cape Town"))).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: peopleLabel("Cape Town") }));
    expect(await screen.findByText("Add by name")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${groupId}/members`); // the very group the ledger made
    expect(server.posts()).toHaveLength(1); // opening it sends nothing: no invite made or shared for me

    await fireEvent.press(screen.getByText("Add by name"));
    await fireEvent.changeText(screen.getByLabelText("Their name"), "Gran");
    await fireEvent.press(screen.getByText("Add"));
    expect(await screen.findByText("Gran")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("2 people in Cape Town: You and Gran")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Cape Town trip" })).toBeTruthy();
    expect(screen.queryByText(PEOPLE_MESSAGES.alone("Cape Town"))).toBeNull();
    expect(app.getPathname()).toBe("/plans");
    // One start for the group and its pot, one name added on the People page, and nothing else.
    expect(server.posts().map((c) => c.path)).toEqual(["/groups/with-plan", `/groups/${groupId}/members`]);
    expect(server.posts()[1]!.body).toEqual({ displayName: "Gran" });
    expect(server.state.applied).toHaveLength(1);
    expect(share).not.toHaveBeenCalled();
  }, slow);

  test("a new group's list: the same way there, only the coordinator lookup reads the group; back, Android's too, keeps the list open", async () => {
    const server = startServer();
    const { app } = await renderApp(peopleRoutes, server.client, "/plans");
    await openCards();
    await fill("List: Shop together", "Bring list", "New group", () => fireEvent.changeText(screen.getByLabelText("Group name"), "Trip"));
    await review();
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: start Bring list in the new group Trip" }));
    expect(await screen.findByText("Nothing on this list yet.", undefined, { timeout: 3000 })).toBeTruthy();
    const groupId = server.posts()[0]!.body.group.id;
    expect(screen.getByText(PEOPLE_MESSAGES.alone("Trip"))).toBeTruthy();
    expect(server.reads(`/groups/${groupId}`)).toBe(1); // List management checks coordinator access. People reuses the existing group name.

    await fireEvent.press(screen.getByRole("button", { name: peopleLabel("Trip") }));
    expect(await screen.findByText("Invite someone")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${groupId}/members`);
    // Android's back on the People page is that page's own, never the list's under it; the page's Back if it isn't handled.
    await pressBack();
    if (app.getPathname() !== "/plans") await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: "Bring list" })).toBeTruthy();
    expect(screen.getByText("Nothing on this list yet.")).toBeTruthy();
    expect(screen.getByText(PEOPLE_MESSAGES.invite("Trip"))).toBeTruthy(); // no longer said to be just me
    expect(app.getPathname()).toBe("/plans");
    expect(server.posts().map((c) => c.path)).toEqual(["/groups/with-plan"]);
  }, slow);

  test("reopened from the feed: each plan to its own group's People page, never the last one's; back to that plan; nothing read for one not open", async () => {
    const server = startServer();
    server.state.people.set(FLAT, [alice, bob]);
    server.state.people.set(HOME, [alice, carol]);
    const away = server.seed(FLAT, { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", kind: "pot", title: "Weekend away", targetMinor: 150000, monthly: false, estimated: false });
    const shop = server.seed(HOME, { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", kind: "list", title: "Saturday shop", monthly: false, estimated: false });
    server.state.feed = [
      { groupId: FLAT, groupName: "Flat 4", groupKind: "casual", currency: "ZAR", needsYou: false, plan: away },
      { groupId: HOME, groupName: "17 Acacia Rd", groupKind: "household", currency: "ZAR", needsYou: false, plan: shop },
    ];
    const { app } = await renderApp(peopleRoutes, server.client, "/plans");

    await fireEvent.press(await screen.findByRole("button", { name: /^Weekend away, / }));
    expect(await screen.findByLabelText("2 people in Flat 4: You and Bob")).toBeTruthy();
    expect(server.reads(`/groups/${HOME}`)).toBe(0); // 17 Acacia Rd's list isn't open: its group isn't read
    await fireEvent.press(screen.getByRole("button", { name: peopleLabel("Flat 4") }));
    expect(await screen.findByText("Bob")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${FLAT}/members`);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: "Weekend away" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");

    await fireEvent.press(screen.getByRole("button", { name: "Back to Plans" }));
    await fireEvent.press(await screen.findByRole("button", { name: /^Saturday shop, / }));
    expect(await screen.findByText("Nothing on this list yet.")).toBeTruthy();
    expect(screen.getByText(PEOPLE_MESSAGES.invite("17 Acacia Rd"))).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: peopleLabel("17 Acacia Rd") }));
    expect(await screen.findByText("Carol")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${HOME}/members`);
    expect(screen.queryByText("Bob")).toBeNull(); // Flat 4's people never show under 17 Acacia Rd
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("header", { name: "Saturday shop" })).toBeTruthy();
    expect(app.getPathname()).toBe("/plans");
    expect(server.posts()).toEqual([]);
  }, slow);

  test("offline: the way there stays, saying adding and inviting need a connection", async () => {
    const server = startServer();
    server.state.people.set(FLAT, [alice, bob]);
    const away = server.seed(FLAT, { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", kind: "pot", title: "Weekend away", targetMinor: 150000, monthly: false, estimated: false });
    server.state.feed = [{ groupId: FLAT, groupName: "Flat 4", groupKind: "casual", currency: "ZAR", needsYou: false, plan: away }];
    await renderApp(peopleRoutes, server.client, "/plans");
    await fireEvent.press(await screen.findByRole("button", { name: /^Weekend away, / }));
    expect(await screen.findByLabelText("2 people in Flat 4: You and Bob")).toBeTruthy();
    expect(screen.queryByText(PEOPLE_MESSAGES.offline)).toBeNull();
    await connection(false);
    expect(await screen.findByText(PEOPLE_MESSAGES.offline)).toBeTruthy();
    expect(screen.getByRole("button", { name: peopleLabel("Flat 4") })).not.toBeDisabled();
  });
});
