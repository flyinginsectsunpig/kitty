import type { MemberDto } from "@kitty/api-client";
import { router } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { StyleSheet, Text } from "react-native";
import { GROUP_COLOURS, groupColour } from "@kitty/core";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import Members from "../src/app/(app)/groups/[id]/members";
import { groupScreenOptions } from "../src/groups/screenOptions";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, group, groupRoutes } from "./support/group";
import { fakeKeyboard } from "./support/keyboard";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/groups": () => <Text>All groups</Text>,
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": Overview,
  "(app)/groups/[id]/members": Members,
};

const overview: Record<string, Handler> = {
  [`GET /groups/${G}/balances`]: () => json(200, { currencies: [], converted: null }),
  [`GET /groups/${G}/table-sessions`]: () => json(200, []),
  [`GET /groups/${G}/recurring`]: () => json(200, []),
  [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
};

const open = (path: string, change: Partial<typeof group> = {}) => {
  const { client } = fakeLedger(groupRoutes({ ...overview, [`GET /groups/${G}`]: () => json(200, { ...group, ...change }) }));
  return renderApp(routes, client, `/groups/${G}${path}`);
};

const hidden = { includeHiddenElements: true };
const people = (n: number): MemberDto[] =>
  Array.from({ length: n }, (_, i) => ({ ...group.members[0]!, id: `${i}`, displayName: `Person ${i}`, userId: i === 0 ? "user-me" : null }));

test("the top shows the group's name on its colour", async () => {
  await open("/members");
  expect(await screen.findByRole("header", { name: "Flat 4B" })).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByTestId("group-band").props.style).backgroundColor).toBe(groupColour({ id: G }).light.band);
});

test("the top wears the colour that was saved for the group, not the id's", async () => {
  const saved = GROUP_COLOURS.find((c) => c.name !== groupColour({ id: G }).name)!;
  await open("/members", { colour: saved.name });
  await screen.findByRole("header", { name: "Flat 4B" });
  expect(StyleSheet.flatten(screen.getByTestId("group-band").props.style).backgroundColor).toBe(saved.light.band);
});

test("a group saved before the colour existed (no field at all) keeps the id's colour", async () => {
  await open("/members", { colour: undefined });
  await screen.findByRole("header", { name: "Flat 4B" });
  expect(StyleSheet.flatten(screen.getByTestId("group-band").props.style).backgroundColor).toBe(groupColour({ id: G }).light.band);
});

test("the four tabs draw their own top and don't slide; the other screens keep the plain header", () => {
  for (const tab of ["index", "settle", "members", "activity"]) expect(groupScreenOptions(tab, "Flat 4B")).toMatchObject({ headerShown: false, animation: "none" });
  for (const form of ["expenses/new", "expenses/[expenseId]", "recurring/[scheduleId]"]) {
    expect(groupScreenOptions(form, "Flat 4B").headerShown).toBe(false);
    expect(groupScreenOptions(form, "Flat 4B").animation).toBeUndefined(); // a form slides in like any page
  }
  for (const other of ["wrapped"]) expect(groupScreenOptions(other, "Flat 4B")).toMatchObject({ title: "Flat 4B" });
  expect(groupScreenOptions("wrapped", "Flat 4B").headerShown).toBeUndefined();
  for (const own of ["roulette", "table/new", "table/[sessionId]"]) expect(groupScreenOptions(own, "Flat 4B").headerShown).toBe(false);
});

test("up to four faces, then how many more", async () => {
  await open("/members", { members: people(7) });
  const faces = await screen.findByTestId("group-faces", hidden);
  expect(faces).toHaveTextContent("PPPP+3");
});

test("four people are four faces and no number", async () => {
  await open("/members", { members: people(4) });
  expect(await screen.findByTestId("group-faces", hidden)).toHaveTextContent("PPPP");
});

test("a long group name stays on one line", async () => {
  const name = "The one with a really very long name that goes on and on, ok";
  await open("/members", { name });
  expect((await screen.findByText(name)).props.numberOfLines).toBe(1);
});

test("back goes to where you came from", async () => {
  const { client } = fakeLedger(groupRoutes(overview));
  const { app } = await renderApp(routes, client, "/groups");
  await screen.findByText("All groups");
  await act(async () => router.push(`/groups/${G}/members`));
  await fireEvent.press(await screen.findByRole("button", { name: "Back" }));
  await waitFor(() => expect(app.getPathname()).toBe("/groups"));
});

test("back from a link, with nowhere to go back to, opens your groups", async () => {
  const { app } = await open("/members");
  await fireEvent.press(await screen.findByRole("button", { name: "Back" }));
  await waitFor(() => expect(app.getPathname()).toBe("/groups"));
});

test("the tabs say which one is open, and swap the screen instead of stacking it", async () => {
  const { app } = await open("/members");
  expect((await screen.findByRole("tab", { name: "People" })).props.accessibilityState).toMatchObject({ selected: true });
  await fireEvent.press(screen.getByRole("tab", { name: "Overview" }));
  await waitFor(() => expect(app.getPathname()).toBe(`/groups/${G}`));
  await fireEvent.press(await screen.findByRole("button", { name: "Back" }));
  await waitFor(() => expect(app.getPathname()).toBe("/groups")); // not back to People
});

test("a page you type on ends above the keyboard, so the box being typed in can be seen", async () => {
  const keyboard = fakeKeyboard();
  await open("/members");
  const page = await screen.findByTestId("group-page");
  await fireEvent(page, "layout", { nativeEvent: { layout: { height: 800 } } });
  const cut = () => StyleSheet.flatten(screen.getByTestId("group-page").props.style).paddingBottom;
  expect(cut()).toBe(0);
  await keyboard.up(500);
  expect(cut()).toBe(300);
  await keyboard.down();
  expect(cut()).toBe(0);
});

test("the Overview stays put under the Tell Kitty panel when the keyboard comes up", async () => {
  const keyboard = fakeKeyboard();
  await open("");
  await fireEvent(await screen.findByTestId("group-page"), "layout", { nativeEvent: { layout: { height: 800 } } });
  await keyboard.up(500);
  expect(StyleSheet.flatten(screen.getByTestId("group-page").props.style).paddingBottom).toBe(0);
});
