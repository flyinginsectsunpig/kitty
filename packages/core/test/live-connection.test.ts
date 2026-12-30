import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { keepLive, READ_TIMEOUT_MS, RECOVERY_MS, snapshotTimeoutMs, startRead, type LiveDeps, type LiveHub } from "../src/live-connection";

/** A hub the test drives by hand: it records calls and lets the test fire the connection's events. */
class FakeHub implements LiveHub {
  started = false;
  stopped = false;
  joinResult: Promise<void> = Promise.resolve();
  failStart = false;
  private changed?: (e: { version: number; status: string }) => void;
  private reconnecting?: () => void;
  private reconnected?: () => void;
  private closed?: () => void;

  constructor(readonly token: string) {}
  start = vi.fn(async () => {
    if (this.failStart) throw new Error("unreachable");
    this.started = true;
  });
  stop = vi.fn(async () => {
    this.stopped = true;
    this.closed?.(); // SignalR reports its own stop as a close too
  });
  joinSession = vi.fn(() => this.joinResult);
  onChanged(cb: (e: { version: number; status: string }) => void) {
    this.changed = cb;
  }
  onReconnecting(cb: () => void) {
    this.reconnecting = cb;
  }
  onReconnected(cb: () => void) {
    this.reconnected = cb;
  }
  onClosed(cb: () => void) {
    this.closed = cb;
  }
  fireChanged(version: number, status = "open") {
    this.changed?.({ version, status });
  }
  fireReconnecting() {
    this.reconnecting?.();
  }
  fireReconnected() {
    this.reconnected?.();
  }
  fireClosed() {
    this.closed?.();
  }
}

