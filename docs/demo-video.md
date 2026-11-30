# Kitty demo video: script and shot list

About 3 minutes. Two parts: the app doing its real jobs (2 minutes), then how it's built and run (1 minute). Record
at 1080p.
- **Web:** a browser at [kitty-split.duckdns.org](https://kitty-split.duckdns.org).
- **Phone:** the Android app from the latest [release](https://github.com/flyinginsectsunpig/kitty/releases), mirrored
  with scrcpy or recorded on the phone.
- **Second person** (for the table and "Who pays?"): a second account in another browser window, or a second phone.

## Before recording

- Two test accounts (not your own), in a fresh group called "Durban trip" with a third person added as a placeholder.
- A few expenses already in, so the balances, "Who pays?" and Wrapped have something to show: petrol, a braai, one
  in US dollars.
- A real restaurant receipt to scan.
- Keep personal details out of shot: no real email addresses, bank details or notifications.

## Part 1: the app (about 2 minutes)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 1 | Web: the group page with balances. | "This is Kitty: splitting costs with friends, free, with no limits. Here's a trip group: who owes whom, and the fewest payments to settle it." |
| 2 | Type "petrol R600, split with everyone" in the box; the card appears; Save. | "Type it like you'd say it. Kitty reads the sentence, matches the names to the group, and nothing's saved until you tap Save." |
| 3 | Ask "how much do I owe in total?" in the same box. | "Or ask. The numbers come from the ledger, not the AI's guess." |
| 4 | Phone: Split a bill at the table, scan the receipt; items and tip fill in. | "At dinner, scan the bill. The photo stays on Kitty's server; only the text, with card numbers and names taken out, goes to the AI." |
| 5 | Second window: open the table's link, tap what you had; the host's screen updates live. | "Everyone opens the link and taps what they had, live, no account needed. Confirm, and it's one expense." |
| 6 | Phone: turn on aeroplane mode, add an expense, see "Waiting to sync"; turn it off, it syncs. | "No signal? Add it anyway. It syncs when you're back." |
| 7 | Web: "Who pays?", Weighted, show the chances, Spin; then the activity entry. | "Who pays for coffee? The server spins, weighted towards whoever owes most, and everyone sees the result." |
| 8 | Web: Kitty Wrapped, step through two or three moments, Share, the card. | "And Kitty Wrapped: the story of the trip, with a card to share." |

## Part 2: how it's built (about 1 minute)

| # | Shot | Say (roughly) |
| --- | --- | --- |
| 9 | The README's architecture diagram. | "Under the hood: a .NET ledger, a Python AI service, and a Go service, talking over REST, gRPC and Kafka, with Keycloak for sign-in." |
| 10 | Argo CD's app list, all green and synced. | "It runs on Kubernetes on one free Oracle Cloud server. Argo CD deploys whatever is on main." |
| 11 | Grafana: the Kitty dashboard, then one trace through ledger and ai. | "Every service sends traces and metrics to Grafana, with alerts that email me when something breaks." |
| 12 | GitHub Actions: a green run of e2e (two phones), images (Trivy), load (k6). | "Every change runs unit, integration and two-phone end-to-end tests, load tests with p95 limits, AI evals, and security scans." |
| 13 | Back to the app, the group page. | "Kitty. Free, open source, and running. Link in the description." |

## After recording

Upload it (YouTube, unlisted or public), then add a **Demo** line with the link near the top of the README, under the
live-site sentence.
