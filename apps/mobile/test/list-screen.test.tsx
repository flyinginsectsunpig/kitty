import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
import { config } from "../src/config";
import { LedgerProvider } from "../src/ledger";
import { readCache, writeCache } from "../src/offline/cache";
import { listCacheName } from "../src/offline/listTicks";
import { OfflineProvider } from "../src/offline/OfflineProvider";
import { readJson, writeJson } from "../src/offline/storage";
import { ListScreen } from "../src/plans/ListScreen";
import { tickMoments } from "../src/plans/PlanMoments";
import { MESSAGES } from "../src/plans/listCheckoutModel";
import { ITEM_MESSAGES } from "../src/plans/listItemModel";
import { MANAGE_MESSAGES } from "../src/plans/planManagementModel";
import { readSlip } from "../src/plans/readSlip";
import { SLIP_MESSAGES } from "../src/plans/slipTotal";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

// The plan hub, recording each connection's URL, options (the bearer token factory), logger, joins and handlers.
// `holdStart` keeps each start waiting; stopping one then is reported and refused as SignalR does. `failStart` fails it
// as a lost connection does, reported as SignalR does.
jest.mock("@microsoft/signalr", () => {
  const settings = { refuseJoin: false, holdStart: false, failStart: false };
  const LEVELS = ["Trace", "Debug", "Information", "Warning", "Error", "Critical"];
  const connections: any[] = [];
  class Connection {
    url = "";
    options: any = null;
    logger: { log(level: number, message: string): void } = { log: () => {} };
    state = "Disconnected";
    stopped = false;
    invoked: { method: string; args: unknown[] }[] = [];
    handlers = new Map<string, (...args: any[]) => void>();
    reconnected: (() => void)[] = [];
    private starting: ((e?: Error) => void) | null = null;
    async start() {
      this.state = "Connecting";
      if (settings.failStart) {
        const message = "Failed to complete negotiation with the server: TypeError: Network request failed";
        this.logger.log(4, `Failed to start the connection: Error: ${message}`);
        this.state = "Disconnected";
        throw new Error(message);
      }
      if (settings.holdStart) await new Promise<void>((resolve, reject) => (this.starting = (e) => (e ? reject(e) : resolve())));
      this.state = "Connected";
    }
    async stop() {
      this.stopped = true;
      if (this.starting) {
        const message = "Failed to start the HttpConnection before stop() was called.";
        this.logger.log(4, message);
        this.starting(Object.assign(new Error(message), { name: "AbortError" }));
        this.starting = null;
      }
      this.state = "Disconnected";
    }
    async invoke(method: string, ...args: unknown[]) {
      this.invoked.push({ method, args });
      if (settings.refuseJoin) throw new Error("not_found");
    }
    on(event: string, cb: (...args: any[]) => void) {
      this.handlers.set(event, cb);
    }
    reconnecting: Array<() => void> = [];
    onreconnecting(cb: () => void) {
      this.reconnecting.push(cb);
    }
    onreconnected(cb: () => void) {
      this.reconnected.push(cb);
    }
    onclose() {}
    emit(event: string, payload: unknown) {
      this.handlers.get(event)?.(payload);
    }
  }
  class HubConnectionBuilder {
    private url = "";
    private options: unknown = null;
    private logger: Connection["logger"] | null = null;
    withUrl(url: string, options: unknown) {
      this.url = url;
      this.options = options;
      return this;
    }
    withAutomaticReconnect() {
      return this;
    }
    /** A level is SignalR's own console logger, from that level up. */
    configureLogging(logging: number | Connection["logger"]) {
      this.logger = typeof logging !== "number" ? logging : {
        log: (level, message) => {
          if (level >= logging) (level >= 4 ? console.error : console.warn)(`[${new Date().toISOString()}] ${LEVELS[level]}: ${message}`);
        },
      };
      return this;
    }
    build() {
      const c = new Connection();
      c.url = this.url;
      c.options = this.options;
      if (this.logger) c.logger = this.logger;
      connections.push(c);
      return c;
    }
  }
  const LogLevel: Record<string, number | string> = {};
  [...LEVELS, "None"].forEach((name, n) => Object.assign(LogLevel, { [name]: n, [n]: name }));
  const HubConnectionState = { Disconnected: "Disconnected", Connecting: "Connecting", Connected: "Connected", Disconnecting: "Disconnecting", Reconnecting: "Reconnecting" };
  return { HubConnectionBuilder, HubConnectionState, LogLevel, connections, settings };
});

// The slip reader's native edge: the image picker and the on-phone recogniser (modules/kitty-slip). Everything between
// them and the ledger is the app's own.
jest.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock("../modules/kitty-slip", () => ({ canReadSlips: jest.fn(), recogniseSlip: jest.fn() }));
// The moment's one light haptic (modules/kitty-moment): its native edge, recorded.
jest.mock("../modules/kitty-moment", () => ({ lightTap: jest.fn() }));
const tap = (jest.requireMock("../modules/kitty-moment") as { lightTap: jest.Mock }).lightTap;
const hidden = { includeHiddenElements: true };
// Whether the list is the screen in view, as the navigator says it: useFocusEffect runs while focused, cleans up on blur.
jest.mock("expo-router", () => {
  const { useEffect, useSyncExternalStore } = require("react");
  let focused = true;
  const heard = new Set<() => void>();
  const subscribe = (l: () => void) => (heard.add(l), () => void heard.delete(l));
  return {
    ...jest.requireActual("expo-router"),
    mockFocus: (on: boolean) => ((focused = on), heard.forEach((l) => l())),
    useFocusEffect: (effect: () => void | (() => void)) => {
      const on = useSyncExternalStore(subscribe, () => focused);
      useEffect(() => (on ? effect() : undefined), [on, effect]);
    },
  };
});
const { mockFocus: focus } = jest.requireMock<{ mockFocus(on: boolean): void }>("expo-router");
/** What screen readers were told, in order. */
let announced: string[] = [];

const hub = jest.requireMock("@microsoft/signalr") as {
  connections: { url: string; options: { accessTokenFactory: () => Promise<string> }; stopped: boolean; invoked: { method: string; args: unknown[] }[];
    reconnected: (() => void)[]; emit(event: string, payload: unknown): void }[];
  settings: { refuseJoin: boolean; holdStart: boolean; failStart: boolean };
};
const network = jest.requireMock("expo-network");
let networkListeners: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void)[] = [];

beforeEach(() => {
  hub.connections.splice(0);
  hub.settings.refuseJoin = false;
  hub.settings.holdStart = false;
  hub.settings.failStart = false;
  tap.mockReset();
  focus(true);
  announced = [];
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation((m) => void announced.push(m));
  networkListeners = [];
  network.addNetworkStateListener.mockImplementation((cb: (typeof networkListeners)[number]) => {
    networkListeners.push(cb);
    return { remove: () => void (networkListeners = networkListeners.filter((l) => l !== cb)) };
  });
});
afterEach(() => {
  network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  network.addNetworkStateListener.mockImplementation(() => ({ remove: () => {} }));
});

const G = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";
const BOB = "33333333-3333-4333-8333-333333333334";
const MILK = "44444444-4444-4444-8444-444444444441";
const EGGS = "44444444-4444-4444-8444-444444444442";
const base = `/groups/${G}/plans/${P}`;
const OFFLINE = "Couldn't reach Kitty. Check your connection, then try again.";

type Item = { id: string; text: string; quantity: number | null; estimatedPriceMinor: number | null; addedById: string; position: number; ticked: boolean };

/**
 * One list on the ledger: `down` drops every request, `member` false is a removed member's 404, `hold` keeps every read
 * waiting until it settles, `holdWrites` every write, and `gets` scripts the next reads' answers. `answered` goes up as
 * the app reads a write's reply: what it does with the reply follows within that turn. `activity` is the list's history
 * (its creation entry names who started it), `coordinator` the group's, and a rename or close follows PlanWriter's rules
 * for them, replaying its stored answer for the same Idempotency-Key; `loseNextReply` lands the next one and drops its reply.
 */
