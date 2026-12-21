import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { START_PATH, StartRequestError, startGroup, startGroupWithPlan } from "../src/start-plan.ts";

// Runs under plain `node --test`; the package's Vitest run also collects *.test.mjs, so hand it its own runner there.
const { describe, test } = process.env.VITEST ? await import("vitest") : await import("node:test");

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = id(0xd1);

const problem = (status, code, detail) => ({ status, title: code, code, ...(detail ? { detail } : {}) });

const draft = () => ({
  group: { name: "Flat 4B", baseCurrency: "ZAR", colour: "teal", kind: "household" },
  plan: { kind: "pot", title: "House pot", category: "other", targetMinor: 50000, monthly: false, estimated: false, askPerMemberMinor: 5000 },
});

/**
 * The ledger behind POST /groups/with-plan, as openapi-fetch hands it back: a reused Idempotency-Key with the same request
 * replays the stored reply and with another request gets 422; a group or plan ID already used gets 409 already_exists.
 * `script` queues one-off behaviour for the next calls, in order: { before: "network" } fails before the ledger sees it,
 * { after: "network" } makes the group and then loses the reply, { hold: true } keeps the reply until release() is called,
 * and { status, data, error } answers with exactly that.
 */
function stubLedger() {
  const calls = [];
  const replies = new Map();
  const groups = new Set();
  const plans = new Set();
  const script = [];
  const held = [];
  const ledger = { calls, groups, script, release: () => held.splice(0).forEach((go) => go()) };

  const reply = (status, data, error) => {
    const response = new Response(null, { status });
    return response.ok ? { data, response } : { error, response };
  };

  function start(body) {
    if (groups.has(body.group.id) || plans.has(body.plan.id)) return { status: 409, error: problem(409, "already_exists") };
    groups.add(body.group.id);
    plans.add(body.plan.id);
    const member = { id: id(0xe1), displayName: "Me", userId: ME, isPlaceholder: false, paymentDetails: null };
    return {
      status: 201,
      data: {
        group: { id: body.group.id, name: body.group.name, baseCurrency: body.group.baseCurrency, members: [member],
          colour: body.group.colour ?? null, kind: body.group.kind ?? "casual", coordinatorMemberId: member.id },
        plan: { version: 1, currency: body.group.baseCurrency, month: "2026-12", meId: member.id, missingRates: 0, activity: [],
          plan: { id: body.plan.id, kind: body.plan.kind, title: body.plan.title, holderId: member.id } },
      },
    };
  }

  ledger.transport = async (path, init) => {
    calls.push({ path, headers: init.headers, body: init.body });
    const next = script.shift();
    if (next?.hold) await new Promise((go) => held.push(go));
    if (next?.before === "network") throw new TypeError("fetch failed");
    if (next?.status) return reply(next.status, next.data, next.error);
    const key = init.headers?.["Idempotency-Key"];
    if (!key) return reply(400, undefined, problem(400, "idempotency_key_required"));
    const request = `${path} ${JSON.stringify(init.body)}`;
    const seen = replies.get(key);
    if (seen) return seen.request === request ? reply(seen.status, seen.data, seen.error) : reply(422, undefined, problem(422, "idempotency_key_reused"));
    const result = start(init.body);
    replies.set(key, { request, ...result });
    if (next?.after === "network") throw new TypeError("fetch failed");
    return reply(result.status, result.data, result.error);
  };
  return ledger;
}

function setup() {
  const ledger = stubLedger();
  const made = [];
  const uuid = () => {
    made.push(id(0x1000 + made.length));
    return made.at(-1);
  };
  // Only an omitted draft falls back to draft(); an explicit undefined is passed through so validation can refuse it.
  const build = (...args) => startGroupWithPlan(ledger.transport, uuid, args.length === 0 ? draft() : args[0]);
  return { ledger, made, uuid, build };
}

