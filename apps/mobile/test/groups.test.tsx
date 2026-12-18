import { act, fireEvent, screen, testRouter, waitFor, within } from "expo-router/testing-library";
import { StyleSheet, Text } from "react-native";
import { GROUP_COLOURS, groupColour } from "@kitty/core";
import GroupsIndex from "../src/app/(app)/(tabs)/groups";
import NewGroup from "../src/groups/NewGroupScreen";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/groups": GroupsIndex,
  "(app)/groups/new": NewGroup,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/planning": () => <Text>Group plans</Text>,
};

test("lists groups with each balance formatted in the group currency", async () => {
  const { client } = fakeLedger({
    "GET /groups": () =>
      json(200, [
        { id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [{ currency: "ZAR", netMinor: 12345 }] },
        { id: "g2", name: "Trip", baseCurrency: "USD", memberCount: 1, myNet: [{ currency: "USD", netMinor: -500 }] },
        { id: "g3", name: "Even", baseCurrency: "ZAR", memberCount: 2, myNet: [] },
      ]),
  });
  await renderApp(routes, client, "/groups");
  expect(await screen.findByText("Flat 4B")).toBeTruthy();
  expect(screen.getByText(/^You're owed R\s123,45$/)).toBeTruthy();
  expect(screen.getByText(/^You owe .*5[.,]00/)).toBeTruthy();
  expect(screen.getByText("Settled up")).toBeTruthy();
  expect(screen.getByText("3 people")).toBeTruthy();
  expect(screen.getByText("1 person")).toBeTruthy();
});

test("each group row reads as one sentence to a screen reader", async () => {
  const { client } = fakeLedger({
    "GET /groups": () => json(200, [{ id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [{ currency: "ZAR", netMinor: 12345 }] }]),
  });
  await renderApp(routes, client, "/groups");
  const row = await screen.findByRole("link", { name: /^Flat 4B, 3 people, You're owed R\s123,45$/ });
  expect(row).toBeTruthy();
});

test("each group row shows its kind, and one cached before kinds, or of a kind this app doesn't know, shows as Casual", async () => {
  const { client } = fakeLedger({
    "GET /groups": () =>
      json(200, [
        { id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [], kind: "household", coordinatorMemberId: null },
        { id: "g2", name: "Trip", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "casual", coordinatorMemberId: null },
        { id: "g3", name: "Old", baseCurrency: "ZAR", memberCount: 2, myNet: [] },
        { id: "g4", name: "Odd", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "personal", coordinatorMemberId: null },
      ]),
  });
  await renderApp(routes, client, "/groups");
  expect(await screen.findByText("Flat 4B")).toBeTruthy();
  const hints = ["Flat 4B", "Trip", "Old", "Odd"].map((name) => screen.getByRole("link", { name: new RegExp(`^${name}, `) }).props.accessibilityHint);
  expect(hints).toEqual(["Household group", "Casual group", "Casual group", "Casual group"]);
  expect(screen.getAllByText("Household")).toHaveLength(1);
  expect(screen.getAllByText("Casual")).toHaveLength(3);
  expect(screen.getByRole("link", { name: /^Flat 4B, 3 people, Settled up$/ })).toBeTruthy(); // the sentence itself is unchanged
});

const kinded = [
  { id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [], kind: "household", coordinatorMemberId: null },
  { id: "g2", name: "Trip", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "casual", coordinatorMemberId: null },
  { id: "g3", name: "Old", baseCurrency: "ZAR", memberCount: 2, myNet: [] },
  { id: "g4", name: "Odd", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "personal", coordinatorMemberId: null },
];

test.each([
  ["a household opens on its plans", "Flat 4B", "/groups/g1/planning", "Group plans"],
  ["a casual group opens on the group", "Trip", "/groups/g2", "Group home"],
  ["a group cached before kinds opens on the group", "Old", "/groups/g3", "Group home"],
  ["a group of a kind this app doesn't know opens on the group", "Odd", "/groups/g4", "Group home"],
])("%s", async (_, name, path, landing) => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, kinded) });
  const { app } = await renderApp(routes, client, "/groups");
  await fireEvent.press(await screen.findByRole("link", { name: new RegExp(`^${name}, `) }));
  await waitFor(() => expect(app.getPathname()).toBe(path));
  expect(await screen.findByText(landing)).toBeTruthy();
});

