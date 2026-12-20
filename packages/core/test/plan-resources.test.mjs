import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PlanRequestError, myPlans, planResources } from "../src/plan-resources.ts";

// Runs under plain `node --test`; the package's Vitest run also collects *.test.mjs, so hand it its own runner there.
const { describe, test } = process.env.VITEST ? await import("vitest") : await import("node:test");

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const G = id(0xa1);
const P = id(0xb1);
const I = id(0xc1);
const ME = id(0xd1);
const V = 7;

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });

function resource(planId) {
  return {
    id: planId, kind: "pot", title: "House pot", category: "other", targetMinor: 50000, usedMinor: 0, remainingMinor: 50000,
    dueOn: null, monthly: false, estimated: false, claimedBy: null, holderId: ME, closed: false, custody: "holder",
    pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null,
  };
}

/**
 * The ledger behind the typed client's GET/POST/PATCH/PUT, as openapi-fetch hands it back: one board version; a reused
 * Idempotency-Key with the same request replays the stored reply and with another request gets 422; a stale version or an
 * operation ID already applied gets 409 plan_changed. `script` queues one-off behaviour for the next calls, in order:
 * { before: "network" } fails before the ledger sees it, { after: "network" } commits and then loses the reply, and
 * { status, data, error } answers with exactly that.
 */
function stubLedger() {
  const calls = [];
  const replies = new Map();
  const applied = new Set();
  const script = [];
  const ledger = { version: V, calls, applied, script };

  const detail = (planId) => ({
    version: ledger.version, currency: "ZAR", month: "2026-12", meId: ME, plan: resource(planId), activity: [], missingRates: 0,
  });
  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };

  function read(path, params) {
    if (path === "/me/plans") return [{ groupId: G, groupName: "Flat", groupKind: "household", currency: "ZAR", plan: resource(P), needsYou: true }];
    if (path === "/groups/{groupId}/plans") {
      return { version: ledger.version, currency: "ZAR", month: params.query?.month ?? "2026-12", household: true, coordinatorId: ME,
        meId: ME, plans: [resource(P)], missingRates: 0 };
    }
    return detail(params.path.planId);
  }

  function commit(path, params, body) {
    if (body.version !== ledger.version || applied.has(body.id)) {
      return { status: 409, error: problem(409, "plan_changed", "Refresh the plan before trying again.") };
    }
    applied.add(body.id);
    ledger.version += 1;
    return { status: path === "/groups/{groupId}/plans" ? 201 : 200, data: detail(params.path.planId ?? body.id) };
  }

  async function handle(method, path, init = {}) {
    calls.push({ method, path, params: init.params, headers: init.headers, body: init.body });
    const next = script.shift();
    if (next?.before === "network") throw new TypeError("fetch failed");
    if (next?.status) return reply(next.status, next.data, next.error);
    if (method === "GET") return reply(200, read(path, init.params));
    const key = init.headers?.["Idempotency-Key"];
    if (!key) return reply(400, undefined, problem(400, "idempotency_key_required"));
    const request = `${method} ${path} ${JSON.stringify(init.params)} ${JSON.stringify(init.body)}`;
    const seen = replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    const result = commit(path, init.params, init.body);
    replies.set(key, { request, ...result });
    if (next?.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  }

  ledger.client = Object.fromEntries(["GET", "POST", "PATCH", "PUT"].map((m) => [m, (path, init) => handle(m, path, init)]));
  return ledger;
}

function setup() {
  const ledger = stubLedger();
  const made = [];
  const uuid = () => {
    made.push(id(0x1000 + made.length));
    return made.at(-1);
  };
  return { ledger, made, plans: planResources(ledger.client, G, uuid) };
}

async function failed(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected the request to fail");
}

const READS = [
  { op: "GET /me/plans", run: (plans, ledger) => myPlans(ledger.client), path: undefined },
  { op: "GET /groups/{groupId}/plans", run: (plans) => plans.list(), path: { groupId: G } },
  { op: "GET /groups/{groupId}/plans/{planId}", run: (plans) => plans.get(P), path: { groupId: G, planId: P } },
];

