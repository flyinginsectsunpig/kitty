// Disposable recovery rehearsal with synthetic data only. Starts two throwaway PostgreSQL containers with no network
// at all (so no published ports), backs one up, restores into the other and reconciles totals, plan shapes,
// memberships and a private file manifest. Reads no Kitty settings or connection strings. Requires Docker.
//   node load/recovery-rehearsal.mjs                     expect no problems, exit 0
//   node load/recovery-rehearsal.mjs --fault=membership  damage the restore on purpose: expect "changed memberships", exit 1
//   node load/recovery-rehearsal.mjs --fault=file        lose a backed-up file on purpose: expect "missing <id>", exit 1
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const IMAGE = 'pgvector/pgvector:pg17';

// The shapes recovery has to keep: casual and household groups with a coordinator, active, former and placeholder
// members (the same person in several groups), the five plan kinds with holders and asks, list items, and plan
// entries including pledges, deposits, refunds and links to expenses.
export const SEED = `CREATE TABLE people (id uuid PRIMARY KEY, n int UNIQUE NOT NULL);
CREATE TABLE groups (id uuid PRIMARY KEY, n int UNIQUE NOT NULL, kind text NOT NULL CHECK (kind IN ('casual', 'household')),
  coordinator_member_id uuid);
CREATE TABLE members (id uuid PRIMARY KEY, n int UNIQUE NOT NULL, group_id uuid NOT NULL REFERENCES groups (id),
  user_id uuid REFERENCES people (id), former_user_id uuid REFERENCES people (id),
  CHECK (user_id IS NULL OR former_user_id IS NULL), UNIQUE (group_id, user_id));
CREATE TABLE expenses (n int UNIQUE, id uuid PRIMARY KEY, amount_minor bigint NOT NULL);
CREATE TABLE plan_records (id uuid PRIMARY KEY, n int UNIQUE NOT NULL, group_id uuid NOT NULL REFERENCES groups (id),
  kind text NOT NULL CHECK (kind IN ('bill', 'budget', 'collection', 'goal', 'list')), amount_minor bigint NOT NULL,
  holder_id uuid REFERENCES members (id), ask_per_member_minor bigint, cancelled boolean NOT NULL);
CREATE TABLE list_items (id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES plan_records (id),
  added_by_id uuid NOT NULL REFERENCES members (id), estimated_price_minor bigint, ticked boolean NOT NULL);
CREATE TABLE plan_entries (id uuid PRIMARY KEY, action text NOT NULL, amount_minor bigint NOT NULL,
  item_id uuid REFERENCES plan_records (id), member_id uuid REFERENCES members (id),
  expense_id uuid REFERENCES expenses (id), reversed boolean NOT NULL);
CREATE TABLE blobs (object_id text PRIMARY KEY, sha256 text NOT NULL);
INSERT INTO people SELECT gen_random_uuid(), n FROM generate_series(1, 16) n;
INSERT INTO groups SELECT gen_random_uuid(), n, CASE WHEN n % 2 = 0 THEN 'household' ELSE 'casual' END, NULL
  FROM generate_series(1, 10) n;
INSERT INTO members SELECT gen_random_uuid(), m.n, (SELECT id FROM groups WHERE groups.n = m.n % 10 + 1),
  CASE WHEN m.n % 8 = 0 OR m.n % 7 = 0 THEN NULL ELSE (SELECT id FROM people WHERE people.n = m.n % 16 + 1) END,
  CASE WHEN m.n % 8 = 0 THEN (SELECT id FROM people WHERE people.n = m.n % 16 + 1) END
  FROM generate_series(1, 40) m(n);
UPDATE groups g SET coordinator_member_id = (SELECT m.id FROM members m WHERE m.group_id = g.id AND m.user_id IS NOT NULL
  ORDER BY m.n LIMIT 1) WHERE g.kind = 'household';
INSERT INTO expenses SELECT n, gen_random_uuid(), 100 * n FROM generate_series(1, 500) n;
INSERT INTO plan_records SELECT gen_random_uuid(), p.n, (SELECT id FROM groups WHERE groups.n = p.n % 10 + 1),
  (ARRAY['bill', 'budget', 'collection', 'goal', 'list'])[1 + p.n % 5], CASE WHEN p.n % 5 = 4 THEN 0 ELSE 1000 * p.n END,
  NULL, CASE WHEN p.n % 5 = 2 THEN 25000 END, p.n % 9 = 0 FROM generate_series(1, 100) p(n);
UPDATE plan_records p SET holder_id = (SELECT m.id FROM members m WHERE m.group_id = p.group_id AND m.user_id IS NOT NULL
  ORDER BY m.n LIMIT 1) WHERE p.kind = 'collection';
INSERT INTO list_items SELECT gen_random_uuid(), p.id, (SELECT m.id FROM members m WHERE m.group_id = p.group_id ORDER BY m.n LIMIT 1),
  CASE WHEN s.n % 3 = 0 THEN NULL ELSE 1999 * s.n END, s.n % 2 = 0
  FROM plan_records p CROSS JOIN generate_series(1, 6) s(n) WHERE p.kind = 'list';
INSERT INTO plan_entries SELECT gen_random_uuid(),
  (ARRAY['pay', 'contribute', 'pledge', 'withdraw', 'deposit', 'refund'])[1 + s.n % 6], 50 * s.n,
  (SELECT id FROM plan_records WHERE plan_records.n = s.n % 100 + 1), (SELECT id FROM members WHERE members.n = s.n % 40 + 1),
  (SELECT id FROM expenses WHERE expenses.n = s.n % 500 + 1 AND s.n % 12 = 0), s.n % 7 = 0 FROM generate_series(1, 2000) s(n);`;

