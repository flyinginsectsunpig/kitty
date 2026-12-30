import type { TableSession } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AppState, Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import TableScreen from "../src/app/(app)/groups/[id]/table/[sessionId]";
import TableLink from "../src/app/(app)/t/[sessionId]";
import { config } from "../src/config";
import { fakeLedger, json } from "./support/fake-ledger";
import { connections } from "./support/fake-signalr";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { base, bill, I1, S } from "./support/table";
import { renderApp } from "./support/render-app";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));

const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/table/[sessionId]": TableScreen,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/t/[sessionId]": TableLink,
  "(app)/(tabs)/groups": () => <Text>Groups</Text>,
};

/** The ledger as one bill: `current` is what a GET returns; tests move it forward. */
function tableLedger() {
  const state = { current: bill(1) as ReturnType<typeof bill> };
  const handlers = groupRoutes({
    [`GET /groups/${G}/table-sessions`]: () => json(200, [{ id: S, title: "Friday dinner", status: "open", hostedByMe: false }]),
    [`GET ${base}`]: () => json(200, state.current),
    [`GET ${base}/listen-token`]: () => json(200, { token: "listen-1", expiresAt: "2026-11-23T23:00:00Z" }),
    [`PUT ${base}/items/${I1}/claim`]: () => {
      state.current = bill(state.current.version + 1, { items: [{ ...bill(1).items[0]!, claimants: [{ kind: "member", id: ME, displayName: "Zee" }] }, bill(1).items[1]!] });
      return json(200);
    },
  });
  const ledger = fakeLedger(handlers);
  const gets = () => ledger.calls.filter((c) => c.method === "GET" && c.path === base).length;
  return { ...ledger, routes: handlers, state, gets };
}

beforeEach(() => connections.splice(0));

async function openBill(l: ReturnType<typeof tableLedger>) {
  await renderApp(routes, l.client, `/groups/${G}/table/${S}`);
  expect(await screen.findByText("Burger")).toBeTruthy();
  await waitFor(() => expect(connections[0]?.invoked).toEqual([{ method: "JoinSession", args: [S] }]));
  await waitFor(() => expect(l.gets()).toBe(2)); // the screen's load, then a catch-up once the connection is up
}

test("listens on the hub with this bill's listen token", async () => {
  const l = tableLedger();
  await openBill(l);
  expect(connections[0]!.url).toBe(`${config.hubUrl}?listen_token=listen-1`);
});

test("a hub change event triggers one re-fetch", async () => {
  const l = tableLedger();
  await openBill(l);
  l.state.current = bill(2, { title: "Friday dinner (moved)" });
  await act(async () => connections[0]!.emit("SessionChanged", { version: 2, status: "open" }));
  expect(await screen.findByText("Friday dinner (moved)")).toBeTruthy();
  expect(l.gets()).toBe(3);
  await act(async () => connections[0]!.emit("SessionChanged", { version: 2, status: "open" })); // already have it
  expect(l.gets()).toBe(3);
});

test("says it's live, says when the connection is lost, and live again once it has caught up", async () => {
  const l = tableLedger();
  await openBill(l);
  expect(await screen.findByText("Live")).toBeTruthy();
  expect(screen.getByText("Live").props.accessibilityLiveRegion).toBe("none");
  await act(async () => connections[0]!.reconnecting.forEach((cb) => cb()));
  expect(screen.getByText("Connection interrupted - retrying").props.accessibilityLiveRegion).toBe("polite");
  expect(screen.queryByText("Live")).toBeNull();
  await act(async () => connections[0]!.reconnected.forEach((cb) => cb()));
  expect(await screen.findByText("Live")).toBeTruthy();
  expect(screen.queryByText("Connection interrupted - retrying")).toBeNull();
});

test("returning to the foreground re-fetches", async () => {
  const l = tableLedger();
  await openBill(l);
  // React Native's jest setup already mocks AppState.addEventListener; find the listener the screen registered.
  const calls = (AppState.addEventListener as jest.Mock).mock.calls.filter(([type]) => type === "change");
  const onChange = calls[calls.length - 1]![1] as (s: string) => void;
  await act(async () => onChange("active"));
  await waitFor(() => expect(l.gets()).toBe(3));
});

const zee = { kind: "member", id: ME, displayName: "Zee" };
const sam = { kind: "member", id: SAM, displayName: "Sam" };
const [burger, chips] = bill(1).items as [TableSession["items"][number], TableSession["items"][number]];
const items = (onBurger: (typeof zee)[], onChips: (typeof zee)[] = []) => [{ ...burger, claimants: onBurger }, { ...chips, claimants: onChips }];
const money = (text: string) => new RegExp(`^${text.replace(/ /g, "\\s")}$`);

/** The server's bill moved on: the hub says so, and the screen fetches it. */
async function becomes(l: ReturnType<typeof tableLedger>, over: Partial<TableSession>) {
  const version = l.state.current.version + 1;
  l.state.current = bill(version, over);
  await act(async () => connections[0]!.emit("SessionChanged", { version, status: over.status ?? "open" }));
}

