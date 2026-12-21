import { fireEvent, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import Index from "../src/app/index";
import TabsLayout from "../src/app/(app)/(tabs)/_layout";
import Account from "../src/app/(app)/(tabs)/account";
import Groups from "../src/app/(app)/(tabs)/groups";
import Home from "../src/app/(app)/(tabs)/home";
import Plans from "../src/app/(app)/(tabs)/plans";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const GROUP = "0b4f9e1c-6c55-4c1d-9b0e-2f2a9a1f7e11";
// The tab bar labels each tab "Home, tab, 1 of 4" (a button for accessibility, as React Navigation draws it).
const routes = {
  index: Index,
  "(app)/(tabs)/_layout": TabsLayout,
  "(app)/(tabs)/home": Home,
  "(app)/(tabs)/groups": Groups,
  "(app)/(tabs)/plans": Plans,
  "(app)/(tabs)/account": Account,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/planning": () => <Text>Planning board</Text>,
};
const FLAT = { id: GROUP, name: "Flat 4B", baseCurrency: "ZAR", kind: "casual", memberCount: 3, myNet: [] };
const ledger = (groups: unknown[] = [FLAT]) =>
  fakeLedger({
    "GET /me/plans": () => json(200, []),
    "GET /groups": () => json(200, groups),
    "GET /me": () => json(200, { id: "m1", displayName: "Sam Smith", email: "sam@example.com" }),
  }).client;

test("home has Home, Groups, Plans and Me tabs", async () => {
  await renderApp(routes, ledger(), "/home");
  expect(await screen.findByRole("button", { name: /^Home, tab/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Groups, tab/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Plans, tab/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Me, tab/ })).toBeTruthy();
});

test("the Groups and Me tabs show the groups list and the account", async () => {
  const { app } = await renderApp(routes, ledger(), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: /^Groups, tab/ }));
  expect(await screen.findByText("Flat 4B")).toBeTruthy();
  expect(app.getPathname()).toBe("/groups");
  await fireEvent.press(screen.getByRole("button", { name: /^Me, tab/ }));
  expect(await screen.findByText("Sign out")).toBeTruthy();
  expect(app.getPathname()).toBe("/account");
});

test("the Plans tab opens the dealer with an existing group available", async () => {
  const { app } = await renderApp(routes, ledger(), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: /^Plans, tab/ }));
  await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
  await fireEvent.press(await screen.findByRole("button", { name: "List: Shop together" }));
  expect(await screen.findByRole("radio", { name: /Flat 4B/ })).toBeTruthy();
  expect(app.getPathname()).toBe("/plans");
  expect(screen.queryByText("Planning board")).toBeNull();
});

test("with no groups, Plans starts one inline", async () => {
  const { app } = await renderApp(routes, ledger([]), "/plans");
  await fireEvent.press(await screen.findByRole("button", { name: "Start a plan" }));
  await fireEvent.press(await screen.findByRole("button", { name: "List: Shop together" }));
  expect(await screen.findByRole("radio", { name: "New group", selected: true })).toBeTruthy();
  expect(screen.getByLabelText("Group name")).toBeTruthy();
  expect(app.getPathname()).toBe("/plans");
});

test("a link straight to a group opens it, without the tab bar", async () => {
  const { app } = await renderApp(routes, ledger(), `/groups/${GROUP}`);
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${GROUP}`);
  expect(screen.queryByRole("button", { name: /^Home, tab/ })).toBeNull();
});

test("opening the app lands on Home", async () => {
  const { app } = await renderApp(routes, ledger(), "/");
  expect(await screen.findByText(/^Good (morning|afternoon|evening), Sam$/)).toBeTruthy();
  expect(app.getPathname()).toBe("/home");
});
