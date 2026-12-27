import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { planResources } from "../../../packages/core/src/plan-resources.ts";
import { createListTicks, listCacheName, listKey } from "../src/offline/listTicks.ts";
import { factsLine, ITEM_MESSAGES, itemAdd, listFacts, MAX_ITEM_TEXT, MAX_PRICE_MINOR, needsNames } from "../src/plans/listItemModel.ts";

// Plain `node --test` (Node 24 strips the types): the real queue, over the real typed plan client, against a stub ledger.

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const G2 = id(0xa2);
const P = id(0xb1);
const P2 = id(0xb2);
const [I1, I2, I3, I4] = [0xc1, 0xc2, 0xc3, 0xc4].map(id);
const ME = id(0xd1);
const V = 7;

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });
const tick = (itemId, ticked, observed = !ticked, planId = P, groupId = G) => ({ groupId, planId, itemId, ticked, observed });
const turn = () => new Promise((resolve) => setImmediate(resolve));

async function until(check, what) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await turn();
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** ./storage's primitives over a Map, each a turn late so unserialised read-modify-writes would lose data. */
function memoryStorage() {
  const data = new Map();
  return {
    data,
    userPrefix: (user) => `kitty:${user}:`,
    async readJson(key) {
      await turn();
      try {
        return data.has(key) ? JSON.parse(data.get(key)) : null;
      } catch {
        return null; // as ./storage: unreadable counts as empty
      }
    },
    async writeJson(key, value) {
      await turn();
      data.set(key, JSON.stringify(value));
    },
    async removeKeys(keys) {
      for (const key of keys) data.delete(key);
    },
    async keysWithPrefix(prefix) {
      return [...data.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

/**
 * The ledger behind the typed client, as openapi-fetch hands it back: one board version per group, list items with
 * prices, an Idempotency-Key that replays its stored answer (and 422s with another request), a stale version or an applied
 * operation ID refused with 409 plan_changed, and a removed member getting 404 for everything in the group. `script`
 * queues one-off behaviour for the next calls in order: {} as usual, { before: "network" } fails before the ledger sees
 * it, { after: "network" } commits and loses the reply, { hold } waits for that promise first, { status, error } answers so.
 */
function fakeLedger() {
  const boards = new Map();
  const calls = [];
  const replies = new Map();
  const script = [];

  const resource = (planId) => ({
    id: planId, kind: "list", title: "Saturday shop", category: "groceries", targetMinor: null, usedMinor: 0, remainingMinor: null,
    dueOn: null, monthly: false, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null, pledgedMinor: 0,
    askPerMemberMinor: null, askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null,
  });
  const detail = (board, planId) => ({
    version: board.version, currency: "ZAR", month: "2026-12", meId: ME, plan: { ...resource(planId), closed: board.closed.has(planId) }, missingRates: 0,
    activity: board.events.filter((e) => e.planId === planId).map(({ planId: _, ...e }) => e),
    items: structuredClone(board.lists.get(planId)),
  });
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };
  const event = (board, planId, eventId, itemId, ticked) => board.events.push({
    planId, id: eventId, itemId: null, action: ticked ? "tick_item" : "untick_item", actorId: ME, amountMinor: 0, date: "2026-12-05",
    sourceId: null, reversed: false, note: "", memberId: ME, listItemId: itemId,
  });

  async function handle(method, path, init = {}) {
    calls.push({ method, path, params: init.params, headers: init.headers, body: init.body });
    const next = script.shift() ?? {};
    if (next.hold) await next.hold;
    if (next.before === "network") throw new TypeError("fetch failed");
    if (next.status) return reply(next.status, undefined, next.error);
    const { groupId, planId, itemId } = init.params.path;
    const board = boards.get(groupId);
    if (!board?.member || !board.lists.has(planId)) return reply(404, undefined, problem(404, "not_found"));
    if (method === "GET") return reply(200, detail(board, planId));

    const key = init.headers?.["Idempotency-Key"];
    const request = JSON.stringify([method, path, init.params, init.body]);
    const seen = replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    let result;
    const item = board.lists.get(planId).find((i) => i.id === itemId);
    if (init.body.version !== board.version || board.events.some((e) => e.id === init.body.id)) {
      result = { status: 409, error: problem(409, "plan_changed", "Refresh the plan before trying again.") };
    } else if (board.closed.has(planId)) {
      result = { status: 400, error: problem(400, "validation_failed", "This record is closed.") };
    } else if (!item) {
      result = { status: 400, error: problem(400, "validation_failed", "Choose an item on this list.") };
    } else {
      item.ticked = init.body.ticked;
      board.version += 1;
      event(board, planId, init.body.id, itemId, init.body.ticked);
      result = { status: 200, data: detail(board, planId) };
    }
    replies.set(key, { request, ...result });
    if (next.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }

  return {
    calls,
    script,
    client: Object.fromEntries(["GET", "POST", "PATCH", "PUT"].map((m) => [m, (path, init) => handle(m, path, init)])),
    board(groupId, lists, version = V) {
      boards.set(groupId, {
        version, member: true, events: [], closed: new Set(),
        lists: new Map(Object.entries(lists).map(([planId, items]) => [planId, items.map((it, n) => ({
          id: it.id, text: it.text ?? `Item ${n + 1}`, quantity: 1, estimatedPriceMinor: 2999, addedById: ME, position: n, ticked: it.ticked ?? false,
        }))])),
      });
    },
    version: (groupId = G) => boards.get(groupId).version,
    ticked: (itemId, planId = P, groupId = G) => boards.get(groupId).lists.get(planId).find((i) => i.id === itemId)?.ticked,
    /** Someone else's change to an item. */
    set(itemId, ticked, planId = P, groupId = G) {
      const board = boards.get(groupId);
      board.lists.get(planId).find((i) => i.id === itemId).ticked = ticked;
      board.version += 1;
      event(board, planId, randomUUID(), itemId, ticked);
    },
    /** Someone else's change somewhere else on the board. */
    bump: (groupId = G) => void (boards.get(groupId).version += 1),
    remove(itemId, planId = P, groupId = G) {
      const board = boards.get(groupId);
      board.lists.set(planId, board.lists.get(planId).filter((i) => i.id !== itemId));
      board.version += 1;
    },
    removeMember: (groupId = G) => void (boards.get(groupId).member = false),
    /** Its creator or the coordinator closes a list: the board moves on, and it takes no more ticks. */
    close(planId = P, groupId = G) {
      const board = boards.get(groupId);
      board.closed.add(planId);
      board.version += 1;
    },
    gets: () => calls.filter((c) => c.method === "GET"),
    patches: () => calls.filter((c) => c.method === "PATCH"),
  };
}

/** The transport OfflineProvider builds, over this ledger. */
const transportFor = (ledger) => ({
  get: (groupId, planId) => planResources(ledger.client, groupId, randomUUID).get(planId),
  tick: (groupId, planId, itemId, body) => planResources(ledger.client, groupId, randomUUID).tickItem(planId, itemId, body).send(),
});

function setup() {
  const storage = memoryStorage();
  const made = [];
  const uuid = () => {
    made.push(id(0x1000 + made.length));
    return made.at(-1);
  };
  const ledger = fakeLedger();
  ledger.board(G, { [P]: [{ id: I1 }, { id: I2 }, { id: I3, ticked: true }, { id: I4 }], [P2]: [{ id: I1 }] });
  ledger.board(G2, { [P2]: [{ id: I1 }] });
  return { storage, made, ledger, transport: transportFor(ledger), ticks: createListTicks({ storage, uuid, now: () => 1_765_000_000_000 }) };
}

const stored = (storage, user) => JSON.parse(storage.data.get(`kitty:${user}:list-ticks`) ?? "[]");
const cacheKey = (user, groupId, planId) => `kitty:${user}:cache:${listCacheName(groupId, planId)}`;

describe("the module", () => {
  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/offline/listTicks.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("needs a way to make operation IDs, and a replay a way to reach the ledger", async () => {
    const storage = memoryStorage();
    assert.throws(() => createListTicks({ storage }), TypeError);
    const ticks = createListTicks({ storage, uuid: () => "" });
    assert.throws(() => ticks.replay("alice", {}), TypeError);
    assert.throws(() => ticks.replay("", transportFor(fakeLedger())), TypeError);
    await assert.rejects(ticks.tick("alice", tick(I1, true)), { name: "TypeError", message: /operation ID/ });
    assert.equal(storage.data.size, 0);
  });

  test("names lists and their cached copies by group and plan", () => {
    assert.equal(listKey(G, P), `${G}:${P}`);
    assert.equal(listCacheName(G, P), `list:${G}:${P}`);
  });
});

describe("queueing a tick", () => {
  test("keeps only the wanted state and the state seen, under the user's key: never money", async () => {
    const { storage, ticks, made } = setup();
    await ticks.tick("alice", { ...tick(I1, true), estimatedPriceMinor: 2999, amountMinor: 500, text: "Milk" });
    const [record] = stored(storage, "alice");
    assert.deepEqual(record, { groupId: G, planId: P, itemId: I1, ticked: true, observed: false, id: made[0], sent: null, createdAt: 1_765_000_000_000 });
    assert.deepEqual([...storage.data.keys()], ["kitty:alice:list-ticks"]);
    assert.doesNotMatch(storage.data.get("kitty:alice:list-ticks"), /Minor|Milk/);
  });

  test("a tap to what the list already shows queues nothing; the same wish twice is one record with one ID", async () => {
    const { storage, ticks, made } = setup();
    await ticks.tick("alice", tick(I1, false, false));
    assert.deepEqual(stored(storage, "alice"), []);
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I1, true));
    assert.equal(stored(storage, "alice").length, 1);
    assert.deepEqual(made.length, 1);
  });

  test("changing your mind back before it syncs drops the record; changing it again makes a new operation ID", async () => {
    const { storage, ticks, made } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I1, false, true)); // the screen now shows it ticked; the ledger still says unticked
    assert.deepEqual(stored(storage, "alice"), []);
    await ticks.tick("alice", tick(I1, true));
    assert.equal(stored(storage, "alice")[0].id, made[1]);
  });

  test("ticks made at once are all kept: storage changes run one at a time", async () => {
    const { storage, ticks } = setup();
    await Promise.all([I1, I2, I4].map((i) => ticks.tick("alice", tick(i, true))).concat(ticks.tick("alice", tick(I3, false))));
    assert.deepEqual(stored(storage, "alice").map((t) => [t.itemId, t.ticked]).sort(), [[I1, true], [I2, true], [I3, false], [I4, true]].sort());
  });

  test("bad input fails before anything is stored", async () => {
    const { storage, ticks } = setup();
    for (const user of ["", " ", null, undefined]) assert.throws(() => ticks.tick(user, tick(I1, true)), TypeError);
    assert.throws(() => ticks.tick("alice", { ...tick(I1, true), itemId: "" }), TypeError);
    assert.throws(() => ticks.tick("alice", { ...tick(I1, true), ticked: "yes" }), TypeError);
    assert.throws(() => ticks.tick("alice", { ...tick(I1, true), observed: undefined }), TypeError);
    assert.throws(() => ticks.tick("alice", undefined), TypeError);
    assert.equal(storage.data.size, 0);
  });

  test("unreadable or foreign records count as nothing", async () => {
    const { storage, ticks } = setup();
    storage.data.set("kitty:alice:list-ticks", "{not json");
    assert.deepEqual(await ticks.pending("alice"), []);
    const good = { groupId: G, planId: P, itemId: I1, ticked: true, observed: false, id: id(1), sent: null, createdAt: 1 };
    storage.data.set("kitty:alice:list-ticks", JSON.stringify([good, { ...good, ticked: "yes" }, { amountMinor: 5 }, "x", null]));
    assert.deepEqual(await ticks.pending("alice"), [good]);
  });
});

