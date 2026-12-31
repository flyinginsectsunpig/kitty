# Retiring the website: the companion site

Kitty lives in the Android app. By default the web now serves only what a phone without the app needs, called the
companion site here. The full website is still in the source, whole, behind one switch. Nothing is deleted until the
owner signs off on the cutover and the parity review.

## The switch

`KITTY_WEB_UI`, read by the web server at runtime:

| Value | Website |
| --- | --- |
| `full`, exactly | The full website, as it was |
| Unset, or anything else | The companion site |

It needs a restart, not a rebuild. It isn't set anywhere in this repository, so **every deployment of this code gets the
companion site**. See "Cutting over".

## What the companion site serves

`apps/web/src/lib/companion.ts` (`companionRoute`) is the only list, and `apps/web/src/proxy.ts` asks it before any page
or action runs. An address that isn't on it is a 404, so a page added later stays unreachable until it's added there.

| Address | Companion site |
| --- | --- |
| `/` | Landing: Open Kitty, where to get it, small print. A `?next=` for an invite, draft or table goes on to it; any other is ignored |
| `/privacy`, `/terms`, `/support` | Public pages |
| `/invite/<token>`, `/d/<id>` | Hands the link to the app, or offers to copy it. Asks the ledger and the ai service nothing |
| `/open`, `/open?group=<id>` | Hands over to the app's groups, or one group |
| `/groups` and everything under it (what emails link to) | Redirect to `/open`, keeping only the group's id |
| `/plans`, `/settings` and everything under them | Redirect to `/` |
| `/t/<id>`, `/t/<id>/state`, `/t/<id>/listen-token` | The table: guests, live claims, and signing in for members of the group |
| `/sign-in` | Where a sign-in that didn't finish comes back to, with the way back to the table |
| `/wrapped/card`, `/.well-known/assetlinks.json`, `/api/auth/*` | As before |
| `/web-api/*` | 403, any method |
| Any other method on any other page | 405. `POST` only reaches `/t/<id>`, `/sign-in` and `/wrapped/card` |

**Open Kitty** is an Android intent link that names the package `za.kitty.app`, so no other app can answer it. If Kitty
isn't installed, the browser comes back to the same page with `?app=missing`, which says so. Invites and drafts travel by
their own web address, never in a `kitty://` link, which any app could claim. Their pages also send no referrer and ask
not to be indexed. Other devices are told to open the page on an Android phone.

**Install links** point to the public GitHub releases page. Enable a Play Store link only once the listing is live.

## Server actions

Next accepts an action's id on any page that takes a `POST`, so blocking the old pages isn't enough. There are two guards:

1. The proxy refuses a `POST` to anything but the three addresses above.
2. `getAccessToken()` (`apps/web/src/auth/token.ts`) gives no token on the companion site. Every retired action reaches
   the ledger through `getLedger()` or the ai service through `lib/ai.ts`, and both stop without one. So an action forged
   on `/t/<id>`, even by a signed-in member, sends nothing. Only `lib/table.ts` uses `getTableAccessToken()`.

| File (under `apps/web/src`) | Actions | Companion site |
| --- | --- | --- |
| `app/t/[sessionId]/actions.ts` | `toggleClaim`, `joinTable`, `signInAtTable` | Kept |
| `auth/sign-out.ts` | `signOutEverywhere` | Kept: ends the caller's own session |
| `app/page.tsx` | The old front page's sign-in | Never drawn. It only starts Keycloak's sign-in |
| `app/groups/actions.ts` | Create a group, accept an invite | No token |
| `app/groups/[id]/actions.ts`, `redirecting.ts` | Expenses, recurring, members, invites, payments, reminders | No token |
| `app/groups/[id]/table/actions.ts`, `scan-actions.ts` | Hosting a table, receipt scans | No token |
| `app/groups/[id]/roulette/actions.ts`, `(group)/planning/actions.ts` | Who pays, the plan board | No token |
| `app/plain-entry/actions.ts` | Ask Kitty and drafts | No token |
| `app/plans/{actions,money-actions,bill-actions,list-actions}.ts` | Plans | No token |
| `app/settings/notifications/actions.ts` | Notification settings | No token |

