# Kitty ledger

The ledger service. See [docs/group-documents.md](../../docs/group-documents.md) for how attached documents work.

## Document scanner

Every attached document is scanned on this machine before it's rendered and stored
(`src/Kitty.Ledger/Features/Documents/DocumentStorage.cs`). The scanner is chosen once, at start-up:

| Host | Environment | `Documents:UseLocalClamAv` | Scanner |
| --- | --- | --- | --- |
| Linux, macOS | any | ignored | ClamAV at `127.0.0.1:3310` |
| Windows | `Development` | `true` | ClamAV at `127.0.0.1:3310` |
| Windows | `Development` | unset or `false` | AMSI (the local antimalware provider) |
| Windows | anything else | ignored | AMSI |

The setting is only for Windows development machines that already run a Linux ClamAV daemon on loopback. Production
and every other default are unchanged. A value that isn't `true` or `false` stops a Windows Development host at
start-up.

Whichever scanner is chosen, it is the only one. There's no fallback to the other scanner, a remote one, or an
allow-on-error. Only `stream: OK` lets a file through to the renderer. A `stream: … FOUND` reply rejects the upload
with `400`. Anything else is treated as the scanner being unavailable and the upload gets `503 inspection_unavailable`.
That includes no daemon, a refused or dropped connection, no reply within 8 seconds, an `… ERROR` reply such as the
stream size limit, or a reply that isn't clamd's. Nothing is stored either way. Errors carry fixed text only: never the
file, the reply or a signature name.

### Using a local ClamAV on Windows

1. Run clamd somewhere Windows reaches as `127.0.0.1:3310`. For example, Docker Desktop with
   `docker run -d --name clamav -p 127.0.0.1:3310:3310 clamav/clamav:stable`, or clamd in WSL 2 listening on TCP 3310
   with localhost forwarding on. Wait until its signatures have loaded.
2. Start the ledger in Development with the setting, from the repository root, in PowerShell:

   ```powershell
   $env:Documents__UseLocalClamAv = "true"
   dotnet run --project services/ledger/src/Kitty.Ledger --launch-profile http
   ```

   or pass it on the command line instead of the environment:

   ```powershell
   dotnet run --project services/ledger/src/Kitty.Ledger --launch-profile http -- --Documents:UseLocalClamAv=true
   ```

   The `http` launch profile sets `ASPNETCORE_ENVIRONMENT=Development`. In any other environment the setting does
   nothing and Windows keeps AMSI.
3. To check it, attach a synthetic file. With clamd stopped the upload must get `503`, not succeed through AMSI.

Remove the variable (`Remove-Item Env:Documents__UseLocalClamAv`) to go back to AMSI.

## The released image

`services/ledger/Dockerfile` builds one image for the ledger and its document renderer
(`Features/Documents/sanitize.py`):

- Python 3.13 (`python:3.13.18-slim-trixie`, the same base as the ai service) with Debian's latest fixes, plus
  `poppler-utils` (`pdfinfo`, `pdftoppm`) and nothing else from apt.