describe("identity", () => {
  test("each account sees and sends only its own ticks", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("bob", tick(I2, true));
    assert.deepEqual((await ticks.pending("bob")).map((t) => t.itemId), [I2]);

    const result = await ticks.replay("bob", transport);
    assert.equal(result.sent, 1);
    assert.deepEqual(ledger.patches().map((c) => c.params.path.itemId), [I2]);
    assert.equal(ledger.ticked(I1), false);
    assert.deepEqual(stored(storage, "alice").map((t) => t.itemId), [I1]);
    assert.deepEqual(stored(storage, "bob"), []);
  });

  test("a replay for an account that's no longer signed in sends nothing", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    const result = await ticks.replay("alice", transport, () => false);
    assert.equal(result.stopped, true);
    assert.equal(ledger.calls.length, 0);
    assert.equal((await ticks.pending("alice")).length, 1);
  });

  test("signing out mid-replay stops it before the next request", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    const result = await ticks.replay("alice", transport, () => ledger.calls.length === 0);
    assert.equal(result.stopped, true);
    assert.equal(ledger.gets().length, 1);
    assert.equal(ledger.patches().length, 0);
  });

  test("switching accounts while a tick's request is saved sends nothing; it goes later as the very same request", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    // Hold the storage read that decides the tick, after the list was read: the account changes meanwhile.
    const read = storage.readJson;
    let release;
    let held = false;
    storage.readJson = async (key) => {
      if (!held && ledger.gets().length === 1) {
        held = true;
        await new Promise((r) => (release = r));
      }
      return read(key);
    };
    let signedIn = "alice";
    const replaying = ticks.replay("alice", transport, () => signedIn === "alice");
    await until(() => held, "the decision's storage read");
    signedIn = "bob";
    release();
    const result = await replaying;
    assert.deepEqual([result.stopped, result.sent], [true, 0]);
    assert.equal(ledger.patches().length, 0, "nothing sent once another account signed in");
    const [saved] = await ticks.pending("alice");
    assert.deepEqual(saved.sent, { id: saved.id, version: V, ticked: true }, "kept for alice, saved before it would have gone");

    signedIn = "alice";
    assert.equal((await ticks.replay("alice", transport, () => signedIn === "alice")).sent, 1);
    assert.deepEqual(ledger.patches().map((c) => c.body), [saved.sent]);
    assert.equal(ledger.version(), V + 1, "applied once");
    assert.deepEqual(await ticks.pending("alice"), []);
  });
});

