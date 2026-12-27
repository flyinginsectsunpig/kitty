import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Alert, Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import NewExpense from "../src/app/(app)/groups/[id]/expenses/new";
import { takeSaved } from "../src/groups/justSaved";
import { listQueue } from "../src/offline/queue";
import { fakeLedger, json } from "./support/fake-ledger";
import { budget, G, groupRoutes, planList } from "./support/group";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/groups/[id]/_layout": GroupLayout,
  "(app)/groups/[id]/index": () => <Text>Group home</Text>,
  "(app)/groups/[id]/expenses/new": NewExpense,
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

const goOffline = () =>
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });

async function fillNew() {
  await fireEvent.changeText(await screen.findByLabelText("What was it for?"), "Groceries");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "100");
}

test("saving with no connection queues the expense, with no pop-up over the coin, and closes the form", async () => {
  goOffline();
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(201, {}) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(alert).not.toHaveBeenCalled(); // the group page says it: saved-moment.test.tsx
  expect(takeSaved(G)).toMatchObject({ amountMinor: 10000, queued: true });
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0); // nothing tried while offline
  const [item] = await listQueue("test-user");
  expect(item).toEqual(expect.objectContaining({ groupId: G, groupName: "Flat 4B", state: "waiting" }));
  expect(item!.body).toEqual(expect.objectContaining({ description: "Groceries", amountMinor: 10000 }));
  expect(item!.id).toBe(item!.body.id);
  expect(item!.idempotencyKey).toBeTruthy();
});

test("a connection that drops mid-save queues it too, with the key it was sent with", async () => {
  const { client, calls } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => Promise.reject(new TypeError("Network request failed")) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  const [item] = await listQueue("test-user");
  const sent = calls.find((c) => c.method === "POST")!;
  expect(item!.idempotencyKey).toBe(sent.headers.get("Idempotency-Key")); // a replay can't make a second expense
  expect(item!.id).toBe(sent.body.id);
});

test("a refusal from the ledger shows in the form and queues nothing", async () => {
  const { client } = fakeLedger(groupRoutes({ [`POST /groups/${G}/expenses`]: () => json(400, { code: "validation_failed" }) }));
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Some details aren't valid. Check the form and try again.")).toBeTruthy();
  expect(await listQueue("test-user")).toEqual([]);
});

test("offline, no budget can be picked, and the expense is queued untagged", async () => {
  goOffline();
  const { client } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(await screen.findByLabelText("Budget: None"));
  expect(await screen.findByText("Choosing a budget needs a connection.")).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /·/ })).toBeNull();
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  const [item] = await listQueue("test-user");
  expect(item!.body).toEqual(expect.objectContaining({ clearPlan: false }));
  expect(item!.body).not.toHaveProperty("planId");
});

test("a picked budget stays on an expense queued when the connection drops, exactly as it was sent", async () => {
  const GROC = "a1111111-1111-4111-8111-111111111111";
  const { client, calls } = fakeLedger(
    groupRoutes({
      [`GET /groups/${G}/plans`]: () => json(200, planList("2026-12", [budget(GROC, "Groceries", "2026-12-01")])),
      [`POST /groups/${G}/expenses`]: () => Promise.reject(new TypeError("Network request failed")),
    }),
  );
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await pickDate("Date", "2026-12-15");
  await fireEvent.press(await screen.findByLabelText("Budget: None"));
  await fireEvent.press(await screen.findByRole("radio", { name: "Groceries · Dec 2026" }));
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Group home")).toBeTruthy();
  const [item] = await listQueue("test-user");
  const sent = calls.filter((c) => c.method === "POST");
  expect(sent).toHaveLength(1);
  expect(item!.body).toEqual(sent[0]!.body);
  expect(item!.body).toEqual(expect.objectContaining({ planId: GROC, clearPlan: false, occurredOn: "2026-12-15" }));
  expect(item!.idempotencyKey).toBe(sent[0]!.headers.get("Idempotency-Key"));
});

test("offline, a repeating expense can't be saved and says it needs a connection", async () => {
  goOffline();
  const { client, calls } = fakeLedger(groupRoutes());
  await renderApp(routes, client, `/groups/${G}/expenses/new`);
  await fillNew();
  await fireEvent.press(screen.getByLabelText(/^Repeat: /));
  await fireEvent.press(screen.getByText("Every month"));
  await fireEvent.press(screen.getByText(/^Save expense/));
  expect(await screen.findByText("Needs a connection.")).toBeTruthy();
  await waitFor(async () => expect(await listQueue("test-user")).toEqual([]));
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});
