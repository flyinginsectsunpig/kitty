import type { BillLineDto, PersonalDto } from "@kitty/api-client";
import { formatMoney as fmt } from "@kitty/money";
import { router } from "expo-router";
import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import { Alert, Text } from "react-native";
import Personal from "../src/app/(app)/(tabs)/personal";
import NewBill from "../src/app/(app)/bills/new";
import EditBill from "../src/app/(app)/bills/[id]";
import Pay from "../src/app/(app)/pay";
import PaidBill from "../src/app/(app)/bills/paid";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { ordinal, paydayLine } from "../src/personal/payday";
import { pickDate } from "./support/pick-date";
import { renderApp } from "./support/render-app";

const routes = {
  "(app)/(tabs)/personal": Personal,
  "(app)/bills/new": NewBill,
  "(app)/bills/paid": PaidBill,
  "(app)/pay": () => <Text>Pay page</Text>,
};
const fullRoutes = { ...routes, "(app)/bills/[id]": EditBill, "(app)/pay": Pay };
const offline = () => (jest.requireMock("expo-network") as { getNetworkStateAsync: jest.Mock }).getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
const groups = [{ id: "g1", name: "Flat", baseCurrency: "ZAR", memberCount: 2, myNet: [] }];

let n = 0;
function bill(name: string, expectedMinor: number, opts: Partial<BillLineDto> = {}): BillLineDto {
  n += 1;
  return { id: `bill-${n}`, name, expectedMinor, currency: "ZAR", varies: false, repeat: "monthly", dayOfMonth: 1, onDate: null, dueOn: "2026-12-01", paid: false, actualMinor: null, paidDueOn: null, removed: false, ...opts };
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
  expect(screen.getByTestId("empty-cat")).toHaveStyle({ alignItems: "center" }); // centred over the heading, not at the left edge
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

test("unticking uses the date the tick was stored under", async () => {
  const rent = bill("Rent", 600000, { dayOfMonth: 2, dueOn: "2026-12-02", paid: true, actualMinor: 600000, paidDueOn: "2026-12-01" });
  const { client, calls } = ledger(personal([rent]), { [`DELETE /me/bills/${rent.id}/payments/2026-12-01`]: () => json(204) });
  await renderApp(routes, client, "/personal");
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Rent, paid" }));
  await waitFor(() => expect(calls.find((c) => c.method === "DELETE")?.path).toBe(`/me/bills/${rent.id}/payments/2026-12-01`));
});

test("a bill deleted after it was paid still counts, and can't be changed", async () => {
  const netflix = bill("Netflix", 19900, { paid: true, actualMinor: 19900, paidDueOn: "2026-12-12", removed: true });
  await renderApp(routes, ledger(personal([bill("Rent", 600000), netflix])).client, "/personal");
  expect(await screen.findByText("Removed")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Netflix, paid" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Edit Netflix" })).toBeNull();
  expect(screen.getByText(`Bills this period ${fmt(619900, "ZAR")} · still to pay ${fmt(600000, "ZAR")}`)).toBeTruthy();
});

test("editing a bill keeps its own currency, even when the main one has changed", async () => {
  const lisbon = bill("Lisbon flat", 90000, { currency: "EUR" });
  const { client, calls } = ledger(personal([lisbon]), { [`PUT /me/bills/${lisbon.id}`]: () => json(200, lisbon) });
  await renderApp(fullRoutes, client, `/bills/${lisbon.id}`);
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Lisbon flat rent");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState?.disabled).toBeFalsy());
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ currency: "EUR", expectedMinor: 90000 }));
});

test("deleting a bill asks first", async () => {
  const gym = bill("Gym", 50000);
  const { client, calls } = ledger(personal([gym]), { [`DELETE /me/bills/${gym.id}`]: () => json(204) });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await renderApp(fullRoutes, client, `/bills/${gym.id}`);
  await fireEvent.press(await screen.findByRole("button", { name: "Delete bill" }));
  expect(calls.find((c) => c.method === "DELETE")).toBeUndefined();
  const buttons = alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
  buttons.find((b) => b.text === "Delete")!.onPress!();
  await waitFor(() => expect(calls.find((c) => c.method === "DELETE")).toBeTruthy());
  alert.mockRestore();
});

test("pulling down on the tab refreshes the groups as well as the bills", async () => {
  const { client, calls } = ledger(personal([bill("Rent", 600000)]));
  await renderApp(routes, client, "/personal");
  await screen.findByText("Rent");
  const before = calls.filter((c) => c.path === "/groups").length;
  await waitFor(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
  await waitFor(() => expect(calls.filter((c) => c.path === "/groups").length).toBeGreaterThan(before));
});

test("offline, pay can't be saved", async () => {
  offline();
  await renderApp(fullRoutes, ledger(personal([])).client, "/pay");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true })));
  expect(screen.getAllByText("Needs a connection").length).toBeGreaterThan(0);
});

test("two quick taps on a bill send one request", async () => {
  const rent = bill("Rent", 600000);
  let release = () => {};
  const { client, calls } = ledger(personal([rent]), {
    [`PUT /me/bills/${rent.id}/payments/2026-12-01`]: () => new Promise((r) => (release = () => r(json(204)))),
  });
  await renderApp(routes, client, "/personal");
  const circle = await screen.findByRole("checkbox", { name: "Rent, unpaid" });
  await fireEvent.press(circle);
  await fireEvent.press(circle);
  release();
  await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1));
});

