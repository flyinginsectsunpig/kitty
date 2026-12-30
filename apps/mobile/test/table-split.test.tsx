import { type TableSession, tipMemory } from "@kitty/core";
import { act, fireEvent, screen, waitFor, within } from "expo-router/testing-library";
import * as ImagePicker from "expo-image-picker";
import { Alert, Share } from "react-native";
import { config } from "../src/config";
import { json } from "./support/fake-ledger";
import { connections } from "./support/fake-signalr";
import { G, ME, SAM } from "./support/group";
import { button, isOff, openSlip, press } from "./support/host";
import { bill, I1, S } from "./support/table";
import { dropped, SCAN, tableServer } from "./support/table-server";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("react-native-qrcode-svg", () => {
  const { Text: T } = require("react-native");
  return (props: { value: string }) => <T testID="qr">{props.value}</T>;
});
jest.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })), launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock("../src/lib/photo", () => ({ preparePhoto: jest.fn(async () => ({ type: "image/jpeg", size: 4, body: "jpeg-bytes" })) }));

const OFFLINE = "Couldn't reach Kitty. Check your connection and try again.";
const GUEST = "88888888-8888-4888-8888-888888888888";
const thabo = { kind: "guest", id: GUEST, displayName: "Thabo" };
const sam = { kind: "member", id: SAM, displayName: "Sam" };
const lerato = { kind: "member", id: "99999999-9999-4999-8999-999999999990", displayName: "Lerato" };
const zee = { kind: "member", id: ME, displayName: "Zee" };
type Who = TableSession["items"][number]["claimants"];
const [burger, chips] = bill(1).items as [TableSession["items"][number], TableSession["items"][number]];
const items = (onBurger: Who, onChips: Who = []) => [{ ...burger, claimants: onBurger }, { ...chips, claimants: onChips }];
const mine = (over: Partial<TableSession> = {}) => bill(1, { payerMemberId: ME, payerDisplayName: "Zee", ...over });
const share = (who: Who[number], amountMinor: number) => ({ ...who, amountMinor });
/** A bill already locked, with the server's amounts. */
const locked = (over: Partial<TableSession> = {}) => mine({ status: "locked", items: items([sam], [zee]), preview: [share(sam, 9000), share(zee, 6000)], ...over });
const unknownGuest = (over: Partial<TableSession> = {}) =>
  locked({ items: items([thabo], [zee]), guests: [{ id: GUEST, displayName: "Thabo", mappedMemberId: null }], preview: [share(thabo, 9000), share(zee, 6000)], ...over });
const settle = () => act(async () => jest.advanceTimersByTime(650)); // Confirm ignores the first 600 ms (renderRouter makes the timers fake)
const CHECKED = "I've checked the split";
const CHANGED = "The split changed. Check the new amounts.";
const confirms = (server: ReturnType<typeof tableServer>) => server.calls.filter((c) => c.path.endsWith("/confirm")).map((c) => c.search);

beforeEach(() => {
  connections.splice(0);
  tipMemory.forget(S);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.requireMock("expo-network").getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
});