// Groups come with no colour until someone picks one; a list cached before the field existed has no `colour` at all.
test.each([["none", { colour: null }], ["missing from the cache", {}]])("a group's tile wears the colour its id gives when the colour is %s", async (_, extra) => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, [{ id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [], ...extra }]) });
  await renderApp(routes, client, "/groups");
  const tile = await screen.findByTestId("group-tile", { includeHiddenElements: true });
  expect(StyleSheet.flatten(tile.props.style).backgroundColor).toBe(groupColour({ id: "g1" }).light.band);
});

test("a group's tile wears the colour that was saved for it, not the id's", async () => {
  const saved = GROUP_COLOURS.find((c) => c.name !== groupColour({ id: "g1" }).name)!;
  const { client } = fakeLedger({ "GET /groups": () => json(200, [{ id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [], colour: saved.name }]) });
  await renderApp(routes, client, "/groups");
  const tile = await screen.findByTestId("group-tile", { includeHiddenElements: true });
  expect(StyleSheet.flatten(tile.props.style).backgroundColor).toBe(saved.light.band);
});

test("a group's tile wears the group's colour", async () => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, [{ id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [] }]) });
  await renderApp(routes, client, "/groups");
  const tile = await screen.findByTestId("group-tile", { includeHiddenElements: true });
  expect(StyleSheet.flatten(tile.props.style).backgroundColor).toBe(groupColour({ id: "g1" }).light.band);
});

test("empty list shows No groups yet", async () => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, []) });
  await renderApp(routes, client, "/groups");
  expect(await screen.findByText(/^No groups yet/)).toBeTruthy();
});

test("a failed load says so and can retry", async () => {
  let up = false;
  const { client } = fakeLedger({
    "GET /groups": () => {
      if (!up) throw new TypeError("Network request failed");
      return json(200, []);
    },
  });
  await renderApp(routes, client, "/groups");
  expect(await screen.findByText("Couldn't reach Kitty. Check your connection and try again.")).toBeTruthy();
  up = true;
  await fireEvent.press(screen.getByText("Try again"));
  expect(await screen.findByText(/^No groups yet/)).toBeTruthy();
});

test("creating a group posts name+currency and the Casual kind by default, and opens it", async () => {
  const { client, calls } = fakeLedger({ "POST /groups": () => json(201, {}) });
  const { app } = await renderApp(routes, client, "/groups/new");
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Cape Town trip");
  await fireEvent.press(screen.getByText("Create group"));
  await waitFor(() => expect(app.getPathname()).toMatch(/^\/groups\/[0-9a-f-]{36}$/));
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.body).toEqual({ id: app.getPathname().split("/")[2], name: "Cape Town trip", baseCurrency: "ZAR", kind: "casual" });
  expect(post.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  expect(await screen.findByText("Group home")).toBeTruthy();
});

test("a new group already wears its colour", async () => {
  const { client, calls } = fakeLedger({ "POST /groups": () => json(201, {}) });
  await renderApp(routes, client, "/groups/new");
  expect(await screen.findByText("New group")).toBeTruthy();
  const { backgroundColor } = StyleSheet.flatten(screen.getByTestId("form-band").props.style);
  expect(within(screen.getByTestId("form-fields")).queryByText("Create group")).toBeNull(); // fixed at the bottom
  await fireEvent.changeText(screen.getByLabelText("Name"), "Book club");
  await fireEvent.press(screen.getByText("Create group"));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(backgroundColor).toBe(groupColour({ id: calls[0]!.body.id }).light.band);
});

