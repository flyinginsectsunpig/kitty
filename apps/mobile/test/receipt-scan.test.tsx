import type { TableSession } from "@kitty/core";
import { act, screen, waitFor } from "expo-router/testing-library";
import * as ImagePicker from "expo-image-picker";
import { tipMemory } from "../src/table/tip";
import { connections } from "./support/fake-signalr";
import { ME, SAM } from "./support/group";
import { isOff, openSlip, press, type } from "./support/host";
import { bill, S } from "./support/table";
import { dropped, SCAN, tableServer, UPLOAD } from "./support/table-server";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("react-native-qrcode-svg", () => () => null);
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock("../src/lib/photo", () => ({
  preparePhoto: jest.fn(async () => ({ type: "image/jpeg", size: 4, body: "jpeg-bytes" })),
}));

const picker = ImagePicker as jest.Mocked<typeof ImagePicker>;
const asset = { assets: [{ uri: "file:///r.jpg", width: 3000, height: 4000 }], canceled: false };
const puts: { url: string; init: RequestInit }[] = [];
const mine = (over: Partial<TableSession> = {}) => bill(1, { payerMemberId: ME, payerDisplayName: "Zee", ...over });
const line = (n: number, description: string, lineTotalMinor: number) => ({ id: `99999999-9999-4999-8999-99999999999${n}`, description, quantity: 1, lineTotalMinor });
const six = ["Ribs", "Fish", "Calamari", "Salad", "Cold drink", "Malva pudding"].map((name, i) => line(i, name, 1000 * (i + 1)));
const unreadable = { id: SCAN, status: "failed", failureReason: "unreadable", suggestedItems: null, suggestedCharges: null };
const COULDNT = "Couldn't read that photo — try a clearer one, or type the items.";

beforeEach(() => {
  connections.splice(0);
  tipMemory.forget(S);
  puts.length = 0;
  jest.clearAllMocks();
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true } as never);
  picker.launchCameraAsync.mockResolvedValue(asset as never);
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit) => (puts.push({ url, init }), new Response(null, { status: 201 }))) as never;
});
afterEach(() => jest.useRealTimers());

test("a photo fills the slip", async () => {
  const server = tableServer();
  await openSlip(server);
  await press("Scan the slip");
  expect(await screen.findByText("Reading the slip…")).toBeTruthy();
  expect(isOff("Scan the slip")).toBe(true);
  expect(isOff("Scan slip")).toBe(true);
  await waitFor(() => expect(server.sent()).toHaveLength(3)); // the bill, the photo's place, and that it's there
  expect(server.body("POST", "/scans")).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), contentType: "image/jpeg" });
  expect(puts).toEqual([{ url: UPLOAD, init: { method: "PUT", body: "jpeg-bytes", headers: { "x-ms-blob-type": "BlockBlob", "Content-Type": "image/jpeg" } } }]);

  await server.scanRead(six);
  for (const { description } of six) expect(await screen.findByText(description)).toBeTruthy();
  expect(screen.getByText("Does it match the paper slip? Tap a line to fix it.")).toBeTruthy();
  expect(isOff("Looks right, show the code")).toBe(false);
});

test("a cancelled picker sends nothing", async () => {
  picker.launchCameraAsync.mockResolvedValue({ canceled: true, assets: null } as never);
  const server = tableServer();
  await openSlip(server);
  await press("Scan the slip");
  await waitFor(() => expect(picker.launchCameraAsync).toHaveBeenCalled());
  expect(server.sent()).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("denied camera permission shows the settings hint and keeps Choose a photo", async () => {
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false } as never);
  picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null } as never);
  await openSlip(tableServer());
  await press("Scan the slip");
  expect(await screen.findByText("Allow camera access in Settings, or choose a photo instead.")).toBeTruthy();
  expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  await press("Choose a photo");
  expect(picker.launchImageLibraryAsync).toHaveBeenCalled();
});

test("an upload that fails says so", async () => {
  globalThis.fetch = jest.fn(async () => dropped(null as never)) as never;
  await openSlip(tableServer());
  await press("Scan the slip");
  expect(await screen.findByText("The photo couldn't be uploaded. Check your connection and try again.")).toBeTruthy();
  expect(isOff("Scan the slip")).toBe(false);
});

test("after 20 seconds the button offers typing", async () => {
  jest.useFakeTimers({ advanceTimers: true });
  const server = tableServer();
  await openSlip(server);
  await press("Scan the slip");
  await screen.findByText("Reading the slip…");
  await act(async () => jest.advanceTimersByTime(21_000));
  expect(screen.getByText("Still reading. You can type the items meanwhile.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Type it in" })).toHaveLength(1);
  await press("Type it in");
  expect(screen.getByLabelText("Name")).toBeTruthy();
});

test("a photo that can't be read says why and offers Type it in and Scan again", async () => {
  const server = tableServer(mine({ items: [], scan: unreadable }));
  await openSlip(server);
  expect(screen.getByText(COULDNT)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Type it in" })).toHaveLength(1);
  await press("Scan again");
  expect(await screen.findByText("Reading the slip…")).toBeTruthy();
});

test("a failed photo doesn't matter once there are items", async () => {
  await openSlip(tableServer(mine({ scan: unreadable })));
  expect(screen.queryByText(COULDNT)).toBeNull();
  expect(isOff("Looks right, show the code")).toBe(false);
});

test("items typed while the photo was being read are added to what it read", async () => {
  const server = tableServer(mine({ items: [], scan: { ...unreadable, status: "parsing", failureReason: null } }));
  await openSlip(server);
  await press("Add item");
  await type("Name", "Cake");
  await type("Price", "60");
  await server.scanRead(six);
  await screen.findByText("Ribs");
  await press("Save");
  expect(await screen.findByText("Cake")).toBeTruthy();
  expect(server.state.bill!.items).toHaveLength(7);
});

describe("a second photo", () => {
  const read = { id: SCAN, status: "parsed", failureReason: null, suggestedItems: [line(1, "Steak", 25_000)], suggestedCharges: [] };
  const QUESTION = /^Kitty read 1 item \(R\s250,00\)\. Use them instead\?$/;

  test("asks on the slip and never blocks the orange button", async () => {
    const server = tableServer(mine());
    await openSlip(server);
    await press("Scan slip");
    expect(await screen.findByText("Reading the new photo…")).toBeTruthy();
    expect(isOff("Looks right, show the code")).toBe(false);
    await waitFor(() => expect(server.sent()).toHaveLength(2));
    await server.scanRead(read.suggestedItems);
    expect(await screen.findByText(QUESTION)).toBeTruthy();
    expect(screen.queryByText("Reading the new photo…")).toBeNull();
    expect(isOff("Looks right, show the code")).toBe(false);
    await press("Use them");
    expect(await screen.findByText("Steak")).toBeTruthy();
    expect(screen.queryByText("Burger")).toBeNull();
    expect(screen.queryByText(QUESTION)).toBeNull();
  });

  test("Keep mine changes nothing", async () => {
    const server = tableServer(mine({ scan: read }));
    await openSlip(server);
    await press("Keep mine");
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.getByText("Burger")).toBeTruthy();
    expect(server.sent()).toEqual([]);
  });

  test("warns that everyone will have to tap again, once someone has", async () => {
    const [burger, chips] = mine().items;
    await openSlip(tableServer(mine({ scan: read, items: [{ ...burger!, claimants: [{ kind: "member", id: SAM, displayName: "Sam" }] }, chips!] })));
    expect(screen.getByText(/Everyone will have to tap again\.$/)).toBeTruthy();
  });
});
