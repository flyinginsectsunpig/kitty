import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  FAULTS, RECONCILE, SEED, manifest, parseFault, reconcileFiles, reconcileTotals, rehearse,
} from './recovery-rehearsal.mjs';

const TOTALS = {
  groups: { casual: 5, household: 5 },
  coordinators: 5,
  members: '29/5/40',
  memberships: '0f343b0931126a20f133d67c2b018a3b',
  plans: { bill: '18:9000', list: '20:0' },
  pledges: '286:4000',
  blobs: 3,
};

const empty = () => Buffer.alloc(0);
const rehearsalDirs = () => new Set(readdirSync(tmpdir()).filter((d) => d.startsWith('kitty-rehearsal-')));

/**
 * Plays both containers without Docker: the target restores what the source held, unless a fault was applied to it,
 * `drift` changes its totals or `dropRow` loses a blob row. `fail` makes a matching docker call throw.
 */
function fakeDocker({ fail, drift, dropRow } = {}) {
  const calls = [];
  const blobs = {};
  let damaged = false;
  const run = (args, input) => {
    const sql = input === undefined ? '' : String(input);
    calls.push({ args, sql });
    if (fail && fail(args)) throw new Error('simulated docker failure');
    if (args[0] === 'run' || args[0] === 'rm' || args.includes('pg_isready') || args.includes('pg_restore')) return empty();
    if (args.includes('pg_dump')) return Buffer.from('synthetic dump');
    assert.ok(args.includes('psql'), `unexpected docker ${args.join(' ')}`);
    const target = args[2].includes('-dst-');
    if (sql === SEED) return empty();
    if (sql.startsWith('INSERT INTO blobs')) {
      for (const [, id, sha] of sql.matchAll(/VALUES \('([^']+)', '([^']+)'\)/g)) blobs[id] = sha;
      return empty();
    }
    if (sql === RECONCILE) {
      const totals = structuredClone(TOTALS);
      if (target && damaged) totals.memberships = 'a different digest';
      if (target && drift) drift(totals);
      return Buffer.from(JSON.stringify(totals));
    }
    if (sql.startsWith('SELECT object_id')) {
      const rows = Object.keys(blobs).sort().map((id) => `${id}|${blobs[id]}`);
      if (dropRow) rows.shift();
      return Buffer.from(rows.join('\n'));
    }
    if (sql === FAULTS.membership) {
      assert.ok(target, 'faults only ever touch the restored copy');
      damaged = true;
      return empty();
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 40)}`);
  };
  return { run, calls, removed: () => calls.filter((c) => c.args[0] === 'rm').map((c) => c.args.at(-1)) };
}

function started(calls) {
  return calls.filter((c) => c.args[0] === 'run').map((c) => c.args[c.args.indexOf('--name') + 1]);
}

test('file reconciliation reports missing, changed and stray synthetic files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-files-'));
  try {
    writeFileSync(join(dir, 'a'), 'one');
    writeFileSync(join(dir, 'b'), 'two');
    const expected = manifest(dir);
    assert.deepEqual(reconcileFiles(expected, dir), []);
    unlinkSync(join(dir, 'a'));
    writeFileSync(join(dir, 'b'), 'TWO');
    writeFileSync(join(dir, 'c'), 'three');
    assert.deepEqual(reconcileFiles(expected, dir), ['missing a', 'changed b', 'stray c']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('reconcileTotals', () => {
  test('matches identical totals whatever the key order', () => {
    const reordered = Object.fromEntries(Object.entries(TOTALS).reverse());
    reordered.plans = { list: '20:0', bill: '18:9000' };
    assert.notEqual(JSON.stringify(reordered), JSON.stringify(TOTALS));
    assert.deepEqual(reconcileTotals(TOTALS, reordered), []);
    assert.deepEqual(reconcileTotals(JSON.stringify(TOTALS), JSON.stringify(reordered)), []);
  });

  test('names each changed, missing and stray total', () => {
    const after = structuredClone(TOTALS);
    after.memberships = 'other';
    after.plans.list = '19:0';
    delete after.pledges;
    after.extra = 1;
    assert.deepEqual(reconcileTotals(TOTALS, after), ['changed memberships', 'changed plans', 'missing pledges', 'stray extra']);
  });

  test('treats a total that became null as changed', () => {
    assert.deepEqual(reconcileTotals({ entries: { pay: 50 } }, { entries: { pay: null } }), ['changed entries']);
  });
});

describe('seed and reconcile cover the planning and membership shapes', () => {
  test('seeds every plan kind, member state, list items and plan action', () => {
    for (const kind of ['bill', 'budget', 'collection', 'goal', 'list']) assert.match(SEED, new RegExp(`'${kind}'`));
    for (const action of ['pay', 'contribute', 'pledge', 'withdraw', 'deposit', 'refund']) assert.match(SEED, new RegExp(`'${action}'`));
    for (const shape of ['former_user_id', 'coordinator_member_id', 'holder_id', 'ask_per_member_minor', 'list_items', "'household'"]) {
      assert.ok(SEED.includes(shape), shape);
    }
  });

  test('reconciles memberships by digest and each new shape by its own key', () => {
    for (const key of ['groups', 'coordinators', 'members', 'memberships', 'expenses', 'plans', 'holders', 'asks', 'listItems',
      'entries', 'pledges', 'links', 'blobs']) {
      assert.ok(RECONCILE.includes(`'${key}'`), key);
    }
    assert.match(RECONCILE, /md5\(string_agg\([^)]*group_id/);
  });
});

describe('rehearse (with Docker played by a fake)', () => {
  test('a faithful restore reports no problems and cleans up after itself', () => {
    const before = rehearsalDirs();
    const docker = fakeDocker();
    const report = rehearse({ files: 3, docker: docker.run });
    assert.deepEqual(report.problems, []);
    assert.equal(report.label, 'SYNTHETIC recovery rehearsal');
    assert.equal(report.fault, null);
    assert.equal(report.files, 3);
    assert.deepEqual(report.totals, TOTALS);

    const names = started(docker.calls);
    assert.equal(names.length, 2);
    for (const c of docker.calls.filter((call) => call.args[0] === 'run')) {
      assert.deepEqual(c.args.slice(c.args.indexOf('--network'), c.args.indexOf('--network') + 2), ['--network', 'none']);
      assert.ok(!c.args.some((a) => a === '-p' || a.startsWith('--publish')), 'no published ports');
    }
    assert.deepEqual(docker.removed(), names);
    assert.ok(docker.calls.every((c) => c.sql !== FAULTS.membership));
    assert.deepEqual(rehearsalDirs(), before);
  });

  test('a membership damaged in the restore is reported', () => {
    const docker = fakeDocker();
    const report = rehearse({ files: 2, fault: 'membership', docker: docker.run });
    assert.equal(report.fault, 'membership');
    assert.deepEqual(report.problems, ['changed memberships']);
    const applied = docker.calls.filter((c) => c.sql === FAULTS.membership);
    assert.equal(applied.length, 1);
    assert.match(applied[0].args[2], /-dst-/);
  });

  test('a backed-up file that never made it is reported', () => {
    const report = rehearse({ files: 4, fault: 'file', docker: fakeDocker().run });
    assert.equal(report.problems.length, 1);
    assert.match(report.problems[0], /^missing [0-9a-f-]{36}$/);
  });

  test('drifted plan totals, a lost total and a lost blob row are each reported', () => {
    const drift = (t) => {
      t.plans.list = '19:0';
      delete t.pledges;
    };
    const report = rehearse({ files: 2, docker: fakeDocker({ drift, dropRow: true }).run });
    assert.equal(report.problems.length, 3);
    assert.deepEqual(report.problems.slice(0, 2), ['changed plans', 'missing pledges']);
    assert.match(report.problems[2], /^stray [0-9a-f-]{36}$/);
  });

  test('a failed restore throws and still removes both containers and the temporary files', () => {
    const before = rehearsalDirs();
    const docker = fakeDocker({ fail: (args) => args.includes('pg_restore') });
    assert.throws(() => rehearse({ files: 2, docker: docker.run }), /simulated docker failure/);
    assert.deepEqual(docker.removed(), started(docker.calls));
    assert.deepEqual(rehearsalDirs(), before);
  });

  test('a container that never starts still leads to cleanup of both names', () => {
    const docker = fakeDocker({ fail: (args) => args[0] === 'run' });
    assert.throws(() => rehearse({ files: 1, docker: docker.run }), /simulated docker failure/);
    const removed = docker.removed();
    assert.equal(removed.length, 2);
    assert.ok(removed[0].includes('-src-') && removed[1].includes('-dst-'));
  });

  test('refuses an unknown fault or file count before touching Docker', () => {
    const docker = fakeDocker();
    assert.throws(() => rehearse({ fault: 'toString', docker: docker.run }), RangeError);
    assert.throws(() => rehearse({ fault: 'disk', docker: docker.run }), RangeError);
    assert.throws(() => rehearse({ files: 0, docker: docker.run }), RangeError);
    assert.equal(docker.calls.length, 0);
  });
});

test('parseFault reads --fault= and refuses anything else', () => {
  assert.equal(parseFault([]), null);
  assert.equal(parseFault(['--fault=membership']), 'membership');
  assert.equal(parseFault(['--fault=file']), 'file');
  assert.throws(() => parseFault(['--fault=toString']), RangeError);
  assert.throws(() => parseFault(['--fault=']), RangeError);
});