/**
 * The generated LedgerClient as startGroup sees it: only POST, which hands back what openapi-fetch does. Any other method
 * fails the test, and every POST is recorded as the client got it, before the ledger sees it.
 */
function stubClient(ledger) {
  const posts = [];
  const other = (method) => () => assert.fail(`startGroup used client.${method}`);
  const client = {
    posts,
    GET: other("GET"), PUT: other("PUT"), PATCH: other("PATCH"), DELETE: other("DELETE"),
    POST: (path, init, ...rest) => {
      posts.push({ path, init: structuredClone(init), rest });
      return ledger.transport(path, init);
    },
  };
  return client;
}

function bound() {
  const { ledger, made, uuid } = setup();
  const client = stubClient(ledger);
  return { ledger, made, client, build: (input = draft()) => startGroup(client, uuid, input) };
}

async function failed(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected the request to fail");
}

describe("building a start", () => {
  test("makes the group and plan IDs, sends nothing yet, and fixes the plan at version 0", () => {
    const { ledger, made, build } = setup();
    const start = build();
    assert.equal(ledger.calls.length, 0, "nothing is sent until send()");
    assert.deepEqual(made, [start.groupId, start.planId]);
    assert.equal(start.key, start.groupId);
    assert.deepEqual(start.body, {
      group: { ...draft().group, id: start.groupId },
      plan: { ...draft().plan, id: start.planId, version: 0 },
    });
  });

  test("uses the caller's own IDs as they are", () => {
    const { made, build } = setup();
    const input = draft();
    input.group.id = id(0xa1);
    input.plan.id = id(0xb1);
    const start = build(input);
    assert.deepEqual([start.groupId, start.planId, start.key], [id(0xa1), id(0xb1), id(0xa1)]);
    assert.deepEqual(made, []);
  });

  test("each start gets its own IDs and key", () => {
    const { build } = setup();
    const a = build();
    const b = build();
    assert.notEqual(a.key, b.key);
    assert.notEqual(a.planId, b.planId);
  });

  test("each kind of plan is built as given", () => {
    const { build } = setup();
    const kinds = {
      bill: { targetMinor: 120000, dueOn: "2026-12-28", monthly: true, estimated: true },
      budget: { targetMinor: 300000, budgetPeriod: "until", budgetEndsOn: "2027-03-01", month: "2026-12" },
      pot: { askPerMemberMinor: 5000 },
      list: {},
    };
    for (const [kind, extra] of Object.entries(kinds)) {
      const plan = { kind, title: kind, category: "other", monthly: false, estimated: false, ...extra };
      const start = build({ group: draft().group, plan });
      assert.deepEqual(start.body.plan, { ...plan, id: start.planId, version: 0 }, kind);
    }
  });

  test("the start and its body are frozen, all the way down", () => {
    const { build } = setup();
    const start = build();
    for (const value of [start, start.body, start.body.group, start.body.plan]) assert.ok(Object.isFrozen(value));
    assert.throws(() => { start.key = id(1); }, TypeError);
    assert.throws(() => { start.body.plan.title = "Other"; }, TypeError);
  });

  test("a version in the draft can't move the plan off 0", () => {
    const { build } = setup();
    const input = draft();
    input.plan.version = 4;
    assert.equal(build(input).body.plan.version, 0);
  });
});

