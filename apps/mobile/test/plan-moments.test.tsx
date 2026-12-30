import type { PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react-native";
import { AccessibilityInfo, Dimensions, StyleSheet } from "react-native";
import { createPlanReactions, type SaveSignal } from "../src/plans/planFeed";
import { CrumpledSlip, PawStrike } from "../src/plans/PlanMoments";
import { momentTiming, type GoalMarks } from "../src/plans/planMomentsModel";
import { PlansScreen, type PlansScreenProps } from "../src/plans/PlansScreen";
import { MOTION_WAIT, usePlanMotion } from "../src/plans/usePlanMotion";
import { fakeLedger, json } from "./support/fake-ledger";

/**
 * Phase 6's feed moments through their whole life, on a clock the test turns: only after the ledger confirmed a save, on
 * that plan's own row, once, for the account signed in now, while the feed is the screen in view; still from the start
 * when animations are removed, even before the phone has said so; and heard once, in words, with the art kept out.
 */

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("../modules/kitty-moment", () => ({ lightTap: jest.fn() }));
// Whether the feed is the screen in view, as the navigator says it: useFocusEffect runs while focused, cleans up on blur.
jest.mock("expo-router", () => {
  const { useEffect, useSyncExternalStore } = require("react");
  let focused = true;
  const heard = new Set<() => void>();
  const subscribe = (l: () => void) => (heard.add(l), () => void heard.delete(l));
  const router = { push: jest.fn(), setParams: jest.fn(), back: jest.fn() };
  return {
    ...jest.requireActual("expo-router"),
    mockFocus: (on: boolean) => ((focused = on), heard.forEach((l) => l())),
    useFocusEffect: (effect: () => void | (() => void)) => {
      const on = useSyncExternalStore(subscribe, () => focused);
      useEffect(() => (on ? effect() : undefined), [on, effect]);
    },
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useLocalSearchParams: () => ({}),
  };
});
// The feed reads its session lifecycle from AuthProvider and the active account from the offline mock below.
jest.mock("../src/auth/AuthProvider", () => {
  const auth = { beforeSignOut: () => () => {}, getAccessToken: async () => "test" };
  return { ...jest.requireActual("../src/auth/AuthProvider"), useAuth: () => auth };
});
// The signed-in account, switchable mid-test.
jest.mock("../src/offline/OfflineProvider", () => {
  const { useSyncExternalStore } = require("react");
  let user: string | null = "alice";
  const heard = new Set<() => void>();
  const subscribe = (l: () => void) => (heard.add(l), () => void heard.delete(l));
  const syncNow = async () => {};
  return {
    ...jest.requireActual("../src/offline/OfflineProvider"),
    mockSignIn: (u: string | null) => ((user = u), heard.forEach((l) => l())),
    useOffline: () => ({ userKey: useSyncExternalStore(subscribe, () => user), version: 0, online: true, syncNow }),
  };
});
let mockLedger: ReturnType<typeof fakeLedger>["client"];
jest.mock("../src/ledger", () => ({ ...jest.requireActual("../src/ledger"), useLedger: () => mockLedger }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

const tap = jest.requireMock<{ lightTap: jest.Mock }>("../modules/kitty-moment").lightTap;
const { mockFocus: focus } = jest.requireMock<{ mockFocus(on: boolean): void }>("expo-router");
const { mockSignIn: signIn } = jest.requireMock<{ mockSignIn(user: string | null): void }>("../src/offline/OfflineProvider");
const hidden = { includeHiddenElements: true };

const FLAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TRIP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const POWER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const CAPE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const FOOD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const ELSEWHERE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb8";
const ME = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const R = (minor: number) => formatMoney(minor, "ZAR");
const POT = `${TRIP}:${CAPE}`;
const BILL = `${FLAT}:${POWER}`;

const resource = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: POWER, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: null,
  monthly: false, estimated: false, claimedBy: ME, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const capePlan = (over: Partial<PlanResource> = {}) => resource({ id: CAPE, kind: "pot", title: "Cape Town trip", custody: "members", claimedBy: null,
  targetMinor: 1200000, usedMinor: 720000, remainingMinor: 480000, askPerMemberMinor: 400000, askLeftMinor: 240000, ...over });
const foodPlan = (used: number) => resource({ id: FOOD, kind: "budget", title: "Groceries", claimedBy: null, targetMinor: 300000, usedMinor: used,
  remainingMinor: 300000 - used, budgetPeriod: "monthly" });
const mine = (plan: PlanResource, over: Record<string, unknown> = {}) =>
  ({ groupId: FLAT, groupName: "17 Acacia Rd", groupKind: "household", currency: "ZAR", needsYou: true, plan, ...over });
const cape = (over: Partial<PlanResource> = {}) => mine(capePlan(over), { groupId: TRIP, groupName: "Cape crew" });
const power = (over: Partial<PlanResource> = {}) => mine(resource(over));
const food = (used = 210000) => mine(foodPlan(used), { needsYou: false });

const AT_75 = { usedMinor: 900000, remainingMinor: 300000, askLeftMinor: 60000 };
const FULL = { usedMinor: 1200000, remainingMinor: 0, askLeftMinor: 0 };
const LABELS = {
  cape: `Cape Town trip, Cape crew, ${R(720000)} of ${R(1200000)}, 60% funded, ${R(240000)}, Your part left`,
  at75: `Cape Town trip, Cape crew, ${R(900000)} of ${R(1200000)}, 75% funded, ${R(60000)}, Your part left`,
  full: `Cape Town trip, Cape crew, ${R(1200000)} of ${R(1200000)}, 100% funded, ${R(1200000)}, Goal reached`,
  power: `Electricity, 17 Acacia Rd, ${R(124000)}, Claimed`,
  part: `Electricity, 17 Acacia Rd, ${R(100000)}, Claimed`,
  paid: `Electricity, 17 Acacia Rd, ${R(124000)}, Paid`,
};

/** /me/plans as the ledger answers it now; with `holding`, each read waits, holding what was true when it was asked. */
function plansServer(plans: unknown[] = [cape(), power(), food()]) {
  const state = { plans, holding: false, held: [] as (() => void)[] };
  const ledger = fakeLedger({
    "GET /me/plans": async () => {
      const answer = json(200, state.plans);
      if (state.holding) await new Promise<void>((r) => state.held.push(r));
      return answer;
    },
  });
  mockLedger = ledger.client;
  return { state, reads: () => ledger.calls.filter((c) => c.path === "/me/plans").length };
}

/** Goal marks whose claims answer when the test says. */
function slowMarks() {
  const claims: { user: string; pot: string; answer(first: boolean): void; fail(): void }[] = [];
  const marks: GoalMarks = {
    claim: (user, pot) => new Promise<boolean>((resolve, reject) => void claims.push({ user, pot, answer: resolve, fail: () => reject(new Error("disk")) })),
  };
  return { marks, claims };
}

let n = 0;
const op = () => `eeeeeeee-eeee-4eee-8eee-${String(++n).padStart(12, "0")}`;
const contribution = (amountMinor: number, plan: PlanResource, user = "alice"): SaveSignal =>
  ({ action: "contribution", user, groupId: TRIP, operationId: op(), currency: "ZAR", amountMinor, plan });
const payment = (plan: PlanResource, user = "alice"): SaveSignal => ({ action: "payment", user, groupId: FLAT, operationId: op(), plan });

const queue = createPlanReactions({ money: { format: formatMoney } });
let announced: string[];
/** The phone's answer to "are animations removed?", and whoever listens for it changing. */
let preference: { answer(on: boolean): void; fail(): void };
let changed: ((on: boolean) => void)[];

beforeEach(() => {
  jest.useFakeTimers();
  announced = [];
  changed = [];
  tap.mockReset();
  for (const user of ["alice", "bob"]) while (queue.take(user));
  focus(true);
  signIn("alice");
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  answerWith(Promise.resolve(false));
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation(((event: string, handler: (on: boolean) => void) => {
    if (event === "reduceMotionChanged") changed.push(handler);
    return { remove: () => void (changed = changed.filter((h) => h !== handler)) };
  }) as never);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function answerWith(answer: Promise<boolean>) {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() => answer);
}
/** The phone hasn't said yet; `preference` says it. */
function pendingPreference() {
  answerWith(new Promise<boolean>((resolve, reject) => (preference = { answer: resolve, fail: () => reject(new Error("unknown")) })));
}

const tick = (ms = 0) => act(() => jest.advanceTimersByTimeAsync(ms));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
const confirm = (signal: SaveSignal) => act(async () => void queue.confirm(signal));
const turn = (on: boolean) => act(async () => changed.forEach((h) => h(on)));
const tile = (key: string) => screen.getByTestId(`tile-${key}`, hidden);
const all = (id: string) => screen.queryAllByTestId(id, hidden);
const row = (label: string) => screen.getByRole("button", { name: label });

async function showFeed(props: PlansScreenProps = {}) {
  await render(<PlansScreen reactions={queue} {...props} />);
  await settle();
}

describe("only for a confirmed save, on its own row, once", () => {
  test("a contribution plays in the pot's own tile, with one haptic and one announcement; its reply reported again does nothing", async () => {
    const server = plansServer();
    await showFeed();
    server.state.plans = [cape(AT_75), power(), food()];
    const signal = contribution(180000, capePlan(AT_75));
    await confirm(signal);
    expect(within(tile(POT)).getByTestId("coin-drop", hidden)).toBeTruthy();
    expect(all("coin-drop")).toHaveLength(1);
    expect(within(tile(BILL)).queryByTestId("bell-ringing", hidden)).toBeNull();
    expect(row(LABELS.at75)).toBeTruthy(); // the ledger's figures at once, in words
    expect(tap).toHaveBeenCalledTimes(1);
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`]);

    await tick(1650);
    expect(all("coin-drop")).toHaveLength(0);
    await confirm(signal);
    await tick(2000);
    expect(screen.queryByTestId("pencil-kitty")).toBeNull();
    expect([tap.mock.calls.length, announced.length]).toEqual([1, 1]);
  });

  test("rapid saves play one after another, each on its own row, each once", async () => {
    const server = plansServer();
    await showFeed();
    const second = { usedMinor: 1000000, remainingMinor: 200000, askLeftMinor: 0 };
    server.state.plans = [cape(second), power({ usedMinor: 24000, remainingMinor: 100000 }), food()];
    await act(async () => {
      queue.confirm(contribution(180000, capePlan(AT_75)));
      queue.confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
      queue.confirm(contribution(100000, capePlan(second)));
    });
    expect(all("coin-drop")).toHaveLength(1);
    expect(all("bell-ringing")).toHaveLength(0); // never two at once
    expect(tap).toHaveBeenCalledTimes(1);

    await tick(1650);
    expect(within(tile(BILL)).getByTestId("bell-ringing", hidden)).toBeTruthy();
    expect(all("coin-drop")).toHaveLength(0);
    expect(tap).toHaveBeenCalledTimes(2);

    await tick(1400);
    expect(within(tile(POT)).getByTestId("coin-drop", hidden)).toBeTruthy();
    expect(all("bell-ringing")).toHaveLength(0);
    expect(tap).toHaveBeenCalledTimes(3);
    await tick(1650);
    await tick(3000);
    expect(tap).toHaveBeenCalledTimes(3);
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`, "Payment recorded on Electricity.", `${R(100000)} added · Cape Town trip is 83% funded.`]);
  });

  test("a plan that isn't on the feed is announced, with nothing drawn and no haptic", async () => {
    plansServer();
    await showFeed();
    await confirm(payment(resource({ id: ELSEWHERE, title: "Water", usedMinor: 5000, remainingMinor: 5000 })));
    expect(announced).toEqual(["Payment recorded on Water."]);
    expect(all("bell-ringing")).toHaveLength(0);
    expect(tap).not.toHaveBeenCalled();
  });

  test("a save confirmed while the feed is still loading waits for it, then plays on its row", async () => {
    const server = plansServer();
    server.state.holding = true;
    await showFeed();
    expect(screen.getByLabelText("Loading your plans")).toBeTruthy();
    await confirm(payment(resource({ usedMinor: 124000, remainingMinor: 0 })));
    expect([tap.mock.calls.length, announced.length]).toEqual([0, 0]);
    server.state.plans = [cape(), power({ usedMinor: 124000, remainingMinor: 0 }), food()];
    server.state.holding = false;
    server.state.held.forEach((release) => release());
    await settle();
    expect(within(tile(BILL)).getByTestId("paid-stamp", hidden)).toBeTruthy();
    expect(row(LABELS.paid)).toBeTruthy();
    expect([tap.mock.calls.length, announced]).toEqual([1, ["Electricity is paid."]]);
  });
});

describe("out of view, refreshed, or another account", () => {
  test("confirmed while the feed is out of view: nothing then; once, on coming back", async () => {
    plansServer();
    await showFeed();
    await act(async () => focus(false));
    await confirm(contribution(180000, capePlan(AT_75)));
    await tick(3000);
    expect([tap.mock.calls.length, announced.length, all("coin-drop").length]).toEqual([0, 0, 0]);

    await act(async () => focus(true));
    await settle();
    expect(within(tile(POT)).getByTestId("coin-drop", hidden)).toBeTruthy();
    expect([tap.mock.calls.length, announced.length]).toEqual([1, 1]);
    await tick(1650);
    await act(async () => focus(false));
    await act(async () => focus(true));
    await settle();
    expect([tap.mock.calls.length, announced.length, all("coin-drop").length]).toEqual([1, 1, 0]);
  });

  test("leaving mid-moment ends it at once; coming back never plays the rest", async () => {
    plansServer();
    await showFeed();
    await confirm(contribution(180000, capePlan(AT_75)));
    expect(all("coin-drop")).toHaveLength(1);
    await act(async () => focus(false));
    expect(all("coin-drop")).toHaveLength(0);
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    await tick(200);
    await act(async () => focus(true));
    await settle();
    expect([all("coin-drop").length, all("pencil-kitty").length, tap.mock.calls.length]).toEqual([0, 0, 1]);
  });

  test("a read asked before the save answering after it never puts the old figures back, and nothing replays", async () => {
    const server = plansServer();
    await showFeed();
    server.state.holding = true;
    const before = server.reads();
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh()); // asked with the old figures
    await settle();
    server.state.plans = [cape(AT_75), power(), food()];
    await confirm(contribution(180000, capePlan(AT_75)));
    await settle();
    expect(server.reads()).toBe(before + 2); // the moment read the feed again
    expect(row(LABELS.at75)).toBeTruthy();
    server.state.held.shift()!(); // the stale read answers first
    await settle();
    expect(row(LABELS.at75)).toBeTruthy();
    server.state.held.shift()!();
    server.state.holding = false;
    await tick(1650);
    await settle();
    expect(row(LABELS.at75)).toBeTruthy();
    expect([all("coin-drop").length, tap.mock.calls.length, announced.length]).toEqual([0, 1, 1]);
  });

  test("another account signing in mid-moment: nothing carries over, and what was waiting for the first never plays", async () => {
    const { marks, claims } = slowMarks();
    plansServer();
    await showFeed({ marks });
    await confirm(contribution(480000, capePlan(FULL)));
    await confirm(payment(resource({ usedMinor: 124000, remainingMinor: 0 }))); // waiting behind it
    expect(claims.map((c) => [c.user, c.pot])).toEqual([["alice", POT]]);
    await act(async () => signIn("bob"));
    await settle();
    expect(row(LABELS.cape)).toBeTruthy(); // bob's own feed
    await act(async () => claims[0]!.answer(true)); // alice's mark lands late
    await tick(3000);
    expect([all("coin-drop").length, all("fish-confetti").length, all("paid-stamp").length]).toEqual([0, 0, 0]);
    expect(tap).toHaveBeenCalledTimes(1);

    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 }), "bob"));
    expect(within(tile(BILL)).getByTestId("bell-ringing", hidden)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(2);
    await tick(1400);
    await act(async () => signIn("alice"));
    await settle();
    await tick(3000);
    expect(all("paid-stamp")).toHaveLength(0); // dropped once bob was signed in
    expect(announced).toEqual([`${R(480000)} added · Cape Town trip reached its goal.`, "Payment recorded on Electricity."]);
  });
});