describe("replaying", () => {
  test("several offline ticks on one list: one read, each sent once with its own key, versions chained", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I2, true));
    await ticks.tick("alice", tick(I3, false));
    const queued = stored(storage, "alice");

    const result = await ticks.replay("alice", transport);
    assert.equal(result.sent, 3);
    assert.deepEqual(result.dropped, []);
    assert.equal(ledger.gets().length, 1);
    const patches = ledger.patches();
    assert.deepEqual(patches.map((c) => c.body.version), [V, V + 1, V + 2]);
    assert.deepEqual(patches.map((c) => c.body), queued.map((t, n) => ({ id: t.id, version: V + n, ticked: t.ticked })));
    for (const c of patches) assert.deepEqual(c.headers, { "Idempotency-Key": c.body.id });
    assert.deepEqual([ledger.ticked(I1), ledger.ticked(I2), ledger.ticked(I3)], [true, true, false]);
    assert.equal(result.lists[listKey(G, P)].version, V + 3);
    assert.deepEqual(stored(storage, "alice"), []);
  });

  test("ticks on different lists read each list once", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I1, true, false, P2));
    await ticks.tick("alice", tick(I1, true, false, P2, G2));
    await ticks.tick("alice", tick(I2, true));
    assert.equal((await ticks.replay("alice", transport)).sent, 4);
    assert.deepEqual(ledger.gets().map((c) => listKey(c.params.path.groupId, c.params.path.planId)), [listKey(G, P), listKey(G, P2), listKey(G2, P2)]);
  });

  test("a change elsewhere on the board doesn't stop it: sent at the latest version", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.bump();
    ledger.set(I2, true);
    assert.equal((await ticks.replay("alice", transport)).sent, 1);
    assert.equal(ledger.patches()[0].body.version, V + 2);
  });

  test("an item already in the wanted state sends nothing", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.set(I1, true);
    const result = await ticks.replay("alice", transport);
    assert.equal(result.sent, 0);
    assert.deepEqual(result.dropped, []);
    assert.equal(ledger.patches().length, 0);
    assert.deepEqual(stored(storage, "alice"), []);
  });

  test("an item taken off the list is let go: the ledger wins", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.remove(I1);
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.dropped, [{ groupId: G, planId: P, itemId: I1, reason: "gone" }]);
    assert.equal(ledger.patches().length, 0);
    assert.deepEqual(await ticks.pending("alice"), []);
  });

  test("an empty queue makes no request", async () => {
    const { ticks, ledger, transport } = setup();
    assert.deepEqual(await ticks.replay("alice", transport), { sent: 0, confirmed: [], dropped: [], revoked: [], lists: {}, stopped: false });
    assert.equal(ledger.calls.length, 0);
  });
});

