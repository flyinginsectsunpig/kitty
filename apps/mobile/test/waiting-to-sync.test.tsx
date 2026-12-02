import type { ExpenseWriteDto } from "@kitty/api-client";
import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { Alert } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import Groups from "../src/app/(app)/(tabs)/groups";
import { enqueue, listQueue, markFailed } from "../src/offline/queue";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";

const routes = { "(app)/(tabs)/groups": Groups, "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview };
const OTHER = "55555555-5555-4555-8555-555555555555";

const body = (id: string, description: string): ExpenseWriteDto => ({
  id, description, category: "food", currency: "ZAR", amountMinor: 12000, occurredOn: "2026-11-30",
  payers: [{ memberId: ME, amountMinor: 12000 }], split: { method: "equal", participants: [{ memberId: ME, value: null }, { memberId: SAM, value: null }] }, version: null,
} as ExpenseWriteDto);
const queue = (id: string, description: string, groupId = G, groupName = "Flat 4B") =>
  enqueue("test-user", { id, groupId, groupName, idempotencyKey: `k-${id}`, body: body(id, description) });

/** A group page whose expense saves never get through (so queued items stay waiting). */
function ledger(extra: Record<string, Handler> = {}) {
  return fakeLedger(groupRoutes({
    "GET /groups": () => json(200, [{ id: G, name: "Flat 4B", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    [`GET /groups/${G}/balances`]: () => json(200, { currencies: [], converted: null }),
    [`GET /groups/${G}/table-sessions`]: () => json(200, []),
    [`GET /groups/${G}/recurring`]: () => json(200, []),
    [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
    [`POST /groups/${G}/expenses`]: () => Promise.reject(new TypeError("Network request failed")),
    [`POST /groups/${OTHER}/expenses`]: () => Promise.reject(new TypeError("Network request failed")),
    ...extra,
  }));
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

test("the group page lists a waiting expense in its own section, not in the balances", async () => {
  await queue("e1", "Petrol");
  await renderApp(routes, ledger().client, `/groups/${G}`);
  const section = await screen.findByTestId("waiting-to-sync");
  expect(within(section).getByText("Waiting to sync")).toBeTruthy();
  expect(within(section).getByText("Petrol")).toBeTruthy();
  expect(within(section).getByText(/R\s120,00/)).toBeTruthy();
  expect(within(section).getByText("Waiting")).toBeTruthy();
  expect(screen.getByText("Nothing to settle yet.")).toBeTruthy(); // balances are only what the ledger has
});

test("a failed expense shows why, and Discard removes it after asking", async () => {
  await queue("e1", "Petrol");
  await markFailed("test-user", "e1", "Everyone on an expense must be in this group.");
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await renderApp(routes, ledger().client, `/groups/${G}`);
  expect(await screen.findByText("Couldn't sync: Everyone on an expense must be in this group.")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Discard Petrol" }));
  const buttons = alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
  await act(async () => buttons.find((b) => b.text === "Discard")!.onPress!());
  await waitFor(async () => expect(await listQueue("test-user")).toEqual([]));
  await waitFor(() => expect(screen.queryByTestId("waiting-to-sync")).toBeNull());
});

test("the groups list shows every queued expense with its group, even one you can't open", async () => {
  await queue("e1", "Petrol");
  await queue("e2", "Braai meat", OTHER, "Old trip");
  await renderApp(routes, ledger().client, "/groups");
  const section = await screen.findByTestId("waiting-to-sync");
  expect(within(section).getByText("2 expenses waiting to sync")).toBeTruthy();
  expect(within(section).getByText("Braai meat")).toBeTruthy();
  expect(within(section).getByText("Old trip")).toBeTruthy();
  expect(within(section).getByRole("button", { name: "Discard Braai meat" })).toBeTruthy();
});

test("offline, Settle up and the table say they need a connection while Add an expense still works", async () => {
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
  await renderApp(routes, ledger().client, `/groups/${G}`);
  expect(await screen.findByText("Needs a connection")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Settle up" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  expect(screen.getByRole("button", { name: "Split a bill at the table" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  expect(screen.getByRole("button", { name: "Who pays?" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  expect(screen.getByRole("button", { name: "Kitty Wrapped" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  expect(screen.getByRole("button", { name: "Add an expense" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
});