describe("goal confetti", () => {
  test("a mark in while the pencil draws: fish from that pot's tile only", async () => {
    const { marks, claims } = slowMarks();
    plansServer();
    await showFeed({ marks });
    await confirm(contribution(480000, capePlan(FULL)));
    await tick(200);
    await act(async () => claims[0]!.answer(true));
    expect(within(tile(POT)).getByTestId("fish-confetti", hidden)).toBeTruthy();
    expect(all("fish-confetti")).toHaveLength(1);
    expect(screen.queryByTestId("fish-confetti")).toBeNull(); // a picture only
  });

  test("a slow mark landing after the pencil's done, or after its moment, throws nothing, on any row", async () => {
    const { marks, claims } = slowMarks();
    plansServer();
    await showFeed({ marks });
    await confirm(contribution(480000, capePlan(FULL)));
    await tick(1400); // past the pencil's 1.35 s, the moment still on
    await act(async () => claims[0]!.answer(true));
    expect(all("fish-confetti")).toHaveLength(0);

    await tick(1000);
    await confirm(contribution(1000, capePlan(FULL)));
    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
    await tick(2400); // the second pot moment is over; the bill's plays
    expect(within(tile(BILL)).getByTestId("bell-ringing", hidden)).toBeTruthy();
    await act(async () => claims[1]!.answer(true));
    expect(all("fish-confetti")).toHaveLength(0);
  });

  test("goal marks that can't be kept: no confetti, and the moment plays on", async () => {
    const { marks, claims } = slowMarks();
    const server = plansServer();
    await showFeed({ marks });
    server.state.plans = [cape(FULL), power(), food()];
    await confirm(contribution(480000, capePlan(FULL)));
    await act(async () => claims[0]!.fail());
    expect(all("fish-confetti")).toHaveLength(0);
    expect(screen.getByTestId("pencil-kitty")).toBeTruthy();
    expect(row(LABELS.full)).toBeTruthy();
  });
});

