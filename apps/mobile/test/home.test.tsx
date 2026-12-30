import type { PlanResource } from "@kitty/core";
import { formatMoney as fmt } from "@kitty/money";
import * as Network from "expo-network";
import { router } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo, Text } from "react-native";
import Groups from "../src/app/(app)/(tabs)/groups";
import Home from "../src/app/(app)/(tabs)/home";
import Plans from "../src/app/(app)/(tabs)/plans";
import { useAuth } from "../src/auth/AuthProvider";
import { writeCache } from "../src/offline/cache";
import { PLANS_CACHE } from "../src/plans/planFeed";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));

const routes = {
  "(app)/(tabs)/home": Home,
  "(app)/(tabs)/groups": Groups,
  "(app)/(tabs)/plans": Plans,
  "(app)/groups/new": () => <Text>New group page</Text>,
  "(app)/join": () => <Text>Join page</Text>,
  "(app)/limit": () => <Text>Limit page</Text>,
};
const USER = "test-user"; // render-app's signed-in user
const ME = { id: "m1", displayName: "Sam Smith", email: "sam@example.com" };
const summary = (id: string, name: string, netMinor: number) => ({ id, name, baseCurrency: "ZAR", memberCount: 3, myNet: netMinor ? [{ currency: "ZAR", netMinor }] : [] });

const FLAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TRIP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const POWER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const CAPE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const SHOP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
const FOOD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const RENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
const MILK = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
const resource = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: POWER, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 0, remainingMinor: 124000, dueOn: null,
  monthly: false, estimated: false, claimedBy: ME.id, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const mine = (plan: PlanResource, over: Record<string, unknown> = {}) =>
  ({ groupId: FLAT, groupName: "Flat", groupKind: "household", currency: "ZAR", needsYou: true, plan, ...over });
const shopPlan = () => resource({ id: SHOP, kind: "list", title: "Shopping", claimedBy: null, targetMinor: null, remainingMinor: null, itemCount: 9, itemsLeft: 6 });
const power = () => mine(resource());
const cape = () => mine(resource({ id: CAPE, kind: "pot", title: "Cape Town trip", claimedBy: null, custody: "members", targetMinor: 1200000, usedMinor: 720000,
  remainingMinor: 480000, askPerMemberMinor: 400000, askLeftMinor: 240000 }), { groupId: TRIP, groupName: "Cape crew" });
const shop = () => mine(shopPlan());
const rent = () => mine(resource({ id: RENT, title: "Rent", claimedBy: null, targetMinor: 800000, remainingMinor: 800000 }));
const food = () => mine(resource({ id: FOOD, kind: "budget", title: "Groceries", claimedBy: null, targetMinor: 300000, usedMinor: 210000, remainingMinor: 90000,
  budgetPeriod: "monthly" }), { needsYou: false });
/** Next up's rows, as read out. */
const NEXT = {
  cape: `Cape Town trip, Cape crew, Your part left, ${fmt(240000, "ZAR")}`,
  shop: "Shopping, Flat, Open list, 6 items",
  power: `Electricity, Flat, Claimed, ${fmt(124000, "ZAR")}`,
  rent: `Rent, Flat, ${fmt(800000, "ZAR")}`,
};
const nextUp = () => screen.queryAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => Object.values(NEXT).includes(l));

/** My groups, me, and /me/plans with the Shopping list behind it; `down` drops every request. */
function server(groups: unknown[], plans: unknown[] = [], down = false) {
  const state = { plans, down, me: (() => json(200, ME)) as () => Response | Promise<Response> };
  const routes: Record<string, Handler> = {
    "GET /groups": () => json(200, groups),
    "GET /me": () => state.me(),
    "GET /me/plans": () => json(200, state.plans),
    [`GET /groups/${FLAT}/plans/${SHOP}`]: () => json(200, {
      version: 3, currency: "ZAR", month: "2026-12", meId: ME.id, missingRates: 0, activity: [], plan: shopPlan(),
      items: [{ id: MILK, text: "Milk", quantity: 1, estimatedPriceMinor: null, addedById: ME.id, position: 0, ticked: false }],
    }),
  };
  const fake = fakeLedger(Object.fromEntries(Object.entries(routes).map(([k, h]) => [k, (req: Request) => (state.down ? Promise.reject(new TypeError("Network request failed")) : h(req))])));
  return { client: fake.client, state, reads: (path = "/me/plans") => fake.calls.filter((c) => c.method === "GET" && c.path === path).length };
}
const ledger = (groups: unknown[], down = false) => server(groups, [], down).client;
const reduceMotion = (on: boolean) => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(on);
afterEach(() => jest.restoreAllMocks());

