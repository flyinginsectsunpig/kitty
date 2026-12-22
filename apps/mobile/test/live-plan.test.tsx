import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { config } from "../src/config";
import { useLivePlan } from "../src/hooks/useLivePlan";

// The signed-in member's token, one function for the whole session as AuthProvider gives it.
jest.mock("../src/auth/AuthProvider", () => {
  const getAccessToken = async () => "token";
  return { useAuth: () => ({ getAccessToken }) };
});

/**
 * The plan hub as SignalR behaves, every step held until the test says: `open` answers a start and `fail` fails it (logged
 * as SignalR logs it); stop() during a start reports "Failed to start the HttpConnection before stop() was called." to the
 * connection's logger and refuses the start, as SignalR does. Each join waits for `answer`; `drop` loses the connection
 * (what's out is cancelled, and it's reconnecting), `back` reconnects it and `giveUp` ends SignalR's reconnecting.
 */
jest.mock("@microsoft/signalr", () => {
  const names = ["Trace", "Debug", "Information", "Warning", "Error", "Critical", "None"];
  const LogLevel: Record<string, number | string> = {};
  names.forEach((name, n) => Object.assign(LogLevel, { [name]: n, [n]: name }));
  const HubConnectionState = { Disconnected: "Disconnected", Connecting: "Connecting", Connected: "Connected", Disconnecting: "Disconnecting", Reconnecting: "Reconnecting" };
  const connections: Connection[] = [];
  class Connection {
    url = "";
    logger: { log(level: number, message: string): void } = { log: () => {} };
    state = "Disconnected";
    stops = 0;
    joins: { resolve: () => void; reject: (e: Error) => void; groupId: unknown }[] = [];
    private starting: { resolve: () => void; reject: (e: Error) => void } | null = null;
    private handlers = new Map<string, (...args: any[]) => void>();
    private reconnected: (() => void)[] = [];
    private closed: (() => void)[] = [];
    start() {
      this.state = "Connecting";
      return new Promise<void>((resolve, reject) => (this.starting = { resolve, reject }));
    }
    open() {
      this.state = "Connected";
      this.settleStart()?.resolve();
    }
    fail(why = "Failed to complete negotiation with the server: TypeError: Network request failed") {
      this.logger.log(4, `Failed to start the connection: Error: ${why}`);
      this.state = "Disconnected";
      this.settleStart()?.reject(new Error(why));
    }
    async stop() {
      this.stops += 1;
      const start = this.settleStart();
      if (start) {
        const message = "Failed to start the HttpConnection before stop() was called.";
        this.logger.log(4, message);
        this.state = "Disconnected";
        return start.reject(Object.assign(new Error(message), { name: "AbortError" }));
      }
      if (this.state === "Disconnected") return;
      this.state = "Disconnected";
      this.cancel();
      this.closed.forEach((cb) => cb());
    }
    invoke(method: string, groupId: unknown) {
      if (method !== "JoinGroup") return Promise.reject(new Error(`unexpected ${method}`));
      if (this.state !== "Connected") return Promise.reject(new Error("Cannot send data if the connection is not in the 'Connected' State."));
      return new Promise<void>((resolve, reject) => this.joins.push({ resolve, reject, groupId }));
    }
    /** Answers the `n`th join: joined, or refused by the hub (no longer a member). */
    answer(n: number, joined: boolean) {
      const join = this.joins[n]!;
      if (joined) join.resolve();
      else join.reject(new Error("An unexpected error occurred invoking 'JoinGroup' on the server. HubException: not_found"));
    }
    drop() {
      this.state = "Reconnecting";
      this.cancel();
    }
    back() {
      this.state = "Connected";
      this.reconnected.forEach((cb) => cb());
    }
    giveUp() {
      this.state = "Disconnected";
      this.closed.forEach((cb) => cb());
    }
    emit(event: string, payload: unknown) {
      this.handlers.get(event)?.(payload);
    }
    on(event: string, cb: (payload: unknown) => void) {
      this.handlers.set(event, cb);
    }
    onreconnected(cb: () => void) {
      this.reconnected.push(cb);
    }
    onclose(cb: () => void) {
      this.closed.push(cb);
    }
    private settleStart() {
      const start = this.starting;
      this.starting = null;
      return start;
    }
    private cancel() {
      this.joins.forEach((j) => j.reject(new Error("Invocation canceled due to the underlying connection being closed.")));
    }
  }
  class HubConnectionBuilder {
    private url = "";
    private logger: Connection["logger"] | null = null;
    withUrl(url: string) {
      this.url = url;
      return this;
    }
    withAutomaticReconnect() {
      return this;
    }
    configureLogging(logger: Connection["logger"]) {
      this.logger = logger;
      return this;
    }
    build() {
      const c = new Connection();
      c.url = this.url;
      if (this.logger) c.logger = this.logger;
      connections.push(c);
      return c;
    }
  }
  return { HubConnectionBuilder, HubConnectionState, LogLevel, connections };
});

