import type { PlainDraft } from "@kitty/core";
import { router } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { BackHandler, Keyboard, StyleSheet, Text } from "react-native";
import type { AiClient } from "../src/ai";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import Members from "../src/app/(app)/groups/[id]/members";
import { NOTICE } from "../src/components/PlainEntry";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, group, groupRoutes, ME, SAM } from "./support/group";
import { noDrafts } from "./support/no-drafts";
import { renderApp } from "./support/render-app";
import { openTellKitty, SENTENCE } from "./support/tell-kitty";

const OTHER = "44444444-4444-4444-8444-444444444444";
const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": Overview,
  "(app)/groups/[id]/members": Members,
  "(app)/groups/[id]/expenses/new": () => <Text>The form</Text>,
};

const lunch = (groupId: string): PlainDraft => ({
  intent: "expense",
  groupId,
  issues: [],
  members: [{ id: ME, displayName: "Zee" }, { id: SAM, displayName: "Sam" }],
  groups: [{ id: G, name: "Flat 4B" }, { id: OTHER, name: "Trip" }],
  parsed: { kind: "expense" },
  expense: {
    description: "Lunch", category: "food", currency: "ZAR", amountMinor: 30000, occurredOn: "2026-11-25", payerMemberId: ME, split: "equal",
    participants: [{ memberId: ME, name: "me", amountMinor: null }, { memberId: SAM, name: "Sam", amountMinor: null }],
  },
});

const pageOf = (id: string) => ({
  [`GET /groups/${id}`]: () => json(200, { ...group, id, name: id === G ? "Flat 4B" : "Trip" }),
  [`GET /groups/${id}/balances`]: () => json(200, { currencies: [], converted: null }),
  [`GET /groups/${id}/table-sessions`]: () => json(200, []),
  [`GET /groups/${id}/recurring`]: () => json(200, []),
  [`GET /groups/${id}/expenses`]: () => json(200, { items: [], nextCursor: null }),
  [`POST /groups/${id}/expenses`]: () => json(201, {}),
});

async function start(draft = lunch(G)) {
  const ai: AiClient = { ...noDrafts, parse: async () => ({ draft }), resolve: async () => ({ draft }), ask: async () => ({ error: "unexpected" }) };
  const { client, calls } = fakeLedger(groupRoutes({ ...pageOf(G), ...pageOf(OTHER) }));
  const { app } = await renderApp(routes, client, `/groups/${G}`, ai);
  return { app, calls, posts: () => calls.filter((c) => c.method === "POST") };
}

const say = async (text: string) => {
  await fireEvent.changeText(screen.getByLabelText(SENTENCE), text);
  await fireEvent.press(screen.getByText("Go"));
};

let pressBack: () => boolean;
beforeEach(() => {
  const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    handlers.push(handler);
    return { remove: () => void handlers.splice(handlers.indexOf(handler), 1) };
  });
  pressBack = () => [...handlers].reverse().some((h) => h({} as never));
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

test("the box raises Tell Kitty, with the notice about the AI", async () => {
  await start();
  expect(await screen.findByText("petrol R600 with Sam…")).toBeTruthy();
  expect(screen.queryByLabelText(SENTENCE)).toBeNull();
  await openTellKitty();
  expect(screen.getByRole("header", { name: "Tell Kitty" })).toBeTruthy();
  await fireEvent(screen.getByLabelText(SENTENCE), "focus");
  expect(screen.getByText(NOTICE)).toBeTruthy();
});

test("+ opens the form", async () => {
  await start();
  await fireEvent.press(await screen.findByRole("button", { name: "Add an expense" }));
  expect(await screen.findByText("The form")).toBeTruthy();
});