describe("conflicts", () => {
  test("the board moving between the read and the tick: the ledger's state stands, nothing is retried", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I2, true));
    ledger.script.push({}, { status: 409, error: problem(409, "plan_changed") });
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.dropped, [{ groupId: G, planId: P, itemId: I1, reason: "conflict" }]);
    assert.equal(ledger.patches().length, 1, "no retry, and the list's other ticks wait for a fresh copy");
    assert.deepEqual((await ticks.pending("alice")).map((t) => [t.itemId, t.sent]), [[I2, null]]);

    assert.equal((await ticks.replay("alice", transport)).sent, 1); // the next sync, on a fresh read
    assert.equal(ledger.ticked(I2), true);
    assert.equal(ledger.ticked(I1), false);
  });

  test("a plain refusal lets that tick go and the rest of the list goes on", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I2, true));
    ledger.script.push({}, { status: 400, error: problem(400, "validation_failed", "Choose an item on this list.") });
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.dropped, [{ groupId: G, planId: P, itemId: I1, reason: "refused" }]);
    assert.equal(result.sent, 1);
    assert.equal(ledger.ticked(I2), true);
    assert.deepEqual(await ticks.pending("alice"), []);
  });

  test("a list closed while ticks waited: each is refused once and let go, the ledger's items stand, and the copy says it's closed", async () => {
    const { ticks, ledger, transport, storage } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I3, false));
    await ticks.tick("alice", tick(I1, true, false, P2));
    ledger.close(P);
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.dropped, [{ groupId: G, planId: P, itemId: I1, reason: "refused" }, { groupId: G, planId: P, itemId: I3, reason: "refused" }]);
    assert.equal(result.sent, 1, "another list in the group still takes its tick");
    assert.deepEqual([ledger.ticked(I1), ledger.ticked(I3), ledger.ticked(I1, P2)], [false, true, true]);
    assert.equal(result.lists[listKey(G, P)].plan.closed, true);
    assert.deepEqual(stored(storage, "alice"), []);
    assert.equal((await ticks.replay("alice", transport)).sent, 0, "nothing is retried");
    assert.equal(ledger.patches().filter((c) => c.params.path.planId === P).length, 2);
  });

  test("a request that landed and was undone by someone else isn't applied again", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { after: "network" });
    assert.equal((await ticks.replay("alice", transport)).stopped, true);
    ledger.set(I1, false); // someone unticks it
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.dropped, [{ groupId: G, planId: P, itemId: I1, reason: "conflict" }]);
    assert.equal(ledger.patches().length, 1);
    assert.equal(ledger.ticked(I1), false);
  });
});