describe("animations removed", () => {
  test("cold, with a save already waiting and the phone yet to say: nothing until it has, then the end state at once", async () => {
    pendingPreference();
    const server = plansServer();
    await confirm(contribution(180000, capePlan(AT_75))); // confirmed before the feed was opened
    await showFeed();
    expect(row(LABELS.cape)).toBeTruthy();
    expect([tap.mock.calls.length, announced.length, all("coin-drop").length, all("pencil-kitty").length]).toEqual([0, 0, 0, 0]);

    server.state.plans = [cape(AT_75), power(), food()];
    await act(async () => preference.answer(true));
    await settle();
    expect([all("coin-drop").length, all("pencil-kitty").length, all("pot-bar-drawing").length]).toEqual([0, 0, 0]);
    expect(screen.getByTestId("pot-bar")).toBeTruthy();
    expect(row(LABELS.at75)).toBeTruthy();
    expect([tap.mock.calls.length, announced.length]).toEqual([1, 1]);
  });

  test("the phone never saying, or failing to: after a moment, saves play still", async () => {
    pendingPreference();
    plansServer();
    await showFeed();
    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
    expect(tap).not.toHaveBeenCalled();
    await tick(MOTION_WAIT);
    await settle();
    expect(within(tile(BILL)).getByTestId("bell-still", hidden)).toBeTruthy();
    expect(all("bell-ringing")).toHaveLength(0);
    expect(tap).toHaveBeenCalledTimes(1);
    await screen.unmount();

    pendingPreference();
    await showFeed();
    await act(async () => preference.fail());
    await confirm(payment(resource({ usedMinor: 124000, remainingMinor: 0 })));
    expect(all("paid-stamp")).toHaveLength(1);
    expect(all("bell-ringing")).toHaveLength(0);
  });

  test("turned on mid-moment: the end state at once, and turned off again it never plays again", async () => {
    const { marks, claims } = slowMarks();
    plansServer();
    await showFeed({ marks });
    await confirm(contribution(480000, capePlan(FULL)));
    await act(async () => claims[0]!.answer(true));
    expect([all("coin-drop").length, all("fish-confetti").length, all("pencil-kitty").length]).toEqual([1, 1, 1]);

    await turn(true);
    expect([all("coin-drop").length, all("fish-confetti").length, all("pencil-kitty").length]).toEqual([0, 0, 0]);
    expect(screen.getByTestId("header-kitty-cheering")).toBeTruthy(); // the goal's still picture
    await turn(false);
    expect([all("coin-drop").length, all("fish-confetti").length, all("pencil-kitty").length]).toEqual([0, 0, 0]);
    await tick(1200);
    expect(screen.getByTestId("header-kitty")).toBeTruthy();
    expect([tap.mock.calls.length, announced.length]).toEqual([1, 1]);
  });

  test("turned off mid still moment: it doesn't start moving", async () => {
    answerWith(Promise.resolve(true));
    plansServer();
    await showFeed();
    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
    expect(within(tile(BILL)).getByTestId("bell-still", hidden)).toBeTruthy();
    await turn(false);
    expect(all("bell-ringing")).toHaveLength(0);
    expect(all("bell-still")).toHaveLength(1);
  });

  test("the preference: unknown until said, a change heard wins over a late first answer, unknown for long enough is still", async () => {
    pendingPreference();
    const { result, unmount } = await renderHook(() => usePlanMotion());
    expect(result.current).toBeNull();
    await act(async () => changed.forEach((h) => h(true)));
    expect(result.current).toBe(true);
    await act(async () => preference.answer(false));
    expect(result.current).toBe(true);
    await act(async () => changed.forEach((h) => h(false)));
    expect(result.current).toBe(false);
    await tick(MOTION_WAIT);
    expect(result.current).toBe(false);
    await unmount();

    pendingPreference();
    const late = await renderHook(() => usePlanMotion());
    await tick(MOTION_WAIT);
    expect(late.result.current).toBe(true);
    await act(async () => preference.answer(false)); // said at last: from now on, moments may move
    expect(late.result.current).toBe(false);
  });
});

