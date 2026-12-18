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
// The tab bar labels each tab "Home, tab, 1 of 3" (a button for accessibility, as React Navigation draws it).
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
const FLAT = { id: GROUP, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [] };
const ledger = (groups: unknown[] = [FLAT]) =>
  fakeLedger({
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

test("the Plans tab opens a group's planning board, without the tab bar", async () => {
  const { app } = await renderApp(routes, ledger(), "/home");
  await fireEvent.press(await screen.findByRole("button", { name: /^Plans, tab/ }));
  expect(app.getPathname()).toBe("/plans");
  await fireEvent.press(await screen.findByRole("link", { name: "Plan with Flat 4B" }));
  expect(await screen.findByText("Planning board")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${GROUP}/planning`);
  expect(screen.queryByRole("button", { name: /^Home, tab/ })).toBeNull();
});

test("with no groups, Plans offers to start one", async () => {
  await renderApp(routes, ledger([]), "/plans");
  expect(await screen.findByText(/^No groups to plan with yet/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "New group" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /^Plan with / })).toBeNull();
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