test("× leaves New group for the groups, even when a link opened it", async () => {
  const { client, calls } = fakeLedger({ "GET /groups": () => json(200, []) });
  const { app } = await renderApp(routes, client, "/groups/new");
  await fireEvent.press(await screen.findByRole("button", { name: "Close" }));
  expect(app.getPathname()).toBe("/groups");
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

test("a group needs a name", async () => {
  const { client, calls } = fakeLedger({});
  await renderApp(routes, client, "/groups/new");
  await fireEvent.press(await screen.findByText("Create group"));
  expect(await screen.findByText("Give the group a name.")).toBeTruthy();
  expect(calls).toHaveLength(0);
});

test("coming back to the list after creating a group shows it", async () => {
  const groups: unknown[] = [];
  const { client } = fakeLedger({
    "GET /groups": () => json(200, groups),
    "POST /groups": async (req) => {
      const body = await req.json();
      groups.push({ id: body.id, name: body.name, baseCurrency: "ZAR", memberCount: 1, myNet: [] });
      return json(201, {});
    },
  });
  await renderApp(routes, client, "/groups");
  expect(await screen.findByText(/^No groups yet/)).toBeTruthy();
  await fireEvent.press(screen.getByText("New group"));
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Book club");
  await fireEvent.press(screen.getByText("Create group"));
  expect(await screen.findByText("Group home")).toBeTruthy();
  await act(async () => testRouter.back());
  expect(await screen.findByText("Book club")).toBeTruthy();
});

test("the currency list stays folded away until asked for", async () => {
  const { client, calls } = fakeLedger({ "POST /groups": () => json(201, {}) });
  const { app } = await renderApp(routes, client, "/groups/new");
  expect(await screen.findByText("ZAR")).toBeTruthy();
  expect(screen.queryByText("EUR")).toBeNull();
  await fireEvent.press(screen.getByText("Change currency"));
  await fireEvent.press(screen.getByText("EUR"));
  expect(screen.queryByText("GBP")).toBeNull(); // folds away again once picked
  await fireEvent.changeText(screen.getByLabelText("Name"), "Paris trip");
  await fireEvent.press(screen.getByText("Create group"));
  await waitFor(() => expect(app.getPathname()).toMatch(/^\/groups\/[0-9a-f-]{36}$/));
  expect(calls.find((c) => c.method === "POST")!.body.baseCurrency).toBe("EUR");
});

test("a new group starts as Casual, on the table, and says what that means", async () => {
  const { client } = fakeLedger({});
  await renderApp(routes, client, "/groups/new");
  expect(await screen.findByRole("radio", { name: "Table, Casual", checked: true })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Fridge, Household", checked: false })).toBeTruthy();
  expect(screen.getByText("Expenses come first, and costs split equally.")).toBeTruthy();
  expect(screen.queryByText(/^Plans come first/)).toBeNull();
});

test("Table and Fridge come before the currency", async () => {
  const { client } = fakeLedger({});
  await renderApp(routes, client, "/groups/new");
  const order = await screen.findAllByText(/^(Table|Fridge|Change currency)$/);
  const [table, fridge, currency] = ["Table", "Fridge", "Change currency"].map((t) => screen.getByText(t));
  expect(order.map((e) => [table, fridge, currency].indexOf(e))).toEqual([0, 1, 2]);
});

test("choosing Household posts it with the group's id, name, currency and key, and nothing is sent until Create", async () => {
  const { client, calls } = fakeLedger({ "POST /groups": () => json(201, {}) });
  const { app } = await renderApp(routes, client, "/groups/new");
  await fireEvent.press(await screen.findByRole("radio", { name: "Fridge, Household" }));
  expect(screen.getByRole("radio", { name: "Fridge, Household", checked: true })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Table, Casual", checked: false })).toBeTruthy();
  expect(screen.getByText("Plans come first, and costs split by shares, with everyone's share shown before anything is confirmed.")).toBeTruthy();
  expect(screen.queryByText("Expenses come first, and costs split equally.")).toBeNull();
  expect(calls).toHaveLength(0);
  await fireEvent.changeText(screen.getByLabelText("Name"), "Flat 4B");
  await fireEvent.press(screen.getByText("Create group"));
  await waitFor(() => expect(app.getPathname()).toMatch(/^\/groups\/[0-9a-f-]{36}\/planning$/));
  const posts = calls.filter((c) => c.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual({ id: app.getPathname().split("/")[2], name: "Flat 4B", baseCurrency: "ZAR", kind: "household" });
  expect(posts[0]!.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  expect(await screen.findByText("Group plans")).toBeTruthy(); // a household opens on its plans
});