`apps/web/test/companion.test.tsx` calls every retired action both ways. It fails if a file gains an action, or if a new
file has `"use server"` or reads the token, `LEDGER_URL` or `AI_URL`, until someone decides which side it's on.

The ledger's API hasn't changed. The app, pulse and assistants use it as before.

## Tests

| Run | What it plays |
| --- | --- |
| `pnpm --filter e2e e2e` (what CI runs) | `companion.spec.ts`, Keycloak's pages, the share card |
| `E2E_WEB_UI=full pnpm --filter e2e e2e` | Every journey from before, against a stack serving the full website |

Each run starts by naming what it leaves out. To serve the full website, start the stack with `deploy/compose/e2e-up.sh`,
save this as `deploy/compose/full-web.yml` (don't commit it):

```yaml
services:
  web:
    environment:
      KITTY_WEB_UI: full
```

then, from `deploy/compose`:

```bash
docker compose -p kitty-e2e -f docker-compose.yml -f e2e.override.yml -f full-web.yml --env-file e2e.env up -d --no-deps web
E2E_WEB_UI=full pnpm --filter e2e e2e
```

**CI no longer plays the old journeys.** Until `.github/workflows/e2e.yml` gets a second job doing the above, run them by
hand before any rollback. What still covers the same ground in CI, below the browser:

| Old journey | Ledger integration tests | App tests (`apps/mobile/test`) |
| --- | --- | --- |
| `join` | `GroupTests`, `InviteTests` | `invite-link`, `join`, `members` |
| `split-and-settle`, `change-expense` | `ExpenseTests`, `BalanceTests`, `SettlementFxTests`, `SuggestionTests` | `expense-form`, `settle`, `group-balances` |
| `live-table` | `TableSessionTests`, `GuestTests`, `TableHubTests` | `table-host`, `table-claim`, `table-split`, `host-bill` |
| `planning`, `plan-journeys` | `PlanningTests`, `PlanResourceTests`, `PlanListTests`, `DocumentTests` | `plans-screen`, `start-plan`, `plan-detail`, `list-checkout`, `plan-documents` |
| `roulette`, `wrapped` | `SpinTests`, `WrappedTests` | `roulette`, `wrapped` |
| `sign-in` | `MeTests` | `sign-in` |

These don't replace two phones on a real stack: no test here drives the Android app end to end. That is part of the
parity review.

## Cutting over

Merging to `main` builds the image and Argo CD rolls it out, so **merging is the cutover** unless production is told to
stay on the full website first.

1. To merge without cutting over, add this to the web container's `env` in `deploy/charts/kitty-web/templates/deployment.yaml`,
   in the same merge or an earlier one:

   ```yaml
   - name: KITTY_WEB_UI
     value: full
   ```

2. Check the app does everything people still do on the web, on a real phone.
3. Release the app. `/groups` links open it directly only from the next release; until then they land on `/open`, whose
   button works with the installed app.
4. Check `ANDROID_CERT_SHA256` matches the certificate of the app people have. Without it, links open the website, and
   Open Kitty still works.
5. Remove the entry. That is the cutover.
6. After sign-off, delete the retired pages, their actions, `/web-api`, the old journeys and the switch.

## Rolling back

Add the same entry and let Argo CD roll it out. `kubectl set env` doesn't last: Argo CD puts it back. Elsewhere, set
`KITTY_WEB_UI: full` under `web.environment` in `deploy/compose/docker-compose.yml`, or
`.WithEnvironment("KITTY_WEB_UI", "full")` on the web app in `aspire/Kitty.AppHost/AppHost.cs`. No data changes either
way, and people stay signed in.

## Risks

- **People without an Android phone** lose their groups on the web. They can still join a table as a guest.
- **Pages left open** during the cutover fail on their next tap, with nothing saved. Reloading shows the companion site.
- **Payments under rollback.** The app now sends which suggestion a payment settles, or that it was entered by hand. The
  full website doesn't. The ledger still takes its payments, but refuses one that looks like a repeat
  (`version_conflict`), so a real second payment like the last one has to be recorded in the app.
- **The small print** describes what the code does today. It isn't legal advice and nobody has reviewed it as such.