describe("the code", () => {
  test("names who's in", async () => {
    const shared = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    const server = tableServer(mine());
    await openSlip(server);
    await press("Looks right, show the code");
    const link = `${config.webUrl}/t/${S}?g=${G}`;
    expect(screen.getByText("Scan this and tap what you had")).toBeTruthy();
    expect(screen.getByTestId("qr").props.children).toBe(link);
    expect(screen.getByText("Waiting for your friends…")).toBeTruthy();
    await press("Share the link instead");
    expect(shared).toHaveBeenCalledWith({ message: link });
    await server.elsewhere({ guests: [{ id: GUEST, displayName: "Thabo", mappedMemberId: null }] });
    expect(await screen.findByText("Thabo is in")).toBeTruthy();
    await server.elsewhere({ items: items([thabo, sam], [lerato, zee]) });
    expect(await screen.findByText("Thabo, Sam and Lerato are in")).toBeTruthy();
    await press("Back to the slip");
    expect(screen.queryByTestId("qr")).toBeNull();
  });

  test("after it's shown a tap takes the line, and Fix an item opens the panel until Done", async () => {
    const server = tableServer(mine());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.fail("PUT", /\/claim$/, async () => {
      await gate;
      server.state.bill = { ...server.state.bill!, version: 2, items: items([zee]), preview: [share(zee, 15000)] };
      return json(204);
    });
    await openSlip(server);
    await press("Show code");
    await press("Back to the slip");
    expect(screen.getByText("Nobody has tapped anything yet.")).toBeTruthy();
    expect(isOff(/^Split R/)).toBe(true);
    const line = () => screen.getByRole("checkbox", { name: /^Burger/ });
    await fireEvent.press(line());
    expect(line().props.accessibilityState.checked).toBe(true); // before the server has answered
    expect(screen.getByTestId("paw")).toBeTruthy();
    release();
    expect(await screen.findByText("1 of 2 items taken")).toBeTruthy();
    expect(screen.getByText("just you")).toBeTruthy();
    expect(isOff(/^Split R/)).toBe(false);

    await press("Fix an item");
    await press(/^Fix Burger/);
    expect(screen.getByLabelText("Name").props.value).toBe("Burger");
    await press("Close");
    await press("Done");
    expect(line()).toBeTruthy();
  });

  test("a bill someone has joined opens ready to split", async () => {
    await openSlip(tableServer(mine({ items: items([sam], [sam, zee]) })));
    expect(screen.getByText("Everything has been taken")).toBeTruthy();
    expect(screen.getByText("shared by 2")).toBeTruthy();
    expect(isOff(/^Split R/)).toBe(false);
  });
});

