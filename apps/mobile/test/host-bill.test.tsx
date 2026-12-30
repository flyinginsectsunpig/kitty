import { type TableSession, tipBehind, tipMemory } from "@kitty/core";
import { act, screen, waitFor } from "expo-router/testing-library";
import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Text } from "react-native";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import { useGroup } from "../src/group/GroupContext";
import { draftBill, useHostBill, type HostBill } from "../src/table/useHostBill";
import { json } from "./support/fake-ledger";
import { connections } from "./support/fake-signalr";
import { G, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";
import { bill, I1, I2, S } from "./support/table";
import { dropped, refused, SCAN, tableServer } from "./support/table-server";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock("../src/lib/photo", () => ({ preparePhoto: jest.fn(async () => ({ type: "image/jpeg", size: 4, body: "jpeg-bytes" })) }));

const picker = ImagePicker as jest.Mocked<typeof ImagePicker>;
const asset = { assets: [{ uri: "file:///r.jpg", width: 3000, height: 4000 }], canceled: false };
const OFFLINE = "Couldn't reach Kitty. Check your connection and try again.";
const steak = { id: "99999999-9999-4999-8999-999999999991", description: "Steak", quantity: 1, lineTotalMinor: 20_000 };
const tip = (amountMinor: number) => ({ id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", kind: "tip", amountMinor });
const service = { id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", kind: "service", amountMinor: 2_000 };
const tenPercent = { kind: "percent", basisPoints: 1000 } as const;

let hb: HostBill; // the hook's latest value
let opened: TableSession;
function Probe() {
  const { group } = useGroup();
  const [initial] = useState(opened);
  hb = useHostBill(initial, group.id);
  return <Text>ready</Text>;
}

const draft = () => draftBill({ id: S, title: "Sunday lunch", currency: "ZAR", payer: { id: ME, displayName: "Zee" }, meId: ME });
const mine = (over: Partial<TableSession> = {}) => bill(1, { payerMemberId: ME, payerDisplayName: "Zee", ...over });

async function start(server: ReturnType<typeof tableServer>, initial: TableSession = server.state.bill ?? draft()) {
  opened = initial;
  const { app } = await renderApp({ "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/probe": Probe }, server.client, `/groups/${G}/probe`);
  expect(await screen.findByText("ready")).toBeTruthy();
  await act(async () => {}); // what was answered before is loaded
  return app;
}
const run = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
  let result!: T;
  await act(async () => void (result = await fn()));
  return result;
};

beforeEach(() => {
  connections.splice(0);
  tipMemory.forget(S);
  jest.clearAllMocks();
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true } as never);
  picker.launchCameraAsync.mockResolvedValue(asset as never);
  globalThis.fetch = jest.fn(async () => new Response(null, { status: 201 })) as never;
});

describe("creating the bill", () => {
  test("nothing is created until there's a photo or an item", async () => {
    const server = tableServer();
    await start(server);
    await run(() => hb.change({ title: "Braai" }));
    await run(() => hb.change({ payerMemberId: SAM, currency: "USD" }));
    picker.launchCameraAsync.mockResolvedValue({ canceled: true, assets: null } as never);
    await run(() => hb.scan("camera"));
    expect(hb.session).toMatchObject({ title: "Braai", payerMemberId: SAM, payerDisplayName: "Sam", currency: "USD", version: 0 });
    expect(hb.created).toBe(false);
    expect(server.sent()).toEqual([]);
    expect(connections).toHaveLength(0);
  });

  test("the first item creates the bill, then saves the item", async () => {
    const server = tableServer();
    await start(server);
    await run(() => hb.change({ title: "Braai", payerMemberId: SAM }));
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(true);
    expect(server.sent()).toEqual(["POST /", "PUT /items"]);
    expect(server.body("POST", "/table-sessions")).toEqual({ id: S, title: "Braai", currency: "ZAR", payerMemberId: SAM });
    expect(server.body("PUT", "/items")).toEqual({ items: [steak] });
    expect(hb).toMatchObject({ created: true, busy: false, error: null });
    expect(hb.session.items).toMatchObject([steak]);
    await waitFor(() => expect(connections).toHaveLength(1)); // and now it's live
    await run(() => hb.change({ title: "Too late" }));
    expect(hb.session.title).toBe("Braai");
  });

  test("a photo and an item at once create one bill", async () => {
    const server = tableServer();
    await start(server);
    await run(() => Promise.all([hb.scan("camera"), hb.saveItems(() => [steak])]));
    expect(server.sent().filter((c) => c === "POST /")).toHaveLength(1);
    expect(hb.session.items).toHaveLength(1);
  });

  test("a create whose reply was lost isn't made twice", async () => {
    const server = tableServer();
    server.fail("POST", /table-sessions$/, () => {
      server.state.bill = { ...draft(), version: 1 };
      return dropped(null as never);
    });
    await start(server);
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(false);
    expect(hb).toMatchObject({ created: false, error: OFFLINE });
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(true);
    expect(server.sent()).toEqual(["POST /", "PUT /items"]);
    expect(hb.error).toBeNull();
  });

  test("a create the server turned down is tried again, with the new name", async () => {
    const server = tableServer();
    server.fail("POST", /table-sessions$/, () => json(400, { code: "validation_failed" }));
    await start(server);
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(false);
    expect(hb.fixed).toBe(false);
    await run(() => hb.change({ title: "Braai" }));
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(true);
    const creates = server.calls.filter((c) => c.method === "POST" && c.path.endsWith("/table-sessions"));
    expect(creates.map((c) => [c.body.id, c.body.title])).toEqual([[S, "Sunday lunch"], [S, "Braai"]]);
  });

  test.each([["no answer", dropped], ["a server error", refused]])("after %s the bill may exist, so what was sent can't change", async (_, how) => {
    const server = tableServer();
    server.fail("POST", /table-sessions$/, how);
    await start(server);
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(false);
    expect(hb.fixed).toBe(true);
    await run(() => hb.change({ payerMemberId: SAM, currency: "JPY" }));
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(true);
    expect(server.state.bill).toMatchObject({ payerMemberId: ME, currency: "ZAR" });
  });
});

describe("the photo", () => {
  test("goes straight to storage, and the bill is read", async () => {
    const server = tableServer();
    await start(server);
    await run(() => hb.scan("camera"));
    expect(server.sent()).toEqual(["POST /", "POST /scans", expect.stringMatching(/^POST \/scans\/.*\/uploaded$/)]);
    expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining("localhost:10000"), expect.objectContaining({ method: "PUT", body: "jpeg-bytes" }));
    expect(hb).toMatchObject({ uploading: false, session: { scan: { status: "parsing" } } });
    await server.scanRead([steak]);
    await waitFor(() => expect(hb.session.items).toMatchObject([steak]));
    expect(hb.question).toBeNull();
  });

  test("no camera permission says what to do, and creates nothing", async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false } as never);
    const server = tableServer();
    await start(server);
    await run(() => hb.scan("camera"));
    expect(hb.error).toBe("Allow camera access in Settings, or choose a photo instead.");
    expect(server.sent()).toEqual([]);
  });

  test("an upload that fails says so", async () => {
    globalThis.fetch = jest.fn(async () => dropped(null as never)) as never;
    await start(tableServer());
    await run(() => hb.scan("library").then(() => {}));
    expect(hb.error).toBeNull(); // the gallery gave nothing back
    await run(() => hb.scan("camera"));
    expect(hb).toMatchObject({ uploading: false, error: "The photo couldn't be uploaded. Check your connection and try again." });
  });

  test("how long it has been read for starts again with each photo", async () => {
    jest.useFakeTimers();
    try {
      const server = tableServer();
      await start(server);
      await run(() => hb.scan("camera"));
      // Let pending requests settle before advancing past their timeout.
      await act(async () => jest.advanceTimersByTimeAsync(21_000));
      expect(hb.waitedMs).toBeGreaterThanOrEqual(20_000);
      await server.scanFailed("unreadable");
      await act(async () => jest.advanceTimersByTime(10));
      expect(hb.waitedMs).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("the tip", () => {
  test("a percentage follows the items", async () => {
    const server = tableServer(mine());
    await start(server);
    expect(await run(() => hb.setTip(tenPercent))).toBe(true);
    expect(server.body("PUT", "/charges")).toEqual({ charges: [{ id: expect.any(String), kind: "tip", amountMinor: 1_500 }] });
    await run(() => hb.saveItems(() => [steak]));
    expect(server.body("PUT", "/charges")).toEqual({ charges: [{ id: expect.any(String), kind: "tip", amountMinor: 2_000 }] });
    expect(hb.tip).toEqual(tenPercent);
  });

  test("each change is made to the newest items, not the ones it started from", async () => {
    const server = tableServer(mine());
    await start(server);
    const add = (id: string) => hb.saveItems((items) => [...items, { ...steak, id }]);
    await run(() => Promise.all([add("a1"), add("a2")]));
    expect(server.state.bill!.items.map((i) => i.id)).toEqual([I1, I2, "a1", "a2"]);
  });

  test("an amount stays put", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => hb.setTip({ kind: "amount", minor: 5_000 }));
    await run(() => hb.saveItems(() => [steak]));
    expect(server.sent()).toEqual(["PUT /charges", "PUT /items"]);
  });

  test("setting a tip keeps the service charge", async () => {
    const server = tableServer(mine({ charges: [service, tip(700)] }));
    await start(server);
    expect(hb.tip).toEqual({ kind: "amount", minor: 700 });
    await run(() => hb.setTip(tenPercent));
    expect(server.body("PUT", "/charges")).toEqual({ charges: [service, { id: expect.any(String), kind: "tip", amountMinor: 1_500 }] });
    await run(() => hb.setTip({ kind: "amount", minor: 0 }));
    expect(server.body("PUT", "/charges")).toEqual({ charges: [service] });
  });

  test("two quick picks end on the second", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => Promise.all([hb.setTip(tenPercent), hb.setTip({ kind: "percent", basisPoints: 1500 })]));
    expect(server.state.bill!.charges).toMatchObject([{ kind: "tip", amountMinor: 2_250 }]);
  });

  test("a tip that didn't save leaves it behind, until it's tried again", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => hb.setTip(tenPercent));
    server.fail("PUT", /\/charges$/, refused);
    expect(await run(() => hb.saveItems(() => [steak]))).toBe(true); // the items did save
    expect(tipBehind(hb.session)).toBe(true);
    expect(hb.error).toBeNull(); // the slip's own line says it
    expect(await run(() => hb.retryTip())).toBe(true);
    expect(tipBehind(hb.session)).toBe(false);
  });

  test("removing the last item clears the bill, so the next photo can fill it", async () => {
    const server = tableServer(mine({ charges: [service] }));
    await start(server);
    await run(() => hb.setTip(tenPercent));
    await run(() => hb.saveItems(() => []));
    expect(server.state.bill).toMatchObject({ items: [], charges: [] });
    expect(hb.tip).toBeNull();
  });
});

