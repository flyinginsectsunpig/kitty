# Kitty • Plan together

Local implementation notes for the redesigned Android and web clients. Open a group, choose Plan together, then select Upcoming, Collections, Budgets, Goals, History or Settings. The ordinary expense and restaurant flows are unchanged. New planning actions require a connection.

## A three-minute portfolio demo

Use synthetic accounts. In a ZAR group, set a R4,000 utilities budget. Add an electricity bill and claim it from another account. Pay R1,000, R750 and R900. Show R1,350 available. Then record another R1,500 purchase. A R150 overrun does not create a debt. For splits, check the per-person preview. Each instalment rounds separately.

Collect rent in advance from two tenants. One member holds the reported contributions. Demonstrate a refund and apply the remaining funds to a purchase. Show that deposits leave balances alone. Use an ordinary covered settlement instead when a member has already fronted the money. Keep the collector’s proof private.

Enable household settings as the group creator. Explain that everyone in the group can see prior shared activity. Personal bills, salary, device limits and attachments keep their own access rules. Record a pooled purchase and compare spending with settlements. Create a holiday goal, report R500 and spend R300 against it. Show the R200 still held. Kitty never takes custody or independently verifies the transfer.

Ask about upcoming bills. Draft a contribution and inspect it before confirming. The group_plans MCP tool reads a summary and draft_plan prepares an owner-bound draft. Demonstrate refusal for a revoked member. Avoid real financial records in a portfolio recording.

## Technical decisions

- A group-scoped planning board stores versioned operations and dated obligations in Postgres. A group row lock serialises financial writes and the command rechecks membership inside the transaction. Request keys and operation IDs protect retries. Stale versions return conflict. Reload before another attempt.
- A linked payment references one existing expense. Splitting creates an ordinary expense using Kitty’s existing share calculator. Pooled purchases project into category reporting, spending, expense lines and Wrapped without inventing an individual payer. Reversals retain history, reject dependent changes and preserve pre-existing expenses. Closed funds cannot be reversed.
- A bill payment or link and a pot's spend hold their expense: editing or deleting it returns 409 `linked_purchase` until the entry is reversed on the plan. A split or household list checkout doesn't. Its expense is an ordinary one that anyone in the group can edit or delete, including checkouts made before this change. The checkout entry stays in the list's history as the receipt, with the total the shopper confirmed. A list has no reversal, so its checkout never locked anything that could be unlocked. A shop paid from a pot is still held by the pot's spend.
- The calendar checks every 15 minutes, creates upcoming monthly obligations within 31 days and retains the original day where the month permits it. It uses South African local dates and queues at most one generic due reminder per opted-in member per group per day through the existing outbox. Pulse preferences still apply. An automatic recurring expense and a new monthly bill should not both be configured for the same purchase. Link an existing expense where appropriate.
- Coordinators can invite, transfer leadership and remove members. Removing someone preserves their historical identity, revokes new group access and pauses relevant schedules. Resolve held funds before leaving. Removal is also refused while the member owes or is owed anything in any currency, because a former member can't settle. Each currency's balance counts on its own, so debts that only net out once converted to the group's currency still block it. The refusal names the currencies to settle. Former accounts cannot rejoin this household through an invite. Information previously downloaded to a device cannot be recalled.
- Proof files follow the controls in group-documents.md. New invoices are separate from payment evidence. Private documents stay out of AI. Document processing is limited to inspection and cleaned copies. The restaurant receipt scanner remains separate. Opted-in invoice extraction would require an explicit audience and data-handling review.
- Shared category budgets use calendar months and group currency. A monthly budget recurs from its first month, and each month counts only that month's spending: untagged spending in its category, pooled outflows and expenses tagged to it. It keeps going until a later monthly budget for the same category takes over. That keeps the separate budgets groups made for each month before budgets recurred, with no migration. A closed budget stops after the month it was closed in. While a budget covers a month, its category can't take another monthly budget there. Tags, list checkouts, the month list, a plan's details and `/me/plans` all use this one rule (`PlanningEndpoints.Months`). Until budgets are unchanged. Missing exchange rates are flagged. New links require matching currencies. Natural-language planning drafts support ZAR. Responses use authorised ledger summaries.

