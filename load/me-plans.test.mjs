import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  ENDPOINT_TAG, PLAN_KINDS, PROFILES, addDays, assignGroups, isPrivateNoStore, localUrl, myPlansProblems, optionsFor,
  planBlueprints, planDay, profileFor, shapeProblems,
} from "./me-plans.mjs";

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const OTHER = "99999999-9999-4999-8999-999999999999";
const ME = "33333333-3333-4333-8333-333333333333";
const id = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

function plan(n, overrides = {}) {
  return {
    id: id(n), kind: "bill", title: `Plan ${n}`, category: "rent", targetMinor: 950000, usedMinor: 0, remainingMinor: 950000,
    dueOn: "2026-12-28", monthly: true, estimated: false, claimedBy: null, holderId: null, closed: false, custody: null,
    pledgedMinor: 0, askPerMemberMinor: null, askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null,
    itemsLeft: null, ...overrides,
  };
}

function entry(groupId, p, needsYou, groupName = groupId === G1 ? "Load flat 1" : "Load trip 1") {
  return { groupId, groupName, groupKind: "casual", currency: "ZAR", plan: p, needsYou };
}

/** A /me/plans answer in the ledger's order and what setup expects of it. */
function fixture() {
  const body = [
    entry(G1, plan(1, { dueOn: "2026-12-28" }), true),
    entry(G2, plan(2, { kind: "pot", category: "accommodation", dueOn: null, monthly: false, custody: "holder", holderId: ME,
      targetMinor: 600000, remainingMinor: 600000, askPerMemberMinor: 150000, askLeftMinor: 150000 }), true),
    entry(G1, plan(3, { kind: "budget", category: "groceries", dueOn: "2026-12-01", monthly: false, targetMinor: 400000,
      remainingMinor: 400000, budgetPeriod: "monthly" }), false),
    entry(G1, plan(4, { dueOn: "2027-01-04", estimated: true }), false),
    entry(G1, plan(5, { kind: "list", category: "groceries", dueOn: null, monthly: false, targetMinor: null,
      remainingMinor: null, itemCount: 2, itemsLeft: 2 }), true),
  ];
  // The list needs you as well; keep the ledger's order (needs you first, then soonest due, undated last).
  body.splice(2, 0, body.pop());
  const expected = {
    groups: { [G1]: { name: "Load flat 1", currency: "ZAR" }, [G2]: { name: "Load trip 1", currency: "ZAR" } },
    plans: {
      [id(1)]: { groupId: G1, kind: "bill", needsYou: true },
      [id(2)]: { groupId: G2, kind: "pot", needsYou: true },
      [id(3)]: { groupId: G1, kind: "budget", needsYou: false },
      [id(4)]: { groupId: G1, kind: "bill", needsYou: false },
      [id(5)]: { groupId: G1, kind: "list", needsYou: true },
    },
  };
  return { body, expected };
}

describe("localUrl", () => {
  it("accepts this machine and the E2E stack's hosts", () => {
    assert.equal(localUrl("http://kitty.localhost", "BASE_URL"), "http://kitty.localhost");
    assert.equal(localUrl("http://kitty.localhost/", "BASE_URL"), "http://kitty.localhost");
    assert.equal(localUrl("http://localhost:8080/api/", "BASE_URL"), "http://localhost:8080/api");
    assert.equal(localUrl("HTTP://127.0.0.1:8180/auth", "X"), "http://127.0.0.1:8180/auth");
    assert.equal(localUrl("https://[::1]:443", "X"), "https://[::1]:443");
    assert.equal(localUrl("http://127.1.2.3", "X"), "http://127.1.2.3");
    assert.equal(localUrl("http://keycloak:8080/auth", "KEYCLOAK_ADMIN_URL", ["keycloak"]), "http://keycloak:8080/auth");
  });

  it("refuses production, look-alikes, credentials and other schemes", () => {
    const refused = [
      "https://kitty-split.example",
      "http://kitty-split",
      "http://kitty.localhost.evil.example",
      "http://localhost.evil.example",
      "http://evil.example/?x=kitty.localhost",
      "http://localhost@evil.example",
      "http://user:pass@localhost",
      "http://128.0.0.1",
      "http://127.0.0.256",
      "http://0.0.0.0",
      "http://10.0.0.5",
      "http://[::2]",
      "http://localhost:99999",
      "http://localhost/#frag",
      "ftp://localhost",
      "localhost",
      "",
      undefined,
    ];
    for (const value of refused) assert.throws(() => localUrl(value, "BASE_URL"), /BASE_URL/, String(value));
  });

  it("only allows an extra host where it is named, exactly", () => {
    assert.throws(() => localUrl("http://keycloak:8080/auth", "BASE_URL"), /BASE_URL/);
    assert.throws(() => localUrl("http://keycloak.evil.example", "X", ["keycloak"]), /X/);
  });
});