const plan = { groupId: G, planId: P };
const WRITES = [
  { name: "create", op: "POST /groups/{groupId}/plans", path: { groupId: G },
    input: { version: V, kind: "pot", title: "House pot", category: "other", targetMinor: 50000, monthly: false, estimated: false, holderId: ME },
    build: (plans, input) => plans.create(input) },
  { name: "update", op: "PATCH /groups/{groupId}/plans/{planId}", path: plan,
    input: { version: V, title: "Rent" }, build: (plans, input, planId = P) => plans.update(planId, input) },
  { name: "contribute", op: "POST /groups/{groupId}/plans/{planId}/contributions", path: plan,
    input: { version: V, amountMinor: 2500, date: "2026-12-03", note: "December" },
    build: (plans, input, planId = P) => plans.contribute(planId, input) },
  { name: "pledge", op: "POST /groups/{groupId}/plans/{planId}/pledges", path: plan,
    input: { version: V, amountMinor: 1000, note: null }, build: (plans, input, planId = P) => plans.pledge(planId, input) },
  { name: "pay", op: "POST /groups/{groupId}/plans/{planId}/payments", path: plan,
    input: { version: V, amountMinor: 1200000, date: "2026-12-01", pooled: false, weights: { [ME]: 1 } },
    build: (plans, input, planId = P) => plans.pay(planId, input) },
  { name: "spend", op: "POST /groups/{groupId}/plans/{planId}/spends", path: plan,
    input: { version: V, amountMinor: 3400, pooled: true }, build: (plans, input, planId = P) => plans.spend(planId, input) },
  { name: "refund", op: "POST /groups/{groupId}/plans/{planId}/refunds", path: plan,
    input: { version: V, memberId: ME, amountMinor: 500 }, build: (plans, input, planId = P) => plans.refund(planId, input) },
  { name: "withdraw", op: "POST /groups/{groupId}/plans/{planId}/withdrawals", path: plan,
    input: { version: V, amountMinor: 700, date: "2026-12-04" }, build: (plans, input, planId = P) => plans.withdraw(planId, input) },
  { name: "reverse", op: "POST /groups/{groupId}/plans/{planId}/reversals", path: plan,
    input: { version: V, entryId: id(0xe1), note: "Typed twice" }, build: (plans, input, planId = P) => plans.reverse(planId, input) },
  { name: "addItem", op: "POST /groups/{groupId}/plans/{planId}/items", path: plan,
    input: { version: V, text: "Milk", quantity: 2, estimatedPriceMinor: 2999 },
    build: (plans, input, planId = P) => plans.addItem(planId, input) },
  { name: "tickItem", op: "PATCH /groups/{groupId}/plans/{planId}/items/{itemId}", path: { ...plan, itemId: I },
    input: { version: V, ticked: false }, build: (plans, input, planId = P) => plans.tickItem(planId, I, input) },
  { name: "reorderItems", op: "PUT /groups/{groupId}/plans/{planId}/items/order", path: plan,
    input: { version: V, itemIds: [I, id(0xc2)] }, build: (plans, input, planId = P) => plans.reorderItems(planId, input) },
  { name: "checkout", op: "POST /groups/{groupId}/plans/{planId}/checkout", path: plan,
    input: { version: V, mode: "split", amountMinor: 18450, date: "2026-12-05", tickedIds: [I], weights: null, note: "Saturday shop" },
    build: (plans, input, planId = P) => plans.checkout(planId, input) },
];

/** Every operation on /me/plans and /groups/{groupId}/plans/… in the generated schema, as "METHOD route". */
function schemaPlanOperations() {
  const ops = [];
  let route = null;
  for (const line of source("../../api-client/src/schema.d.ts").split(/\r?\n/)) {
    const start = /^ {4}"([^"]+)": \{$/.exec(line);
    if (start) {
      route = /^\/me\/plans$|^\/groups\/\{groupId\}\/plans(\/|$)/.test(start[1]) ? start[1] : null;
      continue;
    }
    if (/^ {0,4}[^ ]/.test(line)) route = null;
    const op = route && /^ {8}(get|put|post|delete|patch): operations\["\w+"\];$/.exec(line);
    if (op) ops.push(`${op[1].toUpperCase()} ${route}`);
  }
  return ops.sort();
}