describe("retries", () => {
  test("a reply lost after the tick landed: the next replay sees it done and sends nothing", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { after: "network" });
    const first = await ticks.replay("alice", transport);
    assert.equal(first.stopped, true);
    assert.equal((await ticks.pending("alice"))[0].sent.version, V, "the request was saved before it went");

    const second = await ticks.replay("alice", transport);
    assert.equal(second.stopped, false);
    assert.equal(ledger.patches().length, 1);
    assert.equal(ledger.version(), V + 1, "applied once");
    assert.deepEqual(await ticks.pending("alice"), []);
  });

  test("no reply and nothing moved: the very same request again, with the same key", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { before: "network" });
    await ticks.replay("alice", transport);
    assert.equal((await ticks.replay("alice", transport)).sent, 1);
    const [a, b] = ledger.patches();
    assert.deepEqual(b.headers, a.headers);
    assert.deepEqual(b.body, a.body);
    assert.equal(ledger.version(), V + 1);
  });

  test("no reply, never landed, and the board moved: a fresh request at the new version, not a reused key", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { before: "network" });
    await ticks.replay("alice", transport);
    ledger.bump();
    assert.equal((await ticks.replay("alice", transport)).sent, 1);
    const [a, b] = ledger.patches();
    assert.notEqual(b.body.id, a.body.id);
    assert.equal(b.body.version, V + 1);
    assert.equal(ledger.ticked(I1), true);
  });

  test("a busy server or a request still running: kept for the next sync, tried once per replay", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { status: 503, error: "busy" }, {}, { status: 409, error: problem(409, "request_in_progress") });
    for (let n = 1; n <= 2; n++) {
      const result = await ticks.replay("alice", transport);
      assert.deepEqual([result.sent, result.dropped, result.stopped], [0, [], false]);
      assert.equal(ledger.patches().length, n, "no retry loop");
    }
    assert.equal((await ticks.replay("alice", transport)).sent, 1);
    const keys = ledger.patches().map((c) => c.headers["Idempotency-Key"]);
    assert.equal(new Set(keys).size, 1, "the same request each time");
  });

  test("no connection: nothing changes, and it all goes on reconnect", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I2, true));
    const before = stored(storage, "alice");
    ledger.script.push({ before: "network" });
    const offline = await ticks.replay("alice", transport);
    assert.deepEqual([offline.stopped, offline.sent], [true, 0]);
    assert.deepEqual(stored(storage, "alice"), before);
    assert.equal(ledger.patches().length, 0);

    const back = await ticks.replay("alice", transport); // the reconnect trigger
    assert.deepEqual([back.stopped, back.sent], [false, 2]);
    assert.deepEqual([ledger.ticked(I1), ledger.ticked(I2)], [true, true]);
  });
});

