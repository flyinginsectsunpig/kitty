import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifest, reconcileFiles } from './recovery-rehearsal.mjs';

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