function listServer(items: { id: string; text: string; ticked?: boolean }[] = [{ id: MILK, text: "Milk" }, { id: EGGS, text: "Eggs", ticked: true }]) {
  const state = {
    version: 7,
    title: "Saturday shop",
    closed: false,
    activity: [] as Record<string, unknown>[],
    coordinator: null as string | null,
    down: false,
    member: true,
    tickConflict: false,
    dropNextWrite: false,
    loseNextReply: false,
    hold: null as Promise<void> | null,
    holdWrites: null as Promise<void> | null,
    answered: 0,
    gets: [] as (() => Promise<Response>)[],
    /** Other plans in the group, beside the list, as the checkout reads them. */
    plans: [] as Record<string, unknown>[],
    items: items.map((it, n): Item => ({ id: it.id, text: it.text, quantity: 1, estimatedPriceMinor: 2999, addedById: ME, position: n, ticked: it.ticked ?? false })),
  };
  const detail = () => ({
    version: state.version, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: state.activity.map((e) => ({ ...e })),
    items: state.items.map((i) => ({ ...i })),
    plan: { id: P, kind: "list", title: state.title, category: "groceries", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null,
      monthly: false, estimated: false, claimedBy: null, holderId: null, closed: state.closed, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
      askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null },
  });
  const stored = new Map<string, { request: string; status: number; body: unknown }>();
  /** PATCH /plans/{planId}: PlanWriter's rename (1 to 120 characters, trimmed) or close, for the creator or coordinator, on an open list. */
  const update: Handler = async (req) => {
    await state.holdWrites;
    const refused = reach();
    if (refused) return refused;
    if (state.dropNextWrite) {
      state.dropNextWrite = false;
      throw new TypeError("Network request failed");
    }
    const text = await req.text();
    const key = req.headers.get("Idempotency-Key") ?? "";
    let reply = stored.get(key);
    if (reply && reply.request !== text) reply = { request: text, status: 422, body: { code: "idempotency_key_reused" } };
    if (!reply) {
      const body = JSON.parse(text);
      const manager = state.activity.some((e) => e.action === "list" && e.actorId === ME) || state.coordinator === ME;
      const bad = (detail: string) => ({ request: text, status: 400, body: { title: "validation_failed", code: "validation_failed", detail } });
      const title = typeof body.title === "string" ? body.title.trim() : null;
      if (body.version !== state.version) reply = { request: text, status: 409, body: { code: "plan_changed" } };
      else if (state.closed) reply = bad("This record is closed.");
      else if (title !== null && body.closed == null) {
        reply = manager && title.length > 0 && title.length <= 120 ? undefined : bad("Only the creator or coordinator can rename it, up to 120 characters.");
        if (!reply) state.title = title;
      } else if (body.title == null && body.closed === true) {
        reply = manager ? undefined : bad("Return or allocate funds before closing.");
        if (!reply) state.closed = true;
      } else reply = bad("Send a new title, or closed as true to close the plan.");
      if (!reply) {
        state.activity.unshift({ id: body.id, itemId: P, action: body.closed ? "cancel" : "rename", actorId: ME, amountMinor: 0, date: "2026-12-21",
          sourceId: null, reversed: false, note: "", memberId: null, listItemId: null });
        state.version += 1;
        reply = { request: text, status: 200, body: detail() };
      }
      stored.set(key, reply);
    }
    if (state.loseNextReply) {
      state.loseNextReply = false;
      throw new TypeError("Network request failed");
    }
    return answered(json(reply.status, reply.body));
  };
  const reach = () => {
    if (state.down) throw new TypeError("Network request failed");
    return state.member ? null : json(404, { code: "not_found" });
  };
  const answered = (res: Response) => {
    for (const read of ["json", "text"] as const) {
      const body = res[read].bind(res);
      Object.assign(res, { [read]: () => body().finally(() => void (state.answered += 1)) });
    }
    return res;
  };
  const land = async (apply: (body: any) => void, req: Request) => {
    const refused = reach();
    if (refused) return refused;
    if (state.dropNextWrite) {
      state.dropNextWrite = false;
      throw new TypeError("Network request failed");
    }
    const body = await req.json();
    if (body.version !== state.version) return json(409, { code: "plan_changed" });
    if (state.closed) return json(400, { title: "validation_failed", code: "validation_failed", detail: "This record is closed." });
    apply(body);
    state.version += 1;
    return json(200, detail());
  };
  const write = (apply: (body: any) => void): Handler => async (req) => {
    await state.holdWrites;
    return answered(await land(apply, req));
  };
  const routes: Record<string, Handler> = {
    [`GET ${base}`]: async () => {
      await state.hold;
      return reach() ?? (await state.gets.shift()?.()) ?? json(200, detail());
    },
    [`PATCH ${base}`]: update,
    [`POST ${base}/items`]: write((body) => state.items.push({ id: body.id, text: body.text, quantity: body.quantity ?? null,
      estimatedPriceMinor: body.estimatedPriceMinor ?? null, addedById: ME, position: state.items.length, ticked: false })),
    [`PUT ${base}/items/order`]: write((body) => {
      state.items = (body.itemIds as string[]).map((id, position) => ({ ...state.items.find((i) => i.id === id)!, position }));
    }),
    // Done shopping: the group and its plans as the checkout reads them, and the checkout taking the ticked items off.
    [`GET /groups/${G}`]: async () => reach() ?? json(200, {
      id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: state.coordinator ? "household" : "standard", coordinatorMemberId: state.coordinator,
      members: [ME, BOB].map((id, n) => ({ id, displayName: n === 0 ? "Alice" : "Bob", userId: id, isPlaceholder: false, paymentDetails: null })),
    }),
    [`GET /groups/${G}/plans`]: async () => reach() ?? json(200, {
      version: state.version, currency: "ZAR", month: "2026-12", household: false, coordinatorId: null, meId: ME, missingRates: 0,
      plans: [detail().plan, ...state.plans],
    }),
    [`POST ${base}/checkout`]: write(() => {
      state.items = state.items.filter((i) => !i.ticked).map((i, position) => ({ ...i, position }));
    }),
  };
  for (const item of state.items) {
    routes[`PATCH ${base}/items/${item.id}`] = async (req) => {
      if (state.tickConflict && !state.down) return json(409, { code: "plan_changed" });
      return write((body) => void (state.items.find((i) => i.id === item.id)!.ticked = body.ticked))(req);
    };
  }
  const ledger = fakeLedger(routes);
  return {
    ...ledger, state, detail,
    /** Reads of the list itself; the group is read beside them for who coordinates it. */
    gets: () => ledger.calls.filter((c) => c.method === "GET" && c.path === base).length,
    groupGets: () => ledger.calls.filter((c) => c.method === "GET" && c.path === `/groups/${G}`).length,
    updates: () => ledger.calls.filter((c) => c.method === "PATCH" && c.path === base),
  };
}

async function mount(server: ReturnType<typeof listServer>, { sub = "alice", online = true } = {}) {
  if (!online) network.getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
  const store = memoryStore();
  const tokens = (user: string) => ({ accessToken: fakeAccessToken(user), refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  await store.set("kitty.tokens", JSON.stringify(tokens(sub)));
  const client = fakeAuthClient();
  const auth: Session = { current: null };
  await render(
    <AuthProvider client={client} store={store}>
      <Probe into={auth} />
      <LedgerProvider client={server.client}>
        <OfflineProvider>
          <SignedIn>
            <ListScreen groupId={G} planId={P} />
          </SignedIn>
        </OfflineProvider>
      </LedgerProvider>
    </AuthProvider>,
  );
  return {
    /** Another account signs in on this phone while the list is open. */
    async switchTo(user: string) {
      jest.mocked(client.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokens(user) });
      await act(async () => void (await auth.current!.login({ email: `${user}@example.com`, password: "pw" })));
    },
  };
}

/** As the app's signed-in routes: the screen mounts once the account is known. */
function SignedIn({ children }: { children: ReactNode }) {
  return useAuth().userKey ? <>{children}</> : null;
}

type Session = { current: ReturnType<typeof useAuth> | null };
function Probe({ into }: { into: Session }) {
  into.current = useAuth();
  return null;
}

const box = (name: string | RegExp) => screen.getByRole("checkbox", { name });
const names = () => screen.getAllByRole("checkbox").map((c) => c.props.accessibilityLabel);
const patches = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "PATCH");
const reconnect = () => act(async () => networkListeners.forEach((l) => l({ isConnected: true, isInternetReachable: true })));
const cachedMilk = { version: 7, title: "Saturday shop", items: [{ id: MILK, text: "Milk", quantity: 1, position: 0, ticked: false }] };

describe("loading", () => {
  test("says it's loading, then shows the list in order with its title", async () => {
    const server = listServer();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    await mount(server);
    expect(await screen.findByLabelText("Loading the list")).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByRole("header", { name: "Saturday shop" })).toBeTruthy();
    expect(names()).toEqual(["Milk", "Eggs"]);
    expect(box("Eggs")).toBeChecked();
    expect(box("Milk")).not.toBeChecked();
  });

  test("an empty list says so", async () => {
    await mount(listServer([]));
    expect(await screen.findByText("Nothing on this list yet.")).toBeTruthy();
  });

  test("no connection and no copy on the phone: the reason, and a way to try again", async () => {
    const server = listServer();
    server.state.down = true;
    await mount(server);
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    server.state.down = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
  });

  test("saves a copy for this account only, with no prices", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(async () => expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.items).toHaveLength(2));
    const copy = await readCache("alice", listCacheName(G, P));
    expect(JSON.stringify(copy)).not.toMatch(/Minor|addedBy/);
    expect(await readCache("bob", listCacheName(G, P))).toBeNull();
  });

  test("another account's copy is never shown", async () => {
    await writeCache("bob", listCacheName(G, P), cachedMilk);
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    expect(screen.queryByText("Milk")).toBeNull();
  });
});

describe("live", () => {
  test("joins the group on the plan hub with the member's bearer token", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    const [c] = hub.connections;
    expect(c!.url).toBe(`${config.apiUrl}/hubs/plans`);
    expect(await c!.options.accessTokenFactory()).toBe(fakeAccessToken("alice"));
    await waitFor(() => expect(c!.invoked).toEqual([{ method: "JoinGroup", args: [G] }]));
  });

  test("PlanChanged with a newer version re-reads; the same version or another group's doesn't", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(hub.connections[0]!.invoked).toHaveLength(1));
    await waitFor(() => expect(server.gets()).toBe(2)); // the load, then a catch-up once joined
    server.state.items.push({ ...server.state.items[0]!, id: "44444444-4444-4444-8444-444444444443", text: "Bread", position: 2 });
    server.state.version = 8;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    expect(server.gets()).toBe(3);
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: "55555555-5555-4555-8555-555555555555", version: 99 }));
    expect(server.gets()).toBe(3);
  });

  test("an older answer arriving late never replaces a newer one", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2));
    let release!: () => void;
    const older = { ...server.detail(), version: 8, items: [{ ...server.state.items[0]!, text: "Old milk" }] };
    server.state.gets.push(() => new Promise<Response>((r) => (release = () => r(json(200, older)))));
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    server.state.version = 9;
    server.state.items[0]!.text = "Oat milk";
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 9 }));
    expect(await screen.findByRole("checkbox", { name: "Oat milk" })).toBeTruthy();
    await act(async () => release());
    expect(screen.queryByText("Old milk")).toBeNull();
    expect(box("Oat milk")).toBeTruthy();
  });

  test("rejoins and catches up after a reconnect, and stops listening when it closes", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2));
    const c = hub.connections[0]!;
    await act(async () => c.reconnected.forEach((cb) => cb()));
    await waitFor(() => expect(c.invoked).toHaveLength(2));
    expect(c.invoked[1]).toEqual({ method: "JoinGroup", args: [G] });
    await waitFor(() => expect(server.gets()).toBe(3));
    await screen.unmount();
    expect(c.stopped).toBe(true);
  });

  test("a removed member sees the list is gone, and its copy and waiting ticks leave the phone", async () => {
    await writeCache("alice", listCacheName(G, P), cachedMilk);
    await writeCache("bob", listCacheName(G, P), cachedMilk);
    await writeJson("kitty:alice:list-ticks", [{ groupId: G, planId: P, itemId: MILK, ticked: true, observed: false, id: MILK, sent: null, createdAt: 1 }]);
    const server = listServer();
    server.state.member = false;
    hub.settings.refuseJoin = true;
    await mount(server);
    expect(await screen.findByText("This list is no longer available.")).toBeTruthy();
    await waitFor(async () => expect(await readCache("alice", listCacheName(G, P))).toBeNull());
    await waitFor(async () => expect(await readJson("kitty:alice:list-ticks")).toEqual([]));
    expect(await readCache("bob", listCacheName(G, P))).not.toBeNull();
    expect(patches(server)).toHaveLength(0);
    await waitFor(() => expect(hub.connections.every((c) => c.stopped)).toBe(true));
  });
});