- Pillow 13.0.0, the wheel `services/ai/uv.lock` pins (the renderer's development venv), installed by hash from a
  prebuilt wheel. Bump both together. pip is removed afterwards.
- The ASP.NET Core 10 runtime, copied from `mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled`. It's
  globalization-invariant, as the chiseled image was.
- User `app`, uid 1654 (the .NET images' non-root user), for the ledger and every renderer process.
  `Documents__Python=/usr/local/bin/python3`.

The build ends with a smoke test, run as uid 1654 the way the ledger starts the renderer (an environment with only
`PATH`, `python3 -I -B`). A generated JPEG and a generated PDF must come back rebuilt, and other bytes must be
refused. If the renderer is broken, the build fails. The image includes Liberation fonts. The local check requires a PDF using unembedded Helvetica to render and an animated PNG to be refused. PDFs that trigger parser warnings are still rejected.

The scanner isn't in the image. clamd runs next to the ledger and shares its network namespace, so the ledger's
`127.0.0.1:3310` is clamd. clamd is bound to that IPv4 loopback address only, with no published port:

| Where | How |
| --- | --- |
| Compose (`deploy/compose/docker-compose.yml`) | Service `clamav`. It shares `ledger-net`'s namespace with the ledger, and `ledger-net` answers to `ledger` on the network. Its signatures are kept in volume `clamav`. |
| Helm (`deploy/charts/kitty-ledger`) | Container `clamav` in the ledger's pod. Its signatures are kept in PVC `kitty-ledger-clamav` (1 Gi). |

The first start downloads the signatures (a few hundred MB) before clamd listens. After that, freshclam checks for
updates twice a day. It downloads from ClamAV's mirrors and never sends anything. clamd reloads new signatures one at
a time to keep within 2 GiB, and uploads get `503` for that minute. Until clamd answers, uploads get `503` and the
rest of the ledger works. The scanner never makes the ledger unready.

`bash deploy/compose/check-documents.sh` checks all of this from inside a running ledger container, as its user.
Use `--e2e` for the E2E stack and `--k8s` for the cluster. It checks that clamd answers on `127.0.0.1:3310` and
listens nowhere else, that the EICAR test file is found and a clean file passes, that the renderer rebuilds a JPEG and
a PDF and refuses other bytes, and that the ledger isn't root. Deploying is covered in deploy/compose/RUNBOOK.md,
"Attached documents".

## Former members' balances

Removing a household member settles them first: it's refused while they owe or are owed anything in any currency. A
former member can never settle again, so nothing already recorded about them may move what they owe or are owed
(`src/Kitty.Ledger/Features/Balances/FormerMemberGuard.cs`). These are refused with `409 former_member`, naming them and
saying what to do instead:

- deleting an expense that names them as a payer or in its split, whatever their amount
- editing such an expense's amount, currency, rate, payers or split, which includes dropping them, dropping someone
  else or typing a different rate. Description, category, budget tag and date stay editable while every payer and
  share keeps its amount and the rate stays as stored. With no rate typed and the same currency and date, the stored
  rate is kept and never looked up again.
- deleting a payment to or from them
- reversing a plan payment whose expense names them, or a pot refund to them
- confirming a table bill they pay for or claimed something on

New expenses, payments, table bills, shop checkouts, plan payments and recurring periods already take current members
only. Every one of these writes, and removal, takes the group's row lock and rechecks membership after it, so a change
and a removal never interleave: whichever commits first decides, and a change that lands first leaves them owing, which
blocks the removal. Each refusal comes before anything changes, so it writes no audit entry, outbox message or plan
entry. A refusal isn't a conflict an idempotent retry can get past: replaying it is refused again.

Pot money is settled before removal too. Removal is refused (`400 validation_failed`, naming the pot) while a collection
pot is open, still holds money, and the member either holds it or has credit in it: what they deposited less what they
were refunded. For credit in someone else's pot:

- The pot's holder refunds them, up to what the pot holds, or spends what it holds. Once the pot holds nothing or their
  credit is zero, they can be removed.
- A pot that's fully spent, refunded or closed never blocks removal, and neither does a pledge. What was spent from their
  share isn't owed back.
- Deposits, refunds, spends and pledges stay in the history as recorded.
- If the holder reverses a spend after the removal, the pot holds that money again and the holder can still refund the
  former member. That refund can't then be reversed.

A request that waited for the lock is judged on what it finds there, not on what it saw before:

- Confirming a table bill checks that the host is still a member, even when they're neither paying nor claiming.
  Otherwise it's `404` and the bill stays as it was.
- pulse adding a recurring period reads the schedule again. If it has been paused, deleted, or edited so the period no
  longer applies, or whoever set it up has left, the call is `FailedPrecondition`, which pulse drops. An edited amount or
  split is added as edited. If the currency changed, the call is `Unavailable`, so pulse's next tick looks up the right
  rate (never while holding the lock). A period already added is returned whatever has happened to the schedule since.
- Creating, editing, pausing, resuming and deleting a schedule take the same lock. A schedule whose creator left can't be
  resumed (`409 former_member`), because its periods could never be added. Delete it and set up a new one.

Limits:

- Rows recorded before the guard stay as they are. Nothing is rewritten or migrated, and there's no schema change. A
  former member who was removed with a balance before removal checked every currency keeps that balance. Correct it
  with a new expense or payment between current members.
- The guard looks at who an expense names, not at whether a change would move their net: deleting an expense they
  paid only for themselves is refused too.
- Pot money isn't a ledger balance. A former member's deposits and the refunds they were paid stay. A new refund to
  them is still allowed, since it only returns their money. Unlinking a plan's link or a pot's spend leaves the expense
  as it is and is allowed.
- Only a pot's holder can refund or spend from it, so a coordinator who isn't the holder needs them to act before the
  removal.
- Only a table bill's host can confirm or cancel it, so a bill left open by a host who was removed stays open.

## Tests

- `dotnet test services/ledger/tests/Kitty.Ledger.UnitTests --filter FullyQualifiedName~ScannerTests` covers which
  scanner runs where, and the ClamAV protocol against a stand-in clamd on a random loopback port: a clean file sent in
  full, a signature, error replies, no daemon (with no fallback), a timeout and the caller's own cancellation.
- `Kitty.Ledger.IntegrationTests` `DocumentTests` covers who sees and attaches expense, payment and bill documents,
  private and shared bill invoices, and that a rejected, unavailable or timed-out inspection stores nothing. They need
  Docker for their Postgres, Azurite and Redpanda containers. Set `KITTY_REAL_INSPECTION=1` to use the real scanner and
  renderer instead of the stand-in inspection.
- The image's own build smoke test, and `deploy/compose/check-documents.sh` against a running stack (above).
- `Kitty.Ledger.IntegrationTests` `FormerMemberBalanceTests` covers former members' balances (above): the R200 case,
  mixed currencies with payments both ways, changes racing a removal, bill payment and pot refund reversals, pot credit
  before a removal, shop checkouts and table bills, each with a working control for current members.
- `Kitty.Ledger.IntegrationTests` `RemovalRaceTests` covers requests that wait for the group lock: table confirms and
  recurring periods on either side of a removal, and periods behind a schedule change. The test holds the group's row and
  sends each request once the one before it is waiting in Postgres, so the order never depends on timing.
