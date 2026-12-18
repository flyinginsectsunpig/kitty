// Structural guards for the GroupKindsDraft migration: they read the C# source and check the order and shape of
// its operations, so a regenerated or hand-edited migration can't quietly drop household coordinators.
// Dependency-free and standalone: under the permission model it only needs read access to services/ledger,
// e.g. node --permission --allow-fs-read=<repo>/services/ledger <repo>/services/ledger/tests/group-kind-migration.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const MIGRATIONS = new URL('../src/Kitty.Ledger/Data/Migrations/', import.meta.url);
const ID = '20261218114658_GroupKindsDraft';
const PREVIOUS = '20261218091622_DropPersonal';

const read = (name) => readFileSync(new URL(name, MIGRATIONS), 'utf8').replaceAll('\r\n', '\n');
// C# line comments are prose, not operations; drop them so they can't satisfy or trip a check.
const code = (text) => text.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

const source = code(read(`${ID}.cs`));
const UP = 'protected override void Up(MigrationBuilder migrationBuilder)';
const DOWN = 'protected override void Down(MigrationBuilder migrationBuilder)';

function methods(text) {
  const up = text.indexOf(UP);
  const down = text.indexOf(DOWN);
  assert.ok(up !== -1 && down !== -1 && up < down, 'Up and Down must both be present, Up first');
  return { up: text.slice(up + UP.length, down), down: text.slice(down + DOWN.length) };
}

// One entry per migrationBuilder call, in source order.
function operations(body) {
  return body.split('migrationBuilder.').slice(1).map((text) => ({
    kind: /^(\w+)/.exec(text)[1],
    name: /name:\s*"(\w+)"/.exec(text)?.[1] ?? null,
    table: /table:\s*"(\w+)"/.exec(text)?.[1] ?? null,
    text,
  }));
}

function find(ops, kind, table, name) {
  const index = ops.findIndex((op) => op.kind === kind && op.table === table && op.name === name);
  assert.notEqual(index, -1, `${kind} ${table}.${name} not found`);
  return index;
}

function findSql(ops, pattern) {
  const index = ops.findIndex((op) => op.kind === 'Sql' && pattern.test(op.text));
  assert.notEqual(index, -1, `no Sql operation matches ${pattern}`);
  return index;
}

const { up, down } = methods(source);
const upOps = operations(up);
const downOps = operations(down);
const schemaChange = (op) => op.kind === 'AddColumn' || op.kind === 'DropColumn';

describe('GroupKindsDraft Up', () => {
  it('refuses orphan, cross-group, former and placeholder coordinators before any schema change', () => {
    const guard = findSql(upOps, /RAISE EXCEPTION/);
    assert.equal(guard, 0, 'the coordinator check must be the first operation');
    const sql = upOps[guard].text;
    assert.match(sql, /FROM "PlanBoards" b\s+LEFT JOIN "Members" m ON m\."Id" = b\."CoordinatorId"/);
    assert.match(sql, /b\."CoordinatorId" IS NOT NULL/);
    assert.match(sql, /m\."Id" IS NULL/, 'orphan');
    assert.match(sql, /m\."GroupId" <> b\."GroupId"/, 'cross-group');
    assert.match(sql, /m\."FormerUserId" IS NOT NULL/, 'former member');
    assert.match(sql, /m\."UserId" IS NULL/, 'placeholder');
    assert.ok(upOps.slice(0, guard).every((op) => !schemaChange(op)));
  });

  it('adds both group columns before dropping the board coordinator', () => {
    const coordinator = find(upOps, 'AddColumn', 'Groups', 'CoordinatorMemberId');
    const kind = find(upOps, 'AddColumn', 'Groups', 'Kind');
    const drop = find(upOps, 'DropColumn', 'PlanBoards', 'CoordinatorId');
    assert.ok(coordinator < drop && kind < drop);
    assert.equal(upOps.filter((op) => op.kind === 'DropColumn' || op.kind === 'DropTable').length, 1, 'only the board coordinator is dropped');
    assert.match(upOps[coordinator].text, /type:\s*"uuid",\s*nullable:\s*true/);
  });

  it('defaults Kind to casual, never blank', () => {
    const kind = upOps[find(upOps, 'AddColumn', 'Groups', 'Kind')].text;
    assert.match(kind, /type:\s*"text",\s*nullable:\s*false,\s*defaultValue:\s*"casual"\)/);
    assert.doesNotMatch(source, /defaultValue:\s*""/);
  });

  it('copies the exact board coordinator member into a household after adding columns and before the drop', () => {
    const copy = findSql(upOps, /UPDATE "Groups"/);
    assert.ok(copy > find(upOps, 'AddColumn', 'Groups', 'CoordinatorMemberId'));
    assert.ok(copy > find(upOps, 'AddColumn', 'Groups', 'Kind'));
    assert.ok(copy < find(upOps, 'DropColumn', 'PlanBoards', 'CoordinatorId'));
    const sql = upOps[copy].text;
    assert.match(sql, /SET "Kind" = 'household', "CoordinatorMemberId" = b\."CoordinatorId"/);
    assert.match(sql, /WHERE b\."GroupId" = g\."Id" AND b\."CoordinatorId" IS NOT NULL/);
    assert.doesNotMatch(sql, /CreatedByUserId|"UserId"/, 'the coordinator is a member id, not a user or the creator');
  });

  it('never rewrites board versions or deletes rows', () => {
    assert.doesNotMatch(up, /"Version"\s*=|DELETE\s+FROM|TRUNCATE/i);
  });
});