describe("live, as the list is left, switched and woken", () => {
  /** What SignalR's logging wrote: its own lines only, never React's. */
  const hubLines = (spy: jest.SpyInstance) => spy.mock.calls.map((c) => String(c[0])).filter((l) => /\] (Warning|Error|Critical): /.test(l));
  let errors: jest.SpyInstance;
  beforeEach(() => void (errors = jest.spyOn(console, "error").mockImplementation(() => {})));
  afterEach(() => errors.mockRestore());

  test("left while the hub is still starting (a quick exit from a new list): stopped at once, no error, nothing read after", async () => {
    hub.settings.holdStart = true;
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    const [c] = hub.connections;
    await screen.unmount();
    expect(c!.stopped).toBe(true);
    await act(async () => {});
    expect(hubLines(errors)).toEqual([]); // "Failed to start the HttpConnection before stop() was called." is the leaving itself
    expect(c!.invoked).toHaveLength(0); // never joined
    const reads = server.gets();
    await act(async () => c!.emit("PlanChanged", { groupId: G, version: 8 }));
    expect(server.gets()).toBe(reads);
  });

  test("a hub that can't be reached is still reported, and the list says live updates are paused", async () => {
    hub.settings.failStart = true;
    await mount(listServer());
    expect(await screen.findByText("Live updates paused · pull to refresh")).toBeTruthy();
    expect(hubLines(errors)).toEqual([expect.stringMatching(/Error: Failed to start the connection: .*Network request failed$/)]);
  });

  test("back in the foreground: what changed meanwhile, with no event, is read once", async () => {
    // React Native's jest setup already mocks AppState.addEventListener: the listeners this screen registered.
    const appState = AppState.addEventListener as jest.Mock;
    const before = appState.mock.calls.length;
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2));
    server.state.items.push({ ...server.state.items[0]!, id: "44444444-4444-4444-8444-444444444443", text: "Bread", position: 2 });
    server.state.version = 8;
    const listeners = appState.mock.calls.slice(before).filter(([type]) => type === "change").map(([, l]) => l as (s: string) => void);
    await act(async () => listeners.forEach((l) => l("active")));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    expect(hub.connections).toHaveLength(1); // the same connection, still live
  });

  test("another account signs in: the last one's connection is stopped, and its late events and ticks reach nothing", async () => {
    const server = listServer();
    const { switchTo } = await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2));
    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(hub.connections[1]?.invoked).toHaveLength(1));
    expect(hub.connections[0]!.stopped).toBe(true);
    expect(hub.connections[1]!.stopped).toBe(false);
    await waitFor(() => expect(server.gets()).toBe(4)); // bob's load and catch-up
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    await act(async () => void tickMoments.confirm({ user: "alice", groupId: G, planId: P, itemId: MILK, operationId: "66666666-6666-4666-8666-666666666671", ticked: true }));
    expect(server.gets()).toBe(4);
    expect(screen.queryByTestId("paw-strike", hidden)).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    expect(hubLines(errors)).toEqual([]);
  });
});

describe("ticking", () => {
  test("online: sent straight away as the state wanted, with its operation ID as the key", async () => {
    const server = listServer();
    await mount(server);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Milk" }));
    await waitFor(() => expect(patches(server)).toHaveLength(1));
    const [call] = patches(server);
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, ticked: true });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    await waitFor(() => expect(box("Milk")).toBeChecked());
    await waitFor(() => expect(screen.queryByText("Waiting to sync")).toBeNull());
  });

  test("offline: ticks and unticks from the phone's copy, waits, and syncs once when the connection is back", async () => {
    await writeCache("alice", listCacheName(G, P), { ...cachedMilk, items: [...cachedMilk.items, { id: EGGS, text: "Eggs", quantity: 1, position: 1, ticked: true }] });
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    expect(await screen.findByText(/^Offline · last updated/)).toBeTruthy();
    await fireEvent.press(box("Milk"));
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Eggs" }));
    expect(await screen.findByText("2 ticks waiting to sync")).toBeTruthy();
    expect(box("Milk, waiting to sync")).toBeChecked();
    expect(box("Eggs, waiting to sync")).not.toBeChecked();
    expect(patches(server)).toHaveLength(0);
    const queued = await readJson<{ itemId: string; ticked: boolean }[]>("kitty:alice:list-ticks");
    expect(queued!.map((t) => [t.itemId, t.ticked])).toEqual([[MILK, true], [EGGS, false]]);
    expect(JSON.stringify(queued)).not.toMatch(/Minor|Milk|Eggs/);

    server.state.down = false;
    await reconnect();
    await waitFor(() => expect(screen.queryByText("2 ticks waiting to sync")).toBeNull());
    expect(patches(server).map((c) => c.body.version)).toEqual([7, 8]);
    expect(server.state.items.map((i) => i.ticked)).toEqual([true, false]);
    await waitFor(() => expect(screen.queryByText(/^Offline · last updated/)).toBeNull());
    expect(box("Milk")).toBeChecked();
    expect(await readJson("kitty:alice:list-ticks")).toEqual([]);
  });

  test("someone else changed the board first: the ledger's state stands and the person is told", async () => {
    const server = listServer();
    server.state.tickConflict = true;
    await mount(server);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Milk" }));
    expect(await screen.findByText("Someone changed this list before your ticks synced. Check them again.")).toBeTruthy();
    expect(patches(server)).toHaveLength(1);
    await waitFor(() => expect(box("Milk")).not.toBeChecked()); // no longer waiting: the ledger's unticked state
    await fireEvent.press(screen.getByRole("button", { name: "Dismiss the sync note" }));
    expect(screen.queryByText(/Someone changed this list/)).toBeNull();
  });
});

describe("Kitty's paw strike", () => {
  const strike = () => screen.queryByTestId("paw-strike", hidden);

  test("only once the ledger applied the tick, never on the tap; a picture beside the item, with one light haptic", async () => {
    const server = listServer();
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await mount(server);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Milk" }));
    await waitFor(() => expect(patches(server)).toHaveLength(1));
    expect(box("Milk, waiting to sync")).toBeChecked(); // shown at once, as before
    expect(strike()).toBeNull(); // the tap and the phone's copy earn nothing
    expect(tap).not.toHaveBeenCalled();

    await act(async () => release());
    expect(await screen.findByTestId("paw-strike", hidden)).toBeTruthy();
    expect(screen.queryByTestId("paw-strike")).toBeNull(); // never read out: the checkbox says it
    expect(tap).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(strike()).toBeNull());

    // Unticking is confirmed too, but nothing strikes it.
    server.state.holdWrites = null;
    await fireEvent.press(box("Milk"));
    await waitFor(() => expect(server.state.items[0]!.ticked).toBe(false));
    await waitFor(() => expect(screen.queryByText("Waiting to sync")).toBeNull());
    expect(strike()).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("offline: nothing while the tick waits on the phone; it strikes once the ledger applies it on reconnect", async () => {
    await writeCache("alice", listCacheName(G, P), cachedMilk);
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    expect(await screen.findByText(/^Offline · last updated/)).toBeTruthy();
    await fireEvent.press(box("Milk"));
    expect(await screen.findByText("1 tick waiting to sync")).toBeTruthy();
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();

    server.state.down = false;
    await reconnect();
    expect(await screen.findByTestId("paw-strike", hidden)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1);
    expect(patches(server)).toHaveLength(1);
  });

  test("someone changed the board first: the ledger's state stands, and nothing strikes", async () => {
    const server = listServer();
    server.state.tickConflict = true;
    await mount(server);
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Milk" }));
    expect(await screen.findByText("Someone changed this list before your ticks synced. Check them again.")).toBeTruthy();
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
  });

  test("animations removed: no paw to draw (the tick shows it), still one light haptic", async () => {
    const reduce = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    try {
      const server = listServer();
      await mount(server);
      await act(async () => {});
      await fireEvent.press(await screen.findByRole("checkbox", { name: "Milk" }));
      await waitFor(() => expect(tap).toHaveBeenCalledTimes(1));
      expect(strike()).toBeNull();
      await waitFor(() => expect(box("Milk")).toBeChecked());
    } finally {
      reduce.mockResolvedValue(false); // React Native's own mock: restoring it would leave it answering nothing
    }
  });

  test("only this list's, for this account: another list's or account's confirmed tick never strikes here, and a repeat never strikes twice", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    const confirmed = { user: "alice", groupId: G, planId: P, itemId: MILK, operationId: "66666666-6666-4666-8666-666666666661", ticked: true };
    await act(async () => void tickMoments.confirm({ ...confirmed, planId: "22222222-2222-4222-8222-000000000009" }));
    await act(async () => void tickMoments.confirm({ ...confirmed, user: "bob", operationId: "66666666-6666-4666-8666-666666666662" }));
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await act(async () => void tickMoments.confirm({ ...confirmed, operationId: "66666666-6666-4666-8666-666666666663" }));
    expect(strike()).toBeTruthy();
    await act(async () => void tickMoments.confirm({ ...confirmed, operationId: "66666666-6666-4666-8666-666666666663" }));
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("confirmed before the list is on screen, or once it's gone: no strike and no haptic", async () => {
    const server = listServer();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    await mount(server);
    expect(await screen.findByLabelText("Loading the list")).toBeTruthy();
    const confirmed = { user: "alice", groupId: G, planId: P, itemId: MILK, ticked: true };
    await act(async () => void tickMoments.confirm({ ...confirmed, operationId: "66666666-6666-4666-8666-666666666681" }));
    expect(tap).not.toHaveBeenCalled();
    await act(async () => release());
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(strike()).toBeNull(); // nothing kept for later either

    await waitFor(() => expect(server.gets()).toBe(2));
    server.state.member = false;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    expect(await screen.findByText("This list is no longer available.")).toBeTruthy();
    await act(async () => void tickMoments.confirm({ ...confirmed, operationId: "66666666-6666-4666-8666-666666666682" }));
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
  });

  test("an item that isn't on the list on screen never strikes; the next confirmed tick on one that is strikes once", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    const confirmed = { user: "alice", groupId: G, planId: P, ticked: true };
    await act(async () => void tickMoments.confirm({ ...confirmed, itemId: "44444444-4444-4444-8444-444444444449", operationId: "66666666-6666-4666-8666-666666666683" }));
    expect(tap).not.toHaveBeenCalled();
    await act(async () => void tickMoments.confirm({ ...confirmed, itemId: MILK, operationId: "66666666-6666-4666-8666-666666666684" }));
    expect(strike()).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1);
  });
});

