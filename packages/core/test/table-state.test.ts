import { describe, expect, test } from "vitest";
import {
  connectionStatus,
  hasEnded,
  initialTableState,
  myShare,
  needsRefresh,
  retryDelayMs,
  tableReducer,
  tipToMinor,
  type TableEvent,
  type TableSession,
  type TableState,
} from "../src/table-state";

const bill = (version: number, extra: object = {}) =>
  ({
    id: "s1",
    version,
    status: "open",
    currency: "ZAR",
    viewer: { kind: "member", id: "me" },
    items: [],
    charges: [],
    guests: [],
    preview: [],
    ...extra,
  }) as unknown as TableSession;

const changed = (version: number, status = "open"): TableEvent => ({ type: "changed", version, status });
const run = (state: TableState, ...events: TableEvent[]) => events.reduce(tableReducer, state);
const start = (version = 5) => initialTableState(bill(version));

describe("tableReducer: keeping up with the table", () => {
  test("a newer version needs a re-fetch", () => expect(needsRefresh(run(start(), changed(6)))).toBe(true));

  test("an event for a version we already have is ignored", () => {
    const state = start();
    expect(tableReducer(state, changed(5))).toBe(state);
    expect(tableReducer(state, changed(3))).toBe(state);
  });

  test("reconnect triggers refetch even with no newer version", () =>
    expect(needsRefresh(run(start(), { type: "reconnected" }))).toBe(true));

  test("a loaded session replaces the view and settles", () => {
    const next = run(start(), changed(6), { type: "loaded", session: bill(6) });
    expect(next.session.version).toBe(6);
    expect(needsRefresh(next)).toBe(false);
  });

  test("two quick changes: loading the first still leaves the second to fetch", () => {
    const afterFirstLoad = run(start(), changed(6), changed(7), { type: "loaded", session: bill(6) });
    expect(needsRefresh(afterFirstLoad)).toBe(true);
    expect(needsRefresh(run(afterFirstLoad, { type: "loaded", session: bill(7) }))).toBe(false);
  });

  test("an older response arriving late never rolls the view back", () => {
    const state = initialTableState(bill(9));
    expect(tableReducer(state, { type: "loaded", session: bill(8) })).toBe(state);
  });

  test("a failed re-fetch is retried, and a successful load resets the attempts", () => {
    const failedTwice = run(start(), changed(6), { type: "failed" }, { type: "failed" });
    expect(failedTwice.attempt).toBe(2);
    expect(needsRefresh(failedTwice)).toBe(true);
    expect(run(failedTwice, { type: "loaded", session: bill(6) }).attempt).toBe(0);
  });

  test("a read overtaken by an announcement is asked again, with a new attempt to start it", () => {
    // The read left before the change and came back after its announcement: nothing else would start another.
    const overtaken = run(start(), { type: "reconnected" }, changed(6), { type: "loaded", session: bill(5) });
    expect(needsRefresh(overtaken)).toBe(true);
    expect(overtaken.attempt).toBe(1);
    const caughtUp = run(overtaken, { type: "loaded", session: bill(6) });
    expect(needsRefresh(caughtUp)).toBe(false);
    expect(caughtUp.attempt).toBe(0);
  });

  test("an older answer to a forced re-fetch doesn't count as one", () => {
    const state = run(start(), { type: "reconnected" }, { type: "loaded", session: bill(4) });
    expect(state.session.version).toBe(5);
    expect(needsRefresh(state)).toBe(true);
    expect(state.attempt).toBe(1);
  });

  test("a re-fetch that finds nothing new settles", () => {
    const state = run(start(), { type: "reconnected" }, { type: "loaded", session: bill(5) });
    expect(needsRefresh(state)).toBe(false);
    expect(state.attempt).toBe(0);
  });

  test("asking for a re-fetch while one is already wanted changes nothing", () => {
    const state = run(start(), { type: "reconnected" });
    expect(tableReducer(state, { type: "reconnected" })).toBe(state);
  });
});

