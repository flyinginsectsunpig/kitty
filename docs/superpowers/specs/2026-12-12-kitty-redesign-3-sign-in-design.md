# Kitty redesign, piece 3: the sign-in pages (design)

Look and approach agreed with the owner on 2026-12-12. Follows pieces 1 and 2 (Home, Personal).

- **Why:** signing in opens Keycloak's stock page: dark, blue buttons, a plain "KITTY" banner. In the owner's words, "it
  doesn't feel like Kitty". It is the first thing a new person sees.
- **The look:** a warm peach page with paw prints and a white card. The cat sits on the card with its tail over the edge.
  It watches you type your email and covers its eyes for your password.
- **The approved mockup:** `docs/design/sign-in/mockup.html` (open it in a browser; the cat reacts). It is the reference
  for layout, colours and motion, except where "Differences from the mockup" below says otherwise.
- **Turned down on the way:** a cat peeking over the card (too close to the Home coin), a plain warm header, a quiet
  Google-style page, and a form drawn as a till slip.

## Goals

- **Every page in the sign-in flow looks like Kitty:** sign in, create account, forgot password, verify email, set a new
  password, link expired, error, sign-out confirmation, and the passkey and two-step pages.
- **The cat reacts:** it follows the email, covers its eyes for a password, peeks when the password is shown, and looks
  worried after an error.
- **Light and dark,** following the device. Phone and computer.
- **The same page locally, in the end-to-end tests and in production.**

## Non-goals

- The address bar on the browser tab the app opens. A theme can't change it, and it is the safe way for apps to sign in.
- Keycloak's emails, the account page and the admin console: they keep Keycloak's look.
- Sign-in rules: passwords, passkeys, Google sign-in (off in production), email verification and lockout don't change.
- Translations (the realm is English only). The app's own sign-in screen, and web (piece 4). An app release: the page
  comes from the server.

## Anti-goals: it fails, even if it works, if

- anyone can't sign in, or a password manager or passkey stops filling the form;
- an error gives away whether an email has an account, or that an account is locked;
- the cat gets in the way: it covers text, moves the form, or is needed to understand the page;
- the theme breaks the account page or the admin console (see "Switching it on").

## Constraints

- Keycloak 26.6 (templates read from 26.6.4). No new dependency and no new image.
- The end-to-end tests fill `#username` and `#password` and press `#kc-login`, so Keycloak's own field ids stay.
- Argo CD uses client-side apply, which limits each ConfigMap to 262,144 bytes as stored.
- Realm import only runs on a new database, so a setting in `kitty-realm.json` would never reach production.

## Approaches

1. **Theme files on the stock image (chosen).** A folder in the repo, loaded the way the realm file is. No new image or
   dependency. The cost: copied templates must be checked again when Keycloak is upgraded.
2. **Our own Keycloak image.** The theme and Keycloak ship together, but it is another image to build, scan and patch, and
   a flaw in its base image could block deploys.
3. **Keycloakify (React).** Nicest for many custom pages, but adds a large dependency and a Java build for a few simple ones.

## Design

### 1. The theme

- It lives in `infra/keycloak-theme/kitty/`, and builds on Keycloak's `keycloak.v2` theme.
- **Three templates are copied.** `template.ftl` is the layout every page goes through. `login-reset-password.ftl` and
  `login-update-password.ftl` (about 30 lines each) are copied only for their buttons: Keycloak gives both the same
  "Submit" label, so "Email me a link" and "Save password" need their own. Every other page stays Keycloak's own, so
  passkeys, password managers and error handling keep working. A comment in each records the version it was copied from.
- The layout adds the "Kitty" name, the cat, and a short line under the title. The rest is one stylesheet, one script and a
  messages file.
- **Colours, corners and font** come from `apps/mobile/src/theme.ts`: the peach page is `#fed7aa` with `#fdba74` paw
  prints, buttons are `#ea580c`. Dark mode uses the app's neutral greys (page `#0c0a09`, card `#1c1917`, paw prints
  `#292524`), because darkened orange reads as brown.
- **Font:** Plus Jakarta Sans, served by Keycloak itself, never from Google. Latin-only WOFF2 files, about 30 KB each.

### 2. The cat

- Drawn from the approved Blender source by extending `kitty_poses.py` and `export_svg.py`: the locked sitting cat, with
  its tail hanging down and separate eyes, paws and mouth. **The owner approves a render before it goes in.** The mockup's
  cat is a quick redraw and isn't used.