function setup(tokens: (string | null)[] = ["t1", "t2", "t3"], failStarts = 0, join: Promise<void> = Promise.resolve(), fetchToken?: LiveDeps["fetchToken"]) {
  const hubs: FakeHub[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const changed = vi.fn();
  const resync = vi.fn<LiveDeps["onResync"]>();
  const interrupted = vi.fn();
  const view = { watching: true };
  let next = 0;
  const stop = keepLive({
    fetchToken: fetchToken ?? vi.fn(async () => tokens[next++] ?? null),
    createHub: (token) => {
      const hub = new FakeHub(token);
      hub.failStart = hubs.length < failStarts;
      hub.joinResult = join;
      hubs.push(hub);
      return hub;
    },
    onChanged: changed,
    onResync: resync,
    onInterrupted: interrupted,
    isWatching: () => view.watching,
    schedule: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return () => {
        if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
      };
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const runTimers = async () => {
    for (const t of timers.splice(0)) t.fn();
    await settle();
  };
  /** Runs only the timers set for `ms`. */
  const fire = async (ms: number) => {
    const due = timers.filter((t) => t.ms === ms);
    for (const t of due) timers.splice(timers.indexOf(t), 1);
    for (const t of due) t.fn();
    await settle();
  };
  /** The waits set, besides the recovery turn that is always there. */
  const waits = () => timers.map((t) => t.ms).filter((ms) => ms !== RECOVERY_MS);
  return { hubs, timers, changed, resync, interrupted, view, stop, settle, runTimers, fire, waits };
}

describe("keepLive", () => {
  test("connects with a listen token, joins the bill and re-fetches once", async () => {
    const { hubs, resync, settle } = setup();
    await settle();
    expect(hubs).toHaveLength(1);
    expect(hubs[0]!.token).toBe("t1");
    expect(hubs[0]!.joinSession).toHaveBeenCalledOnce();
    expect(resync.mock.calls).toEqual([["joined"]]);
  });

  test("passes change announcements on", async () => {
    const { hubs, changed, settle } = setup();
    await settle();
    hubs[0]!.fireChanged(7, "locked");
    expect(changed).toHaveBeenCalledWith({ version: 7, status: "locked" });
  });

  test("re-fetches after an automatic reconnect that the server accepts", async () => {
    const { hubs, resync, settle } = setup();
    await settle();
    hubs[0]!.fireReconnected();
    await settle();
    expect(resync.mock.calls).toEqual([["joined"], ["joined"]]);
    expect(hubs).toHaveLength(1);
  });

  test("starts over with a fresh token when the server rejects the old one after a reconnect", async () => {
    // e.g. the ledger restarted and no longer accepts the token the connection was opened with
    const { hubs, waits, settle, runTimers } = setup();
    await settle();
    hubs[0]!.joinResult = Promise.reject(new Error("not allowed"));
    hubs[0]!.fireReconnected();
    await settle();

    expect(hubs[0]!.stopped).toBe(true);
    expect(waits()).toEqual([1000]);
    await runTimers();
    expect(hubs).toHaveLength(2);
    expect(hubs[1]!.token).toBe("t2");
    expect(hubs[1]!.joinSession).toHaveBeenCalledOnce();
  });

  test("starts over with a fresh token when the connection closes for good", async () => {
    const { hubs, waits, settle, runTimers } = setup();
    await settle();
    hubs[0]!.fireClosed();
    expect(waits()).toEqual([1000]);
    await runTimers();
    expect(hubs).toHaveLength(2);
    expect(hubs[1]!.token).toBe("t2");
  });

  test("backs off while connecting keeps failing, and resets once connected", async () => {
    const { hubs, waits, settle, runTimers } = setup(["t1", "t2", "t3", "t4"], 2);
    await settle();
    expect(waits()).toEqual([1000]);
    await runTimers();
    expect(waits()).toEqual([2000]);
    await runTimers();
    expect(hubs[2]!.started).toBe(true);

    hubs[2]!.fireClosed();
    expect(waits()).toEqual([1000]);
  });

  test("a token request that hangs is given up and tried again, and its late answer is ignored", async () => {
    const asked: { signal: AbortSignal; answer: (token: string) => void }[] = [];
    const { hubs, waits, settle, fire } = setup([], 0, undefined, (signal) => new Promise((answer) => asked.push({ signal, answer })));
    await settle();
    expect(waits()).toEqual([READ_TIMEOUT_MS]);
    await fire(READ_TIMEOUT_MS);
    expect(asked[0]!.signal.aborted).toBe(true);
    expect(waits()).toEqual([1000]);
    asked[0]!.answer("late");
    await settle();
    expect(hubs).toHaveLength(0);
    await fire(1000);
    asked[1]!.answer("t2");
    await settle();
    expect(hubs.map((h) => h.token)).toEqual(["t2"]);
    expect(waits()).toEqual([]);
  });

  test("a token request gets no longer, however many ran out of time", async () => {
    const { waits, settle, fire } = setup([], 0, undefined, () => new Promise(() => {}));
    await settle();
    for (const backOff of [1000, 2000, 4000]) {
      expect(waits()).toEqual([8_000]);
      await fire(8_000);
      expect(waits()).toEqual([backOff]);
      await fire(backOff);
    }
    expect(waits()).toEqual([8_000]);
  });

  test("stopping while the token is on its way drops the request and connects to nothing", async () => {
    let signal!: AbortSignal;
    let answer!: (token: string) => void;
    const { hubs, timers, stop, settle } = setup([], 0, undefined, (s) => new Promise((r) => ((signal = s), (answer = r))));
    await settle();
    stop();
    expect(signal.aborted).toBe(true);
    answer("late");
    await settle();
    expect(hubs).toHaveLength(0);
    expect(timers).toHaveLength(0);
  });

  test("with no listen token (access ended) it re-fetches once and stops trying", async () => {
    const { hubs, timers, resync, settle } = setup([null]);
    await settle();
    expect(hubs).toHaveLength(0);
    expect(timers).toHaveLength(0);
    expect(resync).toHaveBeenCalledOnce();
  });

  test("stopping closes the connection without starting over", async () => {
    const { hubs, timers, stop, settle } = setup();
    await settle();
    stop();
    await settle();
    expect(hubs[0]!.stopped).toBe(true);
    expect(timers).toHaveLength(0);
  });

  test("after a reconnect it re-fetches only once it has joined again, so nothing falls between the two", async () => {
    const { hubs, resync, settle } = setup();
    await settle();
    let joined!: () => void;
    hubs[0]!.joinResult = new Promise((r) => (joined = r));
    hubs[0]!.fireReconnected();
    await settle();
    expect(resync).toHaveBeenCalledOnce();
    joined();
    await settle();
    expect(resync).toHaveBeenCalledTimes(2);
  });
});

describe("keepLive: an announcement that never arrives", () => {
  test("re-fetches at a low rate while the connection stays open", async () => {
    const { hubs, timers, resync, settle, runTimers } = setup();
    await settle();
    expect(timers.map((t) => t.ms)).toEqual([RECOVERY_MS]);
    await runTimers();
    await runTimers();
    expect(resync.mock.calls).toEqual([["joined"], ["check"], ["check"]]); // on connecting, then once a turn
    expect(timers).toHaveLength(1);
    expect(hubs).toHaveLength(1);
    expect(hubs[0]!.stopped).toBe(false);
  });

  test("asks for nothing while nobody is looking, and carries on when they are", async () => {
    const { resync, view, settle, runTimers } = setup();
    await settle();
    view.watching = false;
    await runTimers();
    expect(resync).toHaveBeenCalledOnce();
    view.watching = true;
    await runTimers();
    expect(resync).toHaveBeenCalledTimes(2);
  });

  test("a replaced connection leaves no second timer behind", async () => {
    const { hubs, timers, settle, runTimers } = setup();
    await settle();
    hubs[0]!.fireClosed();
    await runTimers();
    expect(hubs).toHaveLength(2);
    expect(timers.map((t) => t.ms)).toEqual([RECOVERY_MS]);
  });

  test("re-fetches while the first connection is still being made, and joining adds no second timer", async () => {
    let joined!: () => void;
    const { timers, resync, view, settle, fire } = setup(["t1"], 0, new Promise((r) => (joined = r)));
    await settle();
    await fire(RECOVERY_MS);
    expect(resync.mock.calls).toEqual([["check"]]);
    view.watching = false;
    await fire(RECOVERY_MS);
    expect(resync).toHaveBeenCalledOnce();
    joined();
    await settle();
    expect(resync.mock.calls).toEqual([["check"], ["joined"]]);
    expect(timers.map((t) => t.ms)).toEqual([RECOVERY_MS]);
  });

  test("keeps re-fetching while connecting keeps failing", async () => {
    const { timers, resync, settle, fire } = setup(["t1", "t2"], 2);
    await settle();
    await fire(RECOVERY_MS);
    await fire(1000);
    await fire(RECOVERY_MS);
    expect(resync.mock.calls).toEqual([["check"], ["check"]]);
    expect(timers.map((t) => t.ms).sort()).toEqual([2000, RECOVERY_MS]);
  });

  test.each(["stopped", "closed"])("a connection %s while joining never counts as joined", async (how) => {
    let joined!: () => void;
    const { hubs, timers, resync, stop, settle } = setup(["t1"], 0, new Promise((r) => (joined = r)));
    await settle();
    expect(hubs[0]!.joinSession).toHaveBeenCalledOnce();
    if (how === "stopped") stop();
    else hubs[0]!.fireClosed();
    joined();
    await settle();
    expect(resync).not.toHaveBeenCalled();
    expect(timers.map((t) => t.ms)).toEqual(how === "stopped" ? [] : [RECOVERY_MS, 1000]); // closed: the next try too
  });
});

describe("keepLive: saying the connection was lost", () => {
  test("not while it connects and joins as it should", async () => {
    const { interrupted, settle } = setup();
    await settle();
    expect(interrupted).not.toHaveBeenCalled();
  });

  test("at once when it drops, before it's back, and without a second connection", async () => {
    const { hubs, resync, interrupted, settle } = setup();
    await settle();
    hubs[0]!.fireReconnecting();
    expect(interrupted).toHaveBeenCalledOnce();
    expect(resync).toHaveBeenCalledOnce();
    hubs[0]!.fireReconnected();
    await settle();
    expect(resync.mock.calls).toEqual([["joined"], ["joined"]]);
    expect(interrupted).toHaveBeenCalledOnce();
    expect(hubs).toHaveLength(1);
  });

  test("when it closes for good, once", async () => {
    const { hubs, interrupted, settle } = setup();
    await settle();
    hubs[0]!.fireClosed(); // which stops the hub, and that reports a close too
    await settle();
    expect(interrupted).toHaveBeenCalledOnce();
  });

  test("when the server doesn't accept it back", async () => {
    const { hubs, interrupted, settle } = setup();
    await settle();
    hubs[0]!.joinResult = Promise.reject(new Error("not allowed"));
    hubs[0]!.fireReconnected();
    await settle();
    expect(interrupted).toHaveBeenCalledOnce();
  });

  test("each time it can't be made", async () => {
    const { interrupted, settle, fire } = setup(["t1", "t2", "t3"], 2);
    await settle();
    expect(interrupted).toHaveBeenCalledTimes(1);
    await fire(1000);
    expect(interrupted).toHaveBeenCalledTimes(2);
    await fire(2000); // this one works
    expect(interrupted).toHaveBeenCalledTimes(2);
  });

  test("when there's no answer about the token, but not when access has ended", async () => {
    const failed = setup([], 0, undefined, async () => Promise.reject(new Error("offline")));
    await failed.settle();
    expect(failed.interrupted).toHaveBeenCalledOnce();
    const ended = setup([null]);
    await ended.settle();
    expect(ended.interrupted).not.toHaveBeenCalled();
  });

  test("never about a connection that was replaced", async () => {
    const { hubs, interrupted, settle, fire } = setup();
    await settle();
    hubs[0]!.fireClosed();
    await fire(1000);
    expect(hubs).toHaveLength(2);
    hubs[0]!.fireReconnecting();
    hubs[0]!.fireClosed();
    expect(interrupted).toHaveBeenCalledOnce();
  });

  test("never once stopped", async () => {
    const { hubs, interrupted, stop, settle } = setup();
    await settle();
    stop();
    hubs[0]!.fireReconnecting();
    hubs[0]!.fireClosed();
    await settle();
    expect(interrupted).not.toHaveBeenCalled();
  });
});

test("a read of the bill gets longer after one ran out of time, up to a cap", () =>
  expect([0, 1, 2, 3, 500].map(snapshotTimeoutMs)).toEqual([8_000, 20_000, 30_000, 30_000, 30_000]));

describe("startRead", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function begin(timeoutMs?: number) {
    let signal!: AbortSignal;
    let answer!: (value: string) => void;
    let fail!: (error: Error) => void;
    const done = vi.fn();
    const failed = vi.fn();
    const cancel = startRead(
      (s) => {
        signal = s;
        return new Promise<string>((resolve, reject) => ((answer = resolve), (fail = reject)));
      },
      (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      done,
      failed,
      timeoutMs,
    );
    return { signal, answer, fail, done, failed, cancel, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  }

  test("a slow answer within the limit counts, and leaves no timer", async () => {
    const { signal, answer, done, failed, wait } = begin();
    await wait(READ_TIMEOUT_MS - 1);
    answer("bill");
    await wait(0);
    expect(done.mock.calls).toEqual([["bill"]]);
    expect(vi.getTimerCount()).toBe(0);
    await wait(READ_TIMEOUT_MS);
    expect(failed).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
  });

  test.each(["answers", "fails"])("one that hangs is aborted and fails once, even if it %s later", async (how) => {
    const { signal, answer, fail, done, failed, wait } = begin();
    await wait(READ_TIMEOUT_MS);
    expect(signal.aborted).toBe(true);
    expect(failed).toHaveBeenCalledOnce();
    if (how === "answers") answer("late");
    else fail(new Error("aborted"));
    await wait(0);
    expect(done).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();
  });

  test("one given longer is aborted only then, and says it ran out of time", async () => {
    const { signal, failed, wait } = begin(20_000);
    await wait(19_999);
    expect(signal.aborted).toBe(false);
    await wait(1);
    expect(signal.aborted).toBe(true);
    expect(failed.mock.calls).toEqual([[expect.any(Error), true]]);
  });

  test("one that fails says so, and leaves no timer", async () => {
    const { fail, failed, wait } = begin();
    const offline = new Error("offline");
    fail(offline);
    await wait(0);
    expect(failed.mock.calls).toEqual([[offline, false]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a cancelled one is aborted and says nothing", async () => {
    const { signal, answer, done, failed, cancel, wait } = begin();
    cancel();
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    answer("late");
    await wait(READ_TIMEOUT_MS);
    expect(done).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });
});
