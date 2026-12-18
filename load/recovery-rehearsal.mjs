// Disposable recovery rehearsal with synthetic data only. Starts two throwaway PostgreSQL containers without
// published ports, backs one up, restores into the other and reconciles totals plus a private file manifest.
// Reads no Kitty settings or connection strings. Requires Docker.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const IMAGE = 'pgvector/pgvector:pg17';
const SEED = `CREATE TABLE members (id uuid PRIMARY KEY, active boolean NOT NULL);
CREATE TABLE expenses (n int UNIQUE, id uuid PRIMARY KEY, amount_minor bigint NOT NULL);
CREATE TABLE plan_entries (id uuid PRIMARY KEY, action text NOT NULL, amount_minor bigint NOT NULL,
  expense_id uuid REFERENCES expenses (id), reversed boolean NOT NULL);
CREATE TABLE blobs (object_id text PRIMARY KEY, sha256 text NOT NULL);
INSERT INTO members SELECT gen_random_uuid(), n % 5 <> 0 FROM generate_series(1, 40) n;
INSERT INTO expenses SELECT n, gen_random_uuid(), 100 * n FROM generate_series(1, 500) n;
INSERT INTO plan_entries SELECT gen_random_uuid(), (ARRAY['pay', 'contribute', 'pledge', 'withdraw'])[1 + s.n % 4], 50 * s.n,
  (SELECT id FROM expenses WHERE expenses.n = s.n % 500 + 1 AND s.n % 4 = 0), s.n % 7 = 0 FROM generate_series(1, 2000) s(n);`;

export const RECONCILE = `SELECT jsonb_build_object(
  'members', (SELECT count(*) FILTER (WHERE active) || '/' || count(*) FROM members),
  'expenses', (SELECT count(*) || ':' || sum(amount_minor) FROM expenses),
  'entries', (SELECT jsonb_object_agg(action, total) FROM
    (SELECT action, sum(amount_minor) FILTER (WHERE NOT reversed) total FROM plan_entries GROUP BY action) t),
  'links', (SELECT count(*) FROM plan_entries p JOIN expenses e ON e.id = p.expense_id WHERE NOT p.reversed),
  'blobs', (SELECT count(*) FROM blobs))`;

const docker = (args, input) => execFileSync('docker', args, { input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] });
const psql = (name, sql) =>
  docker(['exec', '-i', name, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-At'], sql).toString().trim();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function start(name) {
  docker(['run', '-d', '--rm', '--name', name, '--label', 'kitty.rehearsal=synthetic', '-e', 'POSTGRES_PASSWORD=synthetic-only', IMAGE]);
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

export function rehearse(files = 25) {
  const run = randomBytes(4).toString('hex');
  const source = `kitty-rehearsal-src-${run}`;
  const target = `kitty-rehearsal-dst-${run}`;
  const root = mkdtempSync(join(tmpdir(), 'kitty-rehearsal-'));
  const live = join(root, 'blobs');
  const backup = join(root, 'blob-backup');
  try {
    start(source);
    start(target);
    psql(source, SEED);
    mkdirSync(live);
    for (let i = 0; i < files; i++) writeFileSync(join(live, randomUUID()), randomBytes(1024 + i));
    const expected = manifest(live);
    psql(source, Object.entries(expected).map(([id, sha]) => `INSERT INTO blobs VALUES ('${id}', '${sha}');`).join('\n'));
    const before = psql(source, RECONCILE);
    const dump = docker(['exec', source, 'pg_dump', '-U', 'postgres', '-Fc', 'postgres']);
    cpSync(live, backup, { recursive: true });
    docker(['exec', '-i', target, 'pg_restore', '-U', 'postgres', '-d', 'postgres', '--no-owner', '--exit-on-error'], dump);
    const after = psql(target, RECONCILE);
    const listed = psql(target, 'SELECT object_id, sha256 FROM blobs ORDER BY object_id');
    const restored = Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => line.split('|')));
    const problems = [...(before === after ? [] : ['database totals differ']), ...reconcileFiles(restored, backup)];
    return { label: 'SYNTHETIC recovery rehearsal', totals: JSON.parse(before), files, problems };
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
    const report = rehearse();
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.problems.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`Rehearsal failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