describe("sending a start", () => {
  test("posts the body to the route, with the group's ID as the Idempotency-Key", async () => {
    const { ledger, build } = setup();
    const start = build();
    const started = await start.send();
    assert.equal(ledger.calls.length, 1);
    const [call] = ledger.calls;
    assert.equal(call.path, START_PATH);
    assert.equal(START_PATH, "/groups/with-plan");
    assert.deepEqual(call.headers, { "Idempotency-Key": start.groupId });
    assert.deepEqual(call.body, start.body);
    assert.equal(started.group.id, start.groupId);
    assert.equal(started.plan.plan.id, start.planId);
    assert.equal(started.plan.plan.holderId, started.group.members[0].id, "the creator holds the pot");
  });

  test("the transport gets its own copy, so nothing it changes reaches a retry", async () => {
    const { ledger, uuid } = setup();
    ledger.script.push({ before: "network" });
    const sent = [];
    const transport = (path, init) => {
      sent.push(structuredClone(init.body));
      init.body.plan.title = "Tampered";
      return ledger.transport(path, init);
    };
    const start = startGroupWithPlan(transport, uuid, draft());
    await failed(start.send());
    await start.send();
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(sent[1].plan.title, "House pot");
    assert.equal(start.body.plan.title, "House pot");
  });

  test("changing the draft after building doesn't change what is sent", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ before: "network" });
    const input = draft();
    const start = build(input);
    input.group.name = "Changed";
    input.plan.targetMinor = 1;
    input.plan.title = "Changed";
    await failed(start.send());
    await start.send();
    for (const call of ledger.calls) assert.deepEqual(call.body, start.body);
    assert.equal(start.body.group.name, "Flat 4B");
  });

  test("a second send while the first is still out shares it instead of sending again", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ hold: true });
    const start = build();
    const first = start.send();
    const second = start.send();
    assert.equal(first, second);
    await Promise.resolve();
    ledger.release();
    await Promise.all([first, second]);
    assert.equal(ledger.calls.length, 1);
  });

  test("once started, sending again returns the same group without asking the ledger", async () => {
    const { ledger, build } = setup();
    const start = build();
    const a = await start.send();
    const b = await start.send();
    assert.equal(b, a);
    assert.equal(ledger.calls.length, 1);
    assert.equal(ledger.groups.size, 1);
  });
});

describe("retrying a start", () => {
  test("no reply rejects as a network failure, keeps the cause and isn't retried on its own", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ before: "network" });
    const start = build();
    const error = await failed(start.send());
    assert.ok(error instanceof StartRequestError);
    assert.equal(error.kind, "network");
    assert.equal(error.status, 0);
    assert.equal(error.key, start.key);
    assert.ok(error.cause instanceof TypeError);
    assert.equal(ledger.calls.length, 1);
    assert.equal(ledger.groups.size, 0);
  });

  test("sending again after a lost reply repeats the same key and body, and the group is made once", async () => {
    const { ledger, made, build } = setup();
    ledger.script.push({ after: "network" });
    const start = build();
    assert.equal((await failed(start.send())).kind, "network");
    assert.equal(ledger.groups.size, 1, "the first one did land");

    const started = await start.send();
    assert.equal(started.group.id, start.groupId);
    assert.equal(ledger.calls.length, 2);
    assert.deepEqual(ledger.calls[1].headers, ledger.calls[0].headers);
    assert.deepEqual(ledger.calls[1].body, ledger.calls[0].body);
    assert.equal(ledger.groups.size, 1);
    assert.deepEqual(made, [start.groupId, start.planId], "no new IDs for a retry");
  });

  test("a fresh start rebuilt from the same draft and IDs shares the key, so the ledger replays the group it made", async () => {
    const { ledger, made, build } = setup();
    ledger.script.push({ after: "network" });
    const input = draft();
    input.group.id = id(0xa1);
    input.plan.id = id(0xb1);
    await failed(build(input).send());
    const again = build(input);
    assert.equal(again.key, id(0xa1));
    assert.equal((await again.send()).group.id, id(0xa1));
    assert.equal(ledger.groups.size, 1);
    assert.deepEqual(made, []);
  });

  test("a start reusing a plan ID under another group is refused as a conflict, never made twice", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ after: "network" });
    const input = draft();
    input.group.id = id(0xa1);
    input.plan.id = id(0xb1);
    await failed(build(input).send());
    const other = build({ group: { ...input.group, id: id(0xa2) }, plan: input.plan });
    const error = await failed(other.send());
    assert.equal(error.kind, "conflict");
    assert.equal(error.code, "already_exists");
    assert.equal(error.key, id(0xa2));
    assert.equal(ledger.groups.size, 1);
  });
});

