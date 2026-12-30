import type { ExpenseWriteDto } from "@kitty/api-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, screen, waitFor } from "expo-router/testing-library";
import GroupLayout from "../src/app/(app)/groups/[id]/_layout";
import Overview from "../src/app/(app)/groups/[id]/index";
import { subjectOf } from "../src/auth/AuthProvider";
import { makeLedgerClient } from "../src/ledger";
import { enqueue, listQueue } from "../src/offline/queue";
import { syncQueue } from "../src/offline/sync";
import { fakeLedger, json } from "./support/fake-ledger";
import { G, groupRoutes, ME, SAM } from "./support/group";
import { renderApp } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

const PATH = `/groups/${G}/expenses`;
const body = (id: string) => ({ id, description: id, category: "food", currency: "ZAR", amountMinor: 1000, occurredOn: "2026-11-30",
  payers: [{ memberId: ME, amountMinor: 1000 }], split: { method: "equal", participants: [{ memberId: ME, value: null }] }, version: null }) as ExpenseWriteDto;
const queue = (id: string) => enqueue("test-user", { id, groupId: G, groupName: "Flat 4B", idempotencyKey: `k-${id}`, body: body(id) });

afterEach(() => jest.restoreAllMocks());

describe("answers that mean 'later', not 'refused', keep the expense waiting (review: Important 1)", () => {
  const cases: [string, () => Response][] = [
    ["409 request_in_progress (the first save is still running)", () => json(409, { code: "request_in_progress" })],
    ["429 rate_limited (more than 60 writes a minute after a long trip)", () => json(429, { code: "rate_limited" })],
    ["401 (a token the server no longer accepts)", () => json(401, { code: "unauthorized" })],
    ["408 request timeout", () => json(408, {})],
    ["a 4xx that isn't a ledger answer (a proxy page during a deploy)", () => new Response("<html>bad gateway</html>", { status: 404 })],
  ];
  it.each(cases)("%s", async (_name, answer) => {
    await queue("e1");
    await queue("e2");
    const { client, calls } = fakeLedger({ [`POST ${PATH}`]: async () => answer() });
    const result = await syncQueue("test-user", client);
    expect(result).toEqual({ sent: 0, failed: 0, stoppedOnNetwork: true });
    expect((await listQueue("test-user")).map((i) => i.state)).toEqual(["waiting", "waiting"]);
    expect(calls).toHaveLength(1); // the pass stops
  });

  it("a real refusal with a ledger code is still marked failed", async () => {
    await queue("e1");
    const { client } = fakeLedger({ [`POST ${PATH}`]: async () => json(400, { code: "member_not_in_group" }) });
    await syncQueue("test-user", client);
    expect((await listQueue("test-user"))[0]!.state).toBe("failed");
  });
});

describe("a request that hangs gives up after a timeout (review: Important 2)", () => {
  const hanging = () => new Promise<Response>(() => {}); // one bar of signal: connected, nothing comes back

  it("the ledger client rejects instead of waiting forever", async () => {
    const client = makeLedgerClient("http://ledger.test", async () => "t", hanging, 30);
    await expect(client.GET("/me")).rejects.toThrow();
  });

  it("a sync stuck on a hanging request stops and keeps the expense waiting", async () => {
    await queue("e1");
    const client = makeLedgerClient("http://ledger.test", async () => "t", hanging, 30);
    expect(await syncQueue("test-user", client)).toEqual({ sent: 0, failed: 0, stoppedOnNetwork: true });
    expect(await listQueue("test-user")).toHaveLength(1);
  });
});