// Memberships reconcile by a digest of every (group, member, user, former user) row, not just counts, so a member
// restored into the wrong group or with the wrong person shows up even when the totals happen to match.
export const RECONCILE = `SELECT jsonb_build_object(
  'groups', (SELECT jsonb_object_agg(kind, c) FROM (SELECT kind, count(*) c FROM groups GROUP BY kind) t),
  'coordinators', (SELECT count(*) FROM groups g JOIN members m ON m.id = g.coordinator_member_id AND m.group_id = g.id
    AND m.user_id IS NOT NULL),
  'members', (SELECT count(*) FILTER (WHERE user_id IS NOT NULL) || '/' || count(*) FILTER (WHERE former_user_id IS NOT NULL)
    || '/' || count(*) FROM members),
  'memberships', (SELECT md5(string_agg(group_id || ':' || id || ':' || coalesce(user_id::text, '-') || ':'
    || coalesce(former_user_id::text, '-'), ',' ORDER BY id)) FROM members),
  'expenses', (SELECT count(*) || ':' || sum(amount_minor) FROM expenses),
  'plans', (SELECT jsonb_object_agg(kind, x) FROM (SELECT kind, count(*) FILTER (WHERE NOT cancelled) || ':'
    || coalesce(sum(amount_minor) FILTER (WHERE NOT cancelled), 0) x FROM plan_records GROUP BY kind) t),
  'holders', (SELECT count(*) FROM plan_records p JOIN members m ON m.id = p.holder_id AND m.group_id = p.group_id
    AND m.user_id IS NOT NULL WHERE p.kind = 'collection'),
  'asks', (SELECT count(*) || ':' || coalesce(sum(ask_per_member_minor), 0) FROM plan_records WHERE ask_per_member_minor IS NOT NULL),
  'listItems', (SELECT count(*) || ':' || count(*) FILTER (WHERE ticked) || ':' || coalesce(sum(estimated_price_minor), 0)
    FROM list_items),
  'entries', (SELECT jsonb_object_agg(action, total) FROM
    (SELECT action, sum(amount_minor) FILTER (WHERE NOT reversed) total FROM plan_entries GROUP BY action) t),
  'pledges', (SELECT count(*) FILTER (WHERE NOT reversed) || ':' || coalesce(sum(amount_minor) FILTER (WHERE NOT reversed), 0)
    FROM plan_entries WHERE action = 'pledge'),
  'links', (SELECT count(*) FROM plan_entries p JOIN expenses e ON e.id = p.expense_id WHERE NOT p.reversed),
  'blobs', (SELECT count(*) FROM blobs))`;

// Damage done to the restored copy on purpose, to show the reconciliation catches it.
export const FAULTS = Object.freeze({
  // The first active member is restored as a former one.
  membership: `UPDATE members SET former_user_id = user_id, user_id = NULL
  WHERE n = (SELECT min(n) FROM members WHERE user_id IS NOT NULL);`,
  // One backed-up file never made it (applied to the file copy, not the database).
  file: null,
});