describe("a second photo", () => {
  const read = (charges: { id: string; kind: string; amountMinor: number }[] = []) => ({ id: SCAN, status: "parsed", failureReason: null, suggestedItems: [steak], suggestedCharges: charges });

  test("with its own tip, that one wins", async () => {
    const server = tableServer(mine({ scan: read([tip(3_000)]) }));
    await start(server);
    await run(() => hb.setTip(tenPercent));
    await run(() => hb.takeScan());
    expect(server.state.bill).toMatchObject({ items: [steak], charges: [tip(3_000)] });
    expect(hb.tip).toEqual({ kind: "amount", minor: 3_000 });
    expect(tipBehind(hb.session)).toBe(false);
  });

  test("without one, the old tip is put back: a percentage of the new items", async () => {
    const server = tableServer(mine({ scan: read() }));
    await start(server);
    await run(() => hb.setTip(tenPercent));
    await run(() => hb.takeScan());
    expect(server.state.bill!.charges).toMatchObject([{ kind: "tip", amountMinor: 2_000 }]);
  });

  test("a bill opened again with a tip nobody remembers keeps that amount", async () => {
    const server = tableServer(mine({ charges: [tip(5_000)], scan: read() }));
    await start(server);
    await run(() => hb.takeScan());
    expect(server.state.bill!.charges).toMatchObject([{ kind: "tip", amountMinor: 5_000 }]);
  });

  test("Use them asks once, even if the bill still carries the suggestion", async () => {
    const server = tableServer(mine({ scan: read() }));
    await start(server);
    expect(hb.question).toMatch(/^Kitty read 1 item \(R\s200,00\)\. Use them instead\?$/);
    server.fail("POST", /\/apply$/, dropped);
    await run(() => hb.takeScan());
    expect(hb).toMatchObject({ error: OFFLINE, question: expect.any(String) });
    await run(() => hb.takeScan());
    expect(hb).toMatchObject({ error: null, question: null });
    expect(hb.session.scan!.suggestedItems).toHaveLength(1);
  });

  test("Keep mine is remembered after reopening", async () => {
    const server = tableServer(mine({ scan: read() }));
    const app = await start(server);
    await run(() => hb.keepMine());
    expect(hb.question).toBeNull();
    expect(server.sent()).toEqual([]);
    await app.unmount();
    await start(server);
    expect(hb.question).toBeNull();
    await server.elsewhere({ scan: { ...read(), id: I2 } }); // a newer photo is asked about
    await waitFor(() => expect(hb.question).toEqual(expect.any(String)));
  });
});