- The web server works out the planning day in Africa/Johannesburg, the zone the ledger uses, whatever zone its container runs in. A UTC container still turns the day over at 22:00 UTC.
- On Android, live plan updates reconnect after the plan hub closes cleanly when a member's token expires. SignalR doesn't reconnect after a clean close, so the hook opens a fresh connection, which asks for a fresh token. A connection that was live for at least 30 seconds always renews. Closes sooner than that get two tries in a row before the screen shows offline, until it's foregrounded, the network returns or someone reconnects. Errors, SignalR's own give-up, a refused join and leaving the screen never renew. Leaving stops any renewal still starting. Real token expiry against the hub still needs an end-to-end check.

## Pledges and split suggestions

A goal pledge records what a member intends to save. It never changes saved, spent or remaining amounts and cannot fund a withdrawal or purchase. A new pledge replaces the member’s previous one, which shows as reversed in History. Members can reverse their current pledge from History. Former members’ pledges stop counting: the typed routes and `/me/plans` leave them out of a pot's pledged figure, and the Android pot breakdown lists a former member only for money they put in. The pledge itself stays in History. Pledges reuse the existing planning operations, need no migration and queue no notifications.

When recording a payment the default stays "I paid · no debt". After a split payment, the same member is offered "Split like last time" on that device for the session, only while every remembered member is still active. Shares stay editable and previewed before confirmation. Only an actual split expense notifies others, through the existing expense path.

See portfolio-notes.md for the recovery rehearsal and verification commands and decisions/invoice-extraction.md for invoice extraction.

## Measurements and recovery

On Node 24.19.0, run `rtk proxy node load/planning-profile.mjs` from this checkout. One local synthetic run with 100 measured iterations per fixture produced the following. These figures cover client JSON work only.

| Items | Events | Bytes | Parse p95 | Encode p95 |
|---:|---:|---:|---:|---:|
| 10 | 50 | 17,384 | 0.028 ms | 0.039 ms |
| 100 | 1,000 | 312,078 | 0.644 ms | 0.518 ms |
| 500 | 5,000 | 1,564,262 | 2.764 ms | 2.048 ms |

Large histories still travel in full snapshots even though the clients reveal them in batches. Measure real network and database latency, consider server pagination and avoid sharing live group data in profiling. `load/me-plans.js` is the first backend measurement: a local-only k6 test of `GET /me/plans` for synthetic flats and trips, with a single-user smoke mode (load/README.md). It hasn't been run against the E2E stack yet, so there are no backend figures here. Include slow connections, large text, mobile account switching, access withdrawal, notification delivery and duplicate submissions in release testing.

The GroupPlanning migration follows GroupDocuments. Test on a disposable copy before rollout. Preserve database and private blob backups together. Restore both to an isolated environment and reconcile expense IDs, reversed links, contribution totals and memberships before enabling writes. Rolling application code back across the membership change can bypass access guards. Keep those guards in place while disabling new operations. The synthetic rehearsal (`load/recovery-rehearsal.mjs`) now seeds plan kinds, holders, asks, list items, pledges and active, former and placeholder memberships. It reconciles memberships by a digest of every row, and `--fault=membership` or `--fault=file` shows it catching damage. Its Node tests pass, but this extended version hasn't run against Docker yet (portfolio-notes.md). No live rollout or production restore exercise was performed.

## Verification recorded locally

208 ledger unit tests, 338 ledger integration tests, 723 Android tests, 206 web tests, 254 shared core tests, 6 API client tests, 423 offline AI tests and 19 synthetic profile tests passed. The AI run excluded 13 slow tests. Mobile, web and shared core type checks passed. EF reported no pending model change. The independent review cleared the local fixes. Browser and physical device journeys, production recovery and capacity remain separate release checks.

The pre-push corrections above (checkout expenses, removal balances, recurring budgets, the web planning day, former members' pledges, the load target guard and the Android hub renewal) were checked by building the ledger and running the web plans tests, the web type check and the Android live plan tests. The new and updated ledger integration tests, the Android pot breakdown tests, the load tests and the deploy tests were written in that pass but not run there.