describe("adding and reordering", () => {
  test("adds an item; a retry after a lost reply sends the same write", async () => {
    const server = listServer();
    server.state.dropNextWrite = true;
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await fireEvent.changeText(screen.getByLabelText("New item"), "  Bread ");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    const posts = server.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0]!.body).toEqual({ id: expect.any(String), version: 7, text: "Bread" });
    expect(posts[1]!.body).toEqual(posts[0]!.body);
    expect(posts[1]!.headers.get("Idempotency-Key")).toBe(posts[0]!.body.id);
    expect(screen.getByLabelText("New item").props.value).toBe("");
  });

  test("moves an item down", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.getByRole("button", { name: "Move Milk up" })).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "Move Milk down" }));
    await waitFor(() => expect(names()).toEqual(["Eggs", "Milk"]));
    const [put] = server.calls.filter((c) => c.method === "PUT");
    expect(put!.body).toEqual({ id: expect.any(String), version: 7, itemIds: [EGGS, MILK] });
  });

  test("offline, adding and reordering wait for a connection", async () => {
    await writeCache("alice", listCacheName(G, P), cachedMilk);
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    await screen.findByText(/^Offline · last updated/);
    expect(screen.getByText("Adding and reordering need a connection.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Milk down" })).toBeDisabled();
  });
});

describe("an item's quantity, rough price and who added it", () => {
  const R = (minor: number) => formatMoney(minor, "ZAR");
  const BREAD = "44444444-4444-4444-8444-444444444443";
  const adds = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "POST" && c.path === `${base}/items`);
  const started = (actorId: string) => ({ id: "66666666-6666-4666-8666-666666666661", itemId: P, action: "list", actorId, amountMinor: 0,
    date: "2026-12-01", sourceId: null, reversed: false, note: "", memberId: null, listItemId: null });

  /** Opens the quantity and price under New item and types them. */
  async function detailed(text: string, quantity: string, price: string) {
    await fireEvent.changeText(screen.getByLabelText("New item"), text);
    await fireEvent.press(screen.getByRole("button", { name: "Add a quantity or rough price" }));
    await fireEvent.changeText(screen.getByLabelText("Quantity (optional)"), quantity);
    await fireEvent.changeText(screen.getByLabelText("Rough price (optional, ZAR)"), price);
  }

  test("online, each item says its rough price and who added it, from the ledger's answer; the phone's copy keeps neither", async () => {
    const server = listServer();
    server.state.items[1]!.addedById = BOB;
    server.state.items[1]!.estimatedPriceMinor = null;
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(await screen.findByText(`About ${R(2999)} · Added by you`)).toBeTruthy();
    expect(await screen.findByText("Added by Bob")).toBeTruthy();
    expect(names()).toEqual(["Milk", "Eggs"]); // the tick boxes are named as they were
    await waitFor(async () => expect((await readCache("alice", listCacheName(G, P)))).not.toBeNull());
    expect(JSON.stringify(await readCache("alice", listCacheName(G, P)))).not.toMatch(/Minor|addedBy|Bob|29,99/);
  });

  test("whoever started it reads the group for names only once someone else has added an item", async () => {
    const server = listServer();
    server.state.activity = [started(ME)];
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2));
    expect(server.groupGets()).toBe(0);
    server.state.items.push({ id: BREAD, text: "Bread", quantity: 2, estimatedPriceMinor: 2500, addedById: BOB, position: 2, ticked: false });
    server.state.version = 8;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    expect(await screen.findByRole("checkbox", { name: "Bread × 2" })).toBeTruthy();
    expect(await screen.findByText(`About ${R(2500)} · Added by Bob`)).toBeTruthy();
    expect(server.groupGets()).toBe(1);
  });

  test("offline from the phone's copy: no prices and no names", async () => {
    await writeCache("alice", listCacheName(G, P), cachedMilk);
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    await screen.findByText(/^Offline · last updated/);
    expect(screen.queryByText(/^About |Added by/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a quantity or rough price" })).toBeNull();
  });

  test("added with a quantity and rough price: both sent and shown; a lost reply resends the very same add; the form starts plain again", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.queryByLabelText("Quantity (optional)")).toBeNull(); // closed by default: an ordinary add is just its words
    server.state.dropNextWrite = true;
    await detailed("Bread", "2", "25,50");
    expect(screen.getByText("A rough price is only a guess to plan with: nothing is paid or owed for it.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "Bread × 2" })).toBeTruthy();
    expect(screen.getByText(`About ${R(2550)} · Added by you`)).toBeTruthy();
    const [first, second] = adds(server);
    expect(adds(server)).toHaveLength(2);
    expect(first!.body).toEqual({ id: expect.any(String), version: 7, text: "Bread", quantity: 2, estimatedPriceMinor: 2550 });
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.body.id);
    expect(server.state.items.filter((i) => i.text === "Bread")).toHaveLength(1);
    expect(screen.getByLabelText("New item").props.value).toBe("");
    expect(screen.queryByLabelText("Quantity (optional)")).toBeNull();
    expect(screen.getByRole("button", { name: "Add a quantity or rough price" })).toBeTruthy();
  });

  test("changing the price after a lost reply is a new add, not a resend of the old one", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    server.state.dropNextWrite = true;
    await detailed("Bread", "", "25");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Rough price (optional, ZAR)"), "30");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    const [first, second] = adds(server);
    expect([first!.body.estimatedPriceMinor, second!.body.estimatedPriceMinor]).toEqual([2500, 3000]);
    expect(second!.body.id).not.toBe(first!.body.id);
    expect(first!.body).not.toHaveProperty("quantity");
  });

  test("a quantity or price the ledger would refuse is said first and nothing is sent; removing them adds just the words", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await detailed("Bread", "0", "");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(ITEM_MESSAGES.quantity)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Quantity (optional)"), "1");
    await fireEvent.changeText(screen.getByLabelText("Rough price (optional, ZAR)"), "-3");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(ITEM_MESSAGES.price)).toBeTruthy();
    expect(adds(server)).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Remove the quantity and rough price" }));
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    expect(adds(server).map((c) => c.body)).toEqual([{ id: expect.any(String), version: 7, text: "Bread" }]);
  });

  test("a rough price never becomes a payment: the shop's total starts empty and only what's typed is sent", async () => {
    const server = listServer([{ id: MILK, text: "Milk", ticked: true }, { id: EGGS, text: "Eggs", ticked: true }]);
    await mount(server);
    expect(await screen.findAllByText(`About ${R(2999)} · Added by you`)).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Done shopping" })).not.toBeDisabled());
    await fireEvent.press(screen.getByRole("button", { name: "Done shopping" }));
    expect((await screen.findByLabelText("Total paid")).props.value).toBe("");
    await fireEvent.changeText(screen.getByLabelText("Total paid"), "50");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(await screen.findByRole("button", { name: `Record the shop: ${R(5000)}` }));
    expect(await screen.findByText(/^Shop recorded: /)).toBeTruthy();
    const [shop] = server.calls.filter((c) => c.path === `${base}/checkout`);
    expect(shop!.body.amountMinor).toBe(5000);
    expect(JSON.stringify(shop!.body)).not.toMatch(/estimated|5998|2999/);
  });
});

describe("switching accounts", () => {
  const posts = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "POST");

  test("the next account's screen starts afresh: no draft, error or retry carries over", async () => {
    const server = listServer();
    server.state.dropNextWrite = true;
    const { switchTo } = await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await fireEvent.changeText(screen.getByLabelText("New item"), "Bread");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(OFFLINE)).toBeTruthy();

    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.getByLabelText("New item").props.value).toBe("");
    expect(screen.queryByText(OFFLINE)).toBeNull();

    await fireEvent.changeText(screen.getByLabelText("New item"), "Bread");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    expect(posts(server)).toHaveLength(2);
    expect(posts(server)[1]!.body.id).not.toBe(posts(server)[0]!.body.id); // bob's own write, not alice's retry
  });

  test("a reply to the last account's add lands nowhere: not on the next account's screen, draft or phone", async () => {
    const server = listServer();
    const { switchTo } = await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(async () => expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(7));
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.changeText(screen.getByLabelText("New item"), "Bread");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(posts(server)).toHaveLength(1));

    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.getByRole("button", { name: "Add" })).not.toBeBusy();
    await fireEvent.changeText(screen.getByLabelText("New item"), "Butter");

    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0)); // alice's add landed and the app read the reply
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(server.state.version).toBe(8);
    expect(screen.queryByRole("checkbox", { name: "Bread" })).toBeNull();
    expect(names()).toEqual(["Milk", "Eggs"]);
    expect(screen.getByLabelText("New item").props.value).toBe("Butter");
    // Switching accounts clears the old cache. A late reply must not recreate it.
    expect(await readCache("alice", listCacheName(G, P))).toBeNull();
    expect((await readCache<typeof cachedMilk>("bob", listCacheName(G, P)))?.data.version).toBe(7);
  });
});

