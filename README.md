# Kitty

Kitty is a free, open-source app for splitting shared costs between friends,
roommates, couples and travel groups — unlimited expenses, no ads, live
itemized receipt splitting, and an AI that understands plain language.

See [the design](docs/superpowers/specs/2026-11-15-kitty-design.md).

## What it does

- **Groups and balances:** add people (even before they sign up), split expenses equally, by amount,
  percentage or shares, and see the fewest payments that settle everyone.
- **Split a bill at the table:** the host enters the bill, everyone scans a QR code and taps what they had —
  live, on their own phones, no account needed for guests. Shared plates and the tip are split fairly, and
  confirming turns it into one expense. VAT is never added on top (South African prices include it).
- **Scan the receipt:** photograph the bill and its items and tip fill in by themselves. The photo stays on
  Kitty's server; only the text, with card numbers, phone numbers and names removed, goes to an AI model.
- **Android app:** everything above on the phone, with the camera for receipts and invite and table links that
  open in the app ([apps/mobile](apps/mobile/README.md)). The web app works on any phone too.
- **Trips in other currencies:** an expense in euros or dollars gets the ECB exchange rate for its date (or one
  you type), balances show a total in the group's currency, and a foreign debt can be paid back in rands. Rates
  come from [pulse](services/pulse/README.md), a small Go service the ledger calls over gRPC.
- **Repeating expenses:** rent on the 1st, a weekly subscription: set it up once and it lands on balances by itself
  each time (pulse follows the schedules over Kafka and adds each period through the ledger with its own service login).
- **Type it in a sentence:** "petrol R600, split with Sam and Ana" or "tell Bob he owes me" becomes a card to check
  and save (or a reminder to send). Only the sentence goes to the AI model; names are matched to your group on Kitty's
  own server, and nothing is saved until you tap Save.
- **Ask Kitty:** in the same box, ask "how much do I owe in total?", "how much do I owe Joe?" or "what's the biggest
  family expense in the last 3 months?" and get the exact figures, with what's still open since you were last square,
  and follow-ups ("when was that?"). The answers come from read-only lookups run as you, with the ledger doing the
  sums; those details (amounts, descriptions, names) go to the AI model to phrase the answer.
- **Notifications:** a push on the Android app or an email when you're added to an expense or a payment with you is
  recorded, and on Mondays what you owe. Each is a switch in Settings → Notifications. The ledger decides who to tell;
  pulse sends it (Firebase push, SMTP email), once.

## Local dev

Needs the .NET 10 SDK, Node 24 with corepack (`corepack pnpm install` once), Docker,
[uv](https://docs.astral.sh/uv/) (it sets up the Python ai service) and Go 1.27 (pulse) on your PATH.

```bash
dotnet run --project aspire/Kitty.AppHost
```

Receipt scanning uses Gemini when you give it a key (otherwise scans fail fast and you type the items):

```bash
dotnet user-secrets set Parameters:gemini-api-key <key> --project aspire/Kitty.AppHost
```

The Android app runs on an emulator or a USB phone against the same stack: see [apps/mobile](apps/mobile/README.md).

End-to-end tests (Playwright, two people on two phones against the Compose stack; needs Docker and ports 80/443 free):

```bash
pnpm e2e
```

See [e2e](e2e/README.md).