type Hub = {
  url: string; state: string; stops: number; joins: { groupId: unknown }[]; logger: { log(level: number, message: string): void };
  open(): void; fail(why?: string): void; answer(n: number, joined: boolean): void; drop(): void; back(): void; giveUp(): void;
  emit(event: string, payload: unknown): void;
};
const hub = jest.requireMock("@microsoft/signalr") as { connections: Hub[] };
const network = jest.requireMock("expo-network");

const G = "11111111-1111-4111-8111-111111111111";
const H = "11111111-1111-4111-8111-111111111112";
const ABORTED = "Failed to start the HttpConnection before stop() was called.";

let errors: jest.SpyInstance;
let warnings: jest.SpyInstance;
let networkListeners: ((s: { isConnected: boolean | null; isInternetReachable: boolean | null }) => void)[];
let appListeners: ((s: AppStateStatus) => void)[];

beforeEach(() => {
  hub.connections.splice(0);
  errors = jest.spyOn(console, "error").mockImplementation(() => {});
  warnings = jest.spyOn(console, "warn").mockImplementation(() => {});
  networkListeners = [];
  network.addNetworkStateListener.mockImplementation((cb: (typeof networkListeners)[number]) => {
    networkListeners.push(cb);
    return { remove: () => void (networkListeners = networkListeners.filter((l) => l !== cb)) };
  });
  appListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, cb) => {
    appListeners.push(cb);
    return { remove: () => void (appListeners = appListeners.filter((l) => l !== cb)) };
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  network.addNetworkStateListener.mockImplementation(() => ({ remove: () => {} }));
});

/** What SignalR's logging wrote through `spy`, as its own lines: never React's. */
const lines = (spy: jest.SpyInstance) => spy.mock.calls.map((c) => String(c[0])).filter((l) => /^\[[^\]]+\] (Warning|Error|Critical): /.test(l));
const logged = () => [...lines(errors), ...lines(warnings)];

type Props = { groupId: string; enabled: boolean };
async function live(first: Props = { groupId: G, enabled: true }) {
  const onChange = jest.fn();
  const view = await renderHook((p: Props) => useLivePlan(p.groupId, onChange, p.enabled), { initialProps: first });
  return { onChange, view, status: () => view.result.current.status, latest: () => hub.connections[hub.connections.length - 1]! };
}
/** Runs a step on the hub and lets everything it set off settle. */
const step = (fn: () => void) => act(async () => fn());
const wakeNetwork = () => step(() => networkListeners.forEach((l) => l({ isConnected: true, isInternetReachable: true })));
const foreground = () => step(() => appListeners.forEach((l) => l("active")));

describe("connecting and joining", () => {
  test("connects to the plan hub, joins the group once started, says live and catches up once", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    expect(c.url).toBe(`${config.apiUrl}/hubs/plans`);
    expect(status()).toBe("connecting");
    expect(c.joins).toHaveLength(0); // never before the start is answered
    await step(() => c.open());
    expect(c.joins.map((j) => j.groupId)).toEqual([G]);
    expect(onChange).not.toHaveBeenCalled();
    await step(() => c.answer(0, true));
    expect(status()).toBe("live");
    expect(onChange.mock.calls).toEqual([[null]]);
    expect(logged()).toEqual([]);
  });

  test("PlanChanged for this group passes its version on, any case of its ID; another group's, or a malformed one, doesn't", async () => {
    const { onChange, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.answer(0, true));
    onChange.mockClear();
    await step(() => c.emit("PlanChanged", { groupId: G.toUpperCase(), version: 9 }));
    await step(() => c.emit("PlanChanged", { groupId: G }));
    await step(() => c.emit("PlanChanged", { groupId: H, version: 99 }));
    await step(() => c.emit("PlanChanged", undefined));
    await step(() => c.emit("PlanChanged", { version: 5 }));
    expect(onChange.mock.calls).toEqual([[9], [null]]);
  });

  test("with enabled false it never connects; turned off mid-start, it's stopped at once and quietly", async () => {
    const { view, status } = await live({ groupId: G, enabled: false });
    expect(hub.connections).toHaveLength(0);
    await view.rerender({ groupId: G, enabled: true });
    const c = hub.connections[0]!;
    await view.rerender({ groupId: G, enabled: false });
    await step(() => {});
    expect(c.stops).toBe(1);
    expect(c.state).toBe("Disconnected");
    expect(status()).toBe("connecting"); // nothing from the stopped connection lands
    expect(logged()).toEqual([]);
  });
});

