# Kitty demo video: script and shot list

**Plan it. Split it. Square it.** About 4 minutes. Two parts: five journeys through the app (about 3 minutes), then
how it's built and run (1 minute). Record at 1080p.
- **Web:** a browser at [kitty-split.duckdns.org](https://kitty-split.duckdns.org) for journeys 4 and 5.
- **Plan together (journeys 1 to 3):** it isn't in an Android release yet (0.1.0 came before it). Before recording,
  open a group on the live site and check that Plan together is there. If it isn't, record those journeys from a
  local stack (`dotnet run --project aspire/Kitty.AppHost`, README "Run it locally") and an Android build from this
  checkout (apps/mobile/README.md). Say on screen which one you're using.
- **Phone:** the Android app, mirrored with scrcpy or recorded on the phone.
- **Second person** (for claims, the list, the table and "Who pays?"): a second account in another browser window, or
  a second phone.

## Before recording

Everything here has to be repeatable from scratch, with nothing real in it.
- **Accounts:** two test accounts (not your own), with made-up names. No real email addresses in shot.
- **Groups:** "17 Acacia Rd" (a household, both accounts in it) and "Durban trip" (both accounts, plus a third person
  added as a placeholder).
- **Data, entered by hand:**
  - in the trip: petrol, a braai and one expense in US dollars, so balances, "Who pays?" and Wrapped have something to
    show;
  - in the household: no plans yet (journey 1 creates them).
- A real restaurant receipt to scan, with the card number and loyalty details folded out of view.
- **Privacy:** turn notifications off on the phone and close other tabs. Keep bank details, real names and the
  address bar's history out of shot. Don't show the Keycloak admin console or any `.env` file.
- **Accessibility:** add captions when uploading (YouTube's auto captions, corrected). Say every amount out loud as it
  appears, so nothing depends on reading the screen. Keep the browser at 100% zoom or larger.

## Part 1: five journeys (about 3 minutes)

### 1. Plan a household month (Plan it)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 1 | Household → Plan together → Upcoming. Add "Rent", R9,500, due on the 1st, monthly. Add "Electricity", R1,200, estimated. | "Kitty plans as well as splits. Rent and electricity, with due dates. Electricity is an estimate until the bill arrives." |
| 2 | Second account: claim Electricity. First account sees "claimed". | "My flatmate says they'll pay it, so it's theirs to settle, and Next up tells them." |
| 3 | Budgets: R4,000 groceries. Record three shops, then one that goes R150 over. | "A shared budget. Going over shows up here, but nobody suddenly owes anybody: only a real expense makes a debt." |

### 2. Save towards something together (Plan it)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 4 | Trip → Plan together → new pot "Durban trip fund", R6,000, asking R1,500 each. | "A pot for the trip, asking everyone for R1,500." |
| 5 | Second account pledges R1,500; first account contributes R500. Show held vs pledged. | "A pledge says what someone means to put in. Only money actually put in counts towards the ask." |

### 3. Shop from a shared list (Plan it)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 6 | Household → Shopping list. Both accounts add items; the other screen updates. | "One list for the flat. Anyone can add to it." |
| 7 | Tick two items, Checkout, choose split, count it against Groceries, review, confirm. | "At the till, tick what you bought. Checkout makes one expense and counts it against the budget, after you've checked it." |

### 4. Split a real cost (Split it)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 8 | Web: type "petrol R600, split with everyone"; the card appears; Save. | "Or just type it. Kitty matches the names to the group, and nothing's saved until you tap Save." |
| 9 | Phone: Split a bill at the table, scan the receipt; items and tip fill in. Second window opens the table's link and taps what they had. | "At dinner, scan the bill. The photo stays on Kitty's server; only the text, with card numbers and names taken out, goes to the AI. Everyone taps what they had, live." |
| 10 | Phone: aeroplane mode on, add an expense, "Waiting to sync"; off again, it syncs. | "No signal? Add it anyway. It syncs when you're back." |

### 5. Square up (Square it)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 11 | Web: the trip's balances, the fewest payments, settle one. | "Who owes whom, in the fewest payments. Settle up and it's square." |
| 12 | Ask "what's due this week?", then "put R500 in the trip fund for me". The draft card appears; inspect it; confirm. | "Ask Kitty. The answer comes from the ledger, for groups I'm in, and a change is only ever a draft until I confirm it." |
| 13 | "Who pays?" spin, then Kitty Wrapped, Share. | "And for fun: who pays for coffee, and the story of the trip." |

## Part 2: how it's built (about 1 minute)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 14 | The README's architecture diagram. | "Under the hood: a .NET ledger, a Python AI service, and a Go service, talking over REST, gRPC and Kafka, with Keycloak for sign-in." |
| 15 | Argo CD's app list, all green and synced. | "It runs on Kubernetes on one free Oracle Cloud server. Argo CD deploys whatever is on main." |
| 16 | Grafana: the Kitty dashboard, then one trace through ledger and ai. | "Every service sends traces and metrics to Grafana, with alerts that email me when something breaks." |
| 17 | GitHub Actions: a green run of e2e (two phones), images (Trivy), load (k6). | "Every change runs unit, integration and two-phone end-to-end tests, AI evals and security scans, and load tests with p95 limits run on demand." |
| 18 | Back to the app, the group page. | "Kitty. Plan it, split it, square it. Free, open source, and running. Link in the description." |

Only show results that exist on screen at recording time. Don't claim the `/me/plans` load test or the recovery
rehearsal as passed unless a recorded run says so (docs/portfolio-notes.md has their status).

## After recording

Upload it (YouTube, unlisted or public) with corrected captions, then add a **Demo** line with the link near the top
of the README, under the live-site sentence.