describe("the typed plan routes", () => {
  test("are every plan operation in the generated schema, each read and write tested here", () => {
    const ops = schemaPlanOperations();
    assert.equal(ops.length, 16);
    assert.deepEqual([...READS, ...WRITES].map((x) => x.op).sort(), ops);
  });

  test("each one is called with its own method and route", () => {
    const code = source("../src/plan-resources.ts");
    for (const op of schemaPlanOperations()) {
      const [method, route] = op.split(" ");
      assert.ok(code.includes(`client.${method}("${route}"`), op);
    }
  });
});

describe("reading", () => {
  for (const { op, run, path } of READS) {
    test(`${op} returns the ledger's data as is, with no key or body`, async () => {
      const { ledger, plans } = setup();
      const data = await run(plans, ledger);
      assert.equal(ledger.calls.length, 1);
      const [call] = ledger.calls;
      assert.equal(`${call.method} ${call.path}`, op);
      assert.deepEqual(call.params?.path, path);
      assert.equal(call.headers, undefined);
      assert.equal(call.body, undefined);
      assert.ok(data);
    });
  }

  test("my plans come back as the ledger listed them", async () => {
    const { ledger } = setup();
    assert.deepEqual(await myPlans(ledger.client), [
      { groupId: G, groupName: "Flat", groupKind: "household", currency: "ZAR", plan: resource(P), needsYou: true },
    ]);
  });

  test("a month is sent only when asked for", async () => {
    const { ledger, plans } = setup();
    assert.equal((await plans.list()).month, "2026-12");
    assert.equal((await plans.list("2027-01")).month, "2027-01");
    await plans.get(P, "2027-02");
    assert.deepEqual(ledger.calls.map((c) => c.params.query), [undefined, { month: "2027-01" }, { month: "2027-02" }]);
  });

  test("a plan's detail is the plan asked for", async () => {
    const { plans } = setup();
    const detail = await plans.get(P);
    assert.equal(detail.plan.id, P);
    assert.equal(detail.version, V);
  });

  test("a failed read rejects with its status and no operation ID", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ status: 404, error: problem(404, "not_found") });
    const error = await failed(plans.get(P));
    assert.ok(error instanceof PlanRequestError);
    assert.equal(error.kind, "not-found");
    assert.equal(error.status, 404);
    assert.equal(error.operationId, undefined);
  });
});

describe("writing", () => {
  for (const w of WRITES) {
    test(`${w.name} sends ${w.op} with the input, its operation ID in the body and as the Idempotency-Key`, async () => {
      const { ledger, made, plans } = setup();
      const write = w.build(plans, structuredClone(w.input));
      assert.equal(ledger.calls.length, 0, "nothing is sent until send()");
      assert.deepEqual(made, [write.id], "one operation ID per write");

      const detail = await write.send();
      assert.equal(ledger.calls.length, 1);
      const [call] = ledger.calls;
      assert.equal(`${call.method} ${call.path}`, w.op);
      assert.deepEqual(call.params, { path: w.path });
      assert.deepEqual(call.headers, { "Idempotency-Key": write.id });
      assert.deepEqual(call.body, { ...w.input, id: write.id });
      assert.equal(detail.version, V + 1);
      assert.equal(detail.plan.id, w.name === "create" ? write.id : P);
    });
  }

  test("a write is frozen and its ID can't be swapped", () => {
    const { plans } = setup();
    const write = plans.pledge(P, { version: V, amountMinor: 100 });
    assert.ok(Object.isFrozen(write));
    assert.throws(() => { write.id = id(1); }, TypeError);
  });

  test("a caller's own operation ID is used as is", async () => {
    const { ledger, made, plans } = setup();
    const own = id(0xf1);
    const write = plans.create({ ...WRITES[0].input, id: own });
    assert.equal(write.id, own);
    assert.deepEqual(made, []);
    await write.send();
    assert.equal(ledger.calls[0].headers["Idempotency-Key"], own);
    assert.equal(ledger.calls[0].body.id, own);
  });

  test("each new write gets its own operation ID", () => {
    const { made, plans } = setup();
    const a = plans.contribute(P, { version: V, amountMinor: 1 });
    const b = plans.contribute(P, { version: V, amountMinor: 1 });
    assert.notEqual(a.id, b.id);
    assert.deepEqual(made, [a.id, b.id]);
  });
});

