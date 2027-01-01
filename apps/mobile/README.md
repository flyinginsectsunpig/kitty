# Kitty app (Expo)

The Android app (the code is cross-platform; iOS isn't built or tested yet). It does what the web app does for
signed-in people, plus taking the receipt photo with the camera and opening Kitty links in the app. Guests
without an account keep using the web page a table's QR code opens.

It talks to the ledger directly with a Keycloak token obtained on the phone (Authorization Code + PKCE, public
client `kitty-mobile`). Tokens live only in the OS keystore (`expo-secure-store`). Shared logic (table state,
live reconnects, expense form rules, receipt upload, error text) comes from `@kitty/core`, the same code web uses.

Sign in, sign up and sign out are native screens (`src/app/sign-in-email.tsx`, `sign-up.tsx`, `forgot-password.tsx`):
no browser tab or WebView ever opens. `src/auth/native-flow.ts` talks to Keycloak's own login/registration form
directly over `expo/fetch` — it fetches the page the authorize URL leads to, posts the typed credentials to the
exact form Keycloak rendered there (trusted only by its id, `kc-form-login` or `kc-register-form`, and only once its
action is confirmed to still be on Keycloak's own server), and reads the authorization code off the final redirect.
`src/auth/trusted-url.ts` pins every request to that one origin (HTTPS, except `localhost`/`127.0.0.1` for this
README's dev setup) and keeps a per-attempt cookie jar that nothing else ever sees. Sign-out posts the refresh token
to `end_session` directly (OIDC's non-browser RP-Initiated Logout), and a forgotten password is requested the same
way, from the login page's own reset-credentials link.

## Run it locally (Android emulator or a USB phone)

You need:

- the Android SDK, with `platform-tools` (adb) and `emulator` on your PATH, and an emulator image (Android
  Studio's Device Manager makes one);
- JDK 17 (for example `winget install EclipseAdoptium.Temurin.17.JDK`, or Android Studio's bundled JBR), with
  `JAVA_HOME` pointing at it;
- the Aspire stack running (`dotnet run --project aspire/Kitty.AppHost` from the repo root).

Then, from the repo root:

```bash
pnpm --filter mobile android:reverse   # emulator/USB phone reaches Keycloak, ledger, blob storage and web as localhost
pnpm --filter mobile android           # builds the development app, installs it and starts Metro
```

`android:reverse` matters: the ledger only accepts tokens issued for `http://localhost:8180/realms/kitty`, so the
phone has to reach Keycloak as `localhost` too. Run it again after restarting the emulator. A phone on Wi-Fi
(not USB) can't do this; use the deployed site instead.

Sign-up verification emails land in Mailpit (its UI is in the Aspire dashboard). The first build downloads the
Android NDK and CMake (about 1.5 GB) and takes a while; later builds are quick.

**Windows:** pnpm's package paths run past 260 characters, and the default CMake 3.22's ninja can't read them (the
build loops on "manifest 'build.ninja' still dirty after 100 tries"). Install a newer CMake and point the generated
project at it, once per machine (`android/` isn't committed, so redo the second line after `expo prebuild --clean`):

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\cmdline-tools\latest\bin\sdkmanager.bat" --install "cmake/3.31.6"
Add-Content apps\mobile\android\local.properties "cmake.dir=$($env:LOCALAPPDATA -replace '\\','\\' -replace ':','\:')\\Android\\Sdk\\cmake\\3.31.6"
```

Windows long paths must also be on (`LongPathsEnabled` = 1, the default on recent Windows 11 installs).

Configuration (all optional for local dev):

| Variable | Default |
| --- | --- |
| `EXPO_PUBLIC_API_URL` | `http://localhost:5080` |
| `EXPO_PUBLIC_AUTH_ISSUER` | `http://localhost:8180/realms/kitty` |
| `EXPO_PUBLIC_WEB_URL` (invite and QR links) | `http://localhost:3000` |

## Offline

Design: `docs/superpowers/specs/2026-11-30-kitty-phase6a-offline-queue-design.md`.

- **Adding an expense works with no connection.** It's queued on the phone ("Saved. It'll sync when you're back
  online.") and sent when the connection returns, when the app comes back to the foreground, or at the next start.
  Each queued expense keeps its id and `Idempotency-Key`, so a replay can never create a second one.
- **Queued expenses never count in the balances.**
  - They appear under **Waiting to sync**: on the group page for that group, and on the groups list for all groups.
  - One the ledger refuses shows **Couldn't sync** with the reason.
  - **Discard** removes a queued expense, waiting or failed.
- **The groups list and the group page open offline** from the last copy the app saved, marked **"Offline · last
  updated HH:MM"**. Only adding an expense works then; the rest says **"Needs a connection"**. They, and Home, read
  again by themselves when the connection comes back or the app returns to the foreground, then up to three more times
  over the next minute or so. The note goes once the ledger has answered.
- **Everything is per account** (`src/offline/`, AsyncStorage keys under the token's `sub`). Signing out deletes the
  saved copies. It asks first if expenses are still waiting; those stay for that account.
- **AsyncStorage is a native module:** after pulling this change, rebuild the app (`pnpm exec expo prebuild --clean`,
  then run it again). A JS reload isn't enough.

## Kitty Wrapped

Design: `docs/superpowers/specs/2026-11-30-kitty-phase6c-wrapped-design.md`. The share button posts the card's
text to the web app's `/wrapped/card` (at `EXPO_PUBLIC_WEB_URL`), saves the picture in the app's cache
(`expo-file-system`) and opens Android's share sheet (`expo-sharing`). Both are native modules: after pulling this
change, rebuild the app (`pnpm exec expo prebuild --clean`, then run it again).

## Tests

```bash
pnpm --filter mobile test        # jest-expo + React Native Testing Library, against a fake ledger
pnpm --filter mobile typecheck
pnpm --filter mobile export      # proves the JavaScript bundle builds (CI runs this)
```

## Push notifications

Push needs the Firebase app's `google-services.json` (RUNBOOK.md, "Notifications", step 1). Without it the app
builds and runs with push off.

- **Locally:** put the file at `apps/mobile/google-services.json` (git ignores it) and build with
  `GOOGLE_SERVICES_JSON=./google-services.json pnpm --filter mobile android`. For pulse under Aspire to send, give
  it the service-account key: `dotnet user-secrets set Parameters:fcm-credentials-path <path> --project aspire/Kitty.AppHost`.
- **Release APK:** `base64 -w0 google-services.json | gh secret set GOOGLE_SERVICES_JSON_BASE64`. The workflow
  writes it before building; a missing secret stops the signed build.
- **Whose alerts show:** pulse sends data only, so Android never shows a push by itself. `modules/kitty-push` takes each
  one, with the app running or not, and shows it only if its `kitty_binding` (the SHA-256 of the token it was sent to)
  is the one saved on the phone. That's saved once the ledger has the token for whoever is signed in. A tap is checked
  the same way before it opens a group.
- **A tap is kept until its group is on show.** `plugins/withKittyPush.js` has MainActivity hand every intent to
  `kitty-push` before React Native gets it, as React Native can drop one that arrives while the app starts. Only the last
  tap is kept, in memory. Opening another link (a table's QR code, say) or signing out drops it.
- **To see what happened to a tap**, run `adb shell setprop log.tag.KittyTap DEBUG`, then `adb logcat -s KittyTap`. It
  logs fixed words only, never an ID or a link, and nothing without that setting. A restart of the phone turns it off.
- **Registering again:** a phone that couldn't be registered is tried again when the connection comes back and when the
  app returns to the foreground, then up to three more times over the next minute or so. It stops once it works or the
  session ends. These tries never ask for permission again once someone has said no.
- **When a session ends** (signing out, the server refusing to renew it, or signing in over another account) the phone
  first drops that saved binding and clears its alerts, with no network needed. Then it deletes its Firebase token, and
  the next person's registration waits for that, so they get a new one. Signing out also tells the ledger, for 5
  seconds at most; a refused session can't, so pulse forgets the old token when its next push fails.
- **A token that couldn't be deleted** (no connection, or the app was killed) stays owed on the phone. It's tried again
  when the app starts or returns to the foreground, when the connection comes back, and before the next registration.
  Until it's gone nobody is registered on that phone, so push stays off rather than reaching the wrong person.
- **It's native code:** after pulling a change to `modules/kitty-push` or `plugins/withKittyPush.js`, run
  `expo prebuild --clean` and build again. A build without the module never registers for push.

### Rolling out data-only push

An app without `kitty-push` (0.1.0 and older) shows nothing for the new messages, and an app with it shows nothing for
the old ones. An old pulse's messages also carry a notification block, which Android shows whoever is signed in. So keep
push off in production until both sides are out:

1. **Check push is off:** pulse has no Firebase credentials, and no older push is waiting to be sent.
2. **Test a signed APK with `kitty-push`** against a pulse with this change. With the app open, in the background and
   swiped away, check that an alert shows and opens its group. Then sign out in airplane mode, kill the app, reconnect
   without opening it and send another: nothing may show. Sign in as someone else: no old alert or tap may come back.
3. **Publish that APK**, after owner approval, with a new version (see "Release APK").
4. **Deploy pulse** with this change, push still off.
5. **Turn push on.** Phones on an older app get no alerts until they update; email isn't affected.

To roll back, turn push off first. Never run an older pulse with push on.

## Release APK

`.github/workflows/android.yml` builds a signed release APK with Gradle on GitHub's runners (no Expo account). Run
it manually for a candidate. Tags trigger no Android workflow. It points the app
at `https://kitty-split.duckdns.org` unless the repository variables `EXPO_PUBLIC_WEB_URL`, `EXPO_PUBLIC_API_URL`
and `EXPO_PUBLIC_AUTH_ISSUER` say otherwise.

- **Raise `version` and `android.versionCode`** in `app.config.ts` for every release (0.1.0 was code 1, 0.1.1
  code 2, 0.1.2 is code 3), and tag it `mobile-v<version>`. Phones refuse an update whose code isn't higher, and
  Me → Check for updates only offers a published, stable `mobile-vX.Y.Z` release with its `kitty-mobile-vX.Y.Z.apk`
  attached.

A branch push that changes the native build's inputs (`package.json`, `app.config.ts`, the lockfile) also runs it,
to prove the app still builds. Those runs compile native code for arm64 only, so they're faster; releases build all
four CPU types. Gradle's downloads are cached between runs. JS-only changes are checked by `web.yml`'s bundle export
and the tests.

Signing needs four repository secrets, made once from a keystore you keep (losing it means everyone has to uninstall
and reinstall to update):

```bash
keytool -genkeypair -v -keystore kitty-release.keystore -alias kitty -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 kitty-release.keystore | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS --body kitty
gh secret set ANDROID_KEY_PASSWORD
keytool -list -v -keystore kitty-release.keystore -alias kitty | grep SHA256   # → ANDROID_CERT_SHA256 on the server
```

Keep the keystore out of the repository. Setting `ANDROID_CERT_SHA256` on the server makes invite, table, draft and
(from 0.1.2) group links open in the installed app (Android App Links).

### Rolling out 0.1.2

0.1.2 (code 3) goes out on GitHub Releases only. It keeps the package `za.kitty.app` and the signing key, so it installs
over 0.1.1. Its release notes are `docs/releases/mobile-v0.1.2.md`.

**Server readiness**

- Full protection for suggested payments requires the updated ledger. Verify the deployed version before announcing protection. Older apps can be asked to refresh when a payment resembles an earlier one.
- The GitHub 0.1.1 build already includes kitty-push. Check server compatibility before enabling push or changing notification settings.
- Publishing an APK and deploying the server require separate approval. Merging this branch to main can trigger deployment.

1. **Local preflight.** Nothing here signs, uploads or tags. From the repository root, at the reviewed commit:

   ```bash
   git status --short                                  # prints nothing
   git rev-parse HEAD                                  # the source commit: write it down
   git ls-remote --tags origin mobile-v0.1.2           # prints nothing: the tag isn't taken
   pnpm install --frozen-lockfile
   pnpm --filter mobile test
   pnpm --filter mobile typecheck
   pnpm --filter mobile export
   node --test apps/mobile/scripts/stage-release.test.cjs
   ```

   Stop at the first failure.
2. **Make a signed candidate** from that commit: build locally or run the manual Android job, with the production
   Firebase configuration, web address and signing key.
3. **Test the signed file on a phone with 0.1.1**, signed in and with an expense waiting to sync. Install with
   `adb install -r <candidate.apk>`, never uninstalling, then check:
   - Me shows 0.1.2, the session is still there and the waiting expense syncs.
   - `adb shell pm get-app-links za.kitty.app` says `verified` for the site. If not, run
     `adb shell pm verify-app-links --re-verify za.kitty.app`, wait a minute and look again. It needs
     `ANDROID_CERT_SHA256` on the server to match the signing key.
   - `https://<site>/groups` and `https://<site>/groups/<id>`, tapped in another app, open Kitty and not the browser.
     So do an invite and a table link.
   - A suggested payment and a bill can be confirmed on the ledger that's live now. If that's the updated one, open the
     same suggestion on two phones and mark it as paid on both: only one payment is recorded.
   - Alerts and taps, as step 2 of "Rolling out data-only push" describes, against a test pulse.
4. **Stage it.** Record the tested file's SHA-256, then run
   `node apps/mobile/scripts/stage-release.cjs <tested.apk> <approved-sha256> 0.1.2 3 <new-directory>`
   with `ANDROID_BUILD_TOOLS` set to the SDK build-tools version directory. It checks the package, version, code and
   signing certificate, creates a fresh local directory and never uploads.
5. **Only after owner approval, tag and draft.** Tag the source commit from step 1 as `mobile-v0.1.2` and confirm the
   remote tag points to it. Create a **new draft** with
   `gh release create mobile-v0.1.2 --verify-tag --draft --title "Kitty 0.1.2" --notes-file docs/releases/mobile-v0.1.2.md <directory>/kitty-mobile-v0.1.2.apk <directory>/kitty-mobile-v0.1.2.apk.sha256`.
   Stop if the tag or release already exists unexpectedly. Never overwrite or rebuild.
6. **Publish.** Compare the draft's asset digest and filename with the approved values, and read the notes once more.
   Publish the draft only with owner approval. Then verify the public digest, and Me → Check for updates on 0.1.1.

Tell people to install over the old app: uninstalling deletes expenses still waiting to sync. 0.1.0 has no update check,
so its users need the link. Phones can't go back to a lower code, so a correction is a new release with both the version
and the code raised.