describe("done shopping", () => {
  const R = (minor: number) => formatMoney(minor, "ZAR");
  const checkouts = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "POST" && c.path === `${base}/checkout`);
  const done = () => screen.getByRole("button", { name: "Done shopping" });
  const waitingShop = "Your last shop is waiting for an answer.";

  /** Opens Done shopping and confirms R 184,50 split by the group's default. */
  async function shop() {
    await waitFor(() => expect(done()).not.toBeDisabled());
    await fireEvent.press(done());
    await fireEvent.changeText(await screen.findByLabelText("Total paid"), "184,50");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(await screen.findByRole("button", { name: `Record the shop: ${R(18450)}` }));
  }

  test("records what's ticked as one shop, split by the group's default, and keeps the rest on the list", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await shop();
    expect(await screen.findByText(`Shop recorded: ${R(18450)} · Split equally between you and Bob.`)).toBeTruthy();
    expect(names()).toEqual(["Milk"]);
    expect(checkouts(server)).toHaveLength(1);
    const [call] = checkouts(server);
    expect(call!.body).toEqual({
      id: expect.any(String), version: 7, mode: "split", amountMinor: 18450, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      tickedIds: [EGGS], weights: { [ME]: 1, [BOB]: 1 }, potId: null, budgetId: null, note: null,
    });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    await waitFor(async () => expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(8));
    expect(JSON.stringify(await readCache("alice", listCacheName(G, P)))).not.toMatch(/Minor|18450|weights/); // no money on the phone
    expect(done()).toBeDisabled();
    expect(screen.getByText(MESSAGES.nothing)).toBeTruthy();
  });

  test("recorded by the ledger: the slip, crumpled, goes to the pencil cat beside the note, never over it; one light haptic", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await shop();
    expect(await screen.findByTestId("slip-crumple", hidden)).toBeTruthy();
    expect(screen.queryByTestId("slip-crumple")).toBeNull(); // a picture only
    expect(screen.getByText(`Shop recorded: ${R(18450)} · Split equally between you and Bob.`)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull(), { timeout: 3000 });
    expect(screen.getByText(`Shop recorded: ${R(18450)} · Split equally between you and Bob.`)).toBeTruthy(); // the note stays
  });

  test("a shop whose answer never came: no slip and no haptic until its very same retry is recorded, then once", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    server.state.dropNextWrite = true; // no answer to the first send
    await shop();
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same shop again" }));
    expect(await screen.findByTestId("slip-crumple", hidden)).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1);
    const [first, second] = checkouts(server);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
  });

  test("a shop whose answer lands after the list was left: no slip and no haptic, and nothing on the phone changes", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(async () => expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(7));
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await shop();
    await waitFor(() => expect(checkouts(server)).toHaveLength(1));
    await screen.unmount();
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0)); // recorded, and the reply read
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(server.state.version).toBe(8);
    expect(tap).not.toHaveBeenCalled();
    expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(7);
  });

  test("refused as stale by the ledger: no slip, no haptic", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(done()).not.toBeDisabled());
    await fireEvent.press(done());
    await fireEvent.changeText(await screen.findByLabelText("Total paid"), "184,50");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    server.state.version = 9; // someone else changed the list meanwhile
    await fireEvent.press(await screen.findByRole("button", { name: `Record the shop: ${R(18450)}` }));
    await waitFor(() => expect(checkouts(server)).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByText(/^Shop recorded/)).toBeNull();
    expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
    expect(tap).not.toHaveBeenCalled();
  });

  test("animations removed: the slip is already in the cat's paws, a moment", async () => {
    const reduce = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    try {
      const server = listServer();
      await mount(server);
      await screen.findByRole("checkbox", { name: "Milk" });
      await act(async () => {});
      await shop();
      expect(await screen.findByTestId("slip-caught", hidden)).toBeTruthy();
      expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
      expect(tap).toHaveBeenCalledTimes(1);
    } finally {
      reduce.mockResolvedValue(false);
    }
  });

  test("a budget the shopper picked goes with the shop and is named in the note", async () => {
    const server = listServer();
    const d = new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
    server.state.plans = [{ ...server.detail().plan, id: "77777777-7777-4777-8777-777777777771", kind: "budget", title: "Groceries",
      targetMinor: 300000, dueOn: month, budgetPeriod: "monthly" }];
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(done()).not.toBeDisabled());
    await fireEvent.press(done());
    await fireEvent.changeText(await screen.findByLabelText("Total paid"), "184,50");
    expect(screen.getByRole("radio", { name: "No budget" })).toBeSelected();
    await fireEvent.press(screen.getByRole("radio", { name: "Groceries" }));
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(await screen.findByRole("button", { name: `Record the shop: ${R(18450)}` }));
    const note = `Shop recorded: ${R(18450)} · Split equally between you and Bob · Budget: Groceries.`;
    expect(await screen.findByText(note.replace(/\s+/g, " "))).toBeTruthy();
    expect(checkouts(server)[0]!.body).toMatchObject({ mode: "split", budgetId: "77777777-7777-4777-8777-777777777771", amountMinor: 18450 });
  });

  test("needs a connection", async () => {
    await writeCache("alice", listCacheName(G, P), { ...cachedMilk, items: [{ ...cachedMilk.items[0]!, ticked: true }] });
    const server = listServer();
    server.state.down = true;
    await mount(server, { online: false });
    await screen.findByText(/^Offline · last updated/);
    expect(done()).toBeDisabled();
    expect(screen.getByText(MESSAGES.offline)).toBeTruthy();
  });

  test("needs something ticked", async () => {
    await mount(listServer([{ id: MILK, text: "Milk" }]));
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(done()).toBeDisabled();
    expect(screen.getByText(MESSAGES.nothing)).toBeTruthy();
  });

  test("waits for every tick to sync first", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(box("Milk"));
    expect(await screen.findByText(MESSAGES.waiting)).toBeTruthy();
    expect(done()).toBeDisabled();
    await act(async () => release());
    await waitFor(() => expect(done()).not.toBeDisabled());
    expect(checkouts(server)).toHaveLength(0);
  });

  test("a lost reply: only the same shop goes again, even after the form was closed", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    server.state.dropNextWrite = true;
    await shop();
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText(waitingShop)).toBeTruthy();
    expect(names()).toEqual(["Milk", "Eggs"]);

    await fireEvent.press(done());
    expect(screen.queryByLabelText("Total paid")).toBeNull();
    await fireEvent.press(await screen.findByRole("button", { name: "Send the same shop again" }));
    expect(await screen.findByText(`Shop recorded: ${R(18450)} · Split equally between you and Bob.`)).toBeTruthy();
    const [first, second] = checkouts(server);
    expect(checkouts(server)).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(names()).toEqual(["Milk"]);
    expect(screen.queryByText(waitingShop)).toBeNull();
  });

  test("the next account never sees or sends the last one's unanswered shop", async () => {
    const server = listServer();
    const { switchTo } = await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    server.state.dropNextWrite = true;
    await shop();
    expect(await screen.findByText(MESSAGES.uncertain)).toBeTruthy();

    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.queryByText(MESSAGES.uncertain)).toBeNull();
    expect(screen.queryByText(waitingShop)).toBeNull();
    expect(checkouts(server)).toHaveLength(1);

    await shop(); // bob's own: a new form and a new operation, never alice's retry
    expect(await screen.findByText(/^Shop recorded: /)).toBeTruthy();
    const [alice, bob] = checkouts(server);
    expect(checkouts(server)).toHaveLength(2);
    expect(bob!.body.id).not.toBe(alice!.body.id);
    expect(bob!.headers.get("Idempotency-Key")).toBe(bob!.body.id);
  });

  test("removed from the group on the way in: the list is gone and nothing is sent", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2)); // the load, then the hub's catch-up: removed only after both
    await waitFor(() => expect(done()).not.toBeDisabled());
    server.state.member = false;
    await fireEvent.press(done());
    expect(await screen.findByText("This list is no longer available.")).toBeTruthy();
    expect(checkouts(server)).toHaveLength(0);
    await waitFor(async () => expect(await readCache("alice", listCacheName(G, P))).toBeNull());
  });
});

