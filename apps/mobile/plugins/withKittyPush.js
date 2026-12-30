// modules/kitty-push shows Kitty's alerts, and only for whoever is signed in. expo-notifications' own Firebase service
// knows nothing of that, so it's taken out of the merged manifest (the app's manifest is the one that can).
// MainActivity hands kitty-push every intent before React Native sees it, which drops a tap that arrives too early.
const { AndroidConfig, withAndroidManifest, withMainActivity } = require("expo/config-plugins");

const EXPO_SERVICE = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const INBOX = "za.kitty.push.KittyTapInbox";

module.exports = function withKittyPush(config) {
  const withService = withAndroidManifest(config, (mod) => {
    mod.modResults.manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.service = (app.service ?? []).filter((s) => s.$["android:name"] !== EXPO_SERVICE);
    app.service.push({ $: { "android:name": EXPO_SERVICE, "tools:node": "remove" } });
    return mod;
  });
  return withMainActivity(withService, (mod) => {
    if (mod.modResults.language !== "kt") throw new Error("withKittyPush: MainActivity isn't Kotlin.");
    mod.modResults.contents = captureTaps(mod.modResults.contents);
    return mod;
  });
};

/** MainActivity.kt with the calls to KittyTapInbox, each first in its method. Names are in full, so no imports are needed. */
function captureTaps(source) {
  let out = source;
  if (!out.includes(`${INBOX}.onCreate(`)) {
    out = insertAfter(out, /override fun onCreate\(\s*(\w+)\s*:\s*[\w.]*Bundle\?\s*\)\s*\{/, (state) => `\n    ${INBOX}.onCreate(this, ${state})`);
  }
  if (out.includes(`${INBOX}.onNewIntent(`)) return out;
  if (/\bfun onNewIntent\(/.test(out)) {
    return insertAfter(out, /override fun onNewIntent\(\s*(\w+)\s*:\s*[\w.]*Intent\s*\)\s*\{/, (intent) => `\n    ${INBOX}.onNewIntent(this, ${intent})`);
  }
  return insertAfter(out, /class MainActivity\b[^{]*\{/, () => `
  override fun onNewIntent(intent: android.content.Intent) {
    ${INBOX}.onNewIntent(this, intent)
    super.onNewIntent(intent)
  }
`);
}

/** Without its calls the app would lose taps silently, so a MainActivity it doesn't recognise stops the build. */
function insertAfter(source, place, text) {
  const found = place.exec(source);
  if (!found) throw new Error(`withKittyPush: MainActivity has no ${place}.`);
  const end = found.index + found[0].length;
  return source.slice(0, end) + text(found[1]) + source.slice(end);
}