describe("taking lines", () => {
  const mineOf = (id: string) => hb.session.items.find((i) => i.id === id)!.claimants.map((c) => c.displayName);

  test("a paw shows at once, and stays", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const server = tableServer(mine());
    server.fail("PUT", /\/claim$/, async () => {
      await gate;
      server.state.bill = { ...server.state.bill!, version: 2, items: [{ ...bill(1).items[0]!, claimants: [{ kind: "member", id: ME, displayName: "Zee" }] }, bill(1).items[1]!] };
      return json(204);
    });
    await start(server);
    let done!: Promise<boolean>;
    await act(async () => void (done = hb.claim(I1, true)));
    expect(mineOf(I1)).toEqual(["Zee"]);
    expect(server.state.bill!.version).toBe(1);
    release();
    expect(await run(() => done)).toBe(true);
    expect(mineOf(I1)).toEqual(["Zee"]);
    expect(hb.session.version).toBe(2);
  });

  test("a paw that didn't save comes off, with the error", async () => {
    const server = tableServer(mine());
    server.fail("PUT", /\/claim$/, dropped);
    await start(server);
    expect(await run(() => hb.claim(I1, true))).toBe(false);
    expect(mineOf(I1)).toEqual([]);
    expect(hb.error).toBe(OFFLINE);
  });

  test("several quick taps all count, and the last tap on a line wins", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => Promise.all([hb.claim(I1, true), hb.claim(I2, true), hb.claim(I1, false)]));
    expect(mineOf(I1)).toEqual([]);
    expect(mineOf(I2)).toEqual(["Zee"]);
  });

  test("Split waits for a tap that's still on its way", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => Promise.all([hb.claim(I1, true), hb.lock()]));
    expect(server.sent()).toEqual([`PUT /items/${I1}/claim`, "POST /lock"]);
    expect(hb.session).toMatchObject({ status: "locked", preview: [{ amountMinor: 15_000 }] });
  });

  test("Split doesn't lock a bill nobody has tapped after all", async () => {
    const server = tableServer(mine());
    server.fail("PUT", /\/claim$/, dropped);
    await start(server);
    expect((await run(() => Promise.all([hb.claim(I1, true), hb.lock()])))[1]).toBe(false);
    expect(server.sent()).toEqual([`PUT /items/${I1}/claim`]);
    expect(hb.error).toBe(OFFLINE);
  });
});

