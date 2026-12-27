# kitty-mail

A small Keycloak 26.6.4 extension that lets the Android app verify emails and reset passwords natively: no browser, no WebView, no links.

- For realm `kitty` and client `kitty-mobile` only, verify-email and reset-password emails carry a one-time code (16 characters, 80 random bits) instead of a link. Every other client and realm, the web app included, still gets Keycloak's own emails.
- `POST /realms/kitty/kitty-mail` (form fields `purpose`, `email`, `code`) trades a code, once, for the action link it stands for. The link waits in Keycloak's single-use store under a SHA-256 key bound to realm, purpose, email and code, for at most 10 minutes and never longer than the link itself. Every refusal is the same `400`, responses are `no-store`, and nothing is logged.
- Keycloak stays the only authority: the app follows that link on Keycloak itself, and a new password only ever goes to Keycloak's own update-password form, under its password policy. No password grant, no admin API.

## Build and run locally

Start Kitty through Aspire as usual. Have Node.js and Docker available, plus JDK 17+ (`JAVA_HOME` or `javac` and `jar` on `PATH`). No separate build command or running Keycloak instance is required.

Before launching Keycloak, the AppHost checks the extension sources, resources, build script and configured image reference. If the jar is missing or those inputs changed, it copies compile dependencies from a temporary, stopped container and rebuilds `infra/mail-codes/build/kitty-mail.jar`. The jar mounts read-only. An unsuccessful compile stops startup and preserves the last working jar. Fix the reported error and start again.

The dependency filenames target Keycloak 26.6.4. When changing image versions, check the filenames in `build.cjs`. To force a manual rebuild against an existing container for diagnostics, run `node infra/mail-codes/build.cjs <keycloak-container-name>` from the repo root.

## Review notes

- Not deployed: `deploy/compose`'s Keycloak needs this jar too before an app build with code entry ships, or mobile emails there will still carry links the app no longer asks for.
- The app refuses any returned link that isn't exactly this realm's `login-actions/action-token` on the trusted issuer, for `kitty-mobile`, with one `key` and no userinfo, and follows it only with its own cookie jar and manual redirects that may not leave the realm.
- Codes aren't rate limited: at 80 bits, guessing one within its 10 minutes isn't practical.
