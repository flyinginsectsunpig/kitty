import type { TableSession } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { tipMemory } from "../src/table/tip";
import { json } from "./support/fake-ledger";
import { connections } from "./support/fake-signalr";
import { ME, SAM } from "./support/group";
import { button, isOff, openSlip, press, type } from "./support/host";
import { bill, S } from "./support/table";
import { dropped, SCAN, tableServer } from "./support/table-server";

// The host's slip when an answer is slow or lost, or things happen in an unlucky order.

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("react-native-qrcode-svg", () => () => null);

const OFFLINE = "Couldn't reach Kitty. Check your connection and try again.";
const GUEST = "88888888-8888-4888-8888-888888888888";
const thabo = { kind: "guest", id: GUEST, displayName: "Thabo" };
const sam = { kind: "member", id: SAM, displayName: "Sam" };
const [burger, chips] = bill(1).items as [TableSession["items"][number], TableSession["items"][number]];
const mine = (over: Partial<TableSession> = {}) => bill(1, { payerMemberId: ME, payerDisplayName: "Zee", ...over });
const steak = { id: "ffffffff-ffff-4fff-8fff-fffffffffff1", description: "Steak", quantity: 1, lineTotalMinor: 20000 };
const photo = { id: SCAN, status: "parsed", failureReason: null, suggestedItems: [steak], suggestedCharges: [] };

beforeEach(() => {
  connections.splice(0);
  tipMemory.forget(S);
});

describe("Split right after something that didn't save", () => {
  test("a tap: there's no split without it, and the error stays", async () => {
    const server = tableServer(mine({ items: [{ ...burger, claimants: [sam] }, chips] }));
    server.fail("PUT", /\/claim$/, dropped);
    await openSlip(server);
    const line = screen.getByRole("checkbox", { name: /Chips/ });
    const split = button(/^Split R/);
    await act(async () => {
      void fireEvent.press(line);
      void fireEvent.press(split);
    });
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    await waitFor(() => expect(isOff(/^Split R/)).toBe(false));
    expect(server.sent().filter((x) => x === "POST /lock")).toEqual([]);
    // Having seen that, splitting without it is the host's choice.
    await press(/^Split R/);
    expect(await screen.findByText("Here is the split")).toBeTruthy();
  });
});

describe("an item that saves after its panel was closed", () => {
  test.each(["Save", "Add another"])("leaves the next panel alone: %s", async (how) => {
    const server = tableServer(mine());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.fail("PUT", /\/items$/, async () => {
      await gate;
      server.state.bill = { ...server.state.bill!, version: 2, items: [burger, chips, { ...steak, claimants: [] }] };
      return json(200, server.state.bill);
    });
    await openSlip(server);
    await press("Add item");
    await type("Name", "Steak");
    await type("Price", "200");
    await press(how);
    await press("Close");
    await press("Add item");
    await type("Name", "Cake");
    await act(async () => release());
    expect(await screen.findByText("Steak")).toBeTruthy();
    expect(screen.getByLabelText("Name").props.value).toBe("Cake");
  });
});

test("a guest who only took something free is matched too", async () => {
  const server = tableServer(
    mine({
      status: "locked",
      items: [{ ...burger, claimants: [sam] }, { ...chips, lineTotalMinor: 0, claimants: [thabo] }],
      guests: [{ id: GUEST, displayName: "Thabo", mappedMemberId: null }],
      preview: [{ ...sam, amountMinor: 9000 }],
    }),
  );
  await openSlip(server);
  expect(screen.getByText("Who is Thabo in the group?")).toBeTruthy();
  expect(isOff("Confirm")).toBe(true);
  await fireEvent.press(screen.getByRole("radio", { name: "Thabo is you" }));
  await waitFor(() => expect(isOff("Confirm")).toBe(false));
  expect(button("Thabo is you, change")).toBeTruthy();
});

test("once the bill may exist, who's paying and the currency stay as they were sent", async () => {
  const server = tableServer();
  server.fail("POST", /table-sessions$/, async (req) => {
    const sent = await req.json();
    server.state.bill = { ...mine({ items: [] }), id: sent.id, title: sent.title, currency: sent.currency };
    throw new TypeError("Network request failed");
  });
  await openSlip(server);
  await press("Type it in");
  await type("Name", "Steak");
  await type("Price", "200");
  await press("Save");
  expect(await screen.findByText(OFFLINE)).toBeTruthy();
  await press("Close");
  expect(screen.getByText("You're paying")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^You're paying/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /change the name$/ })).toBeNull();
});

test("a bill the server turned down can still be changed", async () => {
  const server = tableServer();
  server.fail("POST", /table-sessions$/, () => json(400, { code: "validation_failed" }));
  await openSlip(server);
  await press("Type it in");
  await type("Name", "Steak");
  await type("Price", "200");
  await press("Save");
  await waitFor(() => expect(isOff("Save")).toBe(false));
  await press("Close");
  expect(button(/^You're paying, change/)).toBeTruthy();
});

describe("a photo read while there were items", () => {
  test("is still offered when those items are taken off", async () => {
    const server = tableServer(mine({ items: [burger], scan: photo }));
    await openSlip(server);
    await press(/^Fix Burger/);
    await press("Remove");
    expect(await screen.findByText(/^Kitty read 1 item \(R\s200,00\)\. Use them\?$/)).toBeTruthy();
    expect(button("No thanks")).toBeTruthy();
    await press("Use them");
    expect(await screen.findByText("Steak")).toBeTruthy();
  });

  test("and emptying a slip that keeps a charge says so", async () => {
    const service = { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", kind: "service", amountMinor: 2000 };
    const server = tableServer(mine({ items: [burger], charges: [service] }));
    server.fail("PUT", /\/charges$/, dropped);
    await openSlip(server);
    await press(/^Fix Burger/);
    await press("Remove");
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    await press("Remove");
    await waitFor(() => expect(screen.queryByTestId("sheet")).toBeNull());
    expect(server.state.bill!.charges).toEqual([]);
  });
});

test("the name comes back after every letter is deleted", async () => {
  await openSlip(tableServer());
  await press(/change the name$/);
  const box = screen.getByLabelText("Name of the bill");
  const before = box.props.value as string;
  for (const left of ["Su", "S", ""]) await type("Name of the bill", left);
  await fireEvent(screen.getByLabelText("Name of the bill"), "blur");
  expect(screen.getByText(before)).toBeTruthy();
});

test("amounts are written with a comma in the box, and without cents for yen", async () => {
  await openSlip(tableServer(mine({ items: [{ ...burger, lineTotalMinor: 9050 }] })));
  await press(/^Fix Burger/);
  expect(screen.getByLabelText("Price").props.value).toBe("90,50");
});

test("a yen bill's empty boxes don't suggest cents", async () => {
  await openSlip(tableServer(mine({ currency: "JPY" })));
  await press("Add item");
  expect(screen.getByLabelText("Price").props.placeholder).toBe("90");
  await press("Close");
  await fireEvent.press(screen.getByRole("radio", { name: "Other tip" }));
  await fireEvent.press(screen.getByRole("radio", { name: "JPY" }));
  expect(screen.getByLabelText("Your tip").props.placeholder).toBe("50");
});
