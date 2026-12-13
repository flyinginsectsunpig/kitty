import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ExpenseWriteDto } from "@kitty/api-client";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { useRef } from "react";
import { AccessibilityInfo, Alert, Pressable, Text } from "react-native";
import type { AiClient } from "../src/ai";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Roulette from "../src/app/(app)/groups/[id]/roulette";
import Wrapped from "../src/app/(app)/groups/[id]/wrapped";
import Overview from "../src/app/(app)/groups/[id]/index";
import Groups from "../src/app/(app)/(tabs)/groups";
import Home from "../src/app/(app)/(tabs)/home";
import TabsLayout from "../src/app/(app)/(tabs)/_layout";
import { WaitingToSync } from "../src/components/WaitingToSync";
import { useCachedLoad } from "../src/hooks/useCachedLoad";
import { readCache, writeCache } from "../src/offline/cache";
import { enqueue, listQueue } from "../src/offline/queue";
import { useOffline } from "../src/offline/OfflineProvider";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { openTellKitty } from "./support/tell-kitty";
import { renderApp } from "./support/render-app";

/** Review leftovers from phases 6a, 6b and 6c (the tidy-up PR). */

const network = () => jest.requireMock("expo-network");
let goOnline: (up: boolean) => Promise<void>;
beforeEach(() => {
  let listener: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void) | undefined;
  network().addNetworkStateListener.mockImplementation((cb: typeof listener) => ((listener = cb), { remove: () => {} }));
  goOnline = async (up) => act(async () => listener?.({ isConnected: up, isInternetReachable: up }));
});
afterEach(() => {
  jest.restoreAllMocks();
  network().getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

test("Discard says it only leaves this phone, since the first try may have reached the group", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const body = { id: "e1", description: "Petrol", category: "food", currency: "ZAR", amountMinor: 100, occurredOn: "2026-11-30",
    payers: [{ memberId: ME, amountMinor: 100 }], split: { method: "equal", participants: [{ memberId: ME, value: null }] }, version: null } as ExpenseWriteDto;
  await enqueue("test-user", { id: "e1", groupId: G, groupName: "Flat 4B", idempotencyKey: "k1", body });
  await renderApp({ "(app)/(tabs)/groups": () => <WaitingToSync items={[]} /> , "(app)/q": function Q() {
    const { queue } = useOffline();
    return <WaitingToSync items={queue} />;
  } }, fakeLedger(groupRoutes()).client, "/q");
  await fireEvent.press(await screen.findByRole("button", { name: "Discard Petrol" }));
  expect(alert.mock.calls[0]![1]).toBe(
    "This removes it from your phone only. If your first try reached Kitty before the connection dropped, it's already in the group.",
  );
});

test("offline, the groups list's New group needs a connection", async () => {
  network().getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
  const { client } = fakeLedger(groupRoutes({ "GET /groups": () => json(200, [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]) }));
  await renderApp({ "(app)/(tabs)/_layout": TabsLayout, "(app)/(tabs)/groups": Groups }, client, "/groups");
  await waitFor(() => expect(screen.getByRole("link", { name: "New group" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true })));
  expect(screen.getAllByText("Needs a connection").length).toBeGreaterThan(0);
});

test.each([
  ["Home", "/home"],
  ["a group's page", `/groups/${G}`],
])("what you typed in the sentence box survives a connection blip on %s, and Go waits for the connection", async (_name, url) => {
  const { client } = fakeLedger(groupRoutes({
    "GET /groups": () => json(200, [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    [`GET /groups/${G}/balances`]: () => json(200, { currencies: [], converted: null }),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
  }));
  await renderApp({ "(app)/(tabs)/home": Home, "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview }, client, url);
  if (url !== "/home") await openTellKitty();
  await fireEvent.changeText(await screen.findByLabelText("Add an expense or a reminder in a sentence"), "petrol R600 with Sam");
  await goOnline(false);
  expect(screen.getByLabelText("Add an expense or a reminder in a sentence").props.value).toBe("petrol R600 with Sam");
  expect(screen.getByRole("button", { name: "Go" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  await goOnline(true);
  expect(screen.getByLabelText("Add an expense or a reminder in a sentence").props.value).toBe("petrol R600 with Sam");
  expect(screen.getByRole("button", { name: "Go" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
});

test("a slow failed load never replaces newer data, or puts the offline note over it", async () => {
  await writeCache("test-user", "probe", "cached");
  let fail: (() => void) | undefined;
  let next = "first";
  function Probe() {
    // A load answers with `next` at once, except while `next` is "slow": then it waits and fails.
    const state = useCachedLoad<string>("probe", (): Promise<{ data: string; response: Response }> => {
      if (next !== "slow") return Promise.resolve({ data: next, response: new Response(null, { status: 200 }) });
      return new Promise((_resolve, reject) => (fail = () => reject(new TypeError("Network request failed"))));
    }, []);
    return (
      <>
        <Text>{`data: ${state.data ?? "-"}`}</Text>
        <Text>{state.offlineSince === null ? "online" : "offline note"}</Text>
        <Text>{`error: ${state.error ?? "none"}`}</Text>
        <Pressable accessibilityRole="button" onPress={() => void state.reload()}>
          <Text>Reload</Text>
        </Pressable>
      </>
    );
  }
  await renderApp({ "(app)/probe": Probe }, fakeLedger(groupRoutes()).client, "/probe");
  await screen.findByText("data: first");
  next = "slow";
  await fireEvent.press(screen.getByRole("button", { name: "Reload" })); // slow, will fail
  next = "fresh";
  await fireEvent.press(screen.getByRole("button", { name: "Reload" })); // answers at once
  expect(await screen.findByText("data: fresh")).toBeTruthy();
  await act(async () => fail!());
  await act(() => new Promise<void>((r) => require("timers").setTimeout(r, 50))); // the router's harness fakes the global timers
  expect(screen.getByText("data: fresh")).toBeTruthy();
  expect(screen.getByText("online")).toBeTruthy();
  expect(screen.getByText("error: none")).toBeTruthy();
});

test("a slow older answer never overwrites the newer offline copy", async () => {
  let answer: (() => void) | undefined;
  let next = "first";
  function Probe() {
    const state = useCachedLoad<string>("copy", (): Promise<{ data: string; response: Response }> => {
      const data = next;
      if (data !== "old") return Promise.resolve({ data, response: new Response(null, { status: 200 }) });
      return new Promise((resolve) => (answer = () => resolve({ data, response: new Response(null, { status: 200 }) })));
    }, []);
    return (
      <Pressable accessibilityRole="button" onPress={() => void state.reload()}>
        <Text>{`Reload ${state.data ?? "-"}`}</Text>
      </Pressable>
    );
  }
  await renderApp({ "(app)/copy": Probe }, fakeLedger(groupRoutes()).client, "/copy");
  await screen.findByText("Reload first");
  next = "old";
  await fireEvent.press(screen.getByRole("button", { name: "Reload first" })); // slow
  next = "new";
  await fireEvent.press(screen.getByRole("button", { name: "Reload first" })); // answers at once
  await screen.findByText("Reload new");
  await act(async () => answer!());
  await act(() => new Promise<void>((r) => require("timers").setTimeout(r, 50)));
  expect((await readCache<string>("test-user", "copy"))?.data).toBe("new");
});

test("a storage failure during a sync is caught, not left to crash", async () => {
  const body = { id: "e9", description: "Taxi", category: "transport", currency: "ZAR", amountMinor: 100, occurredOn: "2026-11-30",
    payers: [{ memberId: ME, amountMinor: 100 }], split: { method: "equal", participants: [{ memberId: ME, value: null }] }, version: null } as ExpenseWriteDto;
  await enqueue("test-user", { id: "e9", groupId: G, groupName: "Flat 4B", idempotencyKey: "k9", body });
  let syncNow: (() => Promise<void>) | undefined;
  function Grab() {
    syncNow = useOffline().syncNow;
    return <Text>ready</Text>;
  }
  const { client } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await renderApp({ "(app)/grab": Grab }, client, "/grab");
  await screen.findByText("ready");
  await enqueue("test-user", { id: "e10", groupId: G, groupName: "Flat 4B", idempotencyKey: "k10", body: { ...body, id: "e10" } });
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValue(new Error("disk full")); // saving the queue after a send fails
  await expect(act(() => syncNow!())).resolves.toBeUndefined();
});

describe("Who pays? (6b)", () => {
  const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/roulette": Roulette };
  beforeEach(() => jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true));
  const preview = () => json(200, { mode: "equal", entries: [
    { memberId: SAM, displayName: "Sam", tickets: 1, chance: 0.5 }, { memberId: ME, displayName: "Zee", tickets: 1, chance: 0.5 }] });

  test("a preview error goes away once the chances load", async () => {
    let calls = 0;
    const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => (++calls === 1 ? json(503, { code: "unexpected" }) : preview()) }));
    await renderApp(routes, client, `/groups/${G}/roulette`);
    expect(await screen.findByRole("alert")).toBeTruthy();
    await goOnline(false); // the connection drops and comes back: the chances load again by themselves
    await goOnline(true);
    await screen.findByRole("checkbox", { name: "Sam, 50 percent, in the draw" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a preview error doesn't linger once fewer than two are picked", async () => {
    const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => json(503, { code: "unexpected" }) }));
    await renderApp(routes, client, `/groups/${G}/roulette`);
    await screen.findByRole("alert");
    await fireEvent.press(screen.getByRole("checkbox", { name: "Sam, in the draw" }));
    expect(await screen.findByText("Pick at least two people.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a preview refused as not-in-this-group reloads the people", async () => {
    const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/spins/preview`]: () => json(400, { code: "member_not_in_group" }) }));
    await renderApp(routes, client, `/groups/${G}/roulette`);
    await screen.findByRole("alert");
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.path === `/groups/${G}`).length).toBeGreaterThanOrEqual(2));
  });
});

describe("Wrapped's dates and the story shown always match (6c)", () => {
  const R = (minor: number) => ({ currency: "ZAR", minor, text: `R ${minor / 100},00` });
  const story = (name: string) => ({ groupName: name, from: null, to: null, firstOn: "2026-07-03", lastOn: "2026-07-04", empty: false, excludedCount: 0,
    group: { total: R(50000), count: 2, memberCount: 2, perPerson: R(25000), bigOne: null, banker: null, topCategory: null, busiestDay: null },
    you: { share: R(25000), count: 2 } });
  const ai = { wrapped: async () => ({ error: "ai_unavailable" }) } as unknown as AiClient;
  const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/wrapped": Wrapped };

  test("switching to other dates and straight back shows the first dates' story", async () => {
    let release: (() => void) | undefined;
    const { client } = fakeLedger(groupRoutes({
      [`GET /groups/${G}/wrapped`]: async (req) => {
        if (!new URL(req.url).searchParams.get("from")) return json(200, story("All"));
        await new Promise<void>((r) => (release = r)); // "This year" is slow
        return json(200, story("Year"));
      },
    }));
    await renderApp(routes, client, `/groups/${G}/wrapped`, ai);
    await screen.findByText("All Wrapped");
    await fireEvent.press(screen.getByRole("button", { name: "This year" }));
    await fireEvent.press(screen.getByRole("button", { name: "Everything" }));
    await waitFor(() => expect(release).toBeDefined());
    await act(async () => release!());
    await act(() => new Promise<void>((r) => require("timers").setTimeout(r, 50)));
    expect(screen.getByText("All Wrapped")).toBeTruthy();
    expect(screen.queryByText("Year Wrapped")).toBeNull();
  });

  test("changing the dates offline doesn't leave the old story under the new dates", async () => {
    const { client } = fakeLedger(groupRoutes({ [`GET /groups/${G}/wrapped`]: () => json(200, story("All")) }));
    await renderApp(routes, client, `/groups/${G}/wrapped`, ai);
    await screen.findByText("All Wrapped");
    await goOnline(false);
    await fireEvent.press(screen.getByRole("button", { name: "This year" }));
    expect(screen.queryByText("All Wrapped")).toBeNull();
  });
});

test("Wrapped keeps its place through a brief connection drop (6c)", async () => {
  const R = (minor: number) => ({ currency: "ZAR", minor, text: `R ${minor / 100},00` });
  const facts = { groupName: "Flat 4B", from: null, to: null, firstOn: "2026-07-03", lastOn: "2026-07-04", empty: false, excludedCount: 0,
    group: { total: R(50000), count: 2, memberCount: 2, perPerson: R(25000), bigOne: { description: "Braai", amount: R(30000), paidBy: "Sam", date: "2026-07-04" },
      banker: { name: "Sam", percent: 60 }, topCategory: { category: "food", total: R(50000) }, busiestDay: null },
    you: { share: R(25000), count: 2 } };
  const { client, calls } = fakeLedger(groupRoutes({ [`GET /groups/${G}/wrapped`]: () => json(200, facts) }));
  const ai = { wrapped: async () => ({ error: "ai_unavailable" }) } as unknown as AiClient;
  await renderApp({ "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/wrapped": Wrapped }, client, `/groups/${G}/wrapped`, ai);
  await screen.findByText("Flat 4B Wrapped");
  await fireEvent.press(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("2 of 6")).toBeTruthy();
  await goOnline(false);
  await goOnline(true);
  expect(screen.getByText("2 of 6")).toBeTruthy();
  expect(calls.filter((c) => c.path.endsWith("/wrapped"))).toHaveLength(1);
});