describe("the split", () => {
  test("locks the bill, then shows the server's amounts; a second tap there doesn't confirm", async () => {
    const server = tableServer(mine({ items: items([sam], [zee]) }));
    await openSlip(server);
    await press(/^Split R/);
    expect(await screen.findByText("Here is the split")).toBeTruthy();
    expect(server.sent()).toEqual(["POST /lock"]);
    const sheet = within(screen.getByTestId("sheet"));
    expect(sheet.getByText(/^R\s90,00$/)).toBeTruthy();
    expect(sheet.getByText(/^R\s60,00$/)).toBeTruthy();
    expect(sheet.getByText("You")).toBeTruthy();
    await press("Confirm");
    await press("Confirm");
    expect(server.sent()).toEqual(["POST /lock"]);
    await settle();
    await press("Confirm");
    await waitFor(() => expect(server.sent()).toEqual(["POST /lock", "POST /confirm"]));
    expect(confirms(server)).toEqual(["?expectedVersion=2"]); // the version locking gave it
  });

  test("a split that changes under the finger isn't confirmed until the new one is checked", async () => {
    const server = tableServer(locked());
    await openSlip(server);
    await settle();
    expect(isOff("Confirm")).toBe(false);
    await server.elsewhere({ items: items([sam], [sam, zee]) }); // unlocked, claimed and locked again on another device
    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.getByText(/^R\s120,00$/)).toBeTruthy();

    await press(CHECKED); // still the tap that was meant for Confirm
    expect(button(CHECKED)).toBeTruthy();
    await settle();
    await press(CHECKED);
    expect(screen.queryByText(CHANGED)).toBeNull();
    await press("Confirm"); // a double tap
    expect(confirms(server)).toEqual([]);
    await settle();
    await press("Confirm");
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(confirms(server)).toEqual(["?expectedVersion=2"]);
  });

  test("a bill unlocked and locked again on another device is checked again", async () => {
    const server = tableServer(mine({ items: items([sam], [zee]) }));
    await openSlip(server);
    await press(/^Split R/);
    expect(await screen.findByText("Here is the split")).toBeTruthy();
    await server.elsewhere({ status: "open" });
    await waitFor(() => expect(screen.queryByText("Here is the split")).toBeNull());
    await server.elsewhere({ status: "locked" });
    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  test("a bill first locked on another device is checked here too", async () => {
    const server = tableServer(mine({ items: items([sam], [zee]) }));
    await openSlip(server);
    await server.elsewhere({ status: "locked" });
    expect(await screen.findByText("This bill was locked on another device. Check the amounts.")).toBeTruthy();
    await settle();
    await press(CHECKED);
    await settle();
    await press("Confirm");
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(confirms(server)).toEqual(["?expectedVersion=2"]);
  });

  test("a confirm the ledger refuses shows the new split, and is never sent again by itself", async () => {
    const server = tableServer(locked());
    await openSlip(server);
    await settle();
    server.state.bill = { ...server.state.bill!, version: 4, items: items([sam], [sam, zee]), preview: [share(sam, 12000), share(zee, 3000)] }; // announced to nobody
    await press("Confirm");
    expect(await screen.findByText("The split changed. Check the new amounts before you confirm.")).toBeTruthy();
    expect(await screen.findByText(/^R\s120,00$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    await settle();
    expect(confirms(server)).toEqual(["?expectedVersion=1"]);
    expect(server.state.bill).toMatchObject({ status: "locked", expenseId: null });

    await press(CHECKED);
    await settle();
    await press("Confirm");
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(confirms(server)).toEqual(["?expectedVersion=1", "?expectedVersion=4"]);
  });

  test("if locking fails there's no panel", async () => {
    const server = tableServer(mine({ items: items([sam]) }));
    server.fail("POST", /\/lock$/, dropped);
    await openSlip(server);
    await press(/^Split R/);
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    expect(screen.queryByText("Here is the split")).toBeNull();
    expect(isOff(/^Split R/)).toBe(false);
  });

  test("a locked bill opens on the split, and closing it unlocks it", async () => {
    const server = tableServer(locked());
    await openSlip(server);
    expect(screen.getByText("Here is the split")).toBeTruthy();
    await press("Close");
    await waitFor(() => expect(screen.queryByText("Here is the split")).toBeNull());
    expect(server.sent()).toEqual(["POST /unlock"]);
  });

  test("if unlocking fails the panel stays, with the error", async () => {
    const server = tableServer(locked());
    server.fail("POST", /\/unlock$/, dropped);
    await openSlip(server);
    await press("Close");
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    expect(screen.getByText("Here is the split")).toBeTruthy();
  });

  test("Confirm waits until every guest who took something is matched", async () => {
    const server = tableServer(unknownGuest());
    await openSlip(server);
    expect(screen.getByText("Who is Thabo in the group?")).toBeTruthy();
    expect(isOff("Confirm")).toBe(true);
    await fireEvent.press(screen.getByRole("radio", { name: "Thabo is Sam" }));
    await waitFor(() => expect(isOff(CHECKED)).toBe(false)); // matching changes the split, so it's checked again
    expect(server.body("POST", "/map")).toEqual({ memberId: SAM });
    expect(screen.queryByText("Who is Thabo in the group?")).toBeNull();
    await settle();
    await press(CHECKED);
    expect(isOff("Confirm")).toBe(false);
    // The wrong person was tapped: it can be changed until it's confirmed, and is then checked once more.
    await press("Thabo is Sam, change");
    await fireEvent.press(screen.getByRole("radio", { name: "Thabo is you" }));
    await waitFor(() => expect(server.body("POST", "/map")).toEqual({ memberId: ME }));
    await waitFor(() => expect(isOff(CHECKED)).toBe(false));
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    await settle();
    await press(CHECKED);
    await settle();
    await press("Confirm");
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(confirms(server)).toEqual(["?expectedVersion=3"]);
  });

  test("a guest who isn't in the group yet can be added", async () => {
    const NEW = "99999999-9999-4999-8999-999999999999";
    const server = tableServer(unknownGuest(), { [`POST /groups/${G}/members`]: () => json(201, { id: NEW, displayName: "Thabo", userId: null, isPlaceholder: true, paymentDetails: null }) });
    await openSlip(server);
    await press("Add Thabo to the group");
    await waitFor(() => expect(server.body("POST", "/map")).toEqual({ memberId: NEW }));
    await waitFor(() => expect(isOff(CHECKED)).toBe(false));
  });

  test("a guest who joined but took nothing isn't asked about", async () => {
    await openSlip(tableServer(locked({ guests: [{ id: GUEST, displayName: "Thabo", mappedMemberId: null }] })));
    expect(screen.queryByText(/Who is Thabo/)).toBeNull();
    expect(isOff("Confirm")).toBe(false);
  });

  test("what nobody took is explained, only when something wasn't taken", async () => {
    const WORDS = "What nobody took is shared between everyone who tapped something.";
    const server = tableServer(locked({ items: items([sam]), preview: [share(sam, 15000)] }));
    await openSlip(server);
    expect(screen.getByText(WORDS)).toBeTruthy();
    await server.elsewhere({ items: items([sam], [zee]) });
    await waitFor(() => expect(screen.queryByText(WORDS)).toBeNull());
  });
});

describe("the end", () => {
  test.each([
    ["you", mine, "Everyone can see what they owe you. Nobody has to remember it."],
    ["Sam", (over: Partial<TableSession>) => mine({ payerMemberId: SAM, payerDisplayName: "Sam", ...over }), "Everyone can see what they owe Sam. Nobody has to remember it."],
  ])("confirming ends on the cat and its bowl, when %s paid", async (_, of, words) => {
    const server = tableServer(of({ status: "locked", items: items([sam], [zee]), preview: [share(sam, 9000), share(zee, 6000)] }));
    const app = await openSlip(server);
    await settle();
    await press("Confirm");
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByTestId("sheet")).toBeNull();
    await press("Back to the group");
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(app.getPathname()).toBe(`/groups/${G}`);
  });

  test("cancelling asks first", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const server = tableServer(mine());
    await openSlip(server);
    await press("Cancel this bill");
    expect(alert.mock.calls[0]!.slice(0, 2)).toEqual(["Cancel this bill?", "Nothing will be recorded."]);
    expect(server.sent()).toEqual([]);
    const yes = alert.mock.calls[0]![2]!.find((b) => b.style === "destructive")!;
    await act(async () => yes.onPress!());
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(server.sent()).toEqual(["POST /cancel"]);
  });

  test("there's nothing to cancel before the bill exists", async () => {
    await openSlip(tableServer());
    expect(screen.queryByRole("button", { name: "Cancel this bill" })).toBeNull();
  });

  test("a bill cancelled somewhere else says so, with only a way back", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await server.elsewhere({ status: "cancelled" });
    expect(await screen.findByText("This bill was cancelled. Nothing was recorded.")).toBeTruthy();
    for (const name of ["Scan slip", "Add item", "Looks right, show the code", "Cancel this bill", /^Fix Burger/]) expect(screen.queryByRole("button", { name })).toBeNull();
    await press("Back to the group");
    expect(await screen.findByText("Group home")).toBeTruthy();
  });

  test("a bill confirmed somewhere else ends the same way", async () => {
    const server = tableServer(locked());
    await openSlip(server);
    await server.elsewhere({ status: "confirmed", expenseId: I1 });
    expect(await screen.findByText("Split!")).toBeTruthy();
    expect(button("Back to the group")).toBeTruthy();
  });
});

