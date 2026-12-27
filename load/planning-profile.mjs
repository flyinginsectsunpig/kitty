// Synthetic Kitty plan snapshot profiler: offline, no network, no packages, no real data.
// Measures response size plus client-side JSON encode/parse timings in this process only.
// The numbers say nothing about backend or network latency.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

export const LABEL =
  'SYNTHETIC: generated plan snapshots with local JSON.stringify/JSON.parse timings only. Not backend or network latency.';

export const PROFILES = Object.freeze([
  Object.freeze({ name: 'small', itemCount: 10, eventCount: 50 }),
  Object.freeze({ name: 'medium', itemCount: 100, eventCount: 1000 }),
  Object.freeze({ name: 'large', itemCount: 500, eventCount: 5000 }),
]);

export const DEFAULT_ITERATIONS = 100;

const MAX_WARMUP = 20;
const SEED = 0x4b177e;
const MONTH = '2026-01';
const MEMBER_COUNT = 4;
const KINDS = ['bill', 'collection', 'budget', 'goal'];
const CATEGORIES = ['housing', 'utilities', 'groceries', 'transport', 'savings', 'other'];
const ACTIONS = ['contribute', 'pay', 'claim', 'release', 'adjust', 'reverse', 'settle'];

// Namespaces keep synthetic ids unique across entity types.
const NS_MEMBER = 1;
const NS_ITEM = 2;
const NS_EVENT = 3;
const NS_REMOVED = 4;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function intBetween(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

// UUID-shaped (version 4 / variant 8 nibbles) but fully deterministic.
function syntheticId(namespace, n) {
  return `${namespace.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function day(rng) {
  return `${MONTH}-${String(intBetween(rng, 1, 28)).padStart(2, '0')}`;
}

function assertCount(name, value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

export function generatePlan(itemCount, eventCount) {
  assertCount('itemCount', itemCount);
  assertCount('eventCount', eventCount);

  const rng = mulberry32(SEED);
  const pick = (list) => list[intBetween(rng, 0, list.length - 1)];
  const members = Array.from({ length: MEMBER_COUNT }, (_, i) => syntheticId(NS_MEMBER, i + 1));

  const items = [];
  for (let i = 0; i < itemCount; i++) {
    const kind = KINDS[i % KINDS.length];
    const amountMinor = intBetween(rng, 500, 250_000);
    const usedMinor = intBetween(rng, 0, amountMinor);
    items.push({
      id: syntheticId(NS_ITEM, i + 1),
      kind,
      title: `Synthetic ${kind} ${i + 1}`,
      category: pick(CATEGORIES),
      amountMinor,
      usedMinor,
      remainingMinor: amountMinor - usedMinor,
      dueOn: kind === 'bill' || kind === 'collection' ? day(rng) : null,
      monthly: kind === 'bill' || kind === 'budget',
      estimated: rng() < 0.2,
      claimedBy: kind === 'bill' && rng() < 0.5 ? pick(members) : null,
      holderId: kind === 'collection' || kind === 'goal' ? pick(members) : null,
      closed: usedMinor === amountMinor,
    });
  }

  const activity = [];
  for (let j = 0; j < eventCount; j++) {
    const action = pick(ACTIONS);
    const actorId = pick(members);
    const itemId = action !== 'settle' && itemCount > 0 ? items[intBetween(rng, 0, itemCount - 1)].id : null;
    activity.push({
      id: syntheticId(NS_EVENT, j + 1),
      itemId,
      action,
      actorId,
      amountMinor: intBetween(rng, 0, 50_000),
      date: day(rng),
      sourceId: action === 'reverse' && j > 0 ? activity[intBetween(rng, 0, j - 1)].id : null,
      reversed: rng() < 0.05,
      note: `Synthetic note ${j + 1}`,
      memberId: action === 'settle' ? members.find((m) => m !== actorId) : null,
    });
  }

  const removedIds = Array.from({ length: Math.min(3, Math.ceil(itemCount / 50)) }, (_, i) =>
    syntheticId(NS_REMOVED, i + 1),
  );

  return {
    version: 1,
    currency: 'USD',
    month: MONTH,
    household: true,
    coordinatorId: members[0],
    meId: members[0],
    reminders: true,
    items,
    activity,
    removedIds,
    missingRates: 0,
  };
}

// Nearest-rank percentile over an ascending array.
function percentile(sorted, p) {
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, index))];
}

function round(ms) {
  return Number(ms.toFixed(4));
}

export function measure(plan, iterations = DEFAULT_ITERATIONS) {
  if (plan === null || typeof plan !== 'object' || !Array.isArray(plan.items) || !Array.isArray(plan.activity)) {
    throw new TypeError('plan must be a Plan object');
  }
  if (!Number.isSafeInteger(iterations) || iterations < 1) {
    throw new RangeError('iterations must be a positive safe integer');
  }

  const text = JSON.stringify(plan);
  const itemCount = plan.items.length;
  const eventCount = plan.activity.length;
  const verify = (parsed) => {
    if (parsed.items.length !== itemCount || parsed.activity.length !== eventCount) {
      throw new Error('round-trip mismatch');
    }
  };

  const warmupIterations = Math.min(iterations, MAX_WARMUP);
  for (let i = 0; i < warmupIterations; i++) {
    verify(JSON.parse(JSON.stringify(plan)));
  }

  const encodeMs = [];
  const parseMs = [];
  for (let i = 0; i < iterations; i++) {
    let start = performance.now();
    const encoded = JSON.stringify(plan);
    encodeMs.push(performance.now() - start);

    start = performance.now();
    const parsed = JSON.parse(encoded);
    parseMs.push(performance.now() - start);
    verify(parsed);
  }
  encodeMs.sort((a, b) => a - b);
  parseMs.sort((a, b) => a - b);

  return {
    synthetic: true,
    items: itemCount,
    events: eventCount,
    bytes: Buffer.byteLength(text, 'utf8'),
    iterations,
    warmupIterations,
    encodeP50Ms: round(percentile(encodeMs, 50)),
    encodeP95Ms: round(percentile(encodeMs, 95)),
    parseP50Ms: round(percentile(parseMs, 50)),
    parseP95Ms: round(percentile(parseMs, 95)),
  };
}

export function parseIterations(argv) {
  const arg = argv.find((a) => a.startsWith('--iterations='));
  if (arg === undefined) return DEFAULT_ITERATIONS;
  const value = Number(arg.slice('--iterations='.length));
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('--iterations must be a positive integer');
  }
  return value;
}

export function runProfiles(iterations = DEFAULT_ITERATIONS) {
  return {
    label: LABEL,
    synthetic: true,
    node: process.version,
    iterations,
    profiles: PROFILES.map((p) => ({
      name: p.name,
      ...measure(generatePlan(p.itemCount, p.eventCount), iterations),
    })),
  };
}

function isMainModule() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  try {
    const report = runProfiles(parseIterations(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