describe("Kitty's list moments, only for the list in front of the person", () => {
  const R = (minor: number) => formatMoney(minor, "ZAR");
  const NOTE = `Shop recorded: ${R(18450)} · Split equally between you and Bob.`;
  const checkouts = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "POST" && c.path === `${base}/checkout`);
  const done = () => screen.getByRole("button", { name: "Done shopping" });
  const strike = () => screen.queryByTestId("paw-strike", hidden);
  const slips = () => [...screen.queryAllByTestId("slip-crumple", hidden), ...screen.queryAllByTestId("slip-caught", hidden)];
  let op = 0;
  /** The ledger applied this account's tick on Milk (or `itemId`), as OfflineProvider reports it: a new operation each time. */
  const ticked = (itemId = MILK) =>
    act(async () => void tickMoments.confirm({ user: "alice", groupId: G, planId: P, itemId, operationId: `77777777-7777-4777-8777-${String(++op).padStart(12, "0")}`, ticked: true }));
  /** Every AppState listener registered since `from` (the mock's call count then) hears the app is now `state`. */
  const appIs = (from: number, state: string) =>
    act(async () => (AppState.addEventListener as jest.Mock).mock.calls.slice(from).filter(([type]) => type === "change").forEach(([, l]) => l(state)));

  /** Opens Done shopping and confirms R 184,50 split by the group's default. */
  async function shop() {
    await waitFor(() => expect(done()).not.toBeDisabled());
    await fireEvent.press(done());
    await fireEvent.changeText(await screen.findByLabelText("Total paid"), "184,50");
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await fireEvent.press(await screen.findByRole("button", { name: `Record the shop: ${R(18450)}` }));
  }

  /** The phone's "remove animations" setting: unanswered until `say`, with `turn` as a change heard; put back by `restore`. */
  function motionSetting() {
    const ask = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled");
    const listen = jest.spyOn(AccessibilityInfo, "addEventListener");
    const listening = listen.getMockImplementation();
    let say!: (on: boolean) => void;
    const answer = new Promise<boolean>((r) => (say = r));
    let heard: ((on: boolean) => void)[] = [];
    ask.mockImplementation(() => answer);
    listen.mockImplementation(((event: string, handler: (on: boolean) => void) => {
      if (event === "reduceMotionChanged") heard.push(handler);
      return { remove: () => void (heard = heard.filter((h) => h !== handler)) };
    }) as never);
    return {
      say: (on: boolean) => act(async () => say(on)),
      turn: (on: boolean) => act(async () => heard.forEach((h) => h(on))),
      restore: () => {
        ask.mockResolvedValue(false); // React Native's own mock: restoring it would leave it answering nothing
        listen.mockImplementation(listening ?? ((() => ({ remove: () => {} })) as never));
      },
    };
  }

  test("a tick confirmed while the list is out of view strikes nothing and is felt by no one, then or on coming back", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await act(async () => focus(false));
    await ticked();
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await act(async () => focus(true));
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await ticked(); // back in view: the next one strikes, once
    expect(strike()).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("left mid-strike: it ends at once, and coming back never plays the rest", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await ticked();
    expect(strike()).toBeTruthy();
    await act(async () => focus(false));
    expect(strike()).toBeNull();
    await act(async () => focus(true));
    expect(strike()).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("the app covered or in the background: what plays ends, nothing new strikes or is felt, and nothing replays on return", async () => {
    const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await ticked();
    expect(strike()).toBeTruthy();
    await appIs(from, "inactive"); // a system sheet over the app
    expect(strike()).toBeNull();
    await ticked();
    await appIs(from, "background");
    await ticked();
    expect(tap).toHaveBeenCalledTimes(1);
    await appIs(from, "active");
    expect(strike()).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);
    await ticked();
    expect(strike()).toBeTruthy();
    expect(tap).toHaveBeenCalledTimes(2);
  });

  test("the checkout open over the list: no strike or haptic under it, and nothing replays once it's closed", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(done()).not.toBeDisabled());
    await fireEvent.press(done());
    await screen.findByLabelText("Total paid");
    await ticked();
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(strike()).toBeNull();
    expect(tap).not.toHaveBeenCalled();
    await ticked();
    expect(strike()).toBeTruthy();
  });

  test("an item gone from the list takes its strike with it, and it never comes back with the item", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2)); // the load, then the hub's catch-up
    const milk = server.state.items[0]!;
    await ticked();
    expect(strike()).toBeTruthy();
    server.state.items = server.state.items.filter((i) => i.id !== MILK);
    server.state.version = 8;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Milk" })).toBeNull());
    expect(strike()).toBeNull();
    server.state.items = [milk, ...server.state.items];
    server.state.version = 9;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 9 }));
    expect(await screen.findByRole("checkbox", { name: "Milk" })).toBeTruthy();
    expect(strike()).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("recorded in view: said once, in the note's words, beside a slip that's only a picture; the note isn't a live region to say it twice", async () => {
    await mount(listServer());
    await screen.findByRole("checkbox", { name: "Milk" });
    await shop();
    const note = await screen.findByText(NOTE);
    expect(announced).toEqual([NOTE]);
    expect(note.props.accessibilityLiveRegion).toBeUndefined();
    expect(screen.getByTestId("slip-crumple", hidden)).toBeTruthy();
    expect(screen.queryByTestId("slip-crumple")).toBeNull();
    expect(tap).toHaveBeenCalledTimes(1);

    await act(async () => focus(false)); // left mid-slip: it ends, and coming back neither replays nor says it again
    expect(slips()).toHaveLength(0);
    await act(async () => focus(true));
    expect(slips()).toHaveLength(0);
    expect(screen.getByText(NOTE)).toBeTruthy(); // what was recorded stays said on screen
    expect(announced).toEqual([NOTE]);
    expect(tap).toHaveBeenCalledTimes(1);
  });

  test("recorded while the list is out of view: the note is kept, with no slip, haptic or announcement then or on return", async () => {
    const server = listServer();
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await shop();
    await waitFor(() => expect(checkouts(server)).toHaveLength(1));
    await act(async () => focus(false));
    await act(async () => release());
    expect(await screen.findByText(NOTE)).toBeTruthy();
    expect([slips().length, tap.mock.calls.length, announced.length]).toEqual([0, 0, 0]);
    await act(async () => focus(true));
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(names()).toEqual(["Milk"]); // the ledger's answer, shown as ever
    expect([slips().length, tap.mock.calls.length, announced.length]).toEqual([0, 0, 0]);
  });

  test("a shop answered after another account signed in: nothing recorded, said, felt or drawn on the next account's screen", async () => {
    const server = listServer();
    const { switchTo } = await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await shop();
    await waitFor(() => expect(checkouts(server)).toHaveLength(1));
    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    await act(async () => release());
    await waitFor(() => expect(server.state.answered).toBeGreaterThan(0)); // recorded, and the reply read
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(screen.queryByText(/^Shop recorded/)).toBeNull();
    expect([slips().length, tap.mock.calls.length, announced.length]).toEqual([0, 0, 0]);
  });

  test("the phone yet to say whether animations are removed: a tick is felt with no paw, the slip is held still, and its answer never starts either moving", async () => {
    const motion = motionSetting();
    try {
      await mount(listServer());
      await screen.findByRole("checkbox", { name: "Milk" });
      await ticked();
      expect(strike()).toBeNull();
      expect(tap).toHaveBeenCalledTimes(1);
      await shop();
      expect(await screen.findByTestId("slip-caught", hidden)).toBeTruthy();
      expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
      await motion.say(false);
      expect(screen.getByTestId("slip-caught", hidden)).toBeTruthy();
      expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
      expect(strike()).toBeNull();
      expect([tap.mock.calls.length, announced]).toEqual([2, [NOTE]]);
    } finally {
      motion.restore();
    }
  });

  test("animations removed mid-moment: the paw goes and the slip is caught at once; turned back on, neither moves again", async () => {
    const motion = motionSetting();
    try {
      await mount(listServer());
      await screen.findByRole("checkbox", { name: "Milk" });
      await motion.say(false);
      await ticked();
      expect(strike()).toBeTruthy();
      await motion.turn(true);
      expect(strike()).toBeNull();
      await motion.turn(false);
      expect(strike()).toBeNull();

      await shop();
      expect(await screen.findByTestId("slip-crumple", hidden)).toBeTruthy();
      await motion.turn(true);
      expect(screen.getByTestId("slip-caught", hidden)).toBeTruthy();
      expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
      await motion.turn(false);
      expect(screen.getByTestId("slip-caught", hidden)).toBeTruthy();
      expect(screen.queryByTestId("slip-crumple", hidden)).toBeNull();
      expect(screen.getByText(NOTE)).toBeTruthy();
      expect([tap.mock.calls.length, announced]).toEqual([2, [NOTE]]);
    } finally {
      motion.restore();
    }
  });
});

