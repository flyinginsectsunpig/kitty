import { formatMoney as fmt } from "@kitty/money";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo, Text } from "react-native";
import Groups from "../src/app/(app)/(tabs)/groups";
import Home from "../src/app/(app)/(tabs)/home";
import { writeCache } from "../src/offline/cache";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/home": Home,
  "(app)/(tabs)/groups": Groups,
  "(app)/groups/new": () => <Text>New group page</Text>,
  "(app)/join": () => <Text>Join page</Text>,
  "(app)/limit": () => <Text>Limit page</Text>,
};
const ME = { id: "m1", displayName: "Sam Smith", email: "sam@example.com" };
const summary = (id: string, name: string, netMinor: number) => ({ id, name, baseCurrency: "ZAR", memberCount: 3, myNet: netMinor ? [{ currency: "ZAR", netMinor }] : [] });

function ledger(groups: unknown[], down = false, personal?: Handler) {
  const routes: Record<string, Handler> = { "GET /groups": () => json(200, groups), "GET /me": () => json(200, ME), ...(personal ? { "GET /me/personal": personal } : {}) };
  return fakeLedger(Object.fromEntries(Object.entries(routes).map(([k, h]) => [k, (req: Request) => (down ? Promise.reject(new TypeError("Network request failed")) : h(req))]))).client;
}
const reduceMotion = (on: boolean) => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(on);
afterEach(() => jest.restoreAllMocks());

test("the coin shows what I owe across my groups, and greets me", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  expect(await screen.findByText("You owe")).toBeTruthy();
  expect(screen.getByText(fmt(36700, "ZAR"))).toBeTruthy();
  expect(await screen.findByText(/^Good (morning|afternoon|evening), Sam$/)).toBeTruthy();
});

test("pressing the coin flips it to what I'm owed", async () => {
  reduceMotion(true);
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: /^You owe .*Double-tap to see what you're owed\.$/ }));
  expect(await screen.findByText("You're owed")).toBeTruthy();
  expect(screen.getByText(fmt(52000, "ZAR"))).toBeTruthy();
});

test("a second press while the coin is turning is ignored", async () => {
  reduceMotion(false);
  await renderApp(routes, ledger([summary("a", "Flat", -36700), summary("b", "Trip", 52000)]), "/home");
  const coin = await screen.findByRole("button", { name: /^You owe/ });
  jest.useFakeTimers();
  try {
    await fireEvent.press(coin);
    await fireEvent.press(coin);
    for (let i = 0; i < 40; i++) await act(async () => void jest.advanceTimersByTime(100)); // 4 s: room for two flips
    expect(screen.getByText("You're owed")).toBeTruthy();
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

test("Set a limit opens the limit setting", async () => {
  await renderApp(routes, ledger([summary("a", "Flat", -36700)]), "/home");
  await fireEvent.press(await screen.findByRole("link", { name: "Set a limit" }));
  expect(await screen.findByText("Limit page")).toBeTruthy();
});

describe("with bills and pay", () => {
  const rent = { id: "r1", name: "Rent", expectedMinor: 600000, currency: "ZAR", varies: false, repeat: "monthly", dayOfMonth: 1, onDate: null, dueOn: "2026-12-01", paid: false, actualMinor: null, paidDueOn: null, removed: false };
  const personal = (pay: unknown = null) => () => json(200, { pay, period: { start: "2026-12-01", end: "2026-12-31" }, bills: [rent], later: [] });

  test("You owe adds this period's unpaid bills to what you owe friends", async () => {
    await renderApp(routes, ledger([summary("a", "Flat", -36700)], false, personal()), "/home");
    expect(await screen.findByText(fmt(636700, "ZAR"))).toBeTruthy();
    expect(screen.getByText(`${fmt(36700, "ZAR")} friends · ${fmt(600000, "ZAR")} bills`)).toBeTruthy();
  });

  test("with pay set, the coin shows what's left of it", async () => {
    await renderApp(routes, ledger([summary("a", "Flat", -36700)], false, personal({ payMinor: 1800000, currency: "ZAR", payday: 1 })), "/home");
    expect(await screen.findByText("Left of your pay")).toBeTruthy();
    expect(screen.getByText(fmt(1163300, "ZAR"))).toBeTruthy();
  });

  test("if bills can't load, the coin still shows what you owe friends", async () => {
    await renderApp(routes, ledger([summary("a", "Flat", -36700)], false, () => json(500, { code: "boom" })), "/home");
    expect(await screen.findByText("You owe")).toBeTruthy();
    expect(screen.getByText(fmt(36700, "ZAR"))).toBeTruthy();
  });

  test("with bills but no groups yet, the welcome's coin still counts the bills", async () => {
    await renderApp(routes, ledger([], false, personal()), "/home");
    expect(await screen.findByText("Start your first group")).toBeTruthy();
    expect(await screen.findByText(`${fmt(600000, "ZAR")} in bills`)).toBeTruthy();
  });

  test("pulling down refreshes bills and pay too", async () => {
    const { client, calls } = fakeLedger({ "GET /groups": () => json(200, [summary("a", "Flat", -36700)]), "GET /me": () => json(200, ME), "GET /me/personal": personal() });
    await renderApp(routes, client, "/home");
    await screen.findByText(fmt(636700, "ZAR"));
    const before = calls.filter((c) => c.path === "/me/personal").length;
    await waitFor(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
    await waitFor(() => expect(calls.filter((c) => c.path === "/me/personal").length).toBeGreaterThan(before));
  });

  test("bills from the offline copy are flagged even when the groups loaded fine", async () => {
    await writeCache("test-user", "personal", { pay: null, period: { start: "2026-12-01", end: "2026-12-31" }, bills: [rent], later: [] });
    await renderApp(routes, ledger([summary("a", "Flat", -36700)], false, () => Promise.reject(new TypeError("Network request failed"))), "/home");
    expect(await screen.findByText(fmt(636700, "ZAR"))).toBeTruthy();
    expect(screen.getByText(/^Offline · last updated \d{2}:\d{2}$/)).toBeTruthy();
  });
});