test("while it's open: who's paying, your share so far, and what hasn't been taken", async () => {
  const l = tableLedger();
  await openBill(l);
  expect(screen.getByText("Splitting the bill")).toBeTruthy();
  expect(screen.getByText("Friday dinner")).toBeTruthy();
  expect(screen.getByText("Sam is paying. Tap everything you had.")).toBeTruthy();
  expect(screen.getByText("Your share so far")).toBeTruthy();
  expect(screen.getByText(/^R\s150,00 hasn't been taken yet$/)).toBeTruthy();
  await becomes(l, { items: items([sam], [zee, sam]) });
  expect(await screen.findByText("Everything has been taken")).toBeTruthy();
  expect(screen.getByText(money("R 30,00"))).toBeTruthy();
  expect(screen.queryByRole("radio", { name: "10%" })).toBeNull(); // the tip is the host's
});

test("the paw lands when you tap, and your share follows", async () => {
  const l = tableLedger();
  await openBill(l);
  await fireEvent.press(screen.getByRole("checkbox", { name: /^Burger/ }));
  expect(screen.getByTestId("paw")).toBeTruthy();
  expect(l.calls.some((c) => c.method === "PUT" && c.path === `${base}/items/${I1}/claim`)).toBe(true);
  await waitFor(() => expect(screen.getAllByText(money("R 90,00"))).toHaveLength(2)); // the line, and your share
  expect(screen.getByText("just you")).toBeTruthy();
});

test("the paw comes off if it didn't save", async () => {
  const l = tableLedger();
  await openBill(l);
  l.routes[`PUT ${base}/items/${I1}/claim`] = () => {
    throw new TypeError("Network request failed");
  };
  await fireEvent.press(screen.getByRole("checkbox", { name: /^Burger/ }));
  expect(await screen.findByText("Couldn't reach Kitty. Check your connection and try again.")).toBeTruthy();
  expect(screen.queryByTestId("paw")).toBeNull();
});

test("while the host looks at the split, taps are off and the amount is the server's", async () => {
  const l = tableLedger();
  await openBill(l);
  await becomes(l, { status: "locked", items: items([zee], []), preview: [{ ...zee, amountMinor: 15000 }] });
  expect(await screen.findByText("The host is checking the split. Hang on.")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("Sam is paying.")).toBeTruthy(); // and not "Tap everything you had."
  expect(screen.getByText("Your share if this is confirmed")).toBeTruthy();
  expect(screen.getAllByText(money("R 150,00"))).toHaveLength(2); // the total, and your share
  expect(screen.getByText("Includes your part of what nobody took.")).toBeTruthy();
  await becomes(l, { status: "locked", items: items([zee], [sam]), preview: [{ ...zee, amountMinor: 9000 }, { ...sam, amountMinor: 6000 }] });
  await waitFor(() => expect(screen.queryByText("Includes your part of what nobody took.")).toBeNull());
  await becomes(l, { items: items([zee], [sam]) });
  expect(await screen.findByText("Your share so far")).toBeTruthy();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
});

test("a confirmed bill ends the live connection, and on the cat and its bowl", async () => {
  const l = tableLedger();
  await openBill(l);
  await becomes(l, { status: "confirmed", items: items([zee], [sam]), preview: [{ ...zee, amountMinor: 4500 }] });
  expect(await screen.findByText(money("Your share is R 45,00"))).toBeTruthy();
  expect(screen.getByText("Pay Sam. It's already in the group, so nobody has to remember it.")).toBeTruthy();
  await waitFor(() => expect(connections[0]!.stopped).toBe(true));
  expect(screen.queryByTestId("connection")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "See it in the group" }));
  expect(await screen.findByText("Group home")).toBeTruthy();
});

test.each<[string, Partial<TableSession>, string]>([
  ["you paid", { payerMemberId: ME, payerDisplayName: "Zee", preview: [{ ...zee, amountMinor: 4500 }] }, "You paid the bill. Everyone else now owes you their share."],
  ["you took nothing", { preview: [{ ...sam, amountMinor: 15000 }] }, "You don't owe anything for this bill."],
])("a confirmed bill when %s", async (_, over, words) => {
  const l = tableLedger();
  await openBill(l);
  await becomes(l, { status: "confirmed", ...over });
  expect(await screen.findByText(words)).toBeTruthy();
  expect(screen.getByText("Done. The bill has been split.")).toBeTruthy();
});

test("a cancelled bill says so on the slip", async () => {
  const l = tableLedger();
  await openBill(l);
  await becomes(l, { status: "cancelled" });
  expect(await screen.findByText("The host cancelled this bill. Nothing was recorded.")).toBeTruthy();
  expect(screen.queryByText("Your share so far")).toBeNull();
  expect(screen.queryByTestId("connection")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Back to the group" })).toBeTruthy();
});

test("a bill that can't be fetched any more is closed, or done without a final amount", async () => {
  const l = tableLedger();
  await openBill(l);
  l.routes[`GET ${base}`] = () => json(404, { code: "not_found" });
  await act(async () => connections[0]!.emit("SessionChanged", { version: 5, status: "confirmed" }));
  expect(await screen.findByText("Ask Sam for your final amount.")).toBeTruthy();
});

test("before there are any items", async () => {
  const l = tableLedger();
  l.state.current = bill(1, { items: [] });
  await renderApp(routes, l.client, `/groups/${G}/table/${S}`);
  expect(await screen.findByText("No items yet. The host is adding them.")).toBeTruthy();
});

test("malformed table link shows not found", async () => {
  const l = tableLedger();
  await renderApp(routes, l.client, `/groups/${G}/table/not-a-uuid`);
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
  expect(l.calls.filter((c) => c.path.includes("table-sessions"))).toHaveLength(0);
});

test("the QR link opens the bill inside its group", async () => {
  const l = tableLedger();
  const { app } = await renderApp(routes, l.client, `/t/${S}?g=${G}`);
  expect(await screen.findByText("Burger")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}/table/${S}`);
});

test("a table link without its group says to use the web page", async () => {
  const l = tableLedger();
  await renderApp(routes, l.client, `/t/${S}`);
  expect(await screen.findByText(/Open this bill from its group/)).toBeTruthy();
});

test("a malformed table QR link shows not found", async () => {
  const l = tableLedger();
  await renderApp(routes, l.client, `/t/not-a-uuid?g=${G}`);
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
  expect(l.calls.filter((c) => c.path.includes("table-sessions"))).toHaveLength(0);
});