describe("profiles and options", () => {
  it("smoke is one test user alone; full is groups of four", () => {
    assert.deepEqual([PROFILES.smoke.users, PROFILES.smoke.groupSize, PROFILES.smoke.scenario.vus], [1, 1, 1]);
    assert.equal(PROFILES.full.users % PROFILES.full.groupSize, 0);
    assert.equal(Math.max(...PROFILES.full.scenario.stages.map((s) => s.target)), PROFILES.full.users);
    assert.throws(() => profileFor("prod"), /LOAD_PROFILE/);
    assert.throws(() => profileFor("constructor"), /LOAD_PROFILE/);
  });

  it("puts latency, errors, checks and a minimum read count behind thresholds", () => {
    for (const name of Object.keys(PROFILES)) {
      const o = optionsFor(name);
      const p = PROFILES[name];
      assert.deepEqual(o.scenarios.plans, p.scenario);
      assert.deepEqual(o.thresholds.http_req_failed, ["rate<0.01"]);
      assert.deepEqual(o.thresholds[`http_req_duration{endpoint:${ENDPOINT_TAG}}`], [`p(95)<${p.p95}`, `p(99)<${p.p99}`]);
      assert.deepEqual(o.thresholds[`http_reqs{endpoint:${ENDPOINT_TAG}}`], ["count>0"]);
      assert.equal(o.thresholds.checks.length, 1);
    }
    assert.deepEqual(optionsFor("smoke").thresholds.checks, ["rate==1"]);
    assert.deepEqual(optionsFor("full").thresholds.checks, ["rate>0.99"]);
  });
});

describe("assignGroups", () => {
  it("puts everyone in exactly one flat and one trip, with trips mixing flats", () => {
    const { flats, trips } = assignGroups(24, 4);
    assert.equal(flats.length, 6);
    assert.equal(trips.length, 6);
    for (const groups of [flats, trips]) {
      assert.ok(groups.every((g) => g.length === 4));
      assert.deepEqual(groups.flat().sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i));
    }
    const flatOf = (u) => Math.floor(u / 4);
    for (const trip of trips) assert.equal(new Set(trip.map(flatOf)).size, 4, `trip ${trip} mixes four flats`);
  });

  it("gives a single smoke user a flat and a trip of their own", () => {
    assert.deepEqual(assignGroups(1, 1), { flats: [[0]], trips: [[0]] });
  });

  it("refuses partial groups and bad counts", () => {
    for (const [users, size] of [[0, 1], [5, 4], [4, 0], [1.5, 1], [4, "4"]]) {
      assert.throws(() => assignGroups(users, size), RangeError, `${users}/${size}`);
    }
  });
});