describe("heard once, in words; the art kept out", () => {
  test("each confirmed outcome is announced once, the row says the ledger's figures, and its tile is never read out", async () => {
    const server = plansServer();
    await showFeed();
    expect(screen.queryByTestId(`tile-${POT}`)).toBeNull();
    expect(screen.queryByTestId(`tile-${BILL}`)).toBeNull();
    server.state.plans = [cape(AT_75), power({ usedMinor: 24000, remainingMinor: 100000 }), food()];
    await confirm(contribution(180000, capePlan(AT_75)));
    await tick(1650);
    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
    expect(row(LABELS.part)).toBeTruthy();
    await tick(1400);
    server.state.plans = [cape(AT_75), power({ usedMinor: 124000, remainingMinor: 0 }), food()];
    await confirm(payment(resource({ usedMinor: 124000, remainingMinor: 0 })));
    expect(row(LABELS.paid)).toBeTruthy();
    expect(row(LABELS.at75)).toBeTruthy();
    expect(announced).toEqual([`${R(180000)} added · Cape Town trip is 75% funded.`, "Payment recorded on Electricity.", "Electricity is paid."]);
    // Nothing the moment draws can be reached, and no text of its own is read.
    for (const id of ["paid-stamp", "torn-stub", "coin-drop", "bell-ringing", "bell-still"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryByText("PAID")).toBeNull();
  });

  test("a budget at 90% or over: Kitty's picture is hidden, the row's own figures say it, and nothing is announced", async () => {
    plansServer([food(270000), mine(resource({ id: CAPE, kind: "budget", title: "Eating out", claimedBy: null, targetMinor: 300000, usedMinor: 330000,
      remainingMinor: -30000, budgetPeriod: "monthly" }), { needsYou: false })]);
    await showFeed();
    expect(row(`Groceries, 17 Acacia Rd · This month, ${R(30000)}, Left of ${R(300000)}`)).toBeTruthy();
    expect(row(`Eating out, 17 Acacia Rd · This month, ${R(30000)}, Over ${R(300000)}`)).toBeTruthy();
    expect([all("budget-peek").length, all("budget-cover").length]).toEqual([1, 1]);
    expect(screen.queryByTestId(/^budget-/)).toBeNull();
    expect([tap.mock.calls.length, announced.length]).toEqual([0, 0]);
  });

  test("a list's pictures: never read out or touched, a paw only while moving, and the slip held still in its own room beside the note", async () => {
    await render(<PawStrike timing={momentTiming("strike", false)} />);
    const paw = screen.getByTestId("paw-strike", hidden);
    expect([paw.props.accessibilityElementsHidden, paw.props.importantForAccessibility, paw.props.pointerEvents]).toEqual([true, "no-hide-descendants", "none"]);
    expect(screen.queryByTestId("paw-strike")).toBeNull();
    await screen.rerender(<PawStrike timing={momentTiming("strike", true)} />);
    expect(all("paw-strike")).toHaveLength(0); // the tick already shows it

    await screen.rerender(<CrumpledSlip timing={momentTiming("crumple", true)} />);
    const slip = screen.getByTestId("slip-caught", hidden);
    expect([slip.props.accessibilityElementsHidden, slip.props.importantForAccessibility, slip.props.pointerEvents]).toEqual([true, "no-hide-descendants", "none"]);
    expect(screen.queryByTestId("slip-caught")).toBeNull();
    expect(StyleSheet.flatten(slip.props.style).position).toBeUndefined(); // laid out above the note, never over its amount
  });

  test("at the largest text the exact figures and progress grow and take another line, never cut, in even digits", async () => {
    plansServer([cape({ usedMinor: 98765432, targetMinor: 123456789, remainingMinor: 24691357, askLeftMinor: 0 })]);
    await showFeed();
    for (const text of [R(24691357), `${R(98765432)} of ${R(123456789)}`, "To go"]) {
      const shown = screen.getByText(text);
      expect([shown.props.numberOfLines, shown.props.maxFontSizeMultiplier, shown.props.allowFontScaling]).toEqual([undefined, undefined, undefined]);
    }
    expect(StyleSheet.flatten(screen.getByText(R(24691357)).props.style).fontVariant).toEqual(["tabular-nums"]);
    expect(row(`Cape Town trip, Cape crew, ${R(98765432)} of ${R(123456789)}, 80% funded, ${R(24691357)}, To go`)).toBeTruthy();
  });

  test("a confirmed figure's row changing layout mid-moment, or the phone's text size changing: the coin, the drawing and the pencil carry on in place, once", async () => {
    const usual = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
    const phone = (width: number, fontScale: number) =>
      act(async () => Dimensions.set({ window: { ...usual.window, width, fontScale }, screen: { ...usual.screen, width, fontScale } }));
    try {
      // As reported: a goal of R 1 234 567,00 with nothing in yet, on a 393-point phone, then a fifth of it put in.
      const goal = { title: "Family Trip", targetMinor: 123456700, usedMinor: 0, remainingMinor: 123456700, askPerMemberMinor: null, askLeftMinor: null };
      const fifth = { ...goal, usedMinor: 24691340, remainingMinor: 98765360 };
      const server = plansServer([cape(goal)]);
      await phone(393, 1);
      await showFeed();
      const under = () => within(within(screen.getByRole("button", { name: /^Family Trip, / })).getByTestId("feed-words")).queryByTestId("feed-figure") !== null;
      expect(under()).toBe(false); // on the right, as designed

      server.state.plans = [cape(fifth)];
      await confirm(contribution(24691340, capePlan(fifth)));
      const moment = () => [tile(POT), within(tile(POT)).getByTestId("coin-drop", hidden), screen.getByTestId("pot-bar-new"), screen.getByTestId("pencil-kitty")];
      const playing = moment();
      await tick(500);
      await phone(393, 1.6);
      expect(under()).toBe(true); // the confirmed figures, whole, under the title
      expect(screen.getByText(R(98765360)).props.numberOfLines).toBeUndefined();
      moment().forEach((drawn, i) => expect(drawn).toBe(playing[i]));
      await tick(300);
      await phone(320, 2);
      moment().forEach((drawn, i) => expect(drawn).toBe(playing[i]));
      await phone(393, 1);
      expect(under()).toBe(false);
      moment().forEach((drawn, i) => expect(drawn).toBe(playing[i]));
      expect([tap.mock.calls.length, announced]).toEqual([1, [`${R(24691340)} added · Family Trip is 20% funded.`]]);

      await tick(1650);
      expect(screen.queryByTestId("pencil-kitty")).toBeNull();
      expect(all("coin-drop")).toHaveLength(0);
      expect(screen.getByTestId("pot-bar")).toBeTruthy();
      expect([tap.mock.calls.length, announced.length]).toEqual([1, 1]);
    } finally {
      await act(async () => Dimensions.set(usual));
    }
  });
});

/**
 * The feed's plans, my one group (17 Acacia Rd, a Fridge) at board version 4, and a pot started in it; `hold` keeps the
 * create waiting.
 */
function dealServer() {
  const state = { hold: null as Promise<void> | null, created: [] as any[] };
  const board = (version: number, plan?: PlanResource) =>
    ({ version, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan, items: null });
  const ledger = fakeLedger({
    "GET /me/plans": async () => json(200, [cape(), power(), food()]),
    "GET /groups": async () => json(200, [{ id: FLAT, name: "17 Acacia Rd", baseCurrency: "ZAR", memberCount: 2, myNet: [], createdAt: "2026-01-01T00:00:00Z",
      colour: null, kind: "household", coordinatorMemberId: null }]),
    [`GET /groups/${FLAT}/plans`]: async () => json(200, { version: 4, currency: "ZAR", month: "2026-12", household: true, coordinatorId: null, meId: ME, plans: [], missingRates: 0 }),
    [`POST /groups/${FLAT}/plans`]: async (req) => {
      const body = await req.json();
      await state.hold;
      state.created.push(body);
      return json(201, board(5, resource({ id: body.id, kind: "pot", title: body.title, category: body.category, targetMinor: null, remainingMinor: null,
        claimedBy: null, holderId: ME, custody: "holder" })));
    },
  });
  mockLedger = ledger.client;
  return state;
}

describe("Kitty's cards over the feed", () => {
  const SAID = "Pot started: Weekend away, in 17 Acacia Rd.";
  const LANDED = [{ translateY: 0 }, { scale: 0.6 }, { rotate: "0deg" }];
  const startButton = () => screen.getByRole("button", { name: "Start a plan" });
  const flight = () => StyleSheet.flatten(screen.getByTestId("dealt-pot", hidden).props.style).transform;
  const dealt = () => screen.queryByTestId("plan-dealt");

  /** Start a plan, the pot card, its sheet filled in for 17 Acacia Rd, and its summary. */
  async function toSummary() {
    await fireEvent.press(startButton());
    await settle();
    await fireEvent.press(screen.getByRole("button", { name: "Pot: Save up together", ...hidden }));
    await settle();
    await fireEvent.changeText(screen.getByLabelText("Name"), "Weekend away");
    await fireEvent.press(screen.getByRole("radio", { name: "17 Acacia Rd" }));
    await fireEvent.press(screen.getByRole("radio", { name: "Transport" }));
    await fireEvent.press(screen.getByRole("button", { name: "Review the plan" }));
    await settle();
  }
  const confirmStart = async () => {
    await fireEvent.press(screen.getByRole("button", { name: "Confirm: start Weekend away in 17 Acacia Rd" }));
    await settle();
  };

  test("the phone yet to say: the cards are dealt still, already in their fan, and its answer never starts them moving", async () => {
    pendingPreference();
    dealServer();
    await showFeed();
    await fireEvent.press(startButton());
    const fan = () => ["pot", "budget", "bill", "list"].map((k) => {
      const { opacity, transform } = StyleSheet.flatten(screen.getByTestId(`card-${k}`, hidden).props.style) as { opacity: number; transform: any[] };
      return [opacity, transform[0].translateY];
    });
    expect(fan()).toEqual([[1, 14], [1, 3], [1, 3], [1, 14]]);
    await act(async () => preference.answer(false));
    await settle();
    expect(fan()).toEqual([[1, 14], [1, 3], [1, 3], [1, 14]]);
  });

  test("a save confirmed while the cards are out never plays under them: once, when they're put away", async () => {
    dealServer();
    await showFeed();
    await fireEvent.press(startButton());
    await confirm(payment(resource({ usedMinor: 24000, remainingMinor: 100000 })));
    await tick(3000);
    expect([all("bell-ringing").length, all("torn-stub").length, tap.mock.calls.length, announced.length]).toEqual([0, 0, 0, 0]);

    await fireEvent.press(startButton());
    await settle();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();
    expect(within(tile(BILL)).getByTestId("bell-ringing", hidden)).toBeTruthy();
    expect([tap.mock.calls.length, announced]).toEqual([1, ["Payment recorded on Electricity."]]);
  });

  test("confirmed: said and felt once; still at once when animations go mid-flight; kept through re-renders and a group's Start a plan; opened once", async () => {
    const opened = jest.fn();
    const handled = jest.fn();
    const server = dealServer();
    await showFeed({ onOpenPlan: opened });
    await toSummary();
    expect([server.created.length, tap.mock.calls.length, announced.length]).toEqual([0, 0, 0]);
    await confirmStart();
    expect(dealt()!.props.accessibilityLabel).toBe("Pot Weekend away dealt to the Fridge, 17 Acacia Rd. Opening it.");
    expect([tap.mock.calls.length, announced]).toEqual([1, [SAID]]);
    // Nothing behind it can put the cards away or deal them again while it's being dealt.
    expect(screen.getByRole("button", { name: "Start a plan", expanded: true, disabled: true })).toBeTruthy();
    await fireEvent.press(startButton());
    expect(dealt()).toBeTruthy();

    await tick(200);
    await turn(true);
    await screen.rerender(<PlansScreen reactions={queue} onOpenPlan={opened} startIn={FLAT} onStartHandled={handled} />);
    expect(flight()).toEqual(LANDED); // where it ends, at once, never left half flown
    expect(handled).toHaveBeenCalledTimes(1);
    expect(dealt()).toBeTruthy(); // the group's Start a plan never deals the cards again over it

    await tick(1000); // 1.2s since it was dealt: the hold is kept, not restarted
    expect(opened).not.toHaveBeenCalled();
    await tick(100);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith({ groupId: FLAT, planId: server.created[0].id, kind: "pot" });
    await tick(5000);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(dealt()).toBeNull();
    expect(screen.getByRole("button", { name: "Start a plan", expanded: false, disabled: false })).toBeTruthy();
    expect([server.created.length, tap.mock.calls.length, announced]).toEqual([1, 1, [SAID]]);
  });

  test("the feed left mid-deal: nothing opens out of sight; back in view, still, it opens once", async () => {
    const opened = jest.fn();
    dealServer();
    await showFeed({ onOpenPlan: opened });
    await toSummary();
    await confirmStart();
    await tick(300);
    await act(async () => focus(false));
    await tick(5000);
    expect(opened).not.toHaveBeenCalled();
    await screen.rerender(<PlansScreen reactions={queue} onOpenPlan={opened} />);
    expect(flight()).toEqual(LANDED);

    await act(async () => focus(true));
    await tick(800);
    expect(opened).not.toHaveBeenCalled();
    await tick(100);
    expect(opened).toHaveBeenCalledTimes(1);
    await tick(5000);
    expect([opened.mock.calls.length, tap.mock.calls.length, announced]).toEqual([1, 1, [SAID]]);
  });

  test("answered while the feed is out of view: not said, felt or opened until it's back, then once", async () => {
    const opened = jest.fn();
    const server = dealServer();
    await showFeed({ onOpenPlan: opened });
    await toSummary();
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    await confirmStart();
    await act(async () => focus(false));
    await act(async () => release());
    await settle();
    await tick(5000);
    expect([server.created.length, tap.mock.calls.length, announced.length, opened.mock.calls.length]).toEqual([1, 0, 0, 0]);

    await act(async () => focus(true));
    await settle();
    expect([tap.mock.calls.length, announced]).toEqual([1, [SAID]]);
    await tick(1300);
    expect(opened).toHaveBeenCalledTimes(1);
    await tick(5000);
    expect([opened.mock.calls.length, tap.mock.calls.length, announced.length]).toEqual([1, 1, 1]);
  });

  test("another account signing in mid-deal or mid-send: nothing opens, is said or felt for the first", async () => {
    const opened = jest.fn();
    const server = dealServer();
    await showFeed({ onOpenPlan: opened });
    await toSummary();
    await confirmStart();
    expect(tap).toHaveBeenCalledTimes(1);
    await act(async () => signIn("bob"));
    await settle();
    await tick(5000);
    expect([opened.mock.calls.length, tap.mock.calls.length, announced.length]).toEqual([0, 1, 1]);
    expect(dealt()).toBeNull();
    expect(screen.queryByRole("header", { name: "What are we planning?" })).toBeNull();

    await act(async () => signIn("alice"));
    await settle();
    await toSummary();
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    await confirmStart();
    await act(async () => signIn("bob"));
    await act(async () => release());
    await settle();
    await tick(5000);
    expect(server.created).toHaveLength(2);
    expect([opened.mock.calls.length, tap.mock.calls.length, announced.length]).toEqual([0, 1, 1]);
    expect(dealt()).toBeNull();
  });
});