describe("tableReducer: joining asks for a read started since", () => {
  const joined: TableEvent = { type: "joined" };
  const answer = (version: number, joins: number, extra: object = {}): TableEvent => ({ type: "loaded", session: bill(version, extra), joins });

  test("one that left before the join doesn't count, though what it brings is shown", () => {
    const state = run(start(), { type: "reconnected" }, joined, answer(6, 0));
    expect(state.session.version).toBe(6);
    expect(needsRefresh(state)).toBe(true);
    expect(needsRefresh(run(state, answer(6, 1)))).toBe(false);
  });

  test("each join asks again", () => {
    const state = run(start(), joined, joined, answer(5, 1));
    expect(needsRefresh(state)).toBe(true);
    expect(needsRefresh(run(state, answer(5, 2)))).toBe(false);
  });

  test("the bill from the viewer's own action doesn't stand in for it", () => {
    const state = run(start(), joined, { type: "loaded", session: bill(6) });
    expect(state.session.version).toBe(6);
    expect(needsRefresh(state)).toBe(true);
  });

  test("an answer older than what we hold doesn't count either", () => {
    const state = run(start(), joined, answer(4, 1));
    expect(state.session.version).toBe(5);
    expect(state.attempt).toBe(1);
    expect(needsRefresh(state)).toBe(true);
  });

  test("it's asked for at once, however long the last tries were backing off", () =>
    expect(run(start(), changed(6), { type: "failed" }, { type: "failed" }, joined).attempt).toBe(0));

  test("a check while that read is wanted changes nothing that would start another", () => {
    const state = run(start(), joined);
    const next = run(state, { type: "reconnected" });
    expect([next.joins, next.attempt, next.session]).toEqual([state.joins, state.attempt, state.session]);
    expect(needsRefresh(run(next, answer(5, 1)))).toBe(false);
  });

  test("a bill that has ended has nothing left to read", () =>
    expect(needsRefresh(run(start(), joined, { type: "loaded", session: bill(6, { status: "confirmed" }) }))).toBe(false));

  test("a closed table stays closed", () => {
    const closed = run(start(), { type: "gone" });
    expect(tableReducer(closed, joined)).toBe(closed);
  });
});

describe("tableReducer: counting the reads that ran out of time", () => {
  const timedOut: TableEvent = { type: "failed", timedOut: true };
  const joined: TableEvent = { type: "joined" };
  const answer = (version: number, joins: number): TableEvent => ({ type: "loaded", session: bill(version), joins });
  const slow = run(start(), joined, changed(6), timedOut);

  test("each one counts, and backs off like any other failure", () => {
    expect([slow.timeouts, slow.attempt]).toEqual([1, 1]);
    expect(run(slow, timedOut).timeouts).toBe(2);
  });

  test("another failure doesn't count, nor does it clear the count", () => {
    expect(run(start(), changed(6), { type: "failed" }, { type: "failed" }).timeouts).toBe(0);
    expect(run(slow, { type: "failed" }).timeouts).toBe(1);
  });

  test.each([[6, "newer"], [7, "newer than announced"]])("a fresh answer clears it (version %i, %s)", (version) =>
    expect(run(slow, answer(version, 1)).timeouts).toBe(0));

  test("so does one that finds nothing new", () =>
    expect(run(start(), { type: "reconnected" }, timedOut, answer(5, 0)).timeouts).toBe(0));

  test.each<[string, TableEvent]>([
    ["an announcement", changed(7)],
    ["a check", { type: "reconnected" }],
    ["joining again", joined],
    ["the viewer's own action", { type: "loaded", session: bill(6) }],
    ["an answer older than what we hold", answer(4, 1)],
    ["an answer that lacks the announced change", answer(5, 1)],
    ["an answer from before the join", answer(6, 0)],
  ])("%s doesn't", (_, event) => expect(run(slow, event).timeouts).toBe(1));
});