const runDocker = (args, input) => execFileSync('docker', args, { input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] });
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function start(docker, name) {
  docker(['run', '-d', '--rm', '--name', name, '--network', 'none', '--label', 'kitty.rehearsal=synthetic',
    '-e', 'POSTGRES_PASSWORD=synthetic-only', IMAGE]);
  for (let i = 0; i < 60; i++) {
    try {
      docker(['exec', name, 'pg_isready', '-q', '-U', 'postgres', '-h', '127.0.0.1']);
      return;
    } catch {
      pause(1000);
    }
  }
  throw new Error(`${name} did not become ready`);
}

export function manifest(dir) {
  return Object.fromEntries(readdirSync(dir).sort().map((f) => [f, createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')]));
}

export function reconcileFiles(expected, dir) {
  const actual = manifest(dir);
  const problems = [];
  for (const [id, sha] of Object.entries(expected)) {
    if (!(id in actual)) problems.push(`missing ${id}`);
    else if (actual[id] !== sha) problems.push(`changed ${id}`);
  }
  for (const id of Object.keys(actual)) if (!(id in expected)) problems.push(`stray ${id}`);
  return problems;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Compares the source's and the restore's RECONCILE results key by key: "missing x", "changed x" or "stray x". */
export function reconcileTotals(before, after) {
  const a = typeof before === 'string' ? JSON.parse(before) : before;
  const b = typeof after === 'string' ? JSON.parse(after) : after;
  const problems = [];
  for (const key of Object.keys(a)) {
    if (!(key in b)) problems.push(`missing ${key}`);
    else if (canonical(a[key]) !== canonical(b[key])) problems.push(`changed ${key}`);
  }
  for (const key of Object.keys(b)) if (!(key in a)) problems.push(`stray ${key}`);
  return problems;
}

export function parseFault(argv) {
  const arg = argv.find((a) => a.startsWith('--fault='));
  if (arg === undefined) return null;
  const fault = arg.slice('--fault='.length);
  if (!Object.hasOwn(FAULTS, fault)) throw new RangeError(`--fault must be one of ${Object.keys(FAULTS).join(', ')}`);
  return fault;
}

/** docker is injectable so the tests can play the containers without Docker; the default runs the real CLI. */
export function rehearse({ files = 25, fault = null, docker = runDocker } = {}) {
  if (!Number.isSafeInteger(files) || files < 1) throw new RangeError('files must be a positive integer');
  if (fault !== null && !Object.hasOwn(FAULTS, fault)) throw new RangeError(`fault must be one of ${Object.keys(FAULTS).join(', ')}`);
  const psql = (name, sql) =>
    docker(['exec', '-i', name, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-At'], sql).toString().trim();
  const run = randomBytes(4).toString('hex');
  const source = `kitty-rehearsal-src-${run}`;
  const target = `kitty-rehearsal-dst-${run}`;
  const root = mkdtempSync(join(tmpdir(), 'kitty-rehearsal-'));
  const live = join(root, 'blobs');
  const backup = join(root, 'blob-backup');
  try {
    start(docker, source);
    start(docker, target);
    psql(source, SEED);
    mkdirSync(live);
    for (let i = 0; i < files; i++) writeFileSync(join(live, randomUUID()), randomBytes(1024 + i));
    const expected = manifest(live);
    psql(source, Object.entries(expected).map(([id, sha]) => `INSERT INTO blobs VALUES ('${id}', '${sha}');`).join('\n'));
    const before = psql(source, RECONCILE);
    const dump = docker(['exec', source, 'pg_dump', '-U', 'postgres', '-Fc', 'postgres']);
    cpSync(live, backup, { recursive: true });
    if (fault === 'file') rmSync(join(backup, Object.keys(expected)[0]));
    docker(['exec', '-i', target, 'pg_restore', '-U', 'postgres', '-d', 'postgres', '--no-owner', '--exit-on-error'], dump);
    if (fault !== null && FAULTS[fault] !== null) psql(target, FAULTS[fault]);
    const after = psql(target, RECONCILE);
    const listed = psql(target, 'SELECT object_id, sha256 FROM blobs ORDER BY object_id');
    const restored = Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => line.split('|')));
    const problems = [...reconcileTotals(before, after), ...reconcileFiles(restored, backup)];
    return { label: 'SYNTHETIC recovery rehearsal', fault, totals: JSON.parse(before), files, problems };
  } finally {
    for (const name of [source, target]) {
      try {
        docker(['rm', '-f', name]);
      } catch {
        // Already removed.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = rehearse({ fault: parseFault(process.argv.slice(2)) });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.problems.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`Rehearsal failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
