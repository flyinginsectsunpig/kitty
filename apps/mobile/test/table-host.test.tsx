import { SCAN_PRIVACY_NOTE, type TableSession, mealName, tipMemory } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { connections } from "./support/fake-signalr";
import { G, ME, SAM } from "./support/group";
import { hostRoutes, isOff, openSlip, press, type } from "./support/host";
import { renderApp } from "./support/render-app";
import { bill, I1, I2, S } from "./support/table";
import { dropped, refused, tableServer } from "./support/table-server";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("react-native-qrcode-svg", () => {
  const { Text: T } = require("react-native");
  return (props: { value: string }) => <T testID="qr">{props.value}</T>;
});

const OFFLINE = "Couldn't reach Kitty. Check your connection and try again.";
const mine = (over: Partial<TableSession> = {}) => bill(1, { payerMemberId: ME, payerDisplayName: "Zee", ...over });
const taken = (id: string, name = "Sam") => ({ kind: "member", id, displayName: name });
const [burger, chips] = bill(1).items as [TableSession["items"][number], TableSession["items"][number]];
const money = (text: string) => new RegExp(`^${text.replace(/ /g, "\\s")}$`);
const network = () => jest.requireMock("expo-network") as { getNetworkStateAsync: jest.Mock };

beforeEach(() => {
  connections.splice(0);
  tipMemory.forget(S);
});
afterEach(() => {
  jest.useRealTimers();
  network().getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

describe("the empty slip", () => {
  test("needs nothing filled in", async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 13, 13, 0), advanceTimers: true });
    const server = tableServer();
    await openSlip(server);
    expect(screen.getByText("Sunday lunch")).toBeTruthy();
    expect(screen.getByText("You're paying")).toBeTruthy();
    expect(screen.getByText(SCAN_PRIVACY_NOTE)).toBeTruthy();
    expect(isOff("Scan the slip")).toBe(false);
    expect(isOff("Show code")).toBe(true); // it would open on nothing
    expect(server.sent()).toEqual([]);
  });

  test("the name is changed in place, and the payer and currency in a panel", async () => {
    const server = tableServer();
    await openSlip(server);
    await press(/change the name$/);
    await type("Name of the bill", "Braai");
    await fireEvent(screen.getByLabelText("Name of the bill"), "blur");
    expect(screen.getByText("Braai")).toBeTruthy();
    await press(/^You're paying/);
    await fireEvent.press(screen.getByRole("radio", { name: "Sam" }));
    await press("Change currency");
    await fireEvent.press(screen.getByRole("radio", { name: "USD" }));
    await press("Close");
    expect(screen.getByText("Sam is paying · USD")).toBeTruthy();
  });

  test("a name cleared by mistake goes back to the one before", async () => {
    await openSlip(tableServer());
    await press(/change the name$/);
    await type("Name of the bill", "  ");
    await fireEvent(screen.getByLabelText("Name of the bill"), "blur");
    expect(screen.getByText(mealName(new Date()))).toBeTruthy();
  });

  test("Split it evenly opens a normal expense with the name and payer", async () => {
    const server = tableServer();
    const app = await openSlip(server);
    await press(/change the name$/);
    await type("Name of the bill", "Braai");
    await press(/^You're paying/);
    await fireEvent.press(screen.getByRole("radio", { name: "Sam" }));
    await press("Close");
    await press("Split it evenly");
    expect(await screen.findByDisplayValue("Braai")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${G}/expenses/new`);
    expect(screen.getByRole("radio", { name: "Sam" }).props.accessibilityState.selected).toBe(true);
    expect(server.sent()).toEqual([]);
  });

  test("offline, only Split it evenly works", async () => {
    network().getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    await openSlip(tableServer());
    expect(await screen.findByText("Needs a connection")).toBeTruthy();
    for (const name of ["Scan the slip", "Scan slip", "Add item", "Type it in", "Choose a photo"]) expect([name, isOff(name)]).toEqual([name, true]);
    expect(isOff("Split it evenly")).toBe(false);
  });
});

describe("typing the items", () => {
  test("the first item creates the table, and fixes the name, payer and currency", async () => {
    const server = tableServer();
    const app = await openSlip(server);
    const title = mealName(new Date());
    await press("Type it in");
    await type("Name", "Pizza");
    await type("How many", "2");
    await type("Price for all 2", "150");
    await press("Save");
    expect(await screen.findByText("Pizza")).toBeTruthy();
    expect(server.sent()).toEqual(["POST /", "PUT /items"]);
    expect(server.body("POST", "/table-sessions")).toMatchObject({ title, currency: "ZAR", payerMemberId: ME });
    expect(server.body("PUT", "/items")).toEqual({ items: [{ id: expect.stringMatching(/^[0-9a-f-]{36}$/), description: "Pizza", quantity: 2, lineTotalMinor: 15000 }] });
    expect(app.getPathname()).toBe(`/groups/${G}/table/new`); // the same screen: nothing in progress is lost
    expect(screen.queryByTestId("sheet")).toBeNull();
    expect(screen.queryByRole("button", { name: /change the name$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^You're paying/ })).toBeNull();
    expect(screen.getByText("You're paying")).toBeTruthy();
    expect(isOff("Show code")).toBe(false);
    expect(await screen.findByText("Live")).toBeTruthy();
  });

  test("Add another saves and clears the panel", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await press("Add item");
    await type("Name", "Steak");
    await type("Price", "200");
    await press("Add another");
    await waitFor(() => expect(screen.getByLabelText("Name").props.value).toBe(""));
    await type("Name", "Cake");
    await type("Price", "60");
    await press("Save");
    expect(await screen.findByText("Cake")).toBeTruthy();
    expect(server.state.bill!.items.map((i) => i.description)).toEqual(["Burger", "Chips", "Steak", "Cake"]);
  });

  test("tapping a line fixes it and keeps who took it", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await press(/^Fix Burger/);
    expect(screen.getByLabelText("Name").props.value).toBe("Burger");
    await type("Price", "95");
    server.state.bill = { ...server.state.bill!, items: [{ ...burger, claimants: [taken(SAM)] }, chips] };
    await press("Save");
    await waitFor(() => expect(screen.queryByTestId("sheet")).toBeNull());
    expect(server.body("PUT", "/items")).toEqual({
      items: [{ id: I1, description: "Burger", quantity: 1, lineTotalMinor: 9500 }, { id: I2, description: "Chips", quantity: 2, lineTotalMinor: 6000 }],
    });
    expect(screen.getByText(money("R 95,00"))).toBeTruthy();
  });

  test("a failed save keeps what was typed", async () => {
    const server = tableServer(mine());
    server.fail("PUT", /\/items$/, dropped);
    await openSlip(server);
    await press("Add item");
    await type("Name", "Steak");
    await type("Price", "200");
    await press("Save");
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    expect(screen.getByLabelText("Name").props.value).toBe("Steak");
    await press("Save");
    expect(await screen.findByText("Steak")).toBeTruthy();
    expect(screen.queryByText(OFFLINE)).toBeNull();
  });

  test("Remove takes the line off", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await press(/^Fix 2 × Chips/);
    await press("Remove");
    await waitFor(() => expect(screen.queryByText("Chips")).toBeNull());
    expect(server.body("PUT", "/items")).toEqual({ items: [{ id: I1, description: "Burger", quantity: 1, lineTotalMinor: 9000 }] });
  });

  test.each([
    ["no name", "", "1", "10"],
    ["no price", "Steak", "1", ""],
    ["none of it", "Steak", "0", "10"],
    ["too many", "Steak", "100", "10"],
    ["half of one", "Steak", "1.5", "10"],
  ])("an item needs a name, 1 to 99 and a price: %s", async (_, name, quantity, price) => {
    const server = tableServer(mine());
    await openSlip(server);
    await press("Add item");
    await type("Name", name);
    await type(/^Price/, price);
    await type("How many", quantity);
    await press("Save");
    expect(await screen.findByText("Each item needs a name, a quantity from 1 to 99 and a valid price.")).toBeTruthy();
    expect(server.sent()).toEqual([]);
  });
});

describe("the tip", () => {
  const chip = (name: string) => screen.getByRole("radio", { name });

  test("one tap sets it, and the total has everything", async () => {
    const service = { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", kind: "service", amountMinor: 2000 };
    const server = tableServer(mine({ charges: [service] }));
    await openSlip(server);
    expect(chip("No tip").props.accessibilityState.selected).toBe(true);
    for (const name of ["10%", "12%", "15%", "Other tip"]) expect(chip(name)).toBeTruthy();
    expect(screen.getByText("Service")).toBeTruthy();
    await fireEvent.press(chip("10%"));
    expect(await screen.findByText("Tip 10%")).toBeTruthy();
    expect(screen.getByText(money("R 15,00"))).toBeTruthy();
    expect(screen.getByText(money("R 185,00"))).toBeTruthy();
    expect(chip("10%").props.accessibilityState.selected).toBe(true);
    expect(server.body("PUT", "/charges")).toEqual({ charges: [service, { id: expect.any(String), kind: "tip", amountMinor: 1500 }] });
  });

  test("a saved tip nobody remembers shows as Other, with its amount", async () => {
    await openSlip(tableServer(mine({ charges: [{ id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", kind: "tip", amountMinor: 1500 }] })));
    expect(chip("Other tip").props.accessibilityState.selected).toBe(true);
    expect(screen.getAllByText("Tip")).toHaveLength(2); // beside the choices, and beside the amount
    expect(screen.getByText(money("R 15,00"))).toBeTruthy();
  });

  test("Other takes any percentage or amount", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await fireEvent.press(chip("Other tip"));
    await type("Your tip", "120");
    await press("Set the tip");
    expect(await screen.findByText("Enter the tip as an amount or a percentage (0–100).")).toBeTruthy();
    await type("Your tip", "12,5");
    await press("Set the tip");
    expect(await screen.findByText("Tip 12,5%")).toBeTruthy();
    expect(server.state.bill!.charges).toMatchObject([{ kind: "tip", amountMinor: 1875 }]);
    await fireEvent.press(chip("Other tip"));
    await fireEvent.press(screen.getByRole("radio", { name: "ZAR" }));
    await type("Your tip", "50");
    await press("Set the tip");
    await waitFor(() => expect(server.state.bill!.charges).toMatchObject([{ kind: "tip", amountMinor: 5000 }]));
  });

  test("The tip didn't update: Try again, and Split is off until it has", async () => {
    const server = tableServer(mine({ items: [{ ...burger, claimants: [taken(SAM)] }, chips] }));
    server.fail("PUT", /\/charges$/, refused);
    await openSlip(server);
    await fireEvent.press(chip("10%"));
    expect(await screen.findByText("The tip didn't update.")).toBeTruthy();
    expect(isOff(/^Split R/)).toBe(true);
    await press("Try again");
    await waitFor(() => expect(screen.queryByText("The tip didn't update.")).toBeNull());
    expect(isOff(/^Split R/)).toBe(false);
  });
});

describe("what it says about the connection", () => {
  const LOST = "Connection interrupted - retrying";
  const lose = () => act(async () => connections[0]!.reconnecting.forEach((cb) => cb()));

  test("nothing before the bill exists", async () => {
    await openSlip(tableServer());
    expect(screen.queryByTestId("connection")).toBeNull();
  });

  test("Live, and a lost connection is read out", async () => {
    await openSlip(tableServer(mine()));
    expect(await screen.findByText("Live")).toBeTruthy();
    await lose();
    expect(screen.getByText(LOST).props.accessibilityLiveRegion).toBe("polite");
  });

  test("offline, that isn't read out on top of Needs a connection", async () => {
    network().getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    await openSlip(tableServer(mine()));
    expect(await screen.findByText("Needs a connection")).toBeTruthy();
    await waitFor(() => expect(connections[0]?.invoked).toHaveLength(1));
    await lose();
    expect(screen.getByText(LOST).props.accessibilityLiveRegion).toBe("none");
    expect(screen.getByText("Needs a connection").props.accessibilityLiveRegion).toBe("polite");
  });

  test.each<[TableSession["status"], string]>([["confirmed", "Split!"], ["cancelled", "This bill was cancelled. Nothing was recorded."]])("nothing once it's %s", async (status, words) => {
    const server = tableServer(mine());
    await openSlip(server);
    expect(await screen.findByText("Live")).toBeTruthy();
    await server.elsewhere({ status });
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByTestId("connection")).toBeNull();
  });
});

test("a bill that isn't there says so, with a way back", async () => {
  const server = tableServer();
  const { app } = await renderApp(hostRoutes, server.client, `/groups/${G}/table/${S}`);
  expect(await screen.findByText("We couldn't find that.")).toBeTruthy();
  await press("Back");
  expect(await screen.findByText("Group home")).toBeTruthy();
  expect(app.getPathname()).toBe(`/groups/${G}`);
});