describe("concurrent changes", () => {
  test("changing your mind while the tick is on its way is not lost", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    let release;
    ledger.script.push({}, { hold: new Promise((r) => (release = r)) });
    const first = ticks.replay("alice", transport);
    await until(() => ledger.patches().length === 1, "the tick to go out");

    await ticks.tick("alice", tick(I1, false, false)); // the screen still has the ledger's unticked copy
    assert.equal((await ticks.pending("alice")).length, 1, "kept: the first request may land");
    const second = ticks.replay("alice", transport);
    release();
    assert.equal((await first).sent, 1);
    assert.equal((await second).sent, 1);
    assert.equal(ledger.ticked(I1), false, "the last wish wins");
    assert.deepEqual(ledger.patches().map((c) => c.body.ticked), [true, false]);
    assert.deepEqual(await ticks.pending("alice"), []);
  });

  test("a tick on another item during a replay goes in the next one", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    let release;
    ledger.script.push({ hold: new Promise((r) => (release = r)) });
    const first = ticks.replay("alice", transport);
    await until(() => ledger.gets().length === 1, "the read");
    await ticks.tick("alice", tick(I2, true));
    const second = ticks.replay("alice", transport);
    release();
    await Promise.all([first, second]);
    assert.deepEqual([ledger.ticked(I1), ledger.ticked(I2)], [true, true]);
    assert.equal(ledger.patches().length, 2);
  });

  test("many triggers at once replay once: each tick is sent once", async () => {
    const { ticks, ledger, transport } = setup();
    for (const i of [I1, I2, I4]) await ticks.tick("alice", tick(i, true));
    const results = await Promise.all([1, 2, 3].map(() => ticks.replay("alice", transport)));
    assert.equal(results[0], results[1]);
    assert.equal(results[1], results[2]);
    assert.equal(ledger.gets().length, 1);
    assert.equal(ledger.patches().length, 3);
  });

  test("triggers while a replay runs share the one replay after it", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    let release;
    ledger.script.push({ hold: new Promise((r) => (release = r)) });
    const running = ticks.replay("alice", transport);
    await until(() => ledger.gets().length === 1, "the first replay to start");
    const next = [ticks.replay("alice", transport), ticks.replay("alice", transport)];
    assert.equal(next[0], next[1]);
    assert.notEqual(next[0], running);
    release();
    await Promise.all([running, ...next]);
    assert.equal(ledger.gets().length, 1, "the follow-up found nothing left and read nothing");
    assert.equal(ledger.patches().length, 1);
  });

  test("another account's trigger while a replay runs queues its own: no one gets the other's result", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("bob", tick(I1, true, false, P2, G2));
    let release;
    ledger.script.push({ hold: new Promise((r) => (release = r)) });
    const running = ticks.replay("alice", transport);
    await until(() => ledger.gets().length === 1, "alice's first replay to start");
    await ticks.tick("alice", tick(I2, true)); // for alice's follow-up

    const alice = ticks.replay("alice", transport);
    const bob = ticks.replay("bob", transport);
    assert.notEqual(alice, bob);
    assert.equal(ticks.replay("alice", transport), alice, "alice's triggers still share her one follow-up");
    release();

    assert.equal((await running).sent, 1);
    const [mine, theirs] = await Promise.all([alice, bob]);
    assert.equal(mine.sent, 1);
    assert.deepEqual(Object.keys(mine.lists), [listKey(G, P)]);
    assert.equal(theirs.sent, 1);
    assert.deepEqual(Object.keys(theirs.lists), [listKey(G2, P2)]);
    assert.deepEqual([ledger.ticked(I1), ledger.ticked(I2), ledger.ticked(I1, P2, G2)], [true, true, true]);
    assert.deepEqual(ledger.patches().map((c) => c.params.path.groupId), [G, G, G2]);
    assert.deepEqual([stored(storage, "alice"), stored(storage, "bob")], [[], []]);
  });
});

describe("what Kitty's paw strike follows: ticks the ledger applied", () => {
  test("each tick the ledger applied, with its own operation ID and the state it set; nothing else", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I3, false));
    const queued = stored(storage, "alice");
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.confirmed, [
      { groupId: G, planId: P, itemId: I1, id: queued[0].id, ticked: true },
      { groupId: G, planId: P, itemId: I3, id: queued[1].id, ticked: false },
    ]);
    assert.deepEqual(ledger.patches().map((c) => c.body.id), result.confirmed.map((c) => c.id), "the very operations the ledger applied");
  });

  test("offline, a conflict, a refusal, a busy server or an item already so: nothing confirmed", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({ before: "network" });
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, [], "no connection");
    ledger.script.push({}, { status: 409, error: problem(409, "plan_changed") });
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, [], "someone changed it first");

    await ticks.tick("alice", tick(I2, true));
    ledger.script.push({}, { status: 400, error: problem(400, "validation_failed", "Choose an item on this list.") });
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, [], "refused");

    await ticks.tick("alice", tick(I4, true));
    ledger.script.push({}, { status: 503, error: "busy" });
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, [], "busy: it waits");
    ledger.set(I4, true);
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, [], "someone else ticked it meanwhile: nothing of mine was applied");
  });

  test("a reply lost after the tick landed: never confirmed later, so it never strikes for an answer nobody saw", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { after: "network" });
    assert.deepEqual((await ticks.replay("alice", transport)).confirmed, []);
    const again = await ticks.replay("alice", transport);
    assert.deepEqual([again.confirmed, again.sent], [[], 0]);
    assert.equal(ledger.ticked(I1), true, "applied once");
  });

  test("no reply and nothing moved: the very same request again is confirmed once, under its one operation ID", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    ledger.script.push({}, { before: "network" });
    await ticks.replay("alice", transport);
    const result = await ticks.replay("alice", transport);
    const [a, b] = ledger.patches();
    assert.equal(a.body.id, b.body.id);
    assert.deepEqual(result.confirmed.map((c) => c.id), [a.body.id]);
  });

  test("the wish changed while the tick was on its way: the first answer isn't confirmed, only the last wish's", async () => {
    const { ticks, ledger, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    let release;
    ledger.script.push({}, { hold: new Promise((r) => (release = r)) });
    const first = ticks.replay("alice", transport);
    await until(() => ledger.patches().length === 1, "the tick to go out");
    await ticks.tick("alice", tick(I1, false, false));
    const second = ticks.replay("alice", transport);
    release();
    assert.deepEqual((await first).confirmed, [], "ticked, but no longer wanted: no strike");
    assert.deepEqual((await second).confirmed.map((c) => c.ticked), [false]);
  });

  test("another account's replay never confirms this one's ticks", async () => {
    const { ticks, transport } = setup();
    await ticks.tick("alice", tick(I1, true));
    assert.deepEqual((await ticks.replay("bob", transport)).confirmed, []);
  });
});