describe("dates and blueprints", () => {
  it("uses the ledger's UTC+2 planning day", () => {
    assert.equal(planDay(Date.parse("2026-12-23T21:59:59Z")), "2026-12-23");
    assert.equal(planDay(Date.parse("2026-12-23T22:00:00Z")), "2026-12-24");
    assert.equal(addDays("2026-12-28", 5), "2027-01-02");
    assert.equal(addDays("2028-02-27", 2), "2028-02-29");
    assert.throws(() => planDay(Number.NaN), RangeError);
    assert.throws(() => addDays("28/12/2026", 1), RangeError);
  });

  it("seeds realistic rand plans the ledger accepts, with needsYou that follows its rules", () => {
    const today = "2026-12-23";
    const { flat, trip } = planBlueprints(today);
    const all = [...flat, ...trip];
    assert.deepEqual([...new Set(all.map((b) => b.body.kind))].sort(), [...PLAN_KINDS].sort());
    const categories = ["food", "groceries", "transport", "accommodation", "utilities", "rent", "entertainment", "shopping", "other"];
    for (const { body, needsYou, items } of all) {
      assert.ok(body.title.length > 0 && body.title.length <= 120);
      assert.ok(categories.includes(body.category), body.category);
      assert.equal(typeof needsYou, "boolean");
      if (body.kind === "list") {
        assert.deepEqual(Object.keys(body).sort(), ["category", "kind", "title"]);
        assert.ok(items.length > 0 && items.every((i) => i.text && Number.isSafeInteger(i.estimatedPriceMinor)));
        assert.equal(needsYou, true);
      } else {
        assert.ok(Number.isSafeInteger(body.targetMinor) && body.targetMinor > 0);
        assert.equal(items, undefined);
      }
      if (body.kind === "budget") assert.equal(body.dueOn, undefined);
      if (body.monthly) assert.ok(body.kind === "bill" && body.dueOn);
      if (body.estimated) assert.equal(body.kind, "bill");
      if (body.askPerMemberMinor !== undefined) assert.equal(body.kind, "pot");
      // A bill needs you when it is due within a week (none is claimed at seeding).
      if (body.kind === "bill") assert.equal(needsYou, body.dueOn <= addDays(today, 7));
      if (body.kind === "pot") assert.equal(needsYou, body.askPerMemberMinor > 0);
      if (body.kind === "budget") assert.equal(needsYou, false);
    }
    assert.ok(all.some((b) => b.needsYou) && all.some((b) => !b.needsYou));
  });
});

describe("shapeProblems", () => {
  it("accepts every plan kind as the ledger writes it", () => {
    for (const e of fixture().body) assert.deepEqual(shapeProblems(e), []);
  });

  it("names the broken field without echoing its value", () => {
    const bad = entry(G1, plan(1, { usedMinor: 1.5, kind: "loan", custody: "bank", dueOn: "28/12/2026" }), "yes");
    bad.currency = "rand";
    const problems = shapeProblems(bad);
    assert.deepEqual(problems, ["currency", "needsYou", "plan.kind", "plan.usedMinor", "plan.dueOn", "plan.custody"]);
    assert.ok(problems.every((p) => !p.includes("rand") && !p.includes("loan")));
    assert.deepEqual(shapeProblems(null), ["entry is not an object"]);
    assert.deepEqual(shapeProblems({ ...entry(G1, plan(1), true), plan: null }), ["plan"]);
    assert.deepEqual(shapeProblems(entry(G1, plan(5, { kind: "list", itemCount: 1, itemsLeft: 2 }), true)), ["plan.items"]);
    assert.deepEqual(shapeProblems(entry(G1, plan(2, { kind: "pot", custody: null }), true)), ["plan.custody"]);
  });
});