describe("leaving", () => {
  const failed = { id: SCAN, status: "failed", failureReason: "unreadable", suggestedItems: null, suggestedCharges: null };
  const CANCEL = "POST /cancel";

  test.each(["Back", "Split it evenly"])("an empty bill is cancelled: %s", async (way) => {
    const server = tableServer(mine({ items: [], scan: failed }));
    await openSlip(server);
    await press(way);
    await waitFor(() => expect(server.sent()).toEqual([CANCEL]));
  });

  test.each([
    ["while a photo is being read", { items: [], scan: { ...failed, status: "parsing" } }],
    ["when it has items", {}],
  ])("not %s", async (_, over) => {
    const server = tableServer(mine(over));
    await openSlip(server);
    await press("Back");
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(server.sent()).toEqual([]);
  });

  test("while a photo uploads, which then fails", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValue({ assets: [{ uri: "file:///r.jpg", width: 3000, height: 4000 }], canceled: false });
    (ImagePicker.requestCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    const { preparePhoto } = jest.requireMock("../src/lib/photo");
    preparePhoto.mockResolvedValue({ type: "image/jpeg", size: 4, body: "jpeg-bytes" });
    globalThis.fetch = jest.fn(async () => (await gate, dropped(null as never))) as never;
    const server = tableServer();
    await openSlip(server);
    await press("Scan the slip");
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await press("Back");
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(server.sent()).toEqual(["POST /", "POST /scans"]);
    finish();
    await waitFor(() => expect(server.sent()).toContain(CANCEL));
  });
});