describe("revocation", () => {
  async function withCopies(storage, ticks) {
    for (const [user, groupId, planId] of [["alice", G, P], ["alice", G, P2], ["alice", G2, P2], ["bob", G, P]]) {
      storage.data.set(cacheKey(user, groupId, planId), JSON.stringify({ data: { version: 1, title: "Shop", items: [] }, savedAt: 1 }));
    }
    storage.data.set("kitty:alice:cache:groups", "[]");
    await ticks.tick("alice", tick(I1, true));
    await ticks.tick("alice", tick(I1, true, false, P2));
    await ticks.tick("alice", tick(I1, true, false, P2, G2));
    await ticks.tick("bob", tick(I1, true));
  }

  test("removed from the group (404): this list's ticks and cached copy go; nothing else does", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await withCopies(storage, ticks);
    ledger.removeMember(G);
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.revoked, [{ groupId: G, planId: P }, { groupId: G, planId: P2 }]);
    assert.equal(ledger.patches().length, 1, "only the other group's tick");
    assert.deepEqual(stored(storage, "alice"), []);
    assert.equal(storage.data.has(cacheKey("alice", G, P)), false);
    assert.equal(storage.data.has(cacheKey("alice", G, P2)), false);
    assert.equal(storage.data.has(cacheKey("alice", G2, P2)), true);
    assert.equal(storage.data.has("kitty:alice:cache:groups"), true);
    assert.equal(storage.data.has(cacheKey("bob", G, P)), true);
    assert.equal(stored(storage, "bob").length, 1, "another account's ticks are untouched");
  });

  test("forbidden (403): the whole group's ticks and cached lists go", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await withCopies(storage, ticks);
    ledger.script.push({ status: 403, error: problem(403, "forbidden") });
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.revoked, [{ groupId: G, planId: P }]);
    assert.deepEqual(ledger.gets().map((c) => c.params.path.groupId), [G, G2], "the group's other list went with it, unread");
    assert.equal(storage.data.has(cacheKey("alice", G, P)), false);
    assert.equal(storage.data.has(cacheKey("alice", G, P2)), false);
    assert.equal(storage.data.has(cacheKey("alice", G2, P2)), true);
    assert.equal(storage.data.has(cacheKey("bob", G, P)), true);
  });

  test("a tick refused as not found purges too", async () => {
    const { storage, ticks, ledger, transport } = setup();
    await withCopies(storage, ticks);
    ledger.script.push({}, { status: 404, error: problem(404, "not_found") });
    const result = await ticks.replay("alice", transport);
    assert.deepEqual(result.revoked[0], { groupId: G, planId: P });
    assert.equal(storage.data.has(cacheKey("alice", G, P)), false);
    assert.equal((await ticks.pending("alice")).some((t) => t.planId === P && t.groupId === G), false);
  });

  test("purge checks what it's told to forget", async () => {
    const { ticks } = setup();
    await assert.rejects(ticks.purge("alice", ""), TypeError);
    await assert.rejects(ticks.purge("alice", G, " "), TypeError);
  });
});