test("if a new bill's save landed but its reply was lost, saving again updates it rather than getting stuck", async () => {
  let saved: { id: string } | null = null;
  const server: Record<string, Handler> = {
    "GET /groups": () => json(200, groups),
    "GET /me/personal": () => json(200, personal([])),
    "POST /me/bills": async (req) => {
      saved = await req.json();
      server[`PUT /me/bills/${saved!.id}`] = () => json(200, bill("Flat rent", 600000)); // the bill now exists
      throw new TypeError("Network request failed"); // it reached the ledger; the reply didn't come back
    },
  };
  const { client, calls } = fakeLedger(server);
  const putPath = () => `PUT /me/bills/${saved!.id}`;
  await renderApp(routes, client, "/bills/new");
  await fireEvent.changeText(await screen.findByLabelText("Name"), "Rent");
  await fireEvent.changeText(screen.getByLabelText("Amount"), "6000");
  await fireEvent.changeText(screen.getByLabelText("Day of the month"), "1");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState?.disabled).toBeFalsy());
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).not.toBeNull());

  await fireEvent.changeText(screen.getByLabelText("Name"), "Flat rent");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some((c) => `${c.method} ${c.path}` === putPath())).toBe(true));
  expect(calls.find((c) => `${c.method} ${c.path}` === putPath())!.body).toMatchObject({ name: "Flat rent", expectedMinor: 600000 });
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
});


test.each([[1, "1st"], [2, "2nd"], [3, "3rd"], [4, "4th"], [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"], [23, "23rd"], [30, "30th"], [31, "31st"]])("%i is the %s", (n, words) =>
  expect(ordinal(n)).toBe(words));

test("the payday line says what happens in shorter months", () => {
  expect(paydayLine(25)).toBe("Paid on the 25th of every month.");
  expect(paydayLine(28)).toBe("Paid on the 28th of every month.");
  for (const [day, words] of [[29, "29th"], [30, "30th"], [31, "31st"]] as const) expect(paydayLine(day)).toBe(`Paid on the ${words}, or the last day in shorter months.`);
});

const PAY = { payMinor: 600000, currency: "ZAR", payday: 25 };

test("tapping a day in the grid sets payday", async () => {
  const { client, calls } = ledger(personal([], PAY), { "PUT /me/pay": () => json(204) });
  await renderApp(fullRoutes, client, "/pay");
  expect(await screen.findByText("Paid on the 25th of every month.")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "25" }).props.accessibilityState).toMatchObject({ checked: true });
  await fireEvent.press(screen.getByRole("radio", { name: "31" }));
  expect(screen.getByText("Paid on the 31st, or the last day in shorter months.")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ payMinor: 600000, currency: "ZAR", payday: 31 }));
});

test("a first pay needs an amount and a day", async () => {
  const { client, calls } = ledger(personal([]), { "PUT /me/pay": () => json(204) });
  await renderApp(fullRoutes, client, "/pay");
  const box = await screen.findByLabelText("Monthly pay (ZAR)");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Enter your pay, above zero.")).toBeTruthy();
  await fireEvent.changeText(box, "18000");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Tap the day you're paid on.")).toBeTruthy();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
  expect(screen.queryByRole("button", { name: "Remove pay" })).toBeNull();
});

test("pay opens with the amount written like everywhere else", async () => {
  await renderApp(fullRoutes, ledger(personal([], PAY)).client, "/pay");
  const box = await screen.findByLabelText("Monthly pay (ZAR)");
  await waitFor(() => expect(box.props.value).toBe(fmt(600000, "ZAR")));
  await fireEvent(box, "focus");
  expect(screen.getByLabelText("Monthly pay (ZAR)").props.value).toBe("6000,00");
});

test("a bill's amount opens with a comma, when editing and when saying what it came to", async () => {
  const rent = bill("Rent", 600000);
  await renderApp(fullRoutes, ledger(personal([rent])).client, `/bills/${rent.id}`);
  expect((await screen.findByLabelText("Amount")).props.value).toBe("6000,00");
  await act(async () => router.replace({ pathname: "/bills/paid", params: { id: rent.id, dueOn: rent.dueOn, name: "Rent", expected: "80000", currency: "ZAR" } }));
  expect((await screen.findByLabelText("Amount paid")).props.value).toBe("800,00");
});

test("a paid bill has a tick in its circle, an unpaid one doesn't", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000), bill("Netflix", 19900, { paid: true, actualMinor: 19900 })])).client, "/personal");
  expect(within(await screen.findByRole("checkbox", { name: "Netflix, paid" })).getByTestId("tick", { includeHiddenElements: true })).toBeTruthy();
  expect(within(screen.getByRole("checkbox", { name: "Rent, unpaid" })).queryByTestId("tick", { includeHiddenElements: true })).toBeNull();
});

test("pay in another currency says it isn't counted", async () => {
  await renderApp(routes, ledger(personal([bill("Rent", 600000)], { payMinor: 250000, currency: "EUR", payday: 25 })).client, "/personal");
  expect(await screen.findByText(`${fmt(250000, "EUR")} on the 25th`)).toBeTruthy();
  expect(await screen.findByText("Not counted: EUR")).toBeTruthy();
});