describe("connectionStatus", () => {
  const joined: TableEvent = { type: "joined" };
  const lost: TableEvent = { type: "interrupted" };
  const check: TableEvent = { type: "reconnected" };
  const failed: TableEvent = { type: "failed" };
  const answer = (version: number, joins: number): TableEvent => ({ type: "loaded", session: bill(version), joins });
  const says = (...events: TableEvent[]) => connectionStatus(run(start(), ...events), false);
  /** The same, when a re-fetch has been wanted for a while. */
  const saysLate = (...events: TableEvent[]) => connectionStatus(run(start(), ...events), true);
  const upToDate = [joined, answer(5, 1)];

  test("live only once it has joined and a read started since was answered", () => {
    expect(says()).toBe("updating");
    expect(says(joined)).toBe("updating");
    expect(says(joined, answer(6, 0))).toBe("updating"); // left before the join
    expect(says(joined, { type: "loaded", session: bill(6) })).toBe("updating"); // the viewer's own action
    expect(says(...upToDate)).toBe("live");
  });

  test("a routine re-fetch goes unmentioned unless it's slow", () => {
    expect(says(...upToDate, check)).toBe("live");
    expect(says(...upToDate, changed(6))).toBe("live");
    expect(saysLate(...upToDate, check)).toBe("updating");
    expect(says(...upToDate, check, answer(5, 1))).toBe("live");
  });

  test("so does one that failed, until it has gone on for a while", () => {
    expect(says(...upToDate, check, failed)).toBe("live");
    expect(saysLate(...upToDate, check, failed)).toBe("interrupted");
    expect(says(...upToDate, check, failed, answer(5, 1))).toBe("live");
  });

  test("a lost connection shows at once, and live only after joining again and a fresh read", () => {
    expect(says(...upToDate, lost)).toBe("interrupted");
    expect(says(...upToDate, lost, joined)).toBe("updating");
    expect(says(...upToDate, lost, joined, answer(6, 1))).toBe("updating"); // left before it was back
    expect(says(...upToDate, lost, joined, answer(6, 2))).toBe("live");
  });

  test("re-fetches that get through without a live connection aren't called live, nor interrupted", () => {
    expect(says(...upToDate, lost, check, answer(6, 1))).toBe("polling");
    expect(says(check, answer(6, 0))).toBe("polling"); // still connecting for the first time
    expect(says(check, answer(6, 0), lost)).toBe("polling");
    expect(says(...upToDate, lost, { type: "loaded", session: bill(6) })).toBe("interrupted"); // the viewer's own action isn't one
  });

  test("trying the connection again and again doesn't change what it says", () => {
    const polling = run(start(), ...upToDate, lost, check, answer(6, 1));
    expect(tableReducer(polling, lost)).toBe(polling);
  });

  test("when those stop getting through too, it's interrupted", () => {
    const polling = [...upToDate, lost, check, answer(6, 1)];
    expect(says(...polling, check, failed)).toBe("polling");
    expect(saysLate(...polling, check, failed)).toBe("interrupted");
    expect(says(...polling, check, failed, answer(6, 1))).toBe("polling");
  });

  test("nothing once the bill has ended or can't be seen", () => {
    expect(says(...upToDate, { type: "loaded", session: bill(6, { status: "confirmed" }) })).toBeNull();
    expect(says(...upToDate, { type: "loaded", session: bill(6, { status: "cancelled" }) })).toBeNull();
    expect(says(...upToDate, lost, { type: "gone" })).toBeNull();
    const closed = run(start(), { type: "gone" });
    expect(tableReducer(closed, lost)).toBe(closed);
  });
});

describe("hasEnded", () => {
  test.each([["open", false], ["locked", false], ["confirmed", true], ["cancelled", true]])("a bill that is %s: %s", (status, ended) =>
    expect(hasEnded(initialTableState(bill(5, { status })))).toBe(ended));
  test("a bill this viewer can no longer see", () => expect(hasEnded(run(start(), { type: "gone" }))).toBe(true));
});

describe("tableReducer: when a guest's access ends", () => {
  test("after a confirm event the table closes as confirmed, and the last view is final", () => {
    const state = run(start(), changed(6, "confirmed"), { type: "gone" });
    expect(state.closed).toEqual({ how: "confirmed", finalKnown: true });
    expect(needsRefresh(state)).toBe(false);
  });

  test("if we were behind when it was confirmed, the last view is not claimed to be final", () => {
    const state = run(start(), changed(6), changed(7, "confirmed"), { type: "gone" });
    expect(state.closed).toEqual({ how: "confirmed", finalKnown: false });
  });

  test("a cancelled bill closes as cancelled", () =>
    expect(run(start(), changed(6, "cancelled"), { type: "gone" }).closed).toEqual({ how: "cancelled", finalKnown: false }));

  test("losing access with no event to explain it is an unknown closure", () =>
    expect(run(start(), { type: "reconnected" }, { type: "gone" }).closed).toEqual({ how: "unknown", finalKnown: false }));

  test("a closed table ignores everything afterwards", () => {
    const closed = run(start(), changed(6, "confirmed"), { type: "gone" });
    expect(tableReducer(closed, changed(7))).toBe(closed);
    expect(tableReducer(closed, { type: "reconnected" })).toBe(closed);
  });
});