describe("failures keep their status", () => {
  const cases = [
    { status: 400, error: problem(400, "validation_failed", "Enter a title up to 120 characters."), kind: "refused",
      message: "Enter a title up to 120 characters." },
    { status: 400, error: problem(400, "currency_unsupported"), kind: "refused", message: "Check the group and its plan, then try again." },
    { status: 409, error: problem(409, "already_exists"), kind: "conflict",
      message: "This group has already been started. Refresh your groups to find it." },
    { status: 409, error: problem(409, "request_in_progress"), kind: "conflict", message: "Still starting your group. Try again in a moment." },
    { status: 401, error: problem(401, "unauthorized"), kind: "http", message: "Couldn't start the group. Try again." },
    { status: 422, error: problem(422, "idempotency_key_reused"), kind: "http", message: "Couldn't start the group. Try again." },
    { status: 500, error: "upstream exploded", kind: "http", message: "Couldn't start the group. Try again." },
  ];

  for (const c of cases) {
    test(`${c.status} ${typeof c.error === "object" ? c.error.code : "text"} rejects as ${c.kind}`, async () => {
      const { ledger, build } = setup();
      ledger.script.push({ status: c.status, error: c.error });
      const start = build();
      const error = await failed(start.send());
      assert.ok(error instanceof StartRequestError);
      assert.ok(error instanceof Error);
      assert.equal(error.name, "StartRequestError");
      assert.equal(error.kind, c.kind);
      assert.equal(error.status, c.status);
      assert.equal(error.key, start.key);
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

  test("a success without a body is not taken as a start", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ status: 201, data: undefined });
    const error = await failed(build().send());
    assert.equal(error.kind, "http");
    assert.equal(error.status, 201);
    assert.match(error.message, /Refresh to see whether it saved/);
  });

  test("after a failure the same start can be sent again", async () => {
    const { ledger, build } = setup();
    ledger.script.push({ status: 500, error: "busy" });
    const start = build();
    await failed(start.send());
    const started = await start.send();
    assert.equal(started.group.id, start.groupId);
    assert.equal(ledger.calls.length, 2);
  });
});

describe("bad input fails before anything is sent", () => {
  test("a transport and a way to make IDs are required", () => {
    const { ledger, uuid } = setup();
    assert.throws(() => startGroupWithPlan(undefined, uuid, draft()), { name: "TypeError", message: /send/ });
    assert.throws(() => startGroupWithPlan(ledger.transport, undefined, draft()), { name: "TypeError", message: /make IDs/ });
    assert.equal(ledger.calls.length, 0);
  });

  test("a group, a plan and the plan's kind are required", () => {
    const { ledger, build } = setup();
    assert.throws(() => build(undefined), { message: /the group/ });
    assert.throws(() => build({ plan: draft().plan }), { message: /the group/ });
    assert.throws(() => build({ group: draft().group }), { message: /first plan/ });
    for (const kind of [undefined, null]) {
      assert.throws(() => build({ group: draft().group, plan: { ...draft().plan, kind } }), { message: /kind/ });
    }
    assert.equal(ledger.calls.length, 0);
  });

  test("a holder is refused: the creator holds a new group's pot", () => {
    const { ledger, made, build } = setup();
    assert.throws(() => build({ group: draft().group, plan: { ...draft().plan, holderId: ME } }), { name: "TypeError", message: /holder/ });
    assert.deepEqual(made, []);
    assert.equal(ledger.calls.length, 0);
  });

  test("an empty ID is refused, made or given", () => {
    const { ledger } = setup();
    assert.throws(() => startGroupWithPlan(ledger.transport, () => "", draft()), { message: /group ID/ });
    assert.throws(() => startGroupWithPlan(ledger.transport, () => " ", { ...draft(), group: { ...draft().group, id: id(1) } }),
      { message: /plan ID/ });
    assert.throws(() => startGroupWithPlan(ledger.transport, () => id(2), { ...draft(), group: { ...draft().group, id: "" } }),
      { message: /group ID/ });
    assert.equal(ledger.calls.length, 0);
  });
});

