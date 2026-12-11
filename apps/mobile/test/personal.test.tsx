import type { BillLineDto, PersonalDto } from "@kitty/api-client";
import { formatMoney as fmt } from "@kitty/money";
import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Text } from "react-native";
import Personal from "../src/app/(app)/(tabs)/personal";
import NewBill from "../src/app/(app)/bills/new";
import PaidBill from "../src/app/(app)/bills/paid";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/personal": Personal,
  "(app)/bills/new": NewBill,
  "(app)/bills/paid": PaidBill,
  "(app)/pay": () => <Text>Pay page</Text>,
};
const groups = [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [] }];

let n = 0;
function bill(name: string, expectedMinor: number, opts: Partial<BillLineDto> = {}): BillLineDto {
  n += 1;
  return { id: `bill-${n}`, name, expectedMinor, currency: "ZAR", varies: false, repeat: "monthly", dayOfMonth: 1, onDate: null, dueOn: "2026-12-01", paid: false, actualMinor: null, ...opts };
}
const personal = (bills: BillLineDto[], pay: PersonalDto["pay"] = null, later: BillLineDto[] = []): PersonalDto => ({
  pay,
  period: { start: "2026-12-01", end: "2026-12-31" },
  bills,
  later,
});

function ledger(p: PersonalDto, extra: Record<string, Handler> = {}) {
  return fakeLedger({ "GET /groups": () => json(200, groups), "GET /me/personal": () => json(200, p), ...extra });
}

test("with no bills, an invitation to add the first one", async () => {
  await renderApp(routes, ledger(personal([])).client, "/personal");
  expect(await screen.findByText("Add your first bill")).toBeTruthy();
  expect(screen.getByText("Rent, electricity, subscriptions: what you pay each month, so Kitty can show what's left of your pay.")).toBeTruthy();
});

test("bills show with this period's totals", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000), bill("Netflix", 19900, { paid: true, actualMinor: 19900 })])).client, "/personal");
  expect(await screen.findByText("Rent")).toBeTruthy();
  expect(screen.getByText(`Bills this period ${fmt(619900, "ZAR")} · still to pay ${fmt(600000, "ZAR")}`)).toBeTruthy();
});

test("ticking a fixed bill pays its expected amount", async () => {
  const rent = bill("Rent", 600000);
  const { client, calls } = ledger(personal([rent]), { [`PUT /me/bills/${rent.id}/payments/2026-12-01`]: () => json(204) });
  await renderApp(routes, client, "/personal");
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Rent, unpaid" }));
  await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ actualMinor: 600000 }));
});

test("ticking a bill that varies asks what it actually came to", async () => {
  const power = bill("Electricity", 80000, { varies: true, dueOn: "2026-12-05", dayOfMonth: 5 });
  const { client, calls } = ledger(personal([power]), { [`PUT /me/bills/${power.id}/payments/2026-12-05`]: () => json(204) });
  await renderApp(routes, client, "/personal");
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Electricity, unpaid" }));
  await fireEvent.changeText(await screen.findByLabelText("Amount paid"), "1100");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ actualMinor: 110000 }));
});

test("adding a monthly bill sends the day, the main currency and today", async () => {
  const { client, calls } = ledger(personal([]), { "POST /me/bills": (req) => json(201, bill("Rent", 600000)) });
  await renderApp(routes, client, "/bills/new");
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Rent");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "6000");
  await fireEvent.changeText(screen.getByLabelText("Day of the month"), "1");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState?.disabled).toBeFalsy());
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
  const body = calls.find((c) => c.method === "POST")!.body;
  expect(body).toMatchObject({ name: "Rent", expectedMinor: 600000, currency: "ZAR", varies: false, repeat: "monthly", dayOfMonth: 1, onDate: null });
  expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test("adding a one-off bill sends its date", async () => {
  const { client, calls } = ledger(personal([]), { "POST /me/bills": () => json(201, bill("Car service", 250000, { repeat: "once" })) });
  await renderApp(routes, client, "/bills/new");
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Car service");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "2500");
  await fireEvent.press(screen.getByText("Just once"));
  await pickDate("Date", "2027-03-03");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState?.disabled).toBeFalsy());
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ repeat: "once", onDate: "2027-03-03", dayOfMonth: null }));
});

test("after the first bill, Kitty asks for your pay, and Not now puts that away", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000)])).client, "/personal");
  expect(await screen.findByText("Add your monthly pay to see what's left")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByText("Add your monthly pay to see what's left")).toBeNull());
  expect(screen.getByText("Your pay")).toBeTruthy();
});

test("a bill in another currency is marked as not counted", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000), bill("Lisbon flat", 90000, { currency: "EUR" })])).client, "/personal");
  expect(await screen.findByText("Not counted: EUR")).toBeTruthy();
});

test("pay shows on the tab once it's set", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000)], { payMinor: 1800000, currency: "ZAR", payday: 25 })).client, "/personal");
  expect(await screen.findByText(`${fmt(1800000, "ZAR")} on the 25th`)).toBeTruthy();
  expect(screen.queryByText("Add your monthly pay to see what's left")).toBeNull();
});

test("a one-off dated later waits under Later", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000)], null, [bill("Car service", 250000, { repeat: "once", onDate: "2027-03-03", dueOn: "2027-03-03", dayOfMonth: null })])).client, "/personal");
  expect(await screen.findByText("Later")).toBeTruthy();
  expect(screen.getByText("Car service")).toBeTruthy();
});

test("offline, adding a bill needs a connection", async () => {
  (jest.requireMock("expo-network") as { getNetworkStateAsync: jest.Mock }).getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
  await renderApp(routes, ledger(personal([bill("Rent", 600000)])).client, "/personal");
  await waitFor(() => expect(screen.getByRole("button", { name: "Add a bill" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true })));
  expect(screen.getAllByText("Needs a connection").length).toBeGreaterThan(0);
});

afterEach(() => {
  (jest.requireMock("expo-network") as { getNetworkStateAsync: jest.Mock }).getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});
