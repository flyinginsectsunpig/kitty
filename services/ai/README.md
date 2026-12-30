# kitty-ai

Kitty's AI service:

- **Receipt scanning:** local OCR, PII redaction, structured extraction (Gemini / Ollama), over Kafka. See
  `docs/superpowers/plans/2026-11-20-kitty-phase2b-receipt-scanning.md`.
- **Plain-language entry (phase 4a):** `POST /parse` `{ text, groupId? }` turns one sentence into a draft expense or
  reminder; `POST /resolve` `{ parsed, groupId }` re-matches it to another group without the model. Both need the
  person's Keycloak access token (audience `kitty-ai`), read the ledger *as that person*, and write nothing. Only the
  sentence, today's date and a currency code reach the model; names are matched here. Limits: 30 parses and 120
  resolves per person per hour. Caddy serves them under `/ai/`. See
  `docs/superpowers/specs/2026-11-25-kitty-phase4a-plain-language-entry-design.md`.
- **Ask Kitty (phase 4b):** `POST /ask` `{ messages: [{ role: "person" | "kitty", text }], groupId? }` answers a
  question about the person's own money (`{ answer }`), or says `{ kind: "entry" }` when the latest message is
  something to add (the app then sends it to `/parse`). A tool-using agent with four read-only lookups (`list_groups`,
  `what_i_owe` → the ledger's `GET /me/owing`, `group_spending` → `GET /groups/{id}/spending`, `not_a_question`), run
  with the person's token: at most 4 lookups and 5 model calls a question. The ledger does the arithmetic; the model
  quotes it. The conversation and the lookup results (amounts, descriptions, names) reach the model; logs record only
  the lookups used, the number of model calls and the time. Limits: 15 questions per person per hour; at most 12
  messages, a person's 1–500 characters. See `docs/superpowers/specs/2026-11-25-kitty-phase4b-ask-kitty-design.md`.
- **Kitty Wrapped (phase 6c):** `POST /wrapped` `{ groupId, from?, to? }` returns `{ title, lines, source }`.
  - It reads the ledger's `GET /groups/{id}/wrapped` with the person's token. The model writes a title and a fun line
    per moment from the group's facts only: the viewer's own share is never sent.
  - A line with a number the facts don't have, or one that's too long, is replaced by Kitty's own line. When the model
    is down or over the limit, everything is Kitty's own (`source: "built-in"`), so Wrapped never fails for lack of a
    model. The wording matches `contracts/fixtures/wrapped-lines.json`.
  - Answers are kept 24 hours in memory by a hash of the group's facts, so the whole group sees the same words and
    reopening is free.
  - Limit: 20 model calls per person per hour. See `docs/superpowers/specs/2026-11-30-kitty-phase6c-wrapped-design.md`.
- **Kitty in ChatGPT and Claude (MCP, phase 4d):** a Streamable HTTP MCP server at `/mcp` (Caddy: `/ai/mcp`).
  - **Sign-in.** Assistants register themselves with Keycloak and sign the person in. Their tokens carry audience
    `kitty-mcp`, never `kitty-ledger`. The service swaps each one at Keycloak (token exchange, as client `kitty-mcp`)
    for a short-lived ledger token for the same person. A call without a token gets 401 pointing at
    `/.well-known/oauth-protected-resource/mcp`.
  - **Read tools:** `list_groups`, `get_balances`, `group_spending`, `list_expenses` (the ledger's
    `GET /groups/{id}/expense-lines`).
  - **Draft tools:** `draft_expense`, `draft_payment`, `draft_reminder`. They save nothing: each stores a draft for
    24 hours and returns a summary and a `{web}/d/{id}` link, where the person checks the usual card and taps Save or
    Send. The apps open it with `GET /drafts/{id}` (their own `kitty-ai` token, owner only) and finish it with
    `DELETE /drafts/{id}`.
  - **Limits and logs:** 120 reads and 30 drafts per person per hour. Logs record the tool, the person and the time.
  - **Try it locally:** `claude mcp add --transport http kitty http://localhost:5085/mcp`. To check sign-in against
    the running stack, run `uv run python scripts/check_mcp_auth.py <users-file> <email>`.
  - See `docs/superpowers/specs/2026-11-27-kitty-phase4d-mcp-design.md`.
- **Plans: bills, budgets, pots and lists (phase 8).** Questions and sentences about shared plans never reach a model.
  They're answered and drafted here from the ledger, read with the person's token.
  - **Membership.** Every answer, draft and reopened draft first reads `GET /me` and `GET /groups/{id}` and needs the
    person among the members. A revoked, departed or foreign member gets 404 (`/ask`, `/parse`, `/drafts/{id}`) or
    `{"error": "not_found"}` (MCP). When the person has several groups, the group comes from `groupId`. An unclear
    list or pot (none, several or closed) is `422 unclear` / `bad_arguments`, never a guess.
  - **Questions** (`/ask`, matched by topic words): bills, budgets (with `until` periods), pots (goals and
    collections; a collection without a target says "no target") come from `GET /groups/{id}/planning`. Lists come
    from `GET /groups/{id}/plans`. The answer shows the items still to get only for the list the question names, or
    the group's only open list (`GET /plans/{planId}`, unticked items, at most 25). Otherwise it shows each list's
    count. Item text is shown only to the person who asked. Answers start `{group} · {month} · Shared plans`, and
    those replies are taken out of the conversation before any later model call. Questions about salary, bank
    details, proof, attachments, documents, invoices or files are refused without reading the ledger.
  - **Sentences** (`/parse`; `/ask` answers `{ kind: "entry" }` first): `Add bill Water R350 due Friday`,
    `I contributed R500 towards Holiday` / `Put R200 into the braai pot`, and `Add milk to the shopping list` /
    `Put 2 loaves of bread on our Woolies list` (one item each, a leading number is the quantity, any currency).
    Ordinary expenses still go to the model parser. Nothing is written: the app confirms, then calls the ledger.
  - **Card contract (additive).** A planning card is
    `{ intent: "planning", groupId, issues: [], members: [], planningMemberId, planning, plan, parsed: null, groups }`.
    - `planning` is the legacy card, unchanged: `{ kind: "bill" | "goal", title, currency, amountMinor, dueOn,
      itemId }`. It is `null` for collection deposits and list items, which older apps (they show any other kind
      as a bill) can't act on, so they show no plan action for those drafts.
    - `plan` is new and present on every planning card: `{ kind: "bill" | "pot" | "list", action: "create" |
      "contribute" | "add_item", planId, title, currency, amountMinor, dueOn, custody: "members" | "holder" | null,
      item: { text, quantity } | null }`. Money is integer minor units of `currency`. A list item has
      `currency`/`amountMinor` `null`. After the person confirms, the app calls the ledger, adding its own operation
      `id` and the board `version`:
      - bill `create` → `POST /groups/{id}/plans` `{ kind: "bill", title, targetMinor: amountMinor, dueOn }`
      - pot `contribute` → `POST /groups/{id}/plans/{planId}/contributions` `{ amountMinor }`
      - list `add_item` → `POST /groups/{id}/plans/{planId}/items` `{ text, quantity }`
  - **MCP.** `group_plans` keeps `items` (the legacy rows, now also `budgetPeriod`/`budgetEndsOn`) and adds `plans`:
    every bill, budget, pot and list as `{ title, kind, closed, ... }`, with money already formatted. Pots add
    `custody` and `pledged`; lists only `itemCount` and `itemsLeft`. No ids, people, activity or item text.
    `draft_plan` also takes list sentences. Its links reopen through `GET /drafts/{id}`, which checks membership
    and that the list or pot is still open under the same title.
  - **Offline evaluation:** `evals/plan_shapes.jsonl` (every shape, refusals, privacy and membership), run by
    `tests/test_plan_shapes.py` against a synthetic ledger. No model, no network.

| Variable | | |
|---|---|---|
| `AI_GEMINI_API_KEY` / `AI_OLLAMA_URL` | | the model (Gemini first); neither: scans, sentences and questions say "unavailable" |
| `AI_AUTH_ISSUER` | (empty: entry off) | the Keycloak realm URL whose tokens `/parse` and `/ask` accept |
| `AI_AUTH_AUDIENCE` | `kitty-ai` | |
| `AI_LEDGER_URL` | | the ledger's internal address |
| `AI_MCP_PUBLIC_URL` | (empty: MCP off) | the address assistants use, e.g. `http://localhost:5085/mcp` or `https://{host}/ai/mcp` |
| `AI_MCP_AUDIENCE` | `kitty-mcp` | the audience MCP tokens carry, and the client that exchanges them |
| `AI_MCP_CLIENT_SECRET` | | that client's secret |
| `AI_WEB_URL` | | where draft links point, e.g. `http://localhost:3000` |

## Pillow runtime mitigation

[GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) affects the native ImageMath
extension in Pillow 13.0.0. As of 30 December 2026, the advisory lists no patched release. Kitty's receipt
reader and document renderer do not need ImageMath. The AI and ledger Dockerfiles remove the extension
after installation and verify that normal image processing still works.

This mitigation applies only to the built images. Development environments still contain the extension.
Version-based scanners will continue to flag the dependency.

When a patched release becomes available, update the pin in `services/ai/pyproject.toml`, regenerate
`services/ai/uv.lock`, and update the ledger's wheel version and hashes and the deployment test workflow.
Verify both target architectures. Retire the extension removal and its absence checks once the patched
images pass the receipt and document tests. Keep the format and rendering tests.