describe("an item's quantity, rough price and who added it (listItemModel)", () => {
  /** @kitty/money as far as this needs: rand with cents, and a throw for a currency it doesn't know. */
  const itemMoney = {
    parse(text, currency) {
      if (currency !== "ZAR") throw new Error(`Unsupported currency '${currency}'.`);
      const m = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(text.trim());
      return m ? Number(m[1] + (m[2] ?? "").padEnd(2, "0")) : null;
    },
    format(minor, currency) {
      if (currency !== "ZAR") throw new Error(`Unsupported currency '${currency}'.`);
      return `R ${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, "0")}`;
    },
  };
  const BOB = id(0xd2);
  const GONE = id(0xd4);
  const draft = (over = {}) => ({ text: "Milk", quantity: "", price: "", ...over });
  const item = (over = {}) => ({ id: I1, text: "Milk", quantity: null, estimatedPriceMinor: null, addedById: ME, position: 0, ticked: false, ...over });
  const detailWith = (items) => ({ version: V, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: [], plan: {}, items });

  test("imports only types, so Node and the app load it as is", () => {
    const code = source("../src/plans/listItemModel.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("an ordinary add is just its words, trimmed: nothing else goes with it", () => {
    assert.deepEqual(itemAdd(draft({ text: "  Bread " }), "ZAR", itemMoney), { add: { text: "Bread" }, key: JSON.stringify(["Bread", null, null]) });
  });

  test("a quantity from 1 to 9999 and a rough price of zero or more, each only when given", () => {
    assert.deepEqual(itemAdd(draft({ quantity: " 2 ", price: "29,99" }), "ZAR", itemMoney).add, { text: "Milk", quantity: 2, estimatedPriceMinor: 2999 });
    assert.deepEqual(itemAdd(draft({ quantity: "9999" }), "ZAR", itemMoney).add, { text: "Milk", quantity: 9999 });
    assert.deepEqual(itemAdd(draft({ price: "0" }), "ZAR", itemMoney).add, { text: "Milk", estimatedPriceMinor: 0 });
    assert.equal(itemAdd(draft({ price: "100000000" }), "ZAR", itemMoney).add.estimatedPriceMinor, MAX_PRICE_MINOR, "the expense limit itself is fine");
  });

  test("anything the ledger would refuse is said first and never sent", () => {
    for (const text of ["", "   ", "x".repeat(MAX_ITEM_TEXT + 1)]) assert.deepEqual(itemAdd(draft({ text }), "ZAR", itemMoney), { error: ITEM_MESSAGES.text });
    assert.ok("add" in itemAdd(draft({ text: "y".repeat(MAX_ITEM_TEXT) }), "ZAR", itemMoney));
    for (const quantity of ["0", "10000", "1.5", "-1", "abc", "2e3", "+2"]) {
      assert.deepEqual(itemAdd(draft({ quantity }), "ZAR", itemMoney), { error: ITEM_MESSAGES.quantity }, quantity);
    }
    for (const price of ["-1", "abc", "1,234", "100000000,01"]) assert.deepEqual(itemAdd(draft({ price }), "ZAR", itemMoney), { error: ITEM_MESSAGES.price }, price);
    assert.deepEqual(itemAdd(draft({ price: "10" }), "XXX", itemMoney), { error: ITEM_MESSAGES.price }, "a currency that can't be read is never guessed");
    assert.deepEqual(itemAdd(draft({ price: "10" }), "ZAR", { ...itemMoney, parse: () => 1.5 }), { error: ITEM_MESSAGES.price });
  });

  test("the same words, quantity and price are the same add: a retry resends the very write; anything changed is a new one", async () => {
    const sent = [];
    const client = { POST: async (path, init) => {
      sent.push({ path, body: init.body, key: init.headers["Idempotency-Key"] });
      throw new TypeError("fetch failed"); // the reply never came
    } };
    const plans = planResources(client, G, randomUUID);
    const first = itemAdd(draft({ quantity: "2", price: "29,99" }), "ZAR", itemMoney);
    assert.equal(itemAdd(draft({ text: " Milk ", quantity: "02", price: " 29,99" }), "ZAR", itemMoney).key, first.key);
    assert.notEqual(itemAdd(draft({ quantity: "3", price: "29,99" }), "ZAR", itemMoney).key, first.key);
    assert.notEqual(itemAdd(draft({ quantity: "2" }), "ZAR", itemMoney).key, first.key);
    const write = plans.addItem(P, { version: V, ...first.add });
    await assert.rejects(write.send());
    await assert.rejects(write.send());
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1], sent[0]);
    assert.deepEqual(sent[0].body, { version: V, text: "Milk", quantity: 2, estimatedPriceMinor: 2999, id: sent[0].key });
  });

  test("the ledger's word on price and who added each item; someone else's name only once the group is read", () => {
    const facts = listFacts(detailWith([item(), item({ id: I2, estimatedPriceMinor: 2999, addedById: BOB }), item({ id: I3, addedById: GONE, estimatedPriceMinor: -5 })]));
    assert.equal(needsNames(facts), true);
    assert.equal(needsNames(listFacts(detailWith([item()]))), false, "only my own items: no group read for names");
    assert.equal(needsNames(null), false);
    assert.equal(factsLine(facts, I1, null, itemMoney), "Added by you");
    assert.equal(factsLine(facts, I2, null, itemMoney), "About R 29,99", "Bob's name isn't known yet: never guessed");
    const names = new Map([[ME, "Alice"], [BOB, "Bob"]]);
    assert.equal(factsLine(facts, I2, names, itemMoney), "About R 29,99 · Added by Bob");
    assert.equal(factsLine(facts, I3, names, itemMoney), "Added by a former member", "a price that can't be the ledger's isn't shown");
    assert.equal(factsLine(facts, I4, names, itemMoney), null, "an item the ledger said nothing of");
    assert.equal(factsLine(null, I1, names, itemMoney), null, "the phone's copy says nothing");
    const odd = listFacts({ ...detailWith([item({ estimatedPriceMinor: 100 })]), currency: "XXX" });
    assert.equal(factsLine(odd, I1, names, itemMoney), "Added by you", "a currency the app can't show: no price rather than a guess");
  });

  test("the phone's tick queue keeps no price and no name, whatever a tick is handed", async () => {
    const { storage, ticks } = setup();
    await ticks.tick("alice", { ...tick(I1, true), estimatedPriceMinor: 2999, addedById: BOB });
    assert.doesNotMatch(JSON.stringify([...storage.data.values()]), /estimatedPrice|addedBy|2999/);
  });
});