describe("myPlansProblems", () => {
  it("passes the caller's own open plans in the ledger's order", () => {
    const { body, expected } = fixture();
    assert.deepEqual(myPlansProblems(body, expected), []);
  });

  it("allows plans the calendar added in the caller's own groups", () => {
    const { body, expected } = fixture();
    body.push(entry(G1, plan(9, { dueOn: "2027-01-28" }), false));
    assert.deepEqual(myPlansProblems(body, expected), []);
  });

  it("catches another group's plan, a closed plan and a duplicate", () => {
    const { body, expected } = fixture();
    body.push(entry(OTHER, plan(7), false, "Someone else's flat"));
    assert.deepEqual(myPlansProblems(body, expected), ["entry 5 is from a group this user is not in"]);

    const closed = fixture();
    closed.body[0].plan.closed = true;
    assert.deepEqual(myPlansProblems(closed.body, closed.expected), ["entry 0 is closed"]);

    const twice = fixture();
    twice.body.push(structuredClone(twice.body[4]));
    assert.deepEqual(myPlansProblems(twice.body, twice.expected), ["entry 5 is a duplicate"]);
  });

  it("catches a missing seeded plan, a wrong group, kind or needsYou", () => {
    const missing = fixture();
    missing.body.splice(1, 1);
    assert.deepEqual(myPlansProblems(missing.body, missing.expected), ["a seeded plan is missing"]);

    const moved = fixture();
    moved.body[0] = entry(G2, moved.body[0].plan, true);
    assert.deepEqual(myPlansProblems(moved.body, moved.expected), ["entry 0 is under the wrong group", "a seeded plan is missing"]);

    const kind = fixture();
    kind.body[3].plan = { ...kind.body[3].plan, kind: "pot", custody: "holder" };
    assert.deepEqual(myPlansProblems(kind.body, kind.expected), ["entry 3 kind differs"]);

    const urgent = fixture();
    urgent.body[0].needsYou = false;
    assert.ok(myPlansProblems(urgent.body, urgent.expected).includes("entry 0 needsYou differs"));
  });

  it("catches the wrong order and the wrong group details", () => {
    const order = fixture();
    order.body.reverse();
    assert.ok(myPlansProblems(order.body, order.expected).some((p) => p.endsWith("out of order")));

    const due = fixture();
    [due.body[0], due.body[1]] = [due.body[1], due.body[0]]; // undated pot before a dated bill
    assert.deepEqual(myPlansProblems(due.body, due.expected), ["entry 1 is out of order"]);

    const renamed = fixture();
    renamed.body[0].groupName = "Somewhere else";
    assert.deepEqual(myPlansProblems(renamed.body, renamed.expected), ["entry 0 group details differ"]);
  });

  it("treats a non-array or malformed body as a failure, never content", () => {
    const { expected } = fixture();
    assert.deepEqual(myPlansProblems(null, expected), ["body is not an array"]);
    assert.deepEqual(myPlansProblems({ error: "Sam owes R 500" }, expected), ["body is not an array"]);
    const problems = myPlansProblems([{ groupId: "not-a-uuid", groupName: "Sam's flat" }], expected);
    assert.equal(problems[0].startsWith("entry 0 shape: groupId"), true);
    assert.ok(problems.every((p) => !p.includes("Sam")));
    assert.deepEqual(myPlansProblems([], { groups: {}, plans: {} }), []);
  });
});

describe("isPrivateNoStore", () => {
  it("needs both private and no-store", () => {
    assert.equal(isPrivateNoStore("private, no-store"), true);
    assert.equal(isPrivateNoStore("no-store,Private"), true);
    assert.equal(isPrivateNoStore("public, no-store"), false);
    assert.equal(isPrivateNoStore("private, max-age=60"), false);
    assert.equal(isPrivateNoStore(undefined), false);
  });
});

describe("me-plans.js (k6 script)", () => {
  const script = readFileSync(new URL("./me-plans.js", import.meta.url), "utf8");

  it("checks both URLs with the localhost guard before any request", () => {
    assert.match(script, /const BASE = localUrl\(__ENV\.BASE_URL/);
    assert.match(script, /const ADMIN = localUrl\(__ENV\.KEYCLOAK_ADMIN_URL[^\n]*\["keycloak"\]\)/);
    assert.ok(script.indexOf("localUrl(__ENV.BASE_URL") < script.indexOf("export function setup"));
  });

  it("never logs tokens, bodies or setup data", () => {
    const logs = script.split("\n").filter((line) => /console\./.test(line));
    assert.equal(logs.length, 1);
    for (const line of logs) assert.doesNotMatch(line, /token|body|\bres\b|data|expected|JSON\.stringify/i, line);
    // Setup errors carry the status only.
    assert.doesNotMatch(script, /http-debug|res\.body|String\(res/);
  });

  it("defaults to the single-user smoke profile and imports only local modules", () => {
    assert.match(script, /__ENV\.LOAD_PROFILE \|\| "smoke"/);
    for (const [, from] of script.matchAll(/from "([^"]+)"/g)) assert.ok(/^(k6|k6\/http|\.\/)/.test(from), from);
  });
});