describe("starting with the ledger client", () => {
  test("posts once through client.POST, with exactly the start's path, body and key, and resolves to the ledger's reply", async () => {
    const { ledger, client, build } = bound();
    const start = build();
    assert.equal(client.posts.length, 0, "nothing is sent until send()");
    const started = await start.send();
    assert.equal(client.posts.length, 1);
    const [post] = client.posts;
    assert.equal(post.path, "/groups/with-plan");
    assert.deepEqual(post.init, { body: start.body, headers: { "Idempotency-Key": start.groupId } });
    assert.deepEqual(post.rest, [], "nothing else is handed to the client");
    assert.deepEqual(Object.keys(started), ["group", "plan"]);
    assert.equal(started.group.id, start.groupId);
    assert.equal(started.group.coordinatorMemberId, started.group.members[0].id);
    assert.equal(started.plan.plan.id, start.planId);
    assert.equal(started.plan.plan.holderId, started.group.members[0].id, "the creator holds the pot");
    assert.equal(ledger.groups.size, 1);
  });

  test("the start it builds is frozen and fixed at version 0, as an unbound one is", () => {
    const { build } = bound();
    const input = draft();
    input.plan.version = 4;
    const start = build(input);
    for (const value of [start, start.body, start.body.group, start.body.plan]) assert.ok(Object.isFrozen(value));
    assert.equal(start.body.plan.version, 0);
    assert.equal(start.key, start.groupId);
  });

  const statuses = [
    { reply: { before: "network" }, kind: "network", status: 0 },
    { reply: { status: 400, error: problem(400, "validation_failed", "Enter a title.") }, kind: "refused", status: 400, code: "validation_failed" },
    { reply: { status: 409, error: problem(409, "already_exists") }, kind: "conflict", status: 409, code: "already_exists" },
    { reply: { status: 409, error: problem(409, "request_in_progress") }, kind: "conflict", status: 409, code: "request_in_progress" },
    { reply: { status: 422, error: problem(422, "idempotency_key_reused") }, kind: "http", status: 422, code: "idempotency_key_reused" },
    { reply: { status: 500, error: "upstream exploded" }, kind: "http", status: 500 },
    { reply: { status: 201, data: undefined }, kind: "http", status: 201 },
  ];

  for (const s of statuses) {
    test(`a ${s.status || "lost"} reply through the client rejects as ${s.kind}${s.code ? ` ${s.code}` : ""}`, async () => {
      const { ledger, client, build } = bound();
      ledger.script.push(s.reply);
      const start = build();
      const error = await failed(start.send());
      assert.ok(error instanceof StartRequestError);
      assert.equal(error.kind, s.kind);
      assert.equal(error.status, s.status);
      assert.equal(error.code, s.code);
      assert.equal(error.key, start.key);
      assert.equal(client.posts.length, 1, "no automatic retry");
    });
  }

  test("a retry after a lost reply posts the same frozen key and body, makes no new IDs, and the group is made once", async () => {
    const { ledger, made, client, build } = bound();
    ledger.script.push({ after: "network" });
    const start = build();
    assert.equal((await failed(start.send())).kind, "network");
    assert.equal(ledger.groups.size, 1, "the first one did land");

    const started = await start.send();
    assert.equal(started.group.id, start.groupId);
    assert.equal(client.posts.length, 2);
    assert.deepEqual(client.posts[1], client.posts[0]);
    assert.deepEqual(client.posts[1].init.body, start.body);
    assert.equal(ledger.groups.size, 1);
    assert.deepEqual(made, [start.groupId, start.planId], "no new IDs for a retry");

    assert.equal(await start.send(), started, "once started, the client isn't asked again");
    assert.equal(client.posts.length, 2);
  });

  test("a send while one is still out shares it", async () => {
    const { ledger, client, build } = bound();
    ledger.script.push({ hold: true });
    const start = build();
    const first = start.send();
    assert.equal(start.send(), first);
    await Promise.resolve();
    ledger.release();
    await first;
    assert.equal(client.posts.length, 1);
  });

  test("a client without POST is refused before any ID is made or anything is sent", () => {
    const { ledger, made, uuid } = setup();
    for (const client of [undefined, null, {}, { POST: "nope" }]) {
      assert.throws(() => startGroup(client, uuid, draft()), { name: "TypeError", message: /ledger client/ });
    }
    assert.deepEqual(made, []);
    assert.equal(ledger.calls.length, 0);
  });

  test("bad input is still refused through the client, before anything is sent", () => {
    const { client, build } = bound();
    assert.throws(() => startGroup(client, undefined, draft()), { name: "TypeError", message: /make IDs/ });
    assert.throws(() => build({ group: draft().group, plan: { ...draft().plan, holderId: ME } }), { message: /holder/ });
    assert.throws(() => build({ group: draft().group, plan: { ...draft().plan, kind: null } }), { message: /kind/ });
    assert.equal(client.posts.length, 0);
  });
});

