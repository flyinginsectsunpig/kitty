import { READ_TIMEOUT_MS, RECOVERY_MS, SLOW_READ_MS, type TableSession, tipMemory } from "@kitty/core";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AppState, type AppStateStatus } from "react-native";
import { type Handler, json } from "./support/fake-ledger";
import { connections } from "./support/fake-signalr";
import { ME, SAM } from "./support/group";
import { button, isOff, openSlip, press, type } from "./support/host";
import { base, bill, S } from "./support/table";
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
  await waitFor(() => expect(isOff("I've checked the split")).toBe(false));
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

describe("keeping up when an answer hangs or the connection is slow", () => {
  type Server = ReturnType<typeof tableServer>;
  const BILL = new RegExp(`${base}$`);
  const never: Handler = () => new Promise(() => {});
  const called = (description: string) => ({ items: [{ ...burger, description }] });
  const reads = (server: Server) => server.calls.filter((c) => c.method === "GET" && c.path === base).length;
  /** Lets time pass a little at a time, so the screen can react in between (renderRouter makes the timers fake). */
  const wait = async (ms: number) => {
    for (let t = 0; t < ms; t += 100) await act(async () => void (await jest.advanceTimersByTimeAsync(100)));
  };
  const appIs = (currentState: AppStateStatus) => Object.assign(AppState, { currentState });
  const before = AppState.currentState;
  afterEach(() => { Object.assign(AppState, { currentState: before }); });

  /** Opens the bill and waits until it's listening and has caught up. */
  async function openLive(server: Server) {
    await openSlip(server);
    await waitFor(() => expect(connections[0]?.invoked).toHaveLength(1));
    await wait(200);
  }
  /** The next read of the bill hangs until the returned function answers it. */
  function holdRead(server: Server) {
    let answer!: (session: TableSession) => void;
    server.fail("GET", BILL, () => new Promise((resolve) => (answer = (session) => resolve(json(200, session)))));
    return (session: TableSession) => act(async () => answer(session));
  }

  test("a read that hangs is given up and tried again, and its late answer changes nothing", async () => {
    appIs("background"); // no periodic reads to count
    const server = tableServer(mine());
    await openLive(server);
    const answer = holdRead(server);
    const sofar = reads(server);
    await server.elsewhere(called("Ribs"));
    await wait(READ_TIMEOUT_MS - 200);
    expect(reads(server)).toBe(sofar + 1); // a slow one is left to finish
    expect(screen.queryByText("Ribs")).toBeNull();
    await wait(1_500); // given up, then the first back-off
    expect(screen.getByText("Ribs")).toBeTruthy();
    expect(reads(server)).toBe(sofar + 2);
    await answer(mine({ version: 9, ...called("Too late") }));
    await wait(200);
    expect(screen.getByText("Ribs")).toBeTruthy();
  });

  test("when every read takes 10s changes still show, after one is given up; the next starts at the short limit again", async () => {
    appIs("background"); // no periodic reads to count
    const server = tableServer(mine());
    await openLive(server);
    const slow: Handler = () => new Promise((resolve) => setTimeout(() => resolve(json(200, server.state.bill)), 10_000));
    server.fail("GET", BILL, slow, slow, slow, slow);
    const sofar = reads(server);
    await server.elsewhere(called("Ribs"));
    await wait(11_000); // given up at 8s, left again at 9s; the first is answered anyway at 10s
    expect(reads(server)).toBe(sofar + 2);
    expect(screen.queryByText("Ribs")).toBeNull();
    await wait(9_000);
    expect(screen.getByText("Ribs")).toBeTruthy();
    expect(reads(server)).toBe(sofar + 2);

    await server.elsewhere(called("Fish"));
    await wait(9_500);
    expect(reads(server)).toBe(sofar + 4); // given up at 8s again
    await wait(10_500);
    expect(screen.getByText("Fish")).toBeTruthy();
    expect(reads(server)).toBe(sofar + 4);
  }, 30_000);

  // Both take at least the 15s any other request gets.
  test.each([
    { seconds: 15, shownAt: 24_000, tries: 2 }, // given up at 8s, left again at 9s
    { seconds: 20, shownAt: 51_000, tries: 3 }, // and given up at 29s, left again at 31s
  ])("when every read takes $seconds s changes still show, and the reads given up are cancelled", async ({ seconds, shownAt, tries }) => {
    appIs("background"); // no periodic reads to count
    const server = tableServer(mine());
    await openLive(server);
    const sent: AbortSignal[] = [];
    const slow: Handler = (req) => {
      sent.push(req.signal);
      return new Promise((resolve) => setTimeout(() => resolve(json(200, server.state.bill)), seconds * 1_000));
    };
    server.fail("GET", BILL, slow, slow, slow, slow, slow);
    await server.elsewhere(called("Ribs"));
    await wait(shownAt - 500);
    expect(screen.queryByText("Ribs")).toBeNull();
    await wait(1_000);
    expect(screen.getByText("Ribs")).toBeTruthy();
    await wait(35_000); // past every limit: nothing more is read, and the one that answered isn't cancelled
    expect(sent.map((s) => s.aborted)).toEqual([...Array(tries - 1).fill(true), false]);
  }, 30_000);

  test("leaving cancels the read that is on its way", async () => {
    appIs("background");
    const server = tableServer(mine());
    await openLive(server);
    let sent!: AbortSignal;
    server.fail("GET", BILL, (req) => {
      sent = req.signal;
      return new Promise(() => {});
    });
    await server.elsewhere(called("Ribs"));
    await wait(200);
    expect(sent.aborted).toBe(false);
    await press("Back");
    expect(await screen.findByText("Group home")).toBeTruthy();
    expect(sent.aborted).toBe(true);
  });

  test("rejoining reads the bill afresh, whatever is still on its way", async () => {
    const server = tableServer(mine());
    await openLive(server);
    const answer = holdRead(server);
    await server.elsewhere(called("Ribs"));
    await wait(200);
    const old = server.state.bill!;
    server.state.bill = { ...old, version: old.version + 1, ...called("Fish") }; // while the connection was down: announced to nobody
    await act(async () => connections[0]!.reconnected.forEach((cb) => cb()));
    await wait(200);
    expect(screen.getByText("Fish")).toBeTruthy();
    await answer(old);
    await wait(200);
    expect(screen.getByText("Fish")).toBeTruthy();
  });

  test("before it's ever connected, changes show while the app is in front, and nothing is read behind it", async () => {
    appIs("active");
    const server = tableServer(mine());
    server.fail("GET", /\/listen-token$/, never, never, never, never);
    await openSlip(server);
    await server.elsewhere(called("Ribs"));
    await wait(RECOVERY_MS + 200);
    expect(screen.getByText("Ribs")).toBeTruthy();
    expect(connections).toHaveLength(0);

    appIs("background");
    const sofar = reads(server);
    await server.elsewhere(called("Fish"));
    await wait(2 * RECOVERY_MS);
    expect(reads(server)).toBe(sofar);

    appIs("active");
    await wait(RECOVERY_MS + 200);
    expect(screen.getByText("Fish")).toBeTruthy();
  });

  test("a bill that doesn't exist yet is never read or listened to", async () => {
    appIs("active");
    const server = tableServer();
    await openSlip(server);
    await wait(2 * RECOVERY_MS);
    expect(server.calls.filter((c) => c.path.includes("/table-sessions/"))).toEqual([]);
    expect(connections).toHaveLength(0);
    expect(screen.queryByTestId("connection")).toBeNull();
  });

  describe("and what the slip says about it", () => {
    const SLOW = "Not live - updates may be slow";
    const LOST = "Connection interrupted - retrying";
    /** What it says now, checked against the colour of its dot. */
    const said = () => {
      const [dot] = screen.getAllByTestId(/^connection-/);
      const text = ["Live", "Updating...", SLOW, LOST].filter((label) => screen.queryByText(label));
      return [...text, dot!.props.testID];
    };

    test("Live, and routine reads don't change that", async () => {
      appIs("active");
      const server = tableServer(mine());
      await openLive(server);
      const sofar = reads(server);
      for (let t = 0; t < 2 * RECOVERY_MS + 500; t += 100) {
        await wait(100);
        expect(said()).toEqual(["Live", "connection-live"]);
      }
      expect(reads(server)).toBeGreaterThanOrEqual(sofar + 2);
    });

    test("Updating only when a read is slow, until it's answered", async () => {
      appIs("background");
      const server = tableServer(mine());
      await openLive(server);
      const answer = holdRead(server);
      await server.elsewhere(called("Ribs"));
      await wait(SLOW_READ_MS - 200);
      expect(said()).toEqual(["Live", "connection-live"]);
      await wait(400);
      expect(said()).toEqual(["Updating...", "connection-updating"]);
      await answer(server.state.bill!);
      await wait(200);
      expect(said()).toEqual(["Live", "connection-live"]);
    });

    test("interrupted while the connection is down, not live while only reads get through, and Live after a fresh read", async () => {
      appIs("active");
      const server = tableServer(mine());
      await openLive(server);
      await act(async () => connections[0]!.reconnecting.forEach((cb) => cb()));
      expect(said()).toEqual([LOST, "connection-interrupted"]);
      expect(screen.getByText(LOST).props.accessibilityLiveRegion).toBe("polite");
      await wait(RECOVERY_MS + 200);
      expect(said()).toEqual([SLOW, "connection-polling"]);
      expect(screen.getByText(SLOW).props.accessibilityLiveRegion).toBe("none");

      const answer = holdRead(server);
      await act(async () => connections[0]!.reconnected.forEach((cb) => cb()));
      await wait(200);
      expect(said()).toEqual(["Updating...", "connection-updating"]);
      await answer(server.state.bill!);
      await wait(200);
      expect(said()).toEqual(["Live", "connection-live"]);
    });
  });

  test("leaving during a read ends it all", async () => {
    appIs("active");
    const server = tableServer(mine());
    await openLive(server);
    holdRead(server);
    await server.elsewhere(called("Ribs"));
    await wait(200);
    await press("Back");
    expect(await screen.findByText("Group home")).toBeTruthy();
    const sofar = reads(server);
    await wait(READ_TIMEOUT_MS + 2 * RECOVERY_MS);
    expect(reads(server)).toBe(sofar);
    expect(connections).toHaveLength(1);
    expect(connections[0]!.stopped).toBe(true);
  });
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
