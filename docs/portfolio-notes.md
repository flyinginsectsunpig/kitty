# Portfolio notes: recovery, load and interview points

Everything here uses synthetic data. Never point these scripts at a live database, storage account or real export.

## Recovery rehearsal

`node load/recovery-rehearsal.mjs` needs Docker and pulls `pgvector/pgvector:pg17` on first use. It starts two throwaway containers with no published ports and seeds synthetic members, expenses and plan entries, including reversed and pledged rows, plus random private files in a temporary folder. It takes a `pg_dump -Fc` backup, copies the files, restores into the second container and compares database totals, active expense links and file SHA-256 digests. It prints a JSON report, exits non-zero on any difference and always removes the containers and temporary files. It reads no Kitty settings or connection strings.

This rehearses the procedure, not the real schema. Before a release, repeat it against a disposable copy built from the GroupPlanning and GroupDocuments migrations. Restore database and blob backups together and keep writes disabled until expense IDs, reversed links, contribution and pledge totals and memberships reconcile.

## Load and cost evidence

`load/planning-profile.mjs` measures client JSON work only (see planning.md). Size is the useful cost signal: a 100-item, 1,000-event board is about 312 KB uncompressed per read, so 50 reads a day is roughly 15.6 MB per board before compression. Server pagination of activity is the first lever if real boards grow. No backend, network or cloud cost was measured.

## Demo and interview points

- Money that exists versus money promised: contributions change held funds, pledges never do. A new pledge supersedes the previous one in History. Withdrawals and spending use held money only.
- Debt comes only from an ordinary expense. Bills, collections, goals, pledges and budget overruns leave balances alone.
- Splits are opt-in. "I paid · no debt" stays the default. "Split like last time" appears only when the remembered shares still cover current members and always previews each share.
- Concurrency: a group row lock, board version and operation ID turn a replayed or stale command into a conflict, never a second record.
- Privacy: proofs stay with contributor and collector, AI reads summaries only and invoices never reach a model.
- Known limits: the split suggestion lasts for one app session on one device, snapshots grow with history and recovery is rehearsed synthetically only.

## Verification commands

```
dotnet test services/ledger/tests/Kitty.Ledger.IntegrationTests --filter "FullyQualifiedName~PlanningTests"
pnpm --filter @kitty/core test
cd services/ai && .venv/Scripts/python -m pytest tests/test_planning_regressions.py
node --test load/recovery-rehearsal.test.mjs
node load/recovery-rehearsal.mjs
```

Local verification on 17 December 2026 covered 16 ledger integration tests, 256 shared core tests, 19 AI planning tests, 63 mobile group tests, 10 web tests, 19 profile checks and the file reconciliation test. The synthetic recovery rehearsal matched totals for 500 expenses and 2,000 planning entries and matched all 25 files. Core, mobile and web type checks passed. Android displayed the pledge action on the running local stack. Full browser and physical device journeys remain release checks.
