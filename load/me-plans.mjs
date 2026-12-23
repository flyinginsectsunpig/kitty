// Plain helpers for the GET /me/plans load test (me-plans.js). No k6 or Node imports, so k6 runs them and
// `node --test load/me-plans.test.mjs` checks them. Synthetic data only; nothing here talks to a network.

export const ENDPOINT_TAG = "me-plans";
export const GROUP_KINDS = ["casual", "household"];
export const PLAN_KINDS = ["bill", "budget", "pot", "list"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_DAY_OFFSET_MS = 2 * 60 * 60 * 1000; // the ledger's planning day runs at UTC+2

/**
 * Refuses anything but this machine or the E2E stack: http(s) on localhost, *.localhost (kitty.localhost),
 * 127.x.x.x or [::1], with no credentials in the URL. extraHosts names exact hosts on the stack's own Docker
 * network (Keycloak's admin API is `keycloak` there). Returns the URL without a trailing slash.
 */
export function localUrl(value, name, extraHosts = []) {
  const match = typeof value === "string" ? /^(https?):\/\/([^/?#]*)([^?#]*)$/i.exec(value.trim()) : null;
  if (!match) throw new Error(`${name} must be an http(s) URL with no query or fragment`);
  const authority = match[2];
  if (authority.includes("@")) throw new Error(`${name} must not carry credentials`);
  const host = /^(\[[^\]]*\]|[^:]*)(?::(\d{1,5}))?$/.exec(authority);
  if (!host || host[1] === "" || (host[2] !== undefined && Number(host[2]) > 65535)) {
    throw new Error(`${name} has no valid host`);
  }
  const hostname = host[1].toLowerCase();
  if (!isLoopback(hostname) && !extraHosts.includes(hostname)) {
    throw new Error(`${name} must point at localhost, *.localhost or 127.0.0.1 (load tests never leave this machine)`);
  }
  return `${match[1].toLowerCase()}://${authority.toLowerCase()}${match[3].replace(/\/+$/, "")}`;
}

function isLoopback(hostname) {
  if (hostname === "localhost" || hostname === "[::1]") return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost$/.test(hostname)) return true;
  const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  return octets !== null && octets.slice(1).every((o) => Number(o) <= 255);
}

/**
 * smoke: one test user on their own, one virtual user, 30 seconds; it needs nothing from any other run.
 * full: 24 users, each in a flat of 4 and a trip of 4 with people from other flats.
 * Thresholds are starting limits, not measurements: no /me/plans baseline has been recorded yet.
 */
export const PROFILES = Object.freeze({
  smoke: Object.freeze({
    users: 1,
    groupSize: 1,
    scenario: { executor: "constant-vus", vus: 1, duration: "30s" },
    p95: 800,
    p99: 1500,
    checkRate: 1,
  }),
  full: Object.freeze({
    users: 24,
    groupSize: 4,
    scenario: {
      executor: "ramping-vus", startVUs: 0, gracefulRampDown: "15s",
      stages: [{ duration: "30s", target: 24 }, { duration: "2m", target: 24 }, { duration: "15s", target: 0 }],
    },
    p95: 250,
    p99: 500,
    checkRate: 0.99,
  }),
});

export function profileFor(name) {
  if (!Object.prototype.hasOwnProperty.call(PROFILES, name)) {
    throw new Error(`LOAD_PROFILE must be one of ${Object.keys(PROFILES).join(", ")}`);
  }
  return PROFILES[name];
}

/** k6 options for a profile: the read must stay fast, fail under 1% and actually happen at least once. */
export function optionsFor(name) {
  const p = profileFor(name);
  const tag = `{endpoint:${ENDPOINT_TAG}}`;
  return {
    scenarios: { plans: p.scenario },
    setupTimeout: "5m",
    thresholds: {
      http_req_failed: ["rate<0.01"],
      [`http_req_duration${tag}`]: [`p(95)<${p.p95}`, `p(99)<${p.p99}`],
      [`http_reqs${tag}`]: ["count>0"],
      checks: [p.checkRate === 1 ? "rate==1" : `rate>${p.checkRate}`],
    },
  };
}

/**
 * Flats are consecutive users; trips take one person from each of several flats, so every user's /me/plans spans
 * two memberships that overlap with different people. With groups of 1 each user has a flat and a trip alone.
 */
export function assignGroups(users, size) {
  if (!Number.isSafeInteger(users) || users < 1) throw new RangeError("users must be a positive integer");
  if (!Number.isSafeInteger(size) || size < 1 || users % size !== 0) {
    throw new RangeError("users must be a whole number of groups");
  }
  const flats = [];
  for (let i = 0; i < users; i += size) flats.push(range(i, i + size));
  const shuffled = range(0, users).sort((a, b) => (a % size) - (b % size) || a - b);
  const trips = [];
  for (let i = 0; i < users; i += size) trips.push(shuffled.slice(i, i + size));
  return { flats, trips };
}

function range(from, to) {
  const out = [];
  for (let i = from; i < to; i++) out.push(i);
  return out;
}

/** Today's planning day (UTC+2) as YYYY-MM-DD. */
export function planDay(nowMs) {
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be a finite number");
  return new Date(nowMs + PLAN_DAY_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(day, days) {
  if (typeof day !== "string" || !DATE.test(day)) throw new RangeError("day must be YYYY-MM-DD");
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * What a South African flat and a trip plan, in rand cents, with what /me/plans should say about each for the
 * member who reads it: rent is due within a week, the list has things left to get and the pot still asks each
 * member for money, so those need you; the estimated electricity bill, budget and later fuel bill don't.
 */
export function planBlueprints(today) {
  return {
    flat: [
      { body: { kind: "bill", title: "Rent", category: "rent", targetMinor: 950000, dueOn: addDays(today, 5), monthly: true },
        needsYou: true },
      { body: { kind: "bill", title: "Electricity", category: "utilities", targetMinor: 120000, dueOn: addDays(today, 12),
        monthly: true, estimated: true }, needsYou: false },
      { body: { kind: "budget", title: "Groceries", category: "groceries", targetMinor: 400000 }, needsYou: false },
      { body: { kind: "list", title: "Shopping list", category: "groceries" }, needsYou: true,
        items: [{ text: "Milk 2 L", quantity: 2, estimatedPriceMinor: 3299 }, { text: "Brown bread", quantity: 1, estimatedPriceMinor: 1999 }] },
    ],
    trip: [
      { body: { kind: "pot", title: "Durban trip fund", category: "accommodation", targetMinor: 600000, askPerMemberMinor: 150000 },
        needsYou: true },
      { body: { kind: "bill", title: "Fuel", category: "transport", targetMinor: 180000, dueOn: addDays(today, 20) },
        needsYou: false },
    ],
  };
}

const isInt = (n) => Number.isSafeInteger(n);
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const isNullable = (v, test) => v === null || test(v);
const isUuid = (v) => typeof v === "string" && UUID.test(v);
const isDate = (v) => typeof v === "string" && DATE.test(v);

/** Problems with one entry's shape, as short labels with no ids, names or amounts. */
export function shapeProblems(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return ["entry is not an object"];
  const problems = [];
  if (!isUuid(entry.groupId)) problems.push("groupId");
  if (typeof entry.groupName !== "string" || entry.groupName === "") problems.push("groupName");
  if (!GROUP_KINDS.includes(entry.groupKind)) problems.push("groupKind");
  if (typeof entry.currency !== "string" || !/^[A-Z]{3}$/.test(entry.currency)) problems.push("currency");
  if (typeof entry.needsYou !== "boolean") problems.push("needsYou");
  const p = entry.plan;
  if (p === null || typeof p !== "object" || Array.isArray(p)) return [...problems, "plan"];
  if (!isUuid(p.id)) problems.push("plan.id");
  if (!PLAN_KINDS.includes(p.kind)) problems.push("plan.kind");
  if (typeof p.title !== "string" || p.title === "") problems.push("plan.title");
  if (typeof p.category !== "string") problems.push("plan.category");
  if (!isNullable(p.targetMinor, isCount)) problems.push("plan.targetMinor");
  if (!isInt(p.usedMinor)) problems.push("plan.usedMinor");
  if (!isNullable(p.remainingMinor, isInt)) problems.push("plan.remainingMinor");
  if (!isNullable(p.dueOn, isDate)) problems.push("plan.dueOn");
  for (const key of ["monthly", "estimated", "closed"]) if (typeof p[key] !== "boolean") problems.push(`plan.${key}`);
  for (const key of ["claimedBy", "holderId"]) if (!isNullable(p[key], isUuid)) problems.push(`plan.${key}`);
  if (!isCount(p.pledgedMinor)) problems.push("plan.pledgedMinor");
  for (const key of ["askPerMemberMinor", "askLeftMinor"]) if (!isNullable(p[key], isCount)) problems.push(`plan.${key}`);
  if (p.kind === "pot" ? !["members", "holder"].includes(p.custody) : p.custody !== null) problems.push("plan.custody");
  if (p.kind === "list" ? !isCount(p.itemCount) || !isCount(p.itemsLeft) || p.itemsLeft > p.itemCount
    : p.itemCount !== undefined && p.itemCount !== null) problems.push("plan.items");
  return problems;
}

function dueKey(entry) {
  return entry.plan && isDate(entry.plan.dueOn) ? entry.plan.dueOn : "9999-12-31";
}

/**
 * Everything a reader of /me/plans relies on, given what setup made for this user:
 * expected = { groups: { [groupId]: { name, currency } }, plans: { [planId]: { groupId, kind, needsYou } } }.
 * Only the caller's own groups, only open plans, every seeded plan exactly once with the right group, kind and
 * needsYou, and the ledger's order (needs you first, then soonest due). Plans the calendar adds in those same
 * groups are allowed. Returns short labels, never response content.
 */
export function myPlansProblems(body, expected) {
  if (!Array.isArray(body)) return ["body is not an array"];
  const problems = [];
  const seen = {};
  for (let i = 0; i < body.length; i++) {
    const entry = body[i];
    const shape = shapeProblems(entry);
    if (shape.length) {
      problems.push(`entry ${i} shape: ${shape.join(", ")}`);
      continue;
    }
    const group = expected.groups[entry.groupId];
    if (!group) {
      problems.push(`entry ${i} is from a group this user is not in`);
      continue;
    }
    if (entry.groupName !== group.name || entry.currency !== group.currency) problems.push(`entry ${i} group details differ`);
    if (entry.plan.closed) problems.push(`entry ${i} is closed`);
    const key = `${entry.groupId}/${entry.plan.id}`;
    if (seen[key]) problems.push(`entry ${i} is a duplicate`);
    seen[key] = true;
    const want = expected.plans[entry.plan.id];
    if (want) {
      if (want.groupId !== entry.groupId) problems.push(`entry ${i} is under the wrong group`);
      if (want.kind !== entry.plan.kind) problems.push(`entry ${i} kind differs`);
      if (want.needsYou !== entry.needsYou) problems.push(`entry ${i} needsYou differs`);
    }
    if (i > 0 && shapeProblems(body[i - 1]).length === 0) {
      const prev = body[i - 1];
      if ((!prev.needsYou && entry.needsYou) || (prev.needsYou === entry.needsYou && dueKey(prev) > dueKey(entry))) {
        problems.push(`entry ${i} is out of order`);
      }
    }
  }
  for (const planId of Object.keys(expected.plans)) {
    if (!seen[`${expected.plans[planId].groupId}/${planId}`]) problems.push("a seeded plan is missing");
  }
  return problems;
}

/** The plan responses are per person: never cached by a browser or anything in between. */
export function isPrivateNoStore(header) {
  if (typeof header !== "string") return false;
  const parts = header.toLowerCase().split(",").map((s) => s.trim());
  return parts.includes("private") && parts.includes("no-store");
}