describe("leaving promptly, without hiding failures", () => {
  test("left while still starting: stopped at once, SignalR's report of it let go, and nothing after reaches the screen", async () => {
    const { onChange, view, latest } = await live();
    const c = latest();
    await view.unmount();
    await step(() => {});
    expect(c.stops).toBe(1);
    expect(c.state).toBe("Disconnected");
    expect(logged()).toEqual([]); // the Android red screen: "Failed to start the HttpConnection before stop() was called."
    await step(() => c.emit("PlanChanged", { groupId: G, version: 9 }));
    expect(c.joins).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("left while the join is out: its cancelled answer is let go, nothing says offline and nothing catches up", async () => {
    const { onChange, view, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    expect(c.joins).toHaveLength(1);
    await view.unmount();
    await step(() => {});
    expect(c.stops).toBe(1);
    expect(status()).toBe("connecting");
    expect(onChange).not.toHaveBeenCalled();
    expect(logged()).toEqual([]);
  });

  test("left while reconnecting: stopped, and the reconnect that lands after joins nothing", async () => {
    const { onChange, view, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.answer(0, true));
    await step(() => c.drop());
    onChange.mockClear();
    await view.unmount();
    await step(() => c.back());
    expect(c.joins).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(logged()).toEqual([]);
  });

  test("a start that genuinely fails is still logged as SignalR logs it, and says offline", async () => {
    const { onChange, status, latest } = await live();
    await step(() => latest().fail());
    expect(status()).toBe("offline");
    expect(lines(errors)).toEqual([expect.stringMatching(/^\[.+\] Error: Failed to start the connection: Error: Failed to complete negotiation with the server: TypeError: Network request failed$/)]);
    expect(lines(warnings)).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("only the cancellation of its own stop is let go: the same words while it runs, and any other report, are logged", async () => {
    const { view, latest } = await live();
    const c = latest();
    await step(() => c.open());
    c.logger.log(4, ABORTED); // not this hook's stop: kept
    c.logger.log(3, "Connection disconnected with error 'Error: WebSocket closed with status code: 1006 ().'.");
    c.logger.log(2, "WebSocket connected to wss://example.test/hubs/plans."); // below warnings, as before
    await view.unmount();
    c.logger.log(4, ABORTED); // the leaving itself: let go
    c.logger.log(4, "Server returned handshake error: Handshake was canceled."); // not a cancellation of the stop: kept
    expect(lines(errors)).toEqual([
      expect.stringMatching(/\] Error: Failed to start the HttpConnection before stop\(\) was called\.$/),
      expect.stringMatching(/\] Error: Server returned handshake error: Handshake was canceled\.$/),
    ]);
    expect(lines(warnings)).toEqual([expect.stringMatching(/\] Warning: Connection disconnected with error/)]);
  });
});

describe("joins, reconnects and refusals", () => {
  test("refused by the hub (no longer a member): offline, stopped, and one catch-up so the ledger settles whether it's still theirs", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.answer(0, false));
    expect(status()).toBe("offline");
    expect(c.stops).toBe(1);
    expect(onChange.mock.calls).toEqual([[null]]);
  });

  test("a join lost with the connection is left to SignalR's reconnect: never stopped, joined again and caught up once back", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.drop()); // the first join is cancelled with the connection
    expect(c.stops).toBe(0);
    expect(status()).toBe("connecting");
    expect(onChange).not.toHaveBeenCalled();
    await step(() => c.back());
    expect(c.joins).toHaveLength(2);
    await step(() => c.answer(1, true));
    expect(status()).toBe("live");
    expect(onChange.mock.calls).toEqual([[null]]);
    expect(hub.connections).toHaveLength(1);
  });

  test("a rejoin after a reconnect catches up on what was missed; SignalR giving up says offline", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.answer(0, true));
    await step(() => c.drop());
    await step(() => c.back());
    await step(() => c.answer(1, true));
    expect(onChange.mock.calls).toEqual([[null], [null]]);
    await step(() => c.drop());
    await step(() => c.giveUp());
    expect(status()).toBe("offline");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  test("an older join's late answer never outranks the latest: a late refusal doesn't take a live connection down", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.back()); // reconnected while the first join was still out: a second join
    await step(() => c.answer(1, true));
    expect(status()).toBe("live");
    await step(() => c.answer(0, false));
    expect(status()).toBe("live");
    expect(c.stops).toBe(0);
    expect(onChange.mock.calls).toEqual([[null]]);
  });

  test("an older join's answer before the latest's settles nothing: one live, one catch-up, from the latest", async () => {
    const { onChange, status, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.back());
    await step(() => c.answer(0, true));
    expect(status()).toBe("connecting");
    expect(onChange).not.toHaveBeenCalled();
    await step(() => c.answer(1, true));
    expect(status()).toBe("live");
    expect(onChange.mock.calls).toEqual([[null]]);
  });
});