describe("the module", () => {
  test("imports only types, so Node and both apps can load it as is", () => {
    const code = source("../src/start-plan.ts");
    assert.doesNotMatch(code, /^\s*import\s+(?!type\b)/m);
    assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
  });

  test("builds its request and reply from the generated schemas, each of which exists", () => {
    const code = source("../src/start-plan.ts");
    const schema = source("../../api-client/src/schema.d.ts");
    for (const name of ["CreateGroupWithPlanRequest", "GroupWithPlanDto", "CreateGroupDto", "CreatePlanRequest"]) {
      assert.ok(code.includes(`Schemas["${name}"]`), name);
      assert.match(schema, new RegExp(`^ {8}${name}: \\{\\r?$`, "m"), name);
    }
  });

  test("the generated route takes that request and answers 201 with that reply", () => {
    const schema = source("../../api-client/src/schema.d.ts").replace(/\r\n/g, "\n");
    const block = (head) => schema.match(new RegExp(`^ {4}${head}: \\{\\r?\\n([\\s\\S]*?)^ {4}\\};\\r?$`, "m"))?.[1];
    const route = block(`"${START_PATH}"`);
    assert.ok(route, "the route is in the generated paths");
    assert.match(route, /^ {8}post: operations\["CreateGroupWithPlan"\];\r?$/m);
    const operation = block("CreateGroupWithPlan");
    assert.ok(operation, "its operation is generated");
    assert.ok(operation.includes(`"application/json": components["schemas"]["CreateGroupWithPlanRequest"];`));
    assert.match(operation, /^ {12}201: \{/m);
    assert.ok(operation.includes(`"application/json": components["schemas"]["GroupWithPlanDto"];`));
    assert.equal(schema.match(/^ {8}(?:CreateGroupWithPlanRequest|GroupWithPlanDto): \{[\s\S]*?^ {8}\};/gm)?.join("\n"),
      [
        "        CreateGroupWithPlanRequest: {",
        "            group: components[\"schemas\"][\"CreateGroupDto\"];",
        "            plan: components[\"schemas\"][\"CreatePlanRequest\"];",
        "        };",
        "        GroupWithPlanDto: {",
        "            group: components[\"schemas\"][\"GroupDto\"];",
        "            plan: components[\"schemas\"][\"PlanResourceDetailDto\"];",
        "        };",
      ].join("\n"));
  });

  test("the client binding posts with the typed client, and the barrel exports it", () => {
    const code = source("../src/start-plan.ts");
    assert.match(code, /^export function startGroup\(client: LedgerClient,/m);
    assert.ok(code.includes("startGroupWithPlan((path, init) => client.POST(path, init), uuid, draft)"));
    assert.match(source("../src/index.ts"), /^export \* from "\.\/start-plan";\r?$/m);
  });
});