describe("confirming", () => {
  const zee = { kind: "member", id: ME, displayName: "Zee" };
  const taken = () => mine({ items: [{ ...bill(1).items[0]!, claimants: [zee] }] });
  const confirms = (server: ReturnType<typeof tableServer>) => server.calls.filter((c) => c.path.endsWith("/confirm")).map((c) => c.search);

  test("only the split that was locked counts as checked, until it's unlocked", async () => {
    const server = tableServer(taken());
    await start(server);
    expect(hb.reviewed).toBeNull();
    await run(() => hb.lock());
    expect(hb).toMatchObject({ reviewed: 2, session: { version: 2 } });
    await server.elsewhere({ title: "Late lunch" });
    await waitFor(() => expect(hb.session.version).toBe(3));
    expect(hb.reviewed).toBe(2);
    await run(() => hb.unlock());
    expect(hb.reviewed).toBeNull();
  });

  test("names the version that was checked, and an older one is refused: nothing is saved, and the new split shows", async () => {
    const server = tableServer(taken());
    await start(server);
    await run(() => hb.lock());
    server.state.bill = { ...server.state.bill!, version: 5, title: "Late lunch" }; // announced to nobody
    expect(await run(() => hb.confirm(2))).toBe(false);
    expect(hb.error).toBe("The split changed. Check the new amounts before you confirm.");
    await waitFor(() => expect(hb.session.version).toBe(5));
    expect(hb.reviewed).toBe(2);
    expect(server.state.bill).toMatchObject({ status: "locked", expenseId: null });
    expect(confirms(server)).toEqual(["?expectedVersion=2"]);

    await run(() => hb.review(5));
    expect(hb).toMatchObject({ reviewed: 5, error: null });
    expect(await run(() => hb.confirm(5))).toBe(true);
    expect(hb.session.status).toBe("confirmed");
  });

  test("a confirm whose reply was lost shows as confirmed, and sending it again only returns the bill", async () => {
    const server = tableServer(taken());
    await start(server);
    await run(() => hb.lock());
    server.fail("POST", /\/confirm$/, () => {
      server.state.bill = { ...server.state.bill!, version: 3, status: "confirmed", expenseId: I2 };
      return dropped(null as never);
    });
    expect(await run(() => hb.confirm(2))).toBe(false);
    await waitFor(() => expect(hb.session.status).toBe("confirmed"));
    expect(confirms(server)).toEqual(["?expectedVersion=2"]);
    expect(await run(() => hb.confirm(2))).toBe(true);
    expect(server.state.bill).toMatchObject({ version: 3, expenseId: I2 });
  });
});