test("the coin opens on what I'm owed across my groups, and greets me", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  expect(await screen.findByText("You're owed")).toBeTruthy();
  expect(screen.getByText(fmt(52000, "ZAR"))).toBeTruthy();
  expect(screen.queryByText("You owe")).toBeNull();
  expect(await screen.findByText(/^Good (morning|afternoon|evening), Sam$/)).toBeTruthy();
});

test("pressing the coin flips it to what I owe", async () => {
  reduceMotion(true);
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: /^You're owed .*Double-tap to see what you owe\.$/ }));
  expect(await screen.findByText("You owe")).toBeTruthy();
  expect(screen.getByText(fmt(36700, "ZAR"))).toBeTruthy();
});

test("a second press while the coin is turning is ignored", async () => {
  reduceMotion(false);
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  const coin = await screen.findByRole("button", { name: /^You're owed/ });
  jest.useFakeTimers();
  try {
    await fireEvent.press(coin);
    await fireEvent.press(coin);
    for (let i = 0; i < 40; i++) await act(async () => void jest.advanceTimersByTime(100)); // 4 s: room for two flips
    expect(screen.getByText("You owe")).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test("with no groups, a welcome: start a group or join one, and no AI box yet", async () => {
  await renderApp(routes, ledger([]), "/home");
  expect(await screen.findByText("Start your first group")).toBeTruthy();
  expect(screen.getByText("For your flat, a trip or a dinner. Kitty keeps track of who owes what.")).toBeTruthy();
  expect(screen.getByText("All square")).toBeTruthy();
  expect(screen.getByText("Once you're in a group, you can tell Kitty about expenses in plain words.")).toBeTruthy();
  expect(screen.queryByText("Tell Kitty")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Join with an invite link" }));
  expect(await screen.findByText("Join page")).toBeTruthy();
});

test("Start a group opens the new group page", async () => {
  await renderApp(routes, ledger([]), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: "Start a group" }));
  expect(await screen.findByText("New group page")).toBeTruthy();
});

test("with groups, the AI box is introduced", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700)]), "/home");
  expect(await screen.findByText("Tell Kitty")).toBeTruthy();
  expect(screen.getByText("Add an expense or ask a question in plain words, like ‘petrol R600 with Sam’ or ‘how much do I owe?’")).toBeTruthy();
});

test("the top three groups, biggest balance first, and See all", async () => {
  const { app } = await renderApp(
    routes,
    ledger([summary("a", "Small", -100), summary("b", "Big", 90000), summary("c", "Mid", -5000), summary("d", "Even", 0)]),
    "/home",
  );
  expect(await screen.findByText("Big")).toBeTruthy();
  expect(screen.getByText("Mid")).toBeTruthy();
  expect(screen.getByText("Small")).toBeTruthy();
  expect(screen.queryByText("Even")).toBeNull();
  await fireEvent.press(screen.getByRole("link", { name: "See all" }));
  await waitFor(() => expect(app.getPathname()).toBe("/groups"));
});

test("offline, Home opens from the last copy of my groups", async () => {
  await writeCache("test-user", "groups", [summary("a", "Flat", -36700)]);
  await renderApp(routes, ledger([], true), "/home");
  expect(await screen.findByText(fmt(36700, "ZAR"))).toBeTruthy();
  expect(screen.getByText(/^Offline · last updated \d{2}:\d{2}$/)).toBeTruthy();
});

