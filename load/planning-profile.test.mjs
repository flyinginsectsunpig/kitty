import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_ITERATIONS, LABEL, PROFILES, generatePlan, measure } from './planning-profile.mjs';

const SCRIPT = fileURLToPath(new URL('./planning-profile.mjs', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DATE = /^2026-01-(0[1-9]|1[0-9]|2[0-8])$/;
const KINDS = ['bill', 'collection', 'budget', 'goal'];
const MEMBER_PREFIX = '00000001-';

const isCents = (n) => Number.isSafeInteger(n) && n >= 0;

describe('generatePlan', () => {
  it('produces the requested sizes for each profile', () => {
    assert.deepEqual(
      PROFILES.map((p) => [p.name, p.itemCount, p.eventCount]),
      [
        ['small', 10, 50],
        ['medium', 100, 1000],
        ['large', 500, 5000],
      ],
    );
    for (const p of PROFILES) {
      const plan = generatePlan(p.itemCount, p.eventCount);
      assert.equal(plan.items.length, p.itemCount);
      assert.equal(plan.activity.length, p.eventCount);
    }
  });

  it('matches the Plan, PlanItem and PlanEvent shapes', () => {
    const plan = generatePlan(10, 50);
    assert.deepEqual(Object.keys(plan), [
      'version', 'currency', 'month', 'household', 'coordinatorId', 'meId',
      'reminders', 'items', 'activity', 'removedIds', 'missingRates',
    ]);
    assert.equal(typeof plan.version, 'number');
    assert.equal(typeof plan.currency, 'string');
    assert.equal(typeof plan.month, 'string');
    assert.equal(typeof plan.household, 'boolean');
    assert.ok(plan.coordinatorId === null || typeof plan.coordinatorId === 'string');
    assert.equal(typeof plan.meId, 'string');
    assert.equal(typeof plan.reminders, 'boolean');
    assert.equal(typeof plan.missingRates, 'number');
    assert.ok(plan.removedIds.every((id) => typeof id === 'string'));

    for (const item of plan.items) {
      assert.deepEqual(Object.keys(item), [
        'id', 'kind', 'title', 'category', 'amountMinor', 'usedMinor', 'remainingMinor',
        'dueOn', 'monthly', 'estimated', 'claimedBy', 'holderId', 'closed',
      ]);
      assert.ok(KINDS.includes(item.kind));
      assert.ok(item.dueOn === null || DATE.test(item.dueOn));
      for (const key of ['monthly', 'estimated', 'closed']) assert.equal(typeof item[key], 'boolean');
      for (const key of ['claimedBy', 'holderId']) {
        assert.ok(item[key] === null || item[key].startsWith(MEMBER_PREFIX));
      }
    }
    for (const event of plan.activity) {
      assert.deepEqual(Object.keys(event), [
        'id', 'itemId', 'action', 'actorId', 'amountMinor', 'date',
        'sourceId', 'reversed', 'note', 'memberId',
      ]);
      assert.equal(typeof event.action, 'string');
      assert.equal(typeof event.reversed, 'boolean');
      assert.equal(typeof event.note, 'string');
      assert.match(event.date, DATE);
    }
  });

  it('is deterministic for the same counts', () => {
    const a = generatePlan(10, 50);
    const b = generatePlan(10, 50);
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.meId, '00000001-0000-4000-8000-000000000001');
    assert.equal(a.items[0].id, '00000002-0000-4000-8000-000000000001');
    assert.equal(a.items[9].id, '00000002-0000-4000-8000-00000000000a');
    assert.equal(a.activity[0].id, '00000003-0000-4000-8000-000000000001');
    assert.deepEqual(a.removedIds, ['00000004-0000-4000-8000-000000000001']);
  });

  it('uses unique UUID-like identifiers', () => {
    const plan = generatePlan(500, 5000);
    const ids = [...plan.items.map((i) => i.id), ...plan.activity.map((e) => e.id), ...plan.removedIds, plan.meId];
    for (const id of ids) assert.match(id, UUID);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('only references existing items, earlier events and members', () => {
    const plan = generatePlan(100, 1000);
    const itemIds = new Set(plan.items.map((i) => i.id));
    const seen = new Set();
    let withItem = 0;
    for (const event of plan.activity) {
      if (event.itemId !== null) {
        assert.ok(itemIds.has(event.itemId), `unknown itemId ${event.itemId}`);
        withItem++;
      }
      if (event.sourceId !== null) assert.ok(seen.has(event.sourceId), `sourceId ${event.sourceId} not earlier`);
      assert.ok(event.actorId.startsWith(MEMBER_PREFIX));
      assert.ok(event.memberId === null || (event.memberId.startsWith(MEMBER_PREFIX) && event.memberId !== event.actorId));
      seen.add(event.id);
    }
    assert.ok(withItem > 0);
    for (const id of plan.removedIds) assert.ok(!itemIds.has(id));
  });

  it('uses valid integer cents', () => {
    const plan = generatePlan(500, 5000);
    for (const item of plan.items) {
      assert.ok(isCents(item.amountMinor));
      assert.ok(isCents(item.usedMinor));
      assert.ok(isCents(item.remainingMinor));
      assert.ok(item.usedMinor <= item.amountMinor);
      assert.equal(item.remainingMinor, item.amountMinor - item.usedMinor);
      assert.equal(item.closed, item.remainingMinor === 0);
    }
    for (const event of plan.activity) assert.ok(isCents(event.amountMinor));
  });

  it('handles empty plans without dangling references', () => {
    const empty = generatePlan(0, 0);
    assert.deepEqual(empty.items, []);
    assert.deepEqual(empty.activity, []);
    assert.deepEqual(empty.removedIds, []);

    const noItems = generatePlan(0, 20);
    assert.equal(noItems.activity.length, 20);
    assert.ok(noItems.activity.every((e) => e.itemId === null));
  });

  it('rejects invalid counts', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10', undefined]) {
      assert.throws(() => generatePlan(bad, 1), RangeError);
      assert.throws(() => generatePlan(1, bad), RangeError);
    }
  });
});

describe('measure', () => {
  it('reports bytes as the UTF-8 length of the serialized plan', () => {
    const plan = generatePlan(10, 50);
    const result = measure(plan, 5);
    assert.equal(result.bytes, Buffer.byteLength(JSON.stringify(plan), 'utf8'));
    assert.equal(result.items, 10);
    assert.equal(result.events, 50);
    assert.equal(result.iterations, 5);
    assert.equal(result.synthetic, true);
  });

  it('grows in size from small to medium to large', () => {
    const sizes = PROFILES.map((p) => measure(generatePlan(p.itemCount, p.eventCount), 1).bytes);
    assert.ok(sizes[0] > 0);
    assert.ok(sizes[0] < sizes[1], `${sizes[0]} < ${sizes[1]}`);
    assert.ok(sizes[1] < sizes[2], `${sizes[1]} < ${sizes[2]}`);
  });

  it('reports finite, non-negative, ordered timings', () => {
    const result = measure(generatePlan(100, 1000), 25);
    for (const key of ['encodeP50Ms', 'encodeP95Ms', 'parseP50Ms', 'parseP95Ms']) {
      assert.ok(Number.isFinite(result[key]), key);
      assert.ok(result[key] >= 0, key);
    }
    assert.ok(result.encodeP50Ms <= result.encodeP95Ms);
    assert.ok(result.parseP50Ms <= result.parseP95Ms);
    assert.ok(result.warmupIterations >= 1 && result.warmupIterations <= result.iterations);
  });

  it('returns a JSON-compatible result and defaults iterations', () => {
    const result = measure(generatePlan(10, 50));
    assert.equal(result.iterations, DEFAULT_ITERATIONS);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  });

  it('does not mutate the plan', () => {
    const plan = generatePlan(10, 50);
    const before = JSON.stringify(plan);
    measure(plan, 3);
    assert.equal(JSON.stringify(plan), before);
  });

  it('rejects invalid input', () => {
    const plan = generatePlan(1, 1);
    for (const bad of [0, -1, 1.5, Number.NaN, '5']) assert.throws(() => measure(plan, bad), RangeError);
    for (const bad of [null, undefined, 42, {}, { items: [] }]) assert.throws(() => measure(bad, 1), TypeError);
  });
});

describe('CLI', () => {
  it('prints a clearly synthetic JSON report for every profile', () => {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--iterations=2'], { encoding: 'utf8' });
    const report = JSON.parse(stdout);
    assert.equal(report.label, LABEL);
    assert.match(report.label, /synthetic/i);
    assert.match(report.label, /not backend/i);
    assert.equal(report.synthetic, true);
    assert.equal(report.iterations, 2);
    assert.deepEqual(
      report.profiles.map((p) => [p.name, p.items, p.events]),
      PROFILES.map((p) => [p.name, p.itemCount, p.eventCount]),
    );
    for (const p of report.profiles) {
      assert.ok(p.bytes > 0);
      assert.ok(p.parseP95Ms >= 0 && p.encodeP95Ms >= 0);
    }
  });

  it('exits non-zero on invalid iterations', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--iterations=0'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /iterations/);
  });
});