- It is decoration: hidden from screen readers, and never clickable.

| When | The cat |
|---|---|
| Nothing is selected | looks down at the form |
| Typing an email or name | its eyes follow the text |
| In a password box | covers its eyes with both paws |
| In a password box with the password shown | lowers one paw and peeks |
| The page shows an error | looks worried, until you start typing or go to a password box |

- Keycloak selects the Email box when the page opens, so being selected isn't enough to clear the worried look.
- The script only reads how long the email is and which box is selected. It never reads, stores or sends a password.
- With "reduce motion" on, the cat changes pose without animating. With scripts off, it sits still and the form works.

### 3. Words

Playful in the frame, plain where it matters. Keycloak's other messages stay.

| Page | Title | Line under it | Button |
|---|---|---|---|
| Sign in | Welcome back | Who owes what? Let's see. | Sign in |
| Create account | Join Kitty | Then invite your people. | Create an account |
| Forgot password | Forgot it? | We'll email you a link. | Email me a link |
| Verify email | Check your email | (none) | (Keycloak's link to send it again) |
| New password | New password | Pick one you'll remember. | Save password |
| Link expired | That page expired | (none) | (Keycloak's links) |

- Other pages keep Keycloak's title and have no second line.
- **Wrong password:** "That email and password don't match. Try again." A locked account shows exactly the same words, as
  it does today, so the page never reveals a lockout.
- **After asking for a reset link:** "If that email has a Kitty account, a link is on its way." The same for every email.
- The passkey button reads "Use a passkey".

### 4. Differences from the mockup

These keep Keycloak's own page templates, so there is less to maintain:

- The wrong-password message sits under the Email box, not under Password.
- On create account, first and last name come after the passwords, not first. Moving them only on screen would make the
  keyboard's Next button jump around.

### 5. Switching it on

- **One server setting, `KC_SPI_THEME__DEFAULT=kitty`**, in the Helm chart, Compose and Aspire. It works on a realm that
  already exists, so production needs no change by hand. Tested on 26.6.4 in a throwaway container.
- **The trap:** the setting covers every kind of page. With only a sign-in theme, the account page and admin console
  returned 500. The theme therefore has one-line `account`, `admin`, `email` and `welcome` entries pointing at Keycloak's
  own themes; with them, both pages returned 200.
- **In k3s** the theme is mounted from ConfigMaps, with the fonts in their own so each stays under the limit. The chart
  keeps a copy of the files, checked against `infra/`, as it does for the realm. A theme change restarts Keycloak.
- **Browser caching:** browsers may keep theme files for weeks while Keycloak's version stays the same. Stylesheet and
  script links carry a short fingerprint of the file, so a change shows up at once.

### 6. Going live and going back

- Merging the pull request puts it live. Keycloak restarts, so **signing in is down for about a minute**; the owner picks
  the moment.
- To go back, revert the commit (or remove the setting); Keycloak's stock page returns after another restart. No data
  changes either way.

## Testing

- **Chart tests (`deploy/tests`), written first:** the setting is present in the chart and Compose; the chart's copy matches
  `infra/`; the fallback entries exist; every ConfigMap is under the limit; file fingerprints match; the wrong-password and
  locked messages are identical.
- **End-to-end (Playwright, real Keycloak):** the existing sign-in still passes. New checks: the page is Kitty's; the cat
  covers its eyes in the password box, peeks when it is shown, and looks worried after a wrong password; create account,
  forgot password and the account page open.
- **By eye, before the pull request:** every page at phone and computer size, light and dark, and against the mockup; a
  small phone with the keyboard open; 200% zoom; keyboard only; contrast of at least 4.5:1 for
  text, except white on the app's orange button (about 3.6:1), kept so it matches the app. On the emulator, a
  real sign-in from the app against the local stack.
- **After going live:** `smoke.sh`, then the owner signs in once.

## Left to the builder

- How the CSS overrides are organised, and the exact eye and paw distances (the mockup is the guide).
- How the art is split into layers, and how the fonts are cut down (a one-off command, recorded in the theme's README).
- `deploy.yml` and `e2e.yml` must also run when `infra/keycloak-theme/**` changes.
- The runbook gets a short note: after a Keycloak upgrade, compare the copied templates with the new stock versions.