test.each([
  ["the ×", async () => fireEvent.press(screen.getByRole("button", { name: "Close" }))],
  ["the phone's back button", async () => act(async () => void expect(pressBack()).toBe(true))],
  ["a tap outside", async () => fireEvent.press(screen.getByTestId("tell-kitty-backdrop", { includeHiddenElements: true }))],
])("closing with %s keeps the conversation, the unsaved card and what was typed, and saves nothing", async (_how, close) => {
  const { app, posts } = await start();
  await openTellKitty();
  await say("lunch R300 with Sam");
  expect(await screen.findByText(/Lunch · R\s300,00/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText(SENTENCE), "and also");
  await close();
  expect(screen.queryByLabelText(SENTENCE)).toBeNull();
  expect(app.getPathname()).toBe(`/groups/${G}`);
  await openTellKitty();
  expect(screen.getByText(/Lunch · R\s300,00/)).toBeTruthy();
  expect(screen.getByText("lunch R300 with Sam")).toBeTruthy();
  expect(screen.getByLabelText(SENTENCE).props.value).toBe("and also");
  expect(posts()).toHaveLength(0);
});

test("the conversation is still there after a look at another tab", async () => {
  await start();
  await openTellKitty();
  await fireEvent.changeText(screen.getByLabelText(SENTENCE), "lunch R300");
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  await fireEvent.press(screen.getByRole("tab", { name: "People" }));
  await fireEvent.press(await screen.findByRole("tab", { name: "Overview" }));
  await openTellKitty();
  expect(screen.getByLabelText(SENTENCE).props.value).toBe("lunch R300");
});

test("saving an expense closes the panel on the same page, which loads again", async () => {
  const { app, calls, posts } = await start();
  await openTellKitty();
  await say("lunch R300 with Sam");
  await fireEvent.press(await screen.findByText("Save"));
  await waitFor(() => expect(screen.queryByLabelText(SENTENCE)).toBeNull());
  expect(posts()).toHaveLength(1);
  expect(app.getPathname()).toBe(`/groups/${G}`);
  await waitFor(() => expect(calls.filter((c) => c.path === `/groups/${G}/balances`)).toHaveLength(2));
});

test("an expense for another group opens that group, with the panel out of the way", async () => {
  const { app } = await start(lunch(OTHER));
  await openTellKitty();
  await say("lunch R300 with Sam on the trip");
  await fireEvent.press(await screen.findByText("Save"));
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${OTHER}`));
  expect(screen.queryByLabelText(SENTENCE)).toBeNull();
});

test("a link to another group, opened over this one, starts fresh: nothing typed here goes along", async () => {
  const { app } = await start();
  await openTellKitty();
  await fireEvent.changeText(screen.getByLabelText(SENTENCE), "only for the flat");
  await act(async () => router.setParams({ id: OTHER })); // what a kitty:// link does while a group is open
  expect(await screen.findByRole("header", { name: "Trip" })).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${OTHER}`);
  expect(screen.queryByLabelText(SENTENCE)).toBeNull();
  await openTellKitty();
  expect(screen.getByLabelText(SENTENCE).props.value).toBe("");
});

test("a link to another group starts its page at the top, with its own figures only", async () => {
  await start();
  await screen.findByRole("button", { name: "Tell Kitty" });
  await fireEvent.scroll(screen.getByTestId("screen"), { nativeEvent: { contentOffset: { x: 0, y: 300 }, contentSize: { width: 360, height: 3000 }, layoutMeasurement: { width: 360, height: 800 } } });
  expect(screen.queryByRole("button", { name: "Tell Kitty" })).toBeNull(); // folded
  await act(async () => router.setParams({ id: OTHER }));
  expect(await screen.findByRole("header", { name: "Trip" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tell Kitty" })).toBeTruthy();
});

test("Edit opens the form, with the panel out of the way", async () => {
  await start();
  await openTellKitty();
  await say("lunch R300 with Sam");
  await fireEvent.press(await screen.findByText("Edit"));
  expect(await screen.findByText("The form")).toBeTruthy();
  expect(screen.queryByLabelText(SENTENCE)).toBeNull();
});

test("the sheet's contents stay above the keyboard", async () => {
  const keyboard: Record<string, (e: unknown) => void> = {};
  const add = Keyboard.addListener.bind(Keyboard);
  jest.spyOn(Keyboard, "addListener").mockImplementation((event, listener) => ((keyboard[event] = listener as (e: unknown) => void), add(event, listener)));
  await start();
  await openTellKitty();
  await fireEvent(screen.getByTestId("tell-kitty-panel"), "layout", { nativeEvent: { layout: { height: 800 } } });
  const room = () => StyleSheet.flatten(screen.getByTestId("tell-kitty-sheet").props.style).paddingBottom as number;
  const atRest = room();
  await act(async () => keyboard.keyboardDidShow!({ endCoordinates: { screenY: 500 } }));
  expect(room()).toBeGreaterThanOrEqual(300);
  await act(async () => keyboard.keyboardDidHide!({}));
  expect(room()).toBe(atRest);
});

test("offline the box is off and says why, and + still works", async () => {
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
  await start();
  const box = await screen.findByRole("button", { name: "Tell Kitty, needs a connection" });
  expect(box.props.accessibilityState).toMatchObject({ disabled: true });
  await fireEvent.press(screen.getByRole("button", { name: "Add an expense" }));
  expect(await screen.findByText("The form")).toBeTruthy();
});
