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

## Tests

- `dotnet test services/ledger/tests/Kitty.Ledger.UnitTests --filter FullyQualifiedName~ScannerTests` covers which
  scanner runs where, and the ClamAV protocol against a stand-in clamd on a random loopback port: a clean file sent in
  full, a signature, error replies, no daemon (with no fallback), a timeout and the caller's own cancellation.
- `Kitty.Ledger.IntegrationTests` `DocumentTests` covers who sees and attaches expense, payment and bill documents,
  private and shared bill invoices, and that a rejected, unavailable or timed-out inspection stores nothing. They need
  Docker for their Postgres, Azurite and Redpanda containers. Set `KITTY_REAL_INSPECTION=1` to use the real scanner and
  renderer instead of the stand-in inspection.