describe("retrying a write", () => {
  test("a write that got no reply rejects as a network failure, keeps the cause and isn't retried on its own", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ before: "network" });
    const write = plans.spend(P, { version: V, amountMinor: 3400, pooled: false });
    const error = await failed(write.send());
    assert.ok(error instanceof PlanRequestError);
    assert.equal(error.kind, "network");
    assert.equal(error.status, 0);
    assert.equal(error.operationId, write.id);
    assert.ok(error.cause instanceof TypeError);
    assert.equal(ledger.calls.length, 1);
    assert.equal(ledger.version, V);
  });

  test("sending again after a lost reply repeats the same key and body, and the ledger applies it once", async () => {
    const { ledger, made, plans } = setup();
    ledger.script.push({ after: "network" });
    const write = plans.contribute(P, { version: V, amountMinor: 2500 });
    assert.equal((await failed(write.send())).kind, "network");
    assert.equal(ledger.version, V + 1, "the first one did land");

    const detail = await write.send();
    assert.equal(detail.version, V + 1);
    assert.equal(ledger.calls.length, 2);
    assert.deepEqual(ledger.calls[1].headers, ledger.calls[0].headers);
    assert.deepEqual(ledger.calls[1].body, ledger.calls[0].body);
    assert.deepEqual([...ledger.applied], [write.id]);
    assert.deepEqual(made, [write.id]);
  });

  test("a fresh write in its place is refused as a conflict, never applied twice", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ after: "network" });
    const input = { version: V, amountMinor: 2500 };
    await failed(plans.contribute(P, input).send());
    const error = await failed(plans.contribute(P, input).send());
    assert.equal(error.kind, "conflict");
    assert.equal(error.code, "plan_changed");
    assert.equal(ledger.applied.size, 1);
  });

  test("changing the input after building the write doesn't change what a retry sends", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ before: "network" });
    const input = structuredClone(WRITES.at(-1).input);
    const write = plans.checkout(P, input);
    input.amountMinor = 1;
    input.tickedIds.push(id(0xc9));
    input.note = "changed";
    await failed(write.send());
    await write.send();
    for (const call of ledger.calls) assert.deepEqual(call.body, { ...WRITES.at(-1).input, id: write.id });
  });

  test("a second send while the first is still out shares it instead of sending again", async () => {
    const { ledger, plans } = setup();
    const write = plans.addItem(P, { version: V, text: "Bread" });
    const first = write.send();
    const second = write.send();
    assert.equal(first, second);
    await Promise.all([first, second]);
    assert.equal(ledger.calls.length, 1);
  });

  test("once settled, sending again goes to the ledger, which replays its reply", async () => {
    const { ledger, plans } = setup();
    const write = plans.tickItem(P, I, { version: V, ticked: true });
    const a = await write.send();
    const b = await write.send();
    assert.equal(ledger.calls.length, 2);
    assert.deepEqual(b, a);
    assert.equal(ledger.applied.size, 1);
  });
});

