# Kitty

**Plan it. Split it. Square it.**

**Split shared costs with friends, flatmates and travel groups: free, no ads, no limits.** Kitty does what you'd
expect from a bill-splitting app, plus three things the big one doesn't: split a restaurant bill live at the table
(everyone taps what they had on their own phone), scan the receipt, and just type "petrol R600 with Sam and Ana".

It's built for groups in South Africa (rands first, VAT-inclusive prices, patchy data) and runs in production on
a single free Oracle Cloud server: **[kitty-split.duckdns.org](https://kitty-split.duckdns.org)**.

[![ledger](https://github.com/flyinginsectsunpig/kitty/actions/workflows/ledger.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/ledger.yml)
[![ai](https://github.com/flyinginsectsunpig/kitty/actions/workflows/ai.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/ai.yml)
[![pulse](https://github.com/flyinginsectsunpig/kitty/actions/workflows/pulse.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/pulse.yml)
[![web](https://github.com/flyinginsectsunpig/kitty/actions/workflows/web.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/web.yml)
[![e2e](https://github.com/flyinginsectsunpig/kitty/actions/workflows/e2e.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/e2e.yml)
[![deploy](https://github.com/flyinginsectsunpig/kitty/actions/workflows/deploy.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/deploy.yml)
[![codeql](https://github.com/flyinginsectsunpig/kitty/actions/workflows/codeql.yml/badge.svg)](https://github.com/flyinginsectsunpig/kitty/actions/workflows/codeql.yml)

## What it does

- **Plan together.** Bills with due dates that one person can claim, monthly budgets, pots that ask each member for
  a share (pledges are shown, but only money actually put in counts), and shared shopping lists that check out into
  one expense or against a budget. Planning never creates a debt on its own: only an ordinary expense does.
  [docs/planning.md](docs/planning.md)
- **Groups and balances.** Add people before they've signed up. Split equally, by amount, percentage or shares,
  and see the fewest payments that settle everyone.
- **Split the bill at the table.** The host enters the bill, everyone scans a QR code and taps what they had, live,
  no account needed for guests. Shared plates and the tip are split fairly, and confirming turns it into one expense.
- **Scan the receipt.** Items and tip fill themselves in. The photo never leaves Kitty's server: it's read there, card
  numbers, phone numbers and names are removed, and only that text goes to an AI model.
- **Type it in a sentence, or ask.** "petrol R600, split with Sam and Ana" becomes a card to check and save. "How
  much do I owe Joe?" gets the exact figure, worked out by the ledger, not guessed by the model.
- **Trips abroad.** Expenses in other currencies get the ECB rate for their date; balances total in the group's
  currency, and a foreign debt can be paid back in rands.
- **Repeating expenses, reminders and notifications** (Android push and email), each a switch in Settings.
- **"Who pays?"** A spin the server decides and everyone sees in the activity feed, optionally weighted towards whoever
  owes the most.
- **Kitty Wrapped.** The story of what a group spent, for any dates, told one moment at a time with a picture card to
  share.
- **Android app** with the camera, links that open in the app, and adding expenses offline (they sync when you're
  back). The web app works on any phone too. **Use it from ChatGPT or Claude** through Kitty's MCP server.

## Five journeys

1. **Plan a household month:** rent and electricity with due dates, one bill claimed, a groceries budget that can
   run over without anyone owing anyone.
2. **Save towards something together:** a trip pot that asks each member for R1,500; a pledge shows what someone
   means to put in, a contribution is what they did.
3. **Shop from a shared list:** everyone adds to the list and ticks things off in the shop. Checkout makes one
   expense: split, paid from the household's shared money or from a pot, and counted against a budget if you choose.
4. **Split a real cost:** type it as a sentence, scan the receipt, or split the bill live at the table.
5. **Square up:** see who owes whom with the fewest payments, settle, and ask Kitty, which answers from the ledger and
   only ever drafts a change for you to review.

The demo script walks through all five: [docs/demo-video.md](docs/demo-video.md).

**Status, honestly:** Plan together (journeys 1 to 3, and the planning side of 5) is the newest part. It isn't in an
Android release yet (0.1.0 came before it). Its automated tests were recorded passing locally
([docs/planning.md](docs/planning.md)). The full browser and phone journeys, a recovery drill on the real schema and
a `/me/plans` load run are still release checks and haven't been done.

**Privacy:** plan responses are per person and never cached (`Cache-Control: private, no-store`). Payment proofs stay
with the contributor and the collector. The AI reads summaries only, and invoices never reach a model.
**Accessibility:** the planning screens give their controls labels and roles (Android accessibility props, web
ARIA). No screen-reader pass or automated accessibility audit has been recorded yet.

## Architecture

```mermaid
flowchart TB
  clients["<b>Clients</b><br/>Web · Next.js 16<br/>Android · Expo<br/>ChatGPT / Claude · MCP"]
  kc["Keycloak<br/>OIDC · PKCE"]

  subgraph cluster["k3s on Oracle Cloud · Argo CD (GitOps)"]
    ledger["<b>ledger</b> · .NET 10<br/>REST · SignalR · outbox"]
    ai["<b>ai</b> · Python FastAPI<br/>OCR · agent · MCP · evals"]
    pulse["<b>pulse</b> · Go<br/>FX rates · schedules · notifications"]
    kafka{{"Redpanda (Kafka)<br/>Protobuf events"}}
    stores[("Postgres · Redis<br/>Blob storage")]
  end

  clients -- "REST · WebSocket" --> ledger
  clients -- "sentences · Ask Kitty · Wrapped · MCP" --> ai
  clients -. "sign in" .-> kc
  ledger -- "outbox relay" --> kafka
  kafka <-- "receipt.uploaded / receipt.parsed" --> ai
  kafka -- "schedules · notifications" --> pulse
  ledger -- "gRPC: FX rates" --> pulse
  ai -- "reads as the person" --> ledger
  ledger & ai --> stores
  ai -- "redacted text only" --> gemini["Gemini / Ollama"]
  pulse --> out["ECB rates · Firebase push · email"]
  cluster -. "OpenTelemetry Collector" .-> grafana["Grafana Cloud"]
```

| Part | What it is | Read more |
| --- | --- | --- |
| **ledger** | The source of truth: groups, expenses, splits, balances, settlements, the live table. Minimal APIs on EF Core and Postgres. Every write takes an `Idempotency-Key`; every change writes an event in the same transaction (transactional outbox) that a relay publishes to Kafka. The OpenAPI document generates the TypeScript client both apps use. | [services/ledger](services/ledger) |
| **ai** | Receipt reading (local OCR, then redaction, then an LLM on the text only), plain-language entry, Ask Kitty (a tool-using agent over read-only lookups run as the person), Kitty Wrapped's words, and an MCP server so assistants can read your Kitty and draft expenses. Model quality is gated by evals in CI. | [services/ai](services/ai/README.md) |
| **pulse** | A small Go service: ECB exchange rates over gRPC, repeating expenses (scheduled over Kafka, added through the ledger with its own service login), and notifications (Firebase push, SMTP), each sent once. | [services/pulse](services/pulse/README.md) |
| **web** | Next.js App Router, server components and server actions; signs in with Keycloak. | [apps/web](apps/web) |
| **Android** | Expo / React Native, the same shared logic as web (`@kitty/core`), tokens only in the OS keystore, an offline queue for adding expenses. | [apps/mobile](apps/mobile/README.md) |
| **packages** | `@kitty/api-client` (generated from the ledger's OpenAPI), `@kitty/core` (form rules, table state, wording), `@kitty/money` (rands done right). | [packages](packages) |
| **contracts** | Protobuf event schemas (buf) and JSON fixtures the C#, Python, Go and TypeScript code are all tested against, so money formatting, splits and dates agree everywhere. | [contracts](contracts) |

## How it's built and run

- **Production:** one Oracle Cloud A1 server (free tier) made with Terraform, running k3s. Helm charts per service,
  Argo CD following `main`, Sealed Secrets, Traefik with Let's Encrypt. CI builds each image, scans it, and commits
  the new tag for Argo CD to roll out. [deploy/k3s/RUNBOOK.md](deploy/k3s/RUNBOOK.md)
- **Observability:** every service sends OpenTelemetry traces and metrics, through one Collector that scrubs personal
  data, to Grafana Cloud. Alerts and the dashboard are Terraform; each alert was proven to fire and resolve.
- **Supply chain:** Trivy blocks fixable critical and high CVEs in every image, CodeQL scans five languages,
  Dependabot keeps dependencies current, and every GitHub Action is pinned to a commit.
- **Tests:**
  - Unit and property-based tests (balances always sum to zero, splits never lose a cent).
  - Integration tests against real Postgres, Redpanda and Azurite with Testcontainers.
  - A contract-drift check: the committed OpenAPI document and the generated client must match the code.
  - **Playwright end-to-end journeys**, each played by two people on two phones against the full stack.
  - **k6 load tests** with p95 limits (read 100 ms, write 200 ms; recent runs: 7.5 ms and 12.9 ms), plus a local-only
    test of the Plans feed (`GET /me/plans`) whose limits are still to be set from its first run.
  - A **synthetic recovery rehearsal**: back up and restore throwaway, network-less Postgres containers and reconcile
    totals, plan shapes, memberships and private files ([load](load/README.md)).
  - **AI evals** for receipts, sentences and Ask Kitty, with baselines CI won't let fall.
- **Design first:** every phase has a written design and plan in [docs/superpowers](docs/superpowers), starting from
  [the overall design](docs/superpowers/specs/2026-11-15-kitty-design.md).

## Run it locally

Needs the .NET 10 SDK, Node 24 with corepack (`corepack pnpm install` once), Docker,
[uv](https://docs.astral.sh/uv/) (it sets up the Python ai service) and Go 1.27 (pulse) on your PATH. One command
starts everything (Postgres, Redis, Redpanda, Azurite, Keycloak, the three services and the web app) under .NET
Aspire, with its dashboard for traces, logs and metrics:

```bash
dotnet run --project aspire/Kitty.AppHost
```

Receipt scanning, sentences and Ask Kitty use Gemini when you give it a key (otherwise scans fail fast and you type
the items):

```bash
dotnet user-secrets set Parameters:gemini-api-key <key> --project aspire/Kitty.AppHost
```

- **The Android app** runs on an emulator or a USB phone against the same stack: [apps/mobile](apps/mobile/README.md).
  Release APKs are on [GitHub Releases](https://github.com/flyinginsectsunpig/kitty/releases).
- **End-to-end tests** (needs Docker and ports 80 and 443 free): `pnpm e2e`. See [e2e](e2e/README.md).
- **Load tests:** [load](load/README.md).