describe("retryDelayMs", () => {
  test("backs off from one second", () => expect([0, 1, 2, 3].map(retryDelayMs)).toEqual([1000, 2000, 4000, 8000]));
  test("is capped and never gives up", () => {
    expect(retryDelayMs(4)).toBe(15000);
    expect(retryDelayMs(500)).toBe(15000);
  });
});

describe("myShare", () => {
  const me = { kind: "member", id: "me", displayName: "Me" };
  const sam = { kind: "member", id: "sam", displayName: "Sam" };
  const item = (id: string, lineTotalMinor: number, claimants: object[]) => ({ id, description: id, quantity: 1, lineTotalMinor, claimants });

  test("while open, counts only what I tapped plus the tip on it", () => {
    const session = bill(1, {
      items: [item("cokes", 8000, [me]), item("pizza", 12000, [])],
      charges: [{ id: "tip", kind: "tip", amountMinor: 2000 }],
      // The server's "if confirmed now" preview would give me the whole bill:
      preview: [{ kind: "member", id: "me", displayName: "Me", amountMinor: 22000 }],
    });
    expect(myShare(session)).toEqual({ minor: 8800, unclaimedMinor: 13200, final: false });
  });

  test("a shared item is split between the people who tapped it", () => {
    const session = bill(1, { items: [item("bread", 6000, [me, sam])] });
    expect(myShare(session)).toEqual({ minor: 3000, unclaimedMinor: 0, final: false });
  });

  test("when every item is free, the extras are shared equally by whoever tapped (as the server splits them)", () => {
    const session = bill(1, {
      items: [item("water", 0, [me]), item("bread", 0, [sam])],
      charges: [{ id: "delivery", kind: "delivery", amountMinor: 3000 }],
    });
    expect(myShare(session)).toEqual({ minor: 1500, unclaimedMinor: 0, final: false });
  });

  test("nothing tapped yet is zero, with everything still unclaimed", () => {
    const session = bill(1, { items: [item("pizza", 12000, [])], charges: [{ id: "tip", kind: "tip", amountMinor: 1200 }] });
    expect(myShare(session)).toEqual({ minor: 0, unclaimedMinor: 13200, final: false });
  });

  test("once the bill is locked, the server's split is the answer", () => {
    const session = bill(1, {
      status: "locked",
      items: [item("cokes", 8000, [me]), item("pizza", 12000, [])],
      preview: [{ kind: "member", id: "me", displayName: "Me", amountMinor: 20000 }],
    });
    expect(myShare(session)).toEqual({ minor: 20000, unclaimedMinor: 0, final: true });
  });

  test("someone who claimed nothing owes nothing on a locked bill", () => {
    const session = bill(1, { status: "locked", items: [item("cokes", 8000, [sam])], preview: [{ kind: "member", id: "sam", displayName: "Sam", amountMinor: 8000 }] });
    expect(myShare(session)).toEqual({ minor: 0, unclaimedMinor: 0, final: true });
  });
});

describe("tipToMinor", () => {
  test("an amount is parsed as money", () => expect(tipToMinor("25,50", "amount", 30000, "ZAR")).toBe(2550));
  test("a percentage of the items total, floored", () => expect(tipToMinor("10", "percent", 23050, "ZAR")).toBe(2305));
  test("fractional percentages work", () => expect(tipToMinor("12.5", "percent", 10000, "ZAR")).toBe(1250));
  test("empty means no tip", () => expect(tipToMinor("", "percent", 10000, "ZAR")).toBe(0));
  test("garbage is rejected", () => {
    expect(tipToMinor("lots", "amount", 10000, "ZAR")).toBeNull();
    expect(tipToMinor("150", "percent", 10000, "ZAR")).toBeNull();
  });
});
