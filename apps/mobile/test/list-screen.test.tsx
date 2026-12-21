import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
import { config } from "../src/config";
import { LedgerProvider } from "../src/ledger";
import { readCache, writeCache } from "../src/offline/cache";
import { listCacheName } from "../src/offline/listTicks";
import { OfflineProvider } from "../src/offline/OfflineProvider";
import { readJson, writeJson } from "../src/offline/storage";
import { ListScreen } from "../src/plans/ListScreen";
import { MESSAGES } from "../src/plans/listCheckoutModel";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

// The plan hub, recording each connection's URL, options (the bearer token factory), joins and handlers.
jest.mock("@microsoft/signalr", () => {
  const settings = { refuseJoin: false };
  const connections: any[] = [];
  class Connection {
    url = "";
    options: any = null;
    stopped = false;
    invoked: { method: string; args: unknown[] }[] = [];
    handlers = new Map<string, (...args: any[]) => void>();
    reconnected: (() => void)[] = [];
    async start() {}
    async stop() {
      this.stopped = true;
    }
    async invoke(method: string, ...args: unknown[]) {
      this.invoked.push({ method, args });
      if (settings.refuseJoin) throw new Error("not_found");
    }
    on(event: string, cb: (...args: any[]) => void) {
      this.handlers.set(event, cb);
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
    withUrl(url: string, options: unknown) {
      this.url = url;
      this.options = options;
      return this;
    }
    withAutomaticReconnect() {
      return this;
    }
    configureLogging() {
      return this;
    }
    build() {
      const c = new Connection();
      c.url = this.url;
      c.options = this.options;
      connections.push(c);
      return c;
    }
  }
  return { HubConnectionBuilder, LogLevel: { Warning: 3 }, connections, settings };
});

const hub = jest.requireMock("@microsoft/signalr") as {
  connections: { url: string; options: { accessTokenFactory: () => Promise<string> }; stopped: boolean; invoked: { method: string; args: unknown[] }[];
    reconnected: (() => void)[]; emit(event: string, payload: unknown): void }[];
  settings: { refuseJoin: boolean };
};
const network = jest.requireMock("expo-network");
let networkListeners: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void)[] = [];

beforeEach(() => {
  hub.connections.splice(0);
  hub.settings.refuseJoin = false;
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
 * the app reads a write's reply: what it does with the reply follows within that turn.
 */
function listServer(items: { id: string; text: string; ticked?: boolean }[] = [{ id: MILK, text: "Milk" }, { id: EGGS, text: "Eggs", ticked: true }]) {
  const state = {
    version: 7,
    down: false,
    member: true,
    tickConflict: false,
    dropNextWrite: false,
    hold: null as Promise<void> | null,
    holdWrites: null as Promise<void> | null,
    answered: 0,
    gets: [] as (() => Promise<Response>)[],
    /** Other plans in the group, beside the list, as the checkout reads them. */
    plans: [] as Record<string, unknown>[],
    items: items.map((it, n): Item => ({ id: it.id, text: it.text, quantity: 1, estimatedPriceMinor: 2999, addedById: ME, position: n, ticked: it.ticked ?? false })),
  };
  const detail = () => ({
    version: state.version, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], items: state.items.map((i) => ({ ...i })),
    plan: { id: P, kind: "list", title: "Saturday shop", category: "groceries", targetMinor: null, usedMinor: 0, remainingMinor: null, dueOn: null,
      monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
      askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null },
  });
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
    [`POST ${base}/items`]: write((body) => state.items.push({ id: body.id, text: body.text, quantity: null, estimatedPriceMinor: null, addedById: ME,
      position: state.items.length, ticked: false })),
    [`PUT ${base}/items/order`]: write((body) => {
      state.items = (body.itemIds as string[]).map((id, position) => ({ ...state.items.find((i) => i.id === id)!, position }));
    }),
    // Done shopping: the group and its plans as the checkout reads them, and the checkout taking the ticked items off.
    [`GET /groups/${G}`]: async () => reach() ?? json(200, {
      id: G, name: "Flat 4", baseCurrency: "ZAR", colour: null, kind: "standard", coordinatorMemberId: null,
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
  return { ...ledger, state, detail, gets: () => ledger.calls.filter((c) => c.method === "GET").length };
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
    expect((await readCache<typeof cachedMilk>("alice", listCacheName(G, P)))?.data.version).toBe(7);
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
