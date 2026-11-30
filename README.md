# Kitty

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

## Architecture

```mermaid
flowchart LR
  subgraph clients["Clients"]
    web["Web · Next.js 16"]
    app["Android · Expo / React Native"]
    llm["ChatGPT · Claude (MCP)"]
  end

  kc["Keycloak<br/>OIDC · PKCE"]

  subgraph cluster["k3s on Oracle Cloud · Argo CD (GitOps)"]
    ledger["ledger · .NET 10<br/>REST · SignalR · outbox"]
    ai["ai · Python FastAPI<br/>OCR · agent · MCP · evals"]
    pulse["pulse · Go<br/>FX rates · schedules · notifications"]
    pg[("Postgres")]
    redis[("Redis")]
    kafka{{"Redpanda (Kafka)<br/>Protobuf events"}}
    blob[("Blob storage<br/>receipt photos")]
    otel["OpenTelemetry Collector"]
  end

  web & app -- "REST · WebSocket" --> ledger
  web & app -- "parse · ask · Wrapped" --> ai
  llm -- "MCP" --> ai
  web & app & llm -. "sign in" .-> kc
  ledger --> pg
  ledger -- "SignalR backplane" --> redis
  ledger -- "outbox relay" --> kafka
  kafka -- "receipt.uploaded" --> ai
  ai -- "receipt.parsed" --> kafka
  kafka -- "receipt.parsed (inbox)" --> ledger
  kafka -- "recurring · notifications" --> pulse
  ledger -- "gRPC: FX rates" --> pulse
  pulse -- "adds each period" --> ledger
  ai -- "reads as the person" --> ledger
  ai --> blob
  app & web -- "upload" --> blob
  ai -- "redacted text only" --> gemini["Gemini / Ollama"]
  pulse --> out["ECB rates · Firebase push · email"]
  ledger & ai & pulse & web --> otel --> grafana["Grafana Cloud"]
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
  - **k6 load tests** with p95 limits (read 100 ms, write 200 ms; recent runs: 7.5 ms and 12.9 ms).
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