describe("reading the slip", () => {
  const R = (minor: number) => formatMoney(minor, "ZAR");
  const picker = jest.requireMock("expo-image-picker") as Record<"requestCameraPermissionsAsync" | "launchCameraAsync" | "launchImageLibraryAsync", jest.Mock>;
  const native = jest.requireMock("../modules/kitty-slip") as Record<"canReadSlips" | "recogniseSlip", jest.Mock>;
  const PHOTO = "file:///data/user/0/za.kitty.app/cache/ImagePicker/slip.jpeg";
  const photo = (uri = PHOTO) => ({ canceled: false, assets: [{ uri, width: 3000, height: 4000 }] });
  /** A slip as the recogniser gives it back: each row's label at the left and its amount, a little lower, at the right. */
  const slip = (rows: [string, string?][]) => rows.flatMap(([label, amount], n) => [
    { text: label, x: 0.05, y: 0.1 + n * 0.04, w: 0.4, h: 0.02 },
    ...(amount ? [{ text: amount, x: 0.7, y: 0.1 + n * 0.04 + 0.004, w: 0.2, h: 0.02 }] : []),
  ]);
  const SHOP = slip([["PICK N PAY"], ["MILK 2L", "29.99"], ["EGGS 18", "130.44"], ["SUBTOTAL", "160.43"], ["VAT 15%", "24.07"], ["TOTAL", "R 184.50"],
    ["CASH", "200.00"], ["CHANGE", "15.50"]]);
  const checkouts = (s: ReturnType<typeof listServer>) => s.calls.filter((c) => c.method === "POST" && c.path === `${base}/checkout`);
  const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
  const amount = () => screen.getByLabelText("Total paid");
  const checked = () => screen.queryByRole("checkbox", { name: "I've checked this total against the slip" });

  beforeEach(() => {
    picker.requestCameraPermissionsAsync.mockReset().mockResolvedValue({ granted: true });
    picker.launchCameraAsync.mockReset().mockResolvedValue(photo());
    picker.launchImageLibraryAsync.mockReset().mockResolvedValue(photo());
    native.canReadSlips.mockReset().mockReturnValue(true);
    native.recogniseSlip.mockReset().mockResolvedValue(SHOP);
  });

  async function openShop(server: ReturnType<typeof listServer>) {
    await mount(server);
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Done shopping" })).not.toBeDisabled());
    await press("Done shopping");
    await screen.findByLabelText("Total paid");
  }

  test("only once asked: the labelled total read on the phone, checked, corrected and recorded by the usual confirm, nothing else sent", async () => {
    const server = listServer();
    await openShop(server);
    await press("Read the slip");
    expect(screen.getByText(SLIP_MESSAGES.privacy)).toBeTruthy();
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    await press("Take a photo of the slip");
    await waitFor(() => expect(amount().props.value).toBe(R(18450))); // the total, never the subtotal, cash or change
    expect(picker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["images"], exif: false, base64: false, allowsEditing: false }));
    expect(native.recogniseSlip.mock.calls).toEqual([[PHOTO]]);
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(checked()).not.toBeChecked();

    await fireEvent.changeText(amount(), "184,40"); // corrected by hand: still to be checked
    await press("Review");
    expect(await screen.findByText(MESSAGES.review)).toBeTruthy();
    await fireEvent.press(checked()!);
    await press("Review");
    expect(await screen.findByLabelText(new RegExp(`^Check before recording: ${R(18440).replace(/\s/g, " ")} for Eggs\\.`))).toBeTruthy();
    expect(checkouts(server)).toHaveLength(0);
    await press(`Record the shop: ${R(18440)}`);
    expect(await screen.findByText(`Shop recorded: ${R(18440)} · Split equally between you and Bob.`.replace(/\s+/g, " "))).toBeTruthy();
    expect(checkouts(server).map((c) => c.body.amountMinor)).toEqual([18440]);
    // No upload, table session or expense of its own: the one checkout is all that went.
    expect(server.calls.filter((c) => c.method !== "GET").map((c) => c.path)).toEqual([`${base}/checkout`]);
    await waitFor(async () => expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(8));
    expect(JSON.stringify((await readCache("alice", listCacheName(G, P)))?.data)).not.toMatch(/PICK|184|slip|ImagePicker/i);
  });

  test("the camera refused: told, nothing taken or read; a chosen photo still reads", async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
    await openShop(listServer());
    await press("Read the slip");
    await press("Take a photo of the slip");
    expect(await screen.findByText(SLIP_MESSAGES.denied)).toBeTruthy();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    expect(native.recogniseSlip).not.toHaveBeenCalled();
    expect(amount().props.value).toBe("");

    await press("Read the slip");
    await press("Choose a photo of the slip");
    await waitFor(() => expect(amount().props.value).toBe(R(18450)));
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
    expect(picker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1); // a chosen photo asks for no permission
  });

  test.each<[string, [string, string?][], string]>([
    ["two different totals", [["TOTAL", "184.50"], ["AMOUNT DUE", "190.00"]], SLIP_MESSAGES.conflict],
    ["a total in another currency", [["TOTAL", "$184.50"]], "The slip's total isn't in ZAR. Type the total in ZAR instead."],
    ["only a subtotal and change", [["SUBTOTAL", "160.43"], ["CHANGE", "15.50"]], SLIP_MESSAGES.none],
  ])("%s: nothing proposed, and the total typed by hand records as usual", async (_, rows, message) => {
    native.recogniseSlip.mockResolvedValue(slip(rows));
    const server = listServer();
    await openShop(server);
    await press("Read the slip");
    await press("Choose a photo of the slip");
    expect(await screen.findByText(message)).toBeTruthy();
    expect(amount().props.value).toBe("");
    expect(checked()).toBeNull();
    await fireEvent.changeText(amount(), "50");
    await press("Review");
    await press(`Record the shop: ${R(5000)}`);
    expect(await screen.findByText(/^Shop recorded: /)).toBeTruthy();
    expect(checkouts(server).map((c) => c.body.amountMinor)).toEqual([5000]);
  });

  test("backing out of the camera changes nothing and reads nothing", async () => {
    picker.launchCameraAsync.mockResolvedValue({ canceled: true, assets: null });
    await openShop(listServer());
    await press("Read the slip");
    await press("Take a photo of the slip");
    await waitFor(() => expect(screen.getByRole("button", { name: "Read the slip" })).not.toBeBusy());
    expect(native.recogniseSlip).not.toHaveBeenCalled();
    expect(amount().props.value).toBe("");
    expect(screen.queryByText(SLIP_MESSAGES.failed)).toBeNull();
  });

  test("a build without the reader: no slip to read, and the shop is typed and recorded as before", async () => {
    native.canReadSlips.mockReturnValue(false);
    const server = listServer();
    await openShop(server);
    expect(screen.queryByRole("button", { name: "Read the slip" })).toBeNull();
    await fireEvent.changeText(amount(), "184,50");
    await press("Review");
    await press(`Record the shop: ${R(18450)}`);
    expect(await screen.findByText(/^Shop recorded: /)).toBeTruthy();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  });

  test("closed while it's being read: the read is let go, and the shop opens again empty", async () => {
    let land!: (fragments: unknown) => void;
    native.recogniseSlip.mockReturnValue(new Promise((r) => (land = r)));
    const server = listServer();
    await openShop(server);
    await press("Read the slip");
    await press("Take a photo of the slip");
    await waitFor(() => expect(native.recogniseSlip).toHaveBeenCalledTimes(1));
    await press("Cancel");
    expect(screen.queryByLabelText("Total paid")).toBeNull();
    await act(async () => land(SHOP));

    await press("Done shopping");
    expect((await screen.findByLabelText("Total paid")).props.value).toBe("");
    expect(checked()).toBeNull();
    expect(checkouts(server)).toHaveLength(0);
  });

  test("opened again while the last read is still out: a new ask is let go quietly and never filled from the old photo", async () => {
    let land!: (fragments: unknown) => void;
    native.recogniseSlip.mockReturnValueOnce(new Promise((r) => (land = r)));
    const server = listServer();
    await openShop(server);
    await press("Read the slip");
    await press("Take a photo of the slip");
    await waitFor(() => expect(native.recogniseSlip).toHaveBeenCalledTimes(1));
    await press("Cancel");

    await press("Done shopping");
    await screen.findByLabelText("Total paid");
    await press("Read the slip");
    await press("Choose a photo of the slip");
    await waitFor(() => expect(screen.getByRole("button", { name: "Read the slip" })).not.toBeBusy());
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(screen.queryByText(SLIP_MESSAGES.failed)).toBeNull();
    await act(async () => land(SHOP));
    expect(amount().props.value).toBe("");
    expect(checked()).toBeNull();

    await press("Read the slip");
    await press("Choose a photo of the slip");
    await waitFor(() => expect(amount().props.value).toBe(R(18450))); // its own photo, once the old read was back
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
    expect(native.recogniseSlip).toHaveBeenCalledTimes(2);
    expect(checkouts(server)).toHaveLength(0);
  });
});

describe("the slip reader", () => {
  const picker = jest.requireMock("expo-image-picker") as Record<"requestCameraPermissionsAsync" | "launchCameraAsync" | "launchImageLibraryAsync", jest.Mock>;
  const native = jest.requireMock("../modules/kitty-slip") as Record<"canReadSlips" | "recogniseSlip", jest.Mock>;
  const PHOTO = "file:///var/mobile/Containers/Data/Application/A/Library/Caches/ImagePicker/slip.jpg";
  const total = (text: string, amount: string) => [{ text, x: 0.1, y: 0.5, w: 0.3, h: 0.02 }, { text: amount, x: 0.7, y: 0.5, w: 0.2, h: 0.02 }];

  beforeEach(() => {
    picker.requestCameraPermissionsAsync.mockReset().mockResolvedValue({ granted: true });
    picker.launchCameraAsync.mockReset().mockResolvedValue({ canceled: false, assets: [{ uri: PHOTO, width: 1, height: 1 }] });
    picker.launchImageLibraryAsync.mockReset().mockResolvedValue({ canceled: false, assets: [{ uri: PHOTO, width: 1, height: 1 }] });
    native.canReadSlips.mockReset().mockReturnValue(true);
    native.recogniseSlip.mockReset().mockResolvedValue(total("TOTAL", "R 184,50"));
  });

  test("one read at a time on the phone: an ask while one is out is cancelled, never handed the other's answer", async () => {
    let land!: (fragments: unknown) => void;
    native.recogniseSlip.mockReturnValueOnce(new Promise((r) => (land = r)));
    const first = readSlip("camera", "ZAR");
    const second = readSlip("library", "JPY"); // another form, in another currency
    expect(second).not.toBe(first);
    expect(await second).toEqual({ kind: "cancelled" });
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(native.recogniseSlip).toHaveBeenCalledTimes(1));
    expect(await readSlip("library", "JPY")).toEqual({ kind: "cancelled" }); // still out while it's being recognised
    land(total("TOTAL", "R 184,50"));
    expect(await first).toEqual({ kind: "total", minor: 18450 });
    expect(picker.launchCameraAsync).toHaveBeenCalledTimes(1);
    expect(native.recogniseSlip.mock.calls).toEqual([[PHOTO]]);
    native.recogniseSlip.mockResolvedValue(total("TOTAL", "¥1,500"));
    expect(await readSlip("library", "JPY")).toEqual({ kind: "total", minor: 1500 }); // its own read once the first is back
  });

  test("a read that fails frees the reader, and an ask made meanwhile is cancelled rather than handed the failure", async () => {
    picker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "content://media/external/images/1", width: 1, height: 1 }] });
    const failing = expect(readSlip("library", "ZAR")).rejects.toThrow();
    expect(await readSlip("camera", "ZAR")).toEqual({ kind: "cancelled" });
    await failing;
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    native.recogniseSlip.mockRejectedValueOnce(new Error("ERR_SLIP_IMAGE"));
    await expect(readSlip("library", "ZAR")).rejects.toThrow();
    expect(await readSlip("library", "ZAR")).toEqual({ kind: "total", minor: 18450 });
  });

  test("exact minor units in the group's own currency", async () => {
    native.recogniseSlip.mockResolvedValue(total("TOTAL", "¥1,500"));
    expect(await readSlip("library", "JPY")).toEqual({ kind: "total", minor: 1500 });
    expect(await readSlip("library", "ZAR")).toEqual({ kind: "currency" });
  });

  test("a build without the reader opens nothing", async () => {
    native.canReadSlips.mockReturnValue(false);
    expect(await readSlip("camera", "ZAR")).toEqual({ kind: "unsupported" });
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  });

  test("only a photo on this phone goes to the reader", async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [{ uri: "content://media/external/images/1", width: 1, height: 1 }] });
    await expect(readSlip("library", "ZAR")).rejects.toThrow();
    expect(native.recogniseSlip).not.toHaveBeenCalled();
  });
});

