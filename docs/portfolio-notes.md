# Portfolio notes: recovery, load and interview points

Everything here uses synthetic data. Never point these scripts at a live database, storage account or real export.

## Status at a glance (23 December 2026)

| What | State |
| --- | --- |
| Recovery rehearsal, extended seed (plan shapes and memberships) | Code and fake-Docker tests written; tests pass under Node. **Not yet run against real Docker.** |
| Recovery rehearsal, original seed | Matched on 17 December 2026 (below). |
| k6 `GET /me/plans`, smoke and full | Script and helper tests written; tests pass under Node. **Not yet run against the E2E stack**, so there are no `/me/plans` latency figures. |
| Recovery drill on the real schema (GroupPlanning, GroupDocuments migrations) | Not done. |
| Browser and physical-device journeys (the five in demo-video.md) | Not done; release checks. |

## Recovery rehearsal

`node load/recovery-rehearsal.mjs` needs Docker and pulls `pgvector/pgvector:pg17` on first use. It starts two
throwaway containers with `--network none`, so they have no published ports and can't reach anything. It seeds
synthetic data in the shapes recovery has to keep:
- casual and household groups, with a coordinator in each household;
- active, former and placeholder members, with the same person in several groups;
- all five stored plan kinds (bill, budget, collection, goal, list), with collection holders and per-member asks;
- list items, some ticked, some priced;
- expenses, and plan entries for pay, contribute, pledge, withdraw, deposit and refund, some reversed and some linked
  to expenses;
- random private files in a temporary folder, listed in a blob table by SHA-256.

It takes a `pg_dump -Fc` backup, copies the files, restores into the second container and reconciles, key by key:
group kinds, coordinators, member counts (active/former/all), a **membership digest** over every (group, member,
user, former user) row, expense totals, plan counts and totals per kind, active collection holders, asks, list
items, entry totals per action, pledges, expense links and blob count, plus every file's digest. A member restored
into the wrong group or with the wrong person changes the digest even when the counts still match. It prints a JSON
report naming each difference (`changed memberships`, `missing <file>`), exits non-zero on any difference and always
removes the containers and temporary files. It reads no Kitty settings or connection strings.

To show the reconciliation catches damage, break the restore on purpose. Each run should exit 1 and name the problem:
- `node load/recovery-rehearsal.mjs --fault=membership` turns the first active member into a former one in the
  restored copy. Expect `changed memberships`, along with the member, coordinator or holder totals it affects.
- `node load/recovery-rehearsal.mjs --fault=file` drops one file from the backup copy. Expect `missing <id>`.

`node --test load/recovery-rehearsal.test.mjs` exercises all of this without Docker: a fake plays both containers
for a faithful restore, both faults, drifted totals, a lost blob row, a failed restore and a container that never
starts. It checks the problems reported, that containers run with no network and no published ports, and that
cleanup happens on every path.

This rehearses the procedure, not the real schema. Before a release, repeat it against a disposable copy built from
the GroupPlanning and GroupDocuments migrations. Restore database and blob backups together and keep writes disabled
until expense IDs, reversed links, contribution and pledge totals and memberships reconcile.

## Load and cost evidence

- `load/planning-profile.mjs` measures client JSON work only (see planning.md). Size is the useful cost signal: a
  100-item, 1,000-event board is about 312 KB uncompressed per read, so 50 reads a day is roughly 15.6 MB per board
  before compression. Server pagination of activity is the first lever if real boards grow.
- `load/me-plans.js` is the first backend measurement for planning. It's a local-only k6 test of `GET /me/plans`
  with realistic flats and trips, correctness checks on every read and thresholds (see load/README.md). Its limits
  (p95 250 ms, p99 500 ms in full) are starting guesses until the first run.
- No backend, network or cloud cost has been measured for planning yet.

## Demo and interview points

- Money that exists versus money promised: contributions change held funds, pledges never do. A new pledge supersedes the previous one in History. Withdrawals and spending use held money only.
- Debt comes only from an ordinary expense. Bills, collections, goals, pledges and budget overruns leave balances alone.
- Splits are opt-in. "I paid · no debt" stays the default. "Split like last time" appears only when the remembered shares still cover current members and always previews each share.
- Concurrency: a group row lock, board version and operation ID turn a replayed or stale command into a conflict, never a second record.
- Privacy: proofs stay with contributor and collector, AI reads summaries only and invoices never reach a model. Plan responses are `private, no-store`, and the load test checks that on every read.
- Safe testing: the load test refuses any host but this machine or the E2E stack and never logs tokens or bodies. The rehearsal containers have no network at all.
- Known limits: the split suggestion lasts for one app session on one device, snapshots grow with history and recovery is rehearsed synthetically only.

## Verification commands

```
dotnet test services/ledger/tests/Kitty.Ledger.IntegrationTests --filter "FullyQualifiedName~PlanningTests"
pnpm --filter @kitty/core test
cd services/ai && .venv/Scripts/python -m pytest tests/test_planning_regressions.py
node --test load/recovery-rehearsal.test.mjs load/me-plans.test.mjs load/planning-profile.test.mjs
node load/recovery-rehearsal.mjs
node load/recovery-rehearsal.mjs --fault=membership
node load/recovery-rehearsal.mjs --fault=file
```

The k6 `/me/plans` run needs the E2E stack: see load/README.md.

Local verification on 17 December 2026 covered 16 ledger integration tests, 256 shared core tests, 19 AI planning
tests, 63 mobile group tests, 10 web tests, 19 profile checks and the file reconciliation test. The synthetic
recovery rehearsal, with the original seed (members, expenses and plan entries only), matched totals for 500 expenses
and 2,000 planning entries and matched all 25 files. Core, mobile and web type checks passed. Android displayed the
pledge action on the running local stack.

On 23 December 2026 the Node tests for the extended rehearsal (14), the `/me/plans` helpers (22) and the planning
profile (16) passed. That covers the logic only: the extended seed's SQL and the k6 script haven't run
against Docker or the E2E stack yet. Full browser and physical-device journeys remain release checks.