describe("how long a request may take, and giving it up sooner", () => {
  const params = { path: { groupId: G, sessionId: "99999999-9999-4999-8999-999999999999" } };
  /** The app's client over a network that never answers, keeping what was sent. */
  function silent() {
    const sent: Request[] = [];
    const client = makeLedgerClient("http://ledger.test", async () => "t", (r) => {
      sent.push(r);
      return new Promise(() => {});
    });
    return { client, sent };
  }
  type Client = ReturnType<typeof silent>["client"];
  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);

  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());

  it.each<[string, number, (c: Client) => Promise<unknown>]>([
    ["any read: 15s", 15_000, (c) => c.GET("/me")],
    ["a bill read outside the live screen's re-fetches: 15s", 15_000, (c) => c.GET("/groups/{groupId}/table-sessions/{sessionId}", { params })],
    ["a listen token: 15s", 15_000, (c) => c.GET("/groups/{groupId}/table-sessions/{sessionId}/listen-token", { params })],
    ["a change: 15s", 15_000, (c) => c.POST("/groups/{groupId}/expenses", { params, body: body("e1") })],
    ["a live bill's re-fetch: 30s, never longer", 30_000, (c) => c.snapshots.GET("/groups/{groupId}/table-sessions/{sessionId}", { params })],
  ])("%s", async (_name, limit, send) => {
    const { client, sent } = silent();
    const failed = jest.fn();
    void send(client).catch(failed);
    await pass(limit - 100);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers.get("Authorization")).toBe("Bearer t");
    expect(failed).not.toHaveBeenCalled();
    expect(sent[0]!.signal.aborted).toBe(false);
    await pass(200);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(sent[0]!.signal.aborted).toBe(true);
  });

  it("the caller's cancel reaches the network at once", async () => {
    const { client, sent } = silent();
    const caller = new AbortController();
    const failed = jest.fn();
    void client.GET("/me", { signal: caller.signal }).catch(failed);
    await pass(1_000);
    expect(sent[0]!.signal.aborted).toBe(false);
    caller.abort();
    await pass(0);
    expect(sent[0]!.signal.aborted).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("also while the body is still on its way", async () => {
    let sent!: Request;
    const client = makeLedgerClient("http://ledger.test", async () => "t", async (r) => {
      sent = r;
      return Object.assign(json(200, {}), { text: () => new Promise<string>(() => {}), json: () => new Promise(() => {}) });
    });
    const caller = new AbortController();
    void client.GET("/me", { signal: caller.signal }).catch(() => {});
    await pass(1_000);
    expect(sent.signal.aborted).toBe(false);
    caller.abort();
    expect(sent.signal.aborted).toBe(true);
  });

  it("a request cancelled before it's sent is never sent", async () => {
    const { client, sent } = silent();
    const caller = new AbortController();
    const failed = jest.fn();
    void client.GET("/me", { signal: caller.signal }).catch(failed);
    caller.abort(); // still getting the access token
    await pass(0);
    expect(sent).toHaveLength(0);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

const routes = { "(app)/groups/[id]/_layout": GroupLayout, "(app)/groups/[id]/index": Overview };
const overview = (extra: Parameters<typeof groupRoutes>[0] = {}) => groupRoutes({
  [`GET /groups/${G}/balances`]: () => json(200, { currencies: [{ currency: "ZAR", members: [{ memberId: ME, netMinor: -5000 }, { memberId: SAM, netMinor: 5000 }], transfers: [] }], converted: null }),
  [`GET /groups/${G}/table-sessions`]: () => json(200, []),
  [`GET /groups/${G}/recurring`]: () => json(200, []),
  [`GET /groups/${G}/expenses`]: () => json(200, { items: [], nextCursor: null }),
  ...extra,
});

test("pulling down to refresh the group page syncs waiting expenses (review: Important 3)", async () => {
  await queue("e1");
  let up = false;
  const { client } = fakeLedger(overview({ [`POST ${PATH}`]: () => (up ? json(201, {}) : Promise.reject(new TypeError("offline"))) }));
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByTestId("waiting-to-sync")).toBeTruthy();
  up = true; // the signal is back, but nothing told the phone (a captive portal, say)
  await act(async () => screen.getByTestId("screen").props.refreshControl.props.onRefresh());
  await waitFor(async () => expect(await listQueue("test-user")).toEqual([]));
});

test("a cache that can't be written doesn't turn a good online load into an error (review: Important 4)", async () => {
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValue(new Error("database or disk is full"));
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const { client } = fakeLedger(overview());
  await renderApp(routes, client, `/groups/${G}`);
  expect(await screen.findByLabelText(/^Your balance: you owe R\s50,00$/)).toBeTruthy();
  expect(screen.queryByText("Try again")).toBeNull();
});

test("the account key decodes with a strict atob that wants padding, as on a phone (review: Minor 5)", () => {
  const real = globalThis.atob.bind(globalThis);
  const strict = (s: string) => {
    if (s.length % 4 !== 0) throw new Error("InvalidCharacterError: bad base64 length");
    return real(s);
  };
  jest.spyOn(globalThis, "atob").mockImplementation(strict);
  for (const sub of ["a", "ab", "abc", "test-user", "f81d4fae-7dec-11d0-a765-00a0c91e6bf6"]) {
    expect(subjectOf(fakeAccessToken(sub))).toBe(sub);
  }
});