describe("matching a guest", () => {
  const GUEST = "88888888-8888-4888-8888-888888888888";
  const NEW = "99999999-9999-4999-8999-999999999999";
  const withGuest = () => mine({ items: [{ ...bill(1).items[0]!, claimants: [{ kind: "guest", id: GUEST, displayName: "Thabo" }] }], guests: [{ id: GUEST, displayName: "Thabo", mappedMemberId: null }] });
  const member = { id: NEW, displayName: "Thabo", userId: null, isPlaceholder: true, paymentDetails: null };
  const adds = (server: ReturnType<typeof tableServer>) => server.calls.filter((c) => c.method === "POST" && c.path === `/groups/${G}/members`);

  test("to a member", async () => {
    const server = tableServer(withGuest());
    await start(server);
    await run(() => hb.matchGuest(GUEST, "Thabo", SAM));
    expect(server.body("POST", "/map")).toEqual({ memberId: SAM });
    expect(hb.session.guests[0]!.mappedMemberId).toBe(SAM);
  });

  test("by adding them to the group; a double tap adds them once", async () => {
    const server = tableServer(withGuest(), { [`POST /groups/${G}/members`]: () => json(201, member) });
    await start(server);
    await run(() => Promise.all([hb.matchGuest(GUEST, "Thabo", null), hb.matchGuest(GUEST, "Thabo", null)]));
    expect(adds(server).map((c) => c.body)).toEqual([{ displayName: "Thabo" }]);
    expect(server.body("POST", "/map")).toEqual({ memberId: NEW });
  });

  test("a retry after a dropped connection replays the same request", async () => {
    const server = tableServer(withGuest(), { [`POST /groups/${G}/members`]: () => json(201, member) });
    server.fail("POST", /\/members$/, dropped);
    await start(server);
    await run(() => hb.matchGuest(GUEST, "Thabo", null));
    expect(hb).toMatchObject({ error: OFFLINE, busy: false });
    await run(() => hb.matchGuest(GUEST, "Thabo", null));
    expect(adds(server)).toHaveLength(2);
    expect(adds(server)[0]!.headers.get("Idempotency-Key")).toBe(adds(server)[1]!.headers.get("Idempotency-Key"));
    expect(hb.session.guests[0]!.mappedMemberId).toBe(NEW);
  });
});

describe("leaving", () => {
  const CANCEL = "POST /cancel";

  test("a slip nothing was ever sent for leaves nothing behind", async () => {
    const server = tableServer();
    await start(server);
    await run(() => hb.leave());
    expect(server.sent()).toEqual([]);
  });

  test("an empty bill is cancelled", async () => {
    const failed = { id: SCAN, status: "failed", failureReason: "unreadable", suggestedItems: null, suggestedCharges: null };
    const server = tableServer(mine({ items: [], scan: failed }));
    await start(server);
    await run(() => hb.leave());
    expect(server.sent()).toEqual([CANCEL]);
  });

  test("a bill with items isn't", async () => {
    const server = tableServer(mine());
    await start(server);
    await run(() => hb.leave());
    expect(server.sent()).toEqual([]);
  });

  test("not while a photo is being read", async () => {
    const server = tableServer(mine({ items: [], scan: { id: SCAN, status: "parsing", failureReason: null, suggestedItems: null, suggestedCharges: null } }));
    await start(server);
    await run(() => hb.leave());
    expect(server.sent()).toEqual([]);
  });

  test.each([
    ["fails, cancels it", false],
    ["arrives, keeps it", true],
  ])("leaving while a photo uploads, which then %s", async (_, arrives) => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    globalThis.fetch = jest.fn(async () => (await gate, arrives ? new Response(null, { status: 201 }) : dropped(null as never))) as never;
    const server = tableServer();
    const app = await start(server);
    let sending!: Promise<void>;
    await act(async () => void (sending = hb.scan("camera")));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await run(() => hb.leave());
    await app.unmount();
    expect(server.sent()).toEqual(["POST /", "POST /scans"]);
    finish();
    await run(() => sending);
    if (arrives) expect(server.sent()).not.toContain(CANCEL);
    else await waitFor(() => expect(server.sent()).toContain(CANCEL));
  });

  test("a bill that may or may not have been created is cancelled too", async () => {
    const server = tableServer();
    server.fail("POST", /table-sessions$/, dropped);
    await start(server);
    await run(() => hb.saveItems(() => [steak]));
    await run(() => hb.leave());
    expect(server.sent()).toEqual(["POST /", CANCEL]);
  });
});