describe("renaming and closing", () => {
  const BREAD = "44444444-4444-4444-8444-444444444443";
  /** The list's creation entry, as PlanWriter records it: whoever made it. */
  const started = (actorId: string) => ({ id: "66666666-6666-4666-8666-666666666661", itemId: P, action: "list", actorId, amountMinor: 0,
    date: "2026-12-01", sourceId: null, reversed: false, note: "", memberId: null, listItemId: null });
  /** A list Alice started. */
  const mine = () => {
    const server = listServer();
    server.state.activity = [started(ME)];
    return server;
  };
  const rename = () => screen.queryByRole("button", { name: "Rename this list" });
  const close = () => screen.queryByRole("button", { name: "Close this list" });
  const confirmRename = () => screen.findByRole("button", { name: "Confirm: Rename Saturday shop to Sunday shop" });
  const itemPatches = (s: ReturnType<typeof listServer>) => patches(s).filter((c) => c.path !== base);
  const disconnect = () => act(async () => networkListeners.forEach((l) => l({ isConnected: false, isInternetReachable: false })));

  /** Opens Rename, types `text` and asks for the review. */
  async function renaming(text: string) {
    await fireEvent.press(await screen.findByRole("button", { name: "Rename this list" }));
    await fireEvent.changeText(await screen.findByLabelText("New name"), text);
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
  }

  async function opened(server: ReturnType<typeof listServer>) {
    await screen.findByRole("checkbox", { name: "Milk" });
    await waitFor(() => expect(server.gets()).toBe(2)); // the load, then the hub's catch-up
  }

  test("whoever started it: the new name confirmed first; one update keyed by its operation ID; the list read again", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await renaming("  Sunday shop ");
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByLabelText(/^Check before saving: Rename Saturday shop to Sunday shop\. Everyone in the group will see the new name\. Its items, shops and history stay as they are, and no money moves\.$/)).toBeTruthy();
    expect(server.updates()).toHaveLength(0);

    await fireEvent.press(await confirmRename());
    expect(await screen.findByRole("header", { name: "Sunday shop" })).toBeTruthy();
    expect(screen.getByText("Renamed: Sunday shop.")).toBeTruthy();
    expect(server.updates()).toHaveLength(1);
    const [call] = server.updates();
    expect(call!.body).toEqual({ id: expect.any(String), version: 7, title: "Sunday shop" });
    expect(call!.headers.get("Idempotency-Key")).toBe(call!.body.id);
    await waitFor(() => expect(server.gets()).toBe(3)); // read again after the ledger's answer
    expect(names()).toEqual(["Milk", "Eggs"]);
    expect(server.groupGets()).toBe(0); // its creator needs no group read to know they may
    await waitFor(async () => expect((await readCache<{ title: string }>("alice", listCacheName(G, P)))?.data.title).toBe("Sunday shop"));
  });

  test.each<[string, string | null, string | null, boolean]>([
    ["Bob started it", BOB, null, false],
    ["nobody is named as starting it", null, null, false],
    ["Bob started it and coordinates", BOB, BOB, false],
    ["Bob started it and I coordinate", BOB, ME, true],
    ["nobody is named as starting it and I coordinate", null, ME, true],
  ])("%s: offered only to its creator or the group's coordinator", async (_, creator, coordinator, offered) => {
    const server = listServer();
    if (creator) server.state.activity = [started(creator)];
    server.state.coordinator = coordinator;
    await mount(server);
    await opened(server);
    await waitFor(() => expect(server.groupGets()).toBeGreaterThan(0));
    if (offered) {
      expect(await screen.findByRole("button", { name: "Rename this list" })).toBeTruthy();
      expect(close()).toBeTruthy();
    } else {
      await act(() => new Promise<void>((r) => setTimeout(r, 0)));
      expect(rename()).toBeNull();
      expect(close()).toBeNull();
    }
  });

  test("closing: that it can't be undone is said first; after, nothing more can be ticked, added, moved or shopped", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await fireEvent.press(close()!);
    expect(await screen.findByRole("header", { name: "Check before saving" })).toBeTruthy();
    expect(screen.getByText("This can't be undone: a closed list can't be reopened or renamed.")).toBeTruthy();
    expect(screen.getByText(/^Nothing more can be added, ticked, reordered or shopped\. Its items stay as they are/)).toBeTruthy();
    expect(server.updates()).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Confirm: Close Saturday shop" }));
    expect(await screen.findByText("This list is closed: nothing more can be added, ticked, reordered or shopped.")).toBeTruthy();
    expect(screen.getByText("Closed: Saturday shop.")).toBeTruthy();
    expect(server.updates().map((c) => c.body)).toEqual([{ id: expect.any(String), version: 7, closed: true }]);
    expect(names()).toEqual(["Milk", "Eggs"]); // its items stay
    expect(box("Milk")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Milk down" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Done shopping" })).toBeDisabled();
    expect(rename()).toBeNull();
    expect(close()).toBeNull();
    await fireEvent.press(box("Milk"));
    expect(itemPatches(server)).toHaveLength(0);
  });

  test("a name that's blank, over 120 characters or the one it has is refused before anything is sent; 120 is fine", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await renaming("   ");
    expect(await screen.findByText(MANAGE_MESSAGES.title)).toBeTruthy();
    for (const [text, why] of [["x".repeat(121), MANAGE_MESSAGES.title], [" Saturday shop ", MANAGE_MESSAGES.same]] as const) {
      await fireEvent.changeText(screen.getByLabelText("New name"), text);
      expect(screen.queryByText(why)).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
      expect(await screen.findByText(why)).toBeTruthy();
    }
    await fireEvent.changeText(screen.getByLabelText("New name"), "y".repeat(120));
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
    expect(await screen.findByRole("button", { name: `Confirm: Rename Saturday shop to ${"y".repeat(120)}` })).toBeTruthy();
    expect(server.updates()).toHaveLength(0);
  });

  test("a lost reply: only the very same change goes again, nothing else on the list goes meanwhile, and it's renamed once", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    server.state.loseNextReply = true;
    await renaming("Sunday shop");
    await fireEvent.press(await confirmRename());
    expect(await screen.findByText(MANAGE_MESSAGES.uncertain)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Close the review" }));
    expect(screen.getByText("Your change is waiting for an answer.")).toBeTruthy();
    expect(box("Milk")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Milk down" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Done shopping" })).toBeDisabled();
    expect(rename()).toBeDisabled();

    await fireEvent.press(screen.getByRole("button", { name: "Check the change waiting for an answer" }));
    expect(screen.queryByRole("button", { name: "Confirm: Rename Saturday shop to Sunday shop" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Send the same change again" }));
    expect(await screen.findByRole("header", { name: "Sunday shop" })).toBeTruthy();
    expect(server.updates()).toHaveLength(2);
    const [first, second] = server.updates();
    expect(second!.body).toEqual(first!.body);
    expect(second!.headers.get("Idempotency-Key")).toBe(first!.headers.get("Idempotency-Key"));
    expect(server.state.version).toBe(8); // renamed once
    expect(screen.queryByText("Your change is waiting for an answer.")).toBeNull();
    await waitFor(() => expect(box("Milk")).not.toBeDisabled());
  });

  test("ticks still to sync, or a shop open, hold it back", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    let release!: () => void;
    server.state.holdWrites = new Promise<void>((r) => (release = r));
    await fireEvent.press(box("Milk"));
    expect(await screen.findByText(MANAGE_MESSAGES.ticks)).toBeTruthy();
    expect(rename()).toBeDisabled();
    expect(close()).toBeDisabled();
    await act(async () => release());
    await waitFor(() => expect(rename()).not.toBeDisabled());

    await fireEvent.press(screen.getByRole("button", { name: "Done shopping" }));
    expect(await screen.findByLabelText("Total paid")).toBeTruthy();
    expect(rename()).toBeDisabled();
    expect(screen.getByText(MANAGE_MESSAGES.held)).toBeTruthy();
    expect(server.updates()).toHaveLength(0);
  });

  test("the list changed between the review and the confirm: nothing sent; confirmed again against the new one", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await renaming("Sunday shop");
    await confirmRename();
    server.state.items.push({ ...server.state.items[0]!, id: BREAD, text: "Bread", position: 2 });
    server.state.version = 8;
    await act(async () => hub.connections[0]!.emit("PlanChanged", { groupId: G, version: 8 }));
    expect(await screen.findByRole("checkbox", { name: "Bread" })).toBeTruthy();
    await fireEvent.press(await confirmRename());
    expect(await screen.findByText(MANAGE_MESSAGES.stale)).toBeTruthy();
    expect(server.updates()).toHaveLength(0);
    expect(screen.getByLabelText("New name").props.value).toBe("Sunday shop"); // back to the name as typed
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
    await fireEvent.press(await confirmRename());
    expect(await screen.findByRole("header", { name: "Sunday shop" })).toBeTruthy();
    expect(server.updates().map((c) => c.body.version)).toEqual([8]);
  });

  test("someone changed it first on the ledger: not saved, read again, and a second confirm is a new operation", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await renaming("Sunday shop");
    server.state.version = 8; // unseen: no live update
    await fireEvent.press(await confirmRename());
    expect(await screen.findByText(MANAGE_MESSAGES.stale)).toBeTruthy();
    await waitFor(() => expect(server.gets()).toBe(3));
    expect(screen.getByRole("header", { name: "Saturday shop" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review the new name" }));
    await fireEvent.press(await confirmRename());
    expect(await screen.findByRole("header", { name: "Sunday shop" })).toBeTruthy();
    const [stale, fresh] = server.updates();
    expect([stale!.body.version, fresh!.body.version]).toEqual([7, 8]);
    expect(fresh!.body.id).not.toBe(stale!.body.id);
  });

  test("offline: nothing goes, and nothing new starts", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await renaming("Sunday shop");
    await confirmRename();
    await disconnect();
    await fireEvent.press(await confirmRename());
    expect(await screen.findByText(MANAGE_MESSAGES.offline)).toBeTruthy();
    expect(server.updates()).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(rename()).toBeDisabled();
    expect(close()).toBeDisabled();
    expect(screen.getByText(MANAGE_MESSAGES.offline)).toBeTruthy();
  });

  test("removed from the group meanwhile: the list is gone", async () => {
    const server = mine();
    await mount(server);
    await opened(server);
    await fireEvent.press(close()!);
    server.state.member = false;
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm: Close Saturday shop" }));
    expect(await screen.findByText("This list is no longer available.")).toBeTruthy();
    expect(server.state.closed).toBe(false);
  });

  test("the next account never sees or sends the last one's waiting change", async () => {
    const server = mine();
    const { switchTo } = await mount(server);
    await opened(server);
    server.state.dropNextWrite = true;
    await renaming("Sunday shop");
    await fireEvent.press(await confirmRename());
    expect(await screen.findByText(MANAGE_MESSAGES.uncertain)).toBeTruthy();

    await switchTo("bob");
    await screen.findByRole("checkbox", { name: "Milk" });
    expect(screen.queryByText(MANAGE_MESSAGES.uncertain)).toBeNull();
    expect(screen.queryByText("Your change is waiting for an answer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send the same change again" })).toBeNull();
    expect(server.updates()).toHaveLength(1);
    expect(server.state.title).toBe("Saturday shop");
  });
});