describe('GroupKindsDraft Down', () => {
  it('refuses groups the old schema cannot hold before any schema change', () => {
    const guard = findSql(downOps, /RAISE EXCEPTION/);
    assert.equal(guard, 0, 'the group check must be the first operation');
    const sql = downOps[guard].text;
    assert.match(sql, /g\."Kind" NOT IN \('casual', 'household'\)/);
    assert.match(sql, /g\."Kind" = 'casual' AND g\."CoordinatorMemberId" IS NOT NULL/);
    for (const flaw of [/m\."Id" IS NULL/, /m\."GroupId" <> g\."Id"/, /m\."FormerUserId" IS NOT NULL/, /m\."UserId" IS NULL/]) {
      assert.match(sql, flaw);
    }
  });

  it('restores the board coordinator and copies it back before dropping the group columns', () => {
    const restore = find(downOps, 'AddColumn', 'PlanBoards', 'CoordinatorId');
    const copy = findSql(downOps, /UPDATE "PlanBoards"/);
    const dropCoordinator = find(downOps, 'DropColumn', 'Groups', 'CoordinatorMemberId');
    const dropKind = find(downOps, 'DropColumn', 'Groups', 'Kind');
    assert.ok(restore < copy && copy < dropCoordinator && copy < dropKind);
    assert.match(downOps[restore].text, /type:\s*"uuid",\s*nullable:\s*true/);
    const sql = downOps[copy].text;
    assert.match(sql, /SET "CoordinatorId" = g\."CoordinatorMemberId"/);
    assert.match(sql, /WHERE g\."Id" = b\."GroupId" AND g\."Kind" = 'household'/);
  });

  it('gives a household without a board an empty version 0 board and leaves existing boards alone', () => {
    const insert = findSql(downOps, /INSERT INTO "PlanBoards"/);
    assert.ok(insert > find(downOps, 'AddColumn', 'PlanBoards', 'CoordinatorId'));
    assert.ok(insert < find(downOps, 'DropColumn', 'Groups', 'CoordinatorMemberId'));
    const sql = downOps[insert].text;
    assert.match(sql, /INSERT INTO "PlanBoards" \("GroupId", "Version", "CoordinatorId"\)\s+SELECT g\."Id", 0, g\."CoordinatorMemberId"/);
    assert.match(sql, /g\."Kind" = 'household'\s+AND NOT EXISTS \(SELECT 1 FROM "PlanBoards" b WHERE b\."GroupId" = g\."Id"\)/);
    assert.doesNotMatch(down, /"Version"\s*=|DELETE\s+FROM|TRUNCATE|ON CONFLICT[^;]*DO UPDATE/i);
  });
});

describe('GroupKindsDraft as a whole', () => {
  it('runs every operation inside the migration transaction', () => {
    assert.doesNotMatch(source, /suppressTransaction/);
  });

  it('matches the EF target model in its designer', () => {
    const designer = read(`${ID}.Designer.cs`);
    assert.match(designer, new RegExp(`\\[Migration\\("${ID}"\\)\\]`));
    const group = /Entities\.Group", b =>\s*\{([\s\S]*?)b\.ToTable\("Groups"\)/.exec(designer)[1];
    assert.match(group, /Property<Guid\?>\("CoordinatorMemberId"\)\s*\.HasColumnType\("uuid"\)/);
    assert.match(group, /Property<string>\("Kind"\)\s*\.IsRequired\(\)\s*\.HasColumnType\("text"\)/);
    const board = /Entities\.PlanBoard", b =>\s*\{([\s\S]*?)b\.ToTable\("PlanBoards"\)/.exec(designer)[1];
    assert.doesNotMatch(board, /CoordinatorId/);
  });

  it('leaves the previous migration with the legacy board coordinator', () => {
    const designer = read(`${PREVIOUS}.Designer.cs`);
    const board = /Entities\.PlanBoard", b =>\s*\{([\s\S]*?)b\.ToTable\("PlanBoards"\)/.exec(designer)[1];
    assert.match(board, /Property<Guid\?>\("CoordinatorId"\)/);
    assert.doesNotMatch(read(`${PREVIOUS}.cs`), /CoordinatorMemberId|"Kind"/);
  });
});