describe("switching groups", () => {
  test("rapid switches: one connection at a time, each left one stopped at once and quietly, events heard only from the current one", async () => {
    const { onChange, view, status, latest } = await live();
    await view.rerender({ groupId: H, enabled: true });
    await view.rerender({ groupId: G, enabled: true });
    expect(hub.connections).toHaveLength(3);
    const [first, second, third] = hub.connections;
    await step(() => {});
    expect([first!.stops, second!.stops, third!.stops]).toEqual([1, 1, 0]);
    expect(logged()).toEqual([]);

    await step(() => third!.open());
    await step(() => third!.answer(0, true));
    expect(status()).toBe("live");
    expect(onChange.mock.calls).toEqual([[null]]);
    await step(() => first!.emit("PlanChanged", { groupId: G, version: 8 })); // the first connection's, for this very group
    await step(() => third!.emit("PlanChanged", { groupId: H, version: 8 }));
    await step(() => third!.emit("PlanChanged", { groupId: G, version: 9 }));
    expect(onChange.mock.calls).toEqual([[null], [9]]);
    expect(latest()).toBe(third);
  });

  test("switched while the last group's join is out: its answer never says live for the new one", async () => {
    const { onChange, view, status } = await live();
    const old = hub.connections[0]!;
    await step(() => old.open());
    await view.rerender({ groupId: H, enabled: true });
    await step(() => old.answer(0, true)); // cancelled by its stop already: settles nothing
    expect(status()).toBe("connecting");
    expect(onChange).not.toHaveBeenCalled();
    const next = hub.connections[1]!;
    await step(() => next.open());
    expect(next.joins.map((j) => j.groupId)).toEqual([H]);
  });
});

describe("waking", () => {
  test("offline: the network coming back or the foreground tries a new connection, the last one stopped", async () => {
    const { status } = await live();
    await step(() => hub.connections[0]!.fail());
    expect(status()).toBe("offline");
    await wakeNetwork();
    expect(hub.connections).toHaveLength(2);
    expect(status()).toBe("connecting");
    await step(() => hub.connections[1]!.fail());
    await foreground();
    expect(hub.connections).toHaveLength(3);
    expect(hub.connections.slice(0, 2).every((c) => c.state === "Disconnected")).toBe(true);
  });

  test("live: the network coming back or the foreground only catches up, on the same connection", async () => {
    const { onChange, latest } = await live();
    const c = latest();
    await step(() => c.open());
    await step(() => c.answer(0, true));
    onChange.mockClear();
    await wakeNetwork();
    await foreground();
    expect(onChange.mock.calls).toEqual([[null], [null]]);
    expect(hub.connections).toHaveLength(1);
  });

  test("the network still down, or the app going to the background, wakes nothing", async () => {
    const { onChange } = await live();
    await step(() => hub.connections[0]!.fail());
    await step(() => networkListeners.forEach((l) => l({ isConnected: false, isInternetReachable: false })));
    await step(() => networkListeners.forEach((l) => l({ isConnected: true, isInternetReachable: false })));
    await step(() => appListeners.forEach((l) => l("background")));
    expect(hub.connections).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("once left, neither wakes it", async () => {
    const { onChange, view } = await live();
    await view.unmount();
    expect(networkListeners).toHaveLength(0);
    expect(appListeners).toHaveLength(0);
    expect(hub.connections).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("reconnect() tries again", async () => {
    const { view } = await live();
    await step(() => hub.connections[0]!.fail());
    await step(() => view.result.current.reconnect());
    expect(hub.connections).toHaveLength(2);
    expect(hub.connections[0]!.state).toBe("Disconnected");
  });
});
