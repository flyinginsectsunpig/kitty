import { act, fireEvent, screen, testRouter, waitFor, within } from "expo-router/testing-library";
import { StyleSheet, Text } from "react-native";
import { GROUP_COLOURS, groupColour } from "@kitty/core";
import GroupsIndex from "../src/app/(app)/(tabs)/groups";
import NewGroup from "../src/app/(app)/groups/new";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/groups": GroupsIndex,
  "(app)/groups/new": NewGroup,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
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

test("creating a group posts name+currency and opens it", async () => {
  const { client, calls } = fakeLedger({ "POST /groups": () => json(201, {}) });
  const { app } = await renderApp(routes, client, "/groups/new");
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Cape Town trip");
  await fireEvent.press(screen.getByText("Create group"));
  await waitFor(() => expect(app.getPathname()).toMatch(/^\/groups\/[0-9a-f-]{36}$/));
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.body).toEqual({ id: app.getPathname().split("/")[2], name: "Cape Town trip", baseCurrency: "ZAR" });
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
