// Kitty's load test (phase 5e): about 50 real people in groups of 4, using the ledger API the way the apps do, against
// the E2E stack. It passes when errors stay under 1%, p95 stays under 500 ms (reads) / 800 ms (writes), checks pass,
// and every group's balances still sum to zero afterwards. load/README.md;
// docs/superpowers/specs/2026-11-29-kitty-phase5e-k6-design.md
import { check, sleep } from "k6";
import { adminToken, createUser, ensureLoadClient, userToken } from "./lib/keycloak.js";
import * as ledger from "./lib/ledger.js";

const PROFILES = {
  // The real test: ramp to 50 people, hold for 3 minutes, ramp down.
  full: { executor: "ramping-vus", startVUs: 0, gracefulRampDown: "30s",
    stages: [{ duration: "1m", target: 50 }, { duration: "3m", target: 50 }, { duration: "30s", target: 0 }] },
  // For working on the script: one group of 4 for 20 seconds.
  smoke: { executor: "constant-vus", vus: 4, duration: "20s" },
};
const profile = __ENV.LOAD_PROFILE || "full";
if (!PROFILES[profile]) throw new Error(`LOAD_PROFILE must be one of ${Object.keys(PROFILES).join(", ")}`);
const maxVUs = profile === "full" ? 50 : PROFILES[profile].vus;

export const options = {
  scenarios: { visits: PROFILES[profile] },
  setupTimeout: "5m",
  teardownTimeout: "2m",
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:read}": ["p(95)<500"],
    "http_req_duration{kind:write}": ["p(95)<800"],
    checks: ["rate>0.99"],
  },
};

const GROUP_SIZE = 4;

function ok(res, status, what) {
  return check(res, { [`${what} → ${status}`]: (r) => r.status === status });
}

function must(res, status, what) {
  if (res.status !== status) throw new Error(`setup: ${what}: ${res.status} ${String(res.body).slice(0, 200)}`);
  return res;
}

/** Real users and real groups, all or nothing: a run never starts with fewer people than it says. */
export function setup() {
  const admin = adminToken();
  const secret = ensureLoadClient(admin);
  const count = Math.ceil(maxVUs / GROUP_SIZE) * GROUP_SIZE;
  const people = [];
  for (let i = 0; i < count; i++) {
    const user = createUser(admin, i);
    const token = userToken(user, secret);
    const meId = must(ledger.me(token, "setup"), 200, "GET /me").json("id");
    people.push({ token, meId });
  }

  const users = [];
  for (let g = 0; g < count / GROUP_SIZE; g++) {
    const members = people.slice(g * GROUP_SIZE, (g + 1) * GROUP_SIZE);
    const groupId = must(ledger.createGroup(members[0].token, `Load ${g}`), 201, "create group").json("id");
    for (const m of members.slice(1)) {
      const invite = must(ledger.createInvite(members[0].token, groupId), 201, "create invite").json("token");
      must(ledger.acceptInvite(m.token, invite), 200, "accept invite");
    }
    const group = must(ledger.getGroup(members[0].token, groupId, "setup"), 200, "get group").json();
    if (group.members.length !== GROUP_SIZE) throw new Error(`setup: group ${g} has ${group.members.length} members`);
    const memberIds = group.members.map((m) => m.id);
    for (const p of members) {
      const mine = group.members.find((m) => m.userId === p.meId);
      if (!mine) throw new Error(`setup: user ${p.meId} isn't in group ${g}`);
      users.push({ token: p.token, groupId, memberId: mine.id, memberIds });
    }
  }
  return { users };
}

const between = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

/** One visit by one person. At most one write per visit and 3–6 s between visits: ≤ 20 writes a minute each. */
export default function (data) {
  const me = data.users[(__VU - 1) % data.users.length];
  ok(ledger.listGroups(me.token), 200, "list groups");
  ok(ledger.getBalances(me.token, me.groupId), 200, "balances");
  ok(ledger.listExpenses(me.token, me.groupId), 200, "expenses");

  const roll = Math.random();
  if (roll < 0.25) {
    ok(ledger.addEqualExpense(me.token, me.groupId, me.memberId, me.memberIds, between(1000, 50000)), 201, "add expense");
  } else if (roll < 0.3) {
    const others = me.memberIds.filter((id) => id !== me.memberId);
    const to = others[between(0, others.length - 1)];
    ok(ledger.recordSettlement(me.token, me.groupId, me.memberId, to, between(100, 5000)), 201, "settle up");
  }
  sleep(3 + Math.random() * 3);
}

/** The money stays right under concurrency: in every group, what's owed and what's due cancel out exactly. */
export function teardown(data) {
  const groups = new Map();
  for (const u of data.users) if (!groups.has(u.groupId)) groups.set(u.groupId, u.token);
  if (groups.size === 0) throw new Error("money check: no groups to check");
  const wrong = [];
  for (const [groupId, token] of groups) {
    const res = must(ledger.getBalances(token, groupId, "setup"), 200, "balances for the money check");
    let sum = 0;
    for (const c of res.json("currencies")) for (const m of c.members) sum += m.netMinor;
    check(sum, { "group balances sum to zero": (s) => s === 0 });
    if (sum !== 0) wrong.push(`${groupId}: ${sum}`);
  }
  if (wrong.length) throw new Error(`money check failed, balances don't sum to zero: ${wrong.join("; ")}`);
  console.log(`money check: ${groups.size} groups, every one sums to zero`);
}