describe("failures keep their status", () => {
  const cases = [
    { status: 409, error: problem(409, "plan_changed", "Refresh the plan before trying again."), kind: "conflict",
      message: "The plan changed. Refresh and check before trying again." },
    { status: 409, error: problem(409, "request_in_progress"), kind: "conflict", message: "Still saving your last change. Try again in a moment." },
    { status: 403, error: problem(403, "forbidden"), kind: "forbidden", message: "You can't make this change to the plan." },
    { status: 404, error: problem(404, "not_found"), kind: "not-found", message: "This group or plan is no longer available." },
    { status: 400, error: problem(400, "validation_failed", "Choose the date of the shop."), kind: "http", message: "Choose the date of the shop." },
    { status: 422, error: problem(422, "idempotency_key_reused"), kind: "http", message: "Couldn't update the plan. Refresh and try again." },
    { status: 500, error: "upstream exploded", kind: "http", message: "Couldn't update the plan. Refresh and try again." },
  ];

  for (const c of cases) {
    test(`${c.status} ${typeof c.error === "object" ? c.error.code : "text"} rejects as ${c.kind}`, async () => {
      const { ledger, plans } = setup();
      ledger.script.push({ status: c.status, error: c.error });
      const write = plans.withdraw(P, { version: V, amountMinor: 700 });
      const error = await failed(write.send());
      assert.ok(error instanceof PlanRequestError);
      assert.ok(error instanceof Error);
      assert.equal(error.name, "PlanRequestError");
      assert.equal(error.kind, c.kind);
      assert.equal(error.status, c.status);
      assert.equal(error.operationId, write.id);
      assert.equal(error.message, c.message);
      if (typeof c.error === "object") {
        assert.equal(error.code, c.error.code);
        assert.deepEqual(error.problem, c.error);
      } else {
        assert.equal(error.code, undefined);
        assert.equal(error.problem, undefined);
      }
      assert.equal(ledger.calls.length, 1, "no automatic retry");
    });
  }

  test("a stale version comes back from the ledger as a conflict", async () => {
    const { plans } = setup();
    const error = await failed(plans.update(P, { version: V - 1, closed: true }).send());
    assert.equal(error.kind, "conflict");
    assert.equal(error.status, 409);
    assert.equal(error.code, "plan_changed");
  });

  test("a success without a body is not taken as a plan", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ status: 200, data: undefined });
    const error = await failed(plans.reverse(P, { version: V, entryId: id(0xe1) }).send());
    assert.equal(error.kind, "http");
    assert.equal(error.status, 200);
    assert.match(error.message, /Refresh to see whether it saved/);
  });

  test("a read that can't reach the ledger rejects as a network failure", async () => {
    const { ledger, plans } = setup();
    ledger.script.push({ before: "network" });
    const error = await failed(plans.list());
    assert.equal(error.kind, "network");
    assert.equal(error.status, 0);
  });
});

describe("bad input fails before anything is sent", () => {
  test("a group ID and a way to make operation IDs are required", () => {
    const ledger = stubLedger();
    for (const groupId of ["", "  ", undefined, null, 1]) {
      assert.throws(() => planResources(ledger.client, groupId, () => id(1)), { name: "TypeError", message: /group ID/ });
    }
    assert.throws(() => planResources(ledger.client, G), TypeError);
  });

  test("a write needs a plan ID, and a tick an item ID", () => {
    const { ledger, plans } = setup();
    for (const w of WRITES.filter((x) => x.name !== "create")) {
      for (const planId of ["", " ", null]) {
        assert.throws(() => w.build(plans, structuredClone(w.input), planId), { name: "TypeError", message: /plan ID/ }, w.name);
      }
    }
    assert.throws(() => plans.tickItem(P, "", { version: V, ticked: true }), { message: /list item ID/ });
    assert.equal(ledger.calls.length, 0);
  });

  test("a read without a plan ID rejects without a request", async () => {
    const { ledger, plans } = setup();
    await assert.rejects(plans.get(""), { name: "TypeError", message: /plan ID/ });
    assert.equal(ledger.calls.length, 0);
  });

  test("an empty operation ID is refused", () => {
    const { ledger } = setup();
    const plans = planResources(ledger.client, G, () => "");
    assert.throws(() => plans.pledge(P, { version: V, amountMinor: 1 }), { message: /operation ID/ });
  });
});

describe("the module", () => {
  test("imports only types, so Node and both apps can load it as is", () => {
    const code = source("../src/plan-resources.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("is exported from the package barrel, next to the /planning client", () => {
    const barrel = source("../src/index.ts");
    assert.match(barrel, /^export \* from "\.\/plan-resources";$/m);
    assert.match(barrel, /^export \* from "\.\/planning";$/m);
  });
});