describe("opened offline, with nothing pressed since", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(Network.addNetworkStateListener).mockClear();
  });
  afterEach(() => jest.useRealTimers());
  const networkIs = (up: boolean) =>
    act(async () => jest.mocked(Network.addNetworkStateListener).mock.calls.forEach(([hear]) => hear({ isConnected: up, isInternetReachable: up } as any)));
  const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
  const note = () => screen.queryByText(/^Offline · last updated/);

  /** Home from the phone's copies: I owe R367 and Electricity is next. The ledger has moved on to R123 and the Cape Town pot. */
  async function open() {
    await writeCache(USER, "groups", [summary("a", "Flat", -36700)]);
    await writeCache(USER, PLANS_CACHE, [power()]);
    const s = server([summary("a", "Flat", -12300)], [cape()], true);
    await renderApp(routes, s.client, "/home");
    await networkIs(false);
    expect(await screen.findByText(fmt(36700, "ZAR"))).toBeTruthy();
    await waitFor(() => expect(nextUp()).toEqual([NEXT.power]));
    expect(note()).toBeTruthy();
    return s;
  }

  test("the connection comes back: the balance and Next up are read again, the note goes, and that's the end of it", async () => {
    const s = await open();
    const before = [s.reads("/groups"), s.reads()];
    await pass(600_000);
    expect([s.reads("/groups"), s.reads()]).toEqual(before); // nothing is asked while there's no connection

    s.state.down = false;
    await networkIs(true);
    await waitFor(() => expect(screen.getByText(fmt(12300, "ZAR"))).toBeTruthy());
    await waitFor(() => expect(nextUp()).toEqual([NEXT.cape]));
    expect(note()).toBeNull();
    await pass(600_000);
    expect([s.reads("/groups"), s.reads()]).toEqual(before.map((n) => n + 1));
  });

  test("the connection is back before the ledger can be reached: the note stays until a later try gets through", async () => {
    const s = await open();
    await networkIs(true);
    expect(note()).toBeTruthy();
    expect(screen.getByText(fmt(36700, "ZAR"))).toBeTruthy();
    s.state.down = false;
    await pass(2_000);
    expect(screen.getByText(fmt(12300, "ZAR"))).toBeTruthy();
    expect(note()).toBeNull();
  });

  test("the ledger never answers: four tries, then none until the next reconnect", async () => {
    const s = await open();
    const before = s.reads("/groups");
    await networkIs(true);
    await networkIs(true); // Android reports the same connection more than once
    await pass(600_000);
    expect(s.reads("/groups")).toBe(before + 4);
    expect(note()).toBeTruthy();
    await networkIs(false);
    await networkIs(true);
    expect(s.reads("/groups")).toBe(before + 5);
  });

  describe("the greeting, which has no copy on the phone", () => {
    const hello = (name = "\\S*") => screen.queryByText(new RegExp(`^Good (morning|afternoon|evening), ${name}$`));

    test("the connection comes back: it gets my name, once", async () => {
      const s = await open();
      const before = s.reads("/me");
      await pass(600_000);
      expect(s.reads("/me")).toBe(before);
      expect(hello()).toBeNull();

      s.state.down = false;
      await networkIs(true);
      await waitFor(() => expect(hello("Sam")).toBeTruthy());
      await networkIs(false);
      await networkIs(true);
      await pass(600_000);
      expect(s.reads("/me")).toBe(before + 1);
    });

    test("only my name can't be read: four tries, then none until the next reconnect", async () => {
      const s = await open();
      const before = s.reads("/me");
      s.state.me = () => Promise.reject(new TypeError("Network request failed"));
      s.state.down = false;
      await networkIs(true);
      await networkIs(true); // Android reports the same connection more than once
      await pass(600_000);
      expect(note()).toBeNull(); // my groups are up to date meanwhile
      expect(s.reads("/me")).toBe(before + 4);
      expect(hello()).toBeNull();

      s.state.me = () => json(200, ME);
      await networkIs(false);
      await networkIs(true);
      await waitFor(() => expect(hello("Sam")).toBeTruthy());
      expect(s.reads("/me")).toBe(before + 5);
    });

    test("a 404 is final: it isn't asked again", async () => {
      const s = await open();
      const before = s.reads("/me");
      s.state.me = () => json(404, { code: "not_found" });
      s.state.down = false;
      await networkIs(true);
      await pass(600_000);
      await networkIs(false);
      await networkIs(true);
      await pass(600_000);
      expect(s.reads("/me")).toBe(before + 1);
      expect(hello()).toBeNull();
    });

    test("a slow first answer isn't asked for twice", async () => {
      const s = server([summary("a", "Flat", -36700)]);
      s.state.me = () => new Promise((resolve) => setTimeout(() => resolve(json(200, ME)), 5_000));
      await renderApp(routes, s.client, "/home");
      await waitFor(() => expect(s.reads("/me")).toBe(1));
      await pass(4_000);
      expect(hello()).toBeNull();
      await pass(2_000);
      expect(hello("Sam")).toBeTruthy();
      await pass(600_000);
      expect(s.reads("/me")).toBe(1);
    });

    test("someone else signs in while it can't be read: never the last account's name", async () => {
      let auth!: ReturnType<typeof useAuth>;
      const HomeWithAuth = () => {
        auth = useAuth();
        return <Home />;
      };
      const s = server([summary("a", "Flat", -36700)]);
      const { authClient } = await renderApp({ ...routes, "(app)/(tabs)/home": HomeWithAuth }, s.client, "/home");
      await waitFor(() => expect(hello("Sam")).toBeTruthy());

      s.state.me = () => Promise.reject(new TypeError("Network request failed"));
      const expiresAt = Math.floor(Date.now() / 1000) + 3600;
      jest.mocked(authClient.login).mockResolvedValue({ kind: "signedIn", tokens: { accessToken: fakeAccessToken("bob"), refreshToken: "r2", expiresAt } });
      await act(async () => void (await auth.login({ email: "bob@example.com", password: "pw" })));
      expect(auth.userKey).toBe("bob");
      expect(hello()).toBeNull();

      s.state.me = () => json(200, { id: "m2", displayName: "Bob Jones", email: "bob@example.com" });
      await pass(2_000);
      expect(hello("Bob")).toBeTruthy();
    });
  });
});

