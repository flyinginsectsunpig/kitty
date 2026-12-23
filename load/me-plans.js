// GET /me/plans under load (phase 9): synthetic Keycloak users with realistic flats and trips read their plans the way
// the Plans tab and Home's Next up do. Local only: it refuses any URL that isn't this machine or the E2E stack. It
// never logs tokens or response bodies. LOAD_PROFILE=smoke is one test user on their own; full is 24. load/README.md
import { check, sleep } from "k6";
import http from "k6/http";
import { uuid } from "./lib/ids.js";
import { CLIENT_ID, adminToken, createUser, ensureLoadClient, userToken } from "./lib/keycloak.js";
import * as ledger from "./lib/ledger.js";
import {
  ENDPOINT_TAG, assignGroups, isPrivateNoStore, localUrl, myPlansProblems, optionsFor, planBlueprints, planDay, profileFor,
} from "./me-plans.mjs";

// The same defaults as lib/keycloak.js and lib/ledger.js, checked before any request goes out.
const BASE = localUrl(__ENV.BASE_URL || "http://kitty.localhost", "BASE_URL");
const ADMIN = localUrl(__ENV.KEYCLOAK_ADMIN_URL || "http://127.0.0.1:8180/auth", "KEYCLOAK_ADMIN_URL", ["keycloak"]);
const API = `${BASE}/api`;

const profileName = __ENV.LOAD_PROFILE || "smoke";
const profile = profileFor(profileName);
export const options = optionsFor(profileName);

const SETUP = { kind: "setup" };
const CURRENCY = "ZAR"; // lib/ledger.js creates every group in rands

/** Setup fails on the status alone: response bodies can carry tokens or people's details, so they stay out of logs. */
function must(res, status, what) {
  if (res.status !== status) throw new Error(`setup: ${what}: HTTP ${res.status}`);
  return res;
}

function auth(token, tags) {
  return { headers: { Authorization: `Bearer ${token}` }, tags };
}

function post(token, path, body, name) {
  return http.post(`${API}${path}`, JSON.stringify(body), {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": uuid() },
    tags: { kind: "setup", name },
  });
}

/** The kitty-load client's secret: reuses the client when this stack already has it, so smoke can run on its own, again. */
function loadClientSecret(admin) {
  const found = must(http.get(`${ADMIN}/admin/realms/kitty/clients?clientId=${CLIENT_ID}`, auth(admin, SETUP)), 200,
    "find the kitty-load client").json();
  if (found.length === 0) return ensureLoadClient(admin);
  return must(http.get(`${ADMIN}/admin/realms/kitty/clients/${found[0].id}/client-secret`, auth(admin, SETUP)), 200,
    "read the kitty-load client secret").json("value");
}

/** One group: the first person creates it, the rest join by invite, then the first person adds its plans. */
function seedGroup(people, members, name, blueprints) {
  const owner = people[members[0]];
  const groupId = must(ledger.createGroup(owner.token, name), 201, "create group").json("id");
  for (const i of members.slice(1)) {
    const invite = must(ledger.createInvite(owner.token, groupId), 201, "create invite").json("token");
    must(ledger.acceptInvite(people[i].token, invite), 200, "accept invite");
  }
  const group = must(ledger.getGroup(owner.token, groupId, "setup"), 200, "get group").json();
  if (group.members.length !== members.length) {
    throw new Error(`setup: ${name} has ${group.members.length} members, expected ${members.length}`);
  }

  let version = must(http.get(`${API}/groups/${groupId}/plans`, auth(owner.token, { kind: "setup", name: "GET /groups/{id}/plans" })),
    200, "list plans").json("version");
  const plans = {};
  for (const b of blueprints) {
    const id = uuid();
    version = must(post(owner.token, `/groups/${groupId}/plans`, { id, version, ...b.body }, "POST /groups/{id}/plans"), 201,
      `create ${b.body.kind}`).json("version");
    for (const item of b.items || []) {
      version = must(post(owner.token, `/groups/${groupId}/plans/${id}/items`, { id: uuid(), version, ...item },
        "POST /groups/{id}/plans/{id}/items"), 200, "add list item").json("version");
    }
    plans[id] = { groupId, kind: b.body.kind, needsYou: b.needsYou };
  }
  for (const i of members) {
    people[i].groups[groupId] = { name, currency: CURRENCY };
    Object.assign(people[i].plans, plans);
  }
}

/** Real users, groups and plans, all or nothing; each user leaves with exactly what their /me/plans should show. */
export function setup() {
  const admin = adminToken();
  const secret = loadClientSecret(admin);
  const people = [];
  for (let i = 0; i < profile.users; i++) {
    const token = userToken(createUser(i), secret);
    must(ledger.me(token, "setup"), 200, "GET /me");
    people.push({ token, groups: {}, plans: {} });
  }

  const blueprints = planBlueprints(planDay(Date.now()));
  const { flats, trips } = assignGroups(profile.users, profile.groupSize);
  flats.forEach((members, n) => seedGroup(people, members, `Load flat ${n + 1}`, blueprints.flat));
  trips.forEach((members, n) => seedGroup(people, members, `Load trip ${n + 1}`, blueprints.trip));
  return { users: people.map((p) => ({ token: p.token, expected: { groups: p.groups, plans: p.plans } })) };
}

function json(res) {
  if (res.status !== 200) return null;
  try {
    return res.json();
  } catch (e) {
    return null;
  }
}

let warned = false; // once per virtual user, so a broken response can't flood the output

/** One look at the Plans tab: one read, then 2–5 s before the next, as a person switching between tabs. */
export default function (data) {
  const me = data.users[(__VU - 1) % data.users.length];
  const res = http.get(`${API}/me/plans`, auth(me.token, { kind: "read", name: "GET /me/plans", endpoint: ENDPOINT_TAG }));
  const problems = myPlansProblems(json(res), me.expected);
  check(res, {
    "GET /me/plans → 200": (r) => r.status === 200,
    "GET /me/plans is private, no-store": (r) => isPrivateNoStore(r.headers["Cache-Control"]),
    "GET /me/plans: only my groups' open plans, every seeded one, in order": () => problems.length === 0,
  });
  // The labels name a position and a field, never ids, names, amounts or tokens.
  if (problems.length && !warned) {
    warned = true;
    console.warn(`GET /me/plans (VU ${__VU}): ${problems.slice(0, 5).join("; ")}`);
  }
  sleep(2 + Math.random() * 3);
}