test("Set a limit opens the limit setting", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700)]), "/home");
  await fireEvent.press(await screen.findByRole("link", { name: "Set a limit" }));
  expect(await screen.findByText("Limit page")).toBeTruthy();
});

test("owing only, the coin shows what I owe and doesn't flip", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700)]), "/home");
  expect(await screen.findByLabelText(`You owe ${fmt(36700, "ZAR")}.`)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^You owe/ })).toBeNull();
});

describe("Next up", () => {
  test("under the coin: only what needs me, the first three in the ledger's order", async () => {
    await renderApp(routes, server([summary("a", "Flat", -36700)], [food(), cape(), rent(), shop(), power()]).client, "/home");
    expect(await screen.findByRole("header", { name: "Next up" })).toBeTruthy();
    expect(nextUp()).toEqual([NEXT.cape, NEXT.rent, NEXT.shop]); // not by kind or amount, and never On track
    expect(screen.queryByText("Groceries")).toBeNull();
    expect(screen.getAllByText(/^(You owe|Next up|Tell Kitty)$/).map((t) => t.props.children)).toEqual(["You owe", "Next up", "Tell Kitty"]);
  });

  test("pressing one opens that plan on the Plans tab; coming back reads my plans again", async () => {
    const s = server([summary("a", "Flat", -36700)], [cape(), shop(), power()]);
    const { app } = await renderApp(routes, s.client, "/home");
    await fireEvent.press(await screen.findByRole("button", { name: NEXT.shop }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy(); // the list itself, not just the tab
    expect(app.getPathname()).toBe("/plans");

    s.state.plans = [power(), food()];
    const before = s.reads();
    await act(async () => router.back());
    await waitFor(() => expect(nextUp()).toEqual([NEXT.power]));
    expect(s.reads()).toBeGreaterThan(before);
    expect(app.getPathname()).toBe("/home");
  });

  test("pull to refresh reads my plans again", async () => {
    const s = server([summary("a", "Flat", -36700)], [cape()]);
    await renderApp(routes, s.client, "/home");
    await screen.findByRole("button", { name: NEXT.cape });
    s.state.plans = [shop(), power()];
    await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await waitFor(() => expect(nextUp()).toEqual([NEXT.shop, NEXT.power]));
  });

  test("a pot its holder spent from: what's to go as the ledger says, never what spending left held", async () => {
    // R3000 put in toward R12000, R500 of it spent: R9000 to go, R2500 held.
    const kept = mine(resource({ id: CAPE, kind: "pot", title: "Cape Town trip", claimedBy: null, custody: "holder", holderId: "m2", targetMinor: 1200000,
      usedMinor: 250000, remainingMinor: 900000 }), { groupId: TRIP, groupName: "Cape crew" });
    await renderApp(routes, server([summary("a", "Flat", -36700)], [kept]).client, "/home");
    expect(await screen.findByRole("button", { name: `Cape Town trip, Cape crew, To go, ${fmt(900000, "ZAR")}` })).toBeTruthy();
    expect(screen.queryByText(fmt(950000, "ZAR"))).toBeNull(); // never the goal less what's held
  });

  test("nothing needs me: nothing shown", async () => {
    const s = server([summary("a", "Flat", -36700)], [food()]);
    await renderApp(routes, s.client, "/home");
    await screen.findByText("Tell Kitty");
    await waitFor(() => expect(s.reads()).toBe(1));
    await act(async () => {});
    expect(screen.queryByText("Next up")).toBeNull();
  });

  test("with no groups, only the welcome, even with plans that need me", async () => {
    const s = server([], [cape()]);
    await renderApp(routes, s.client, "/home");
    expect(await screen.findByText("Start your first group")).toBeTruthy();
    await waitFor(() => expect(s.reads()).toBe(1));
    await act(async () => {});
    expect(screen.queryByText("Next up")).toBeNull();
    expect(nextUp()).toEqual([]);
  });

  test("offline: from this account's copy on the phone, never another account's", async () => {
    await writeCache(USER, "groups", [summary("a", "Flat", -36700)]);
    await writeCache(USER, PLANS_CACHE, [power()]);
    await writeCache("bob", PLANS_CACHE, [cape(), shop()]);
    await renderApp(routes, server([], [], true).client, "/home");
    expect(await screen.findByRole("button", { name: NEXT.power })).toBeTruthy();
    expect(nextUp()).toEqual([NEXT.power]);
  });

  test("offline with no copy of my own: no Next up, and Home still opens", async () => {
    await writeCache(USER, "groups", [summary("a", "Flat", -36700)]);
    await writeCache("bob", PLANS_CACHE, [cape(), shop()]);
    await renderApp(routes, server([], [], true).client, "/home");
    expect(await screen.findByText(fmt(36700, "ZAR"))).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByText("Next up")).toBeNull();
    expect(nextUp()).toEqual([]);
  });
});
