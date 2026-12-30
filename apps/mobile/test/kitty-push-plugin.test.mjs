import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const withKittyPush = createRequire(import.meta.url)("../plugins/withKittyPush.js");

/** What `expo prebuild` generates, as far as the plugin cares. */
const GENERATED = `package za.kitty.app
import expo.modules.splashscreen.SplashScreenManager

import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    SplashScreenManager.registerOnActivity(this)
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;

/** Runs the plugin's MainActivity step as prebuild does. */
async function prebuild(contents, language = "kt") {
  const config = withKittyPush({ name: "Kitty", slug: "kitty" });
  const out = await config.mods.android.mainActivity({ ...config, modRequest: {}, modResults: { language, contents } });
  return out.modResults.contents;
}
const count = (text, part) => text.split(part).length - 1;

test("MainActivity hands over the intent it starts with and every new one, before React Native gets them", async () => {
  const out = await prebuild(GENERATED);
  assert.match(out, /onCreate\(savedInstanceState: Bundle\?\) \{\n {4}za\.kitty\.push\.KittyTapInbox\.onCreate\(this, savedInstanceState\)\n/);
  assert.ok(out.indexOf("KittyTapInbox.onCreate(") < out.indexOf("super.onCreate(null)"));
  assert.match(
    out,
    /class MainActivity : ReactActivity\(\) \{\n {2}override fun onNewIntent\(intent: android\.content\.Intent\) \{\n {4}za\.kitty\.push\.KittyTapInbox\.onNewIntent\(this, intent\)\n {4}super\.onNewIntent\(intent\)\n {2}\}\n/,
  );
  assert.equal(count(out, "setIntent"), 0); // the links React Native reads from the activity stay as they were
});

test("running it again changes nothing", async () => {
  const once = await prebuild(GENERATED);
  assert.equal(await prebuild(once), once);
});

test("an onNewIntent that's there already is added to, not declared twice", async () => {
  const theirs = GENERATED.replace(
    "  override fun getMain",
    "  override fun onNewIntent(next: Intent) {\n    super.onNewIntent(next)\n  }\n\n  override fun getMain",
  );
  const out = await prebuild(theirs);
  assert.equal(count(out, "fun onNewIntent("), 1);
  assert.match(out, /onNewIntent\(next: Intent\) \{\n {4}za\.kitty\.push\.KittyTapInbox\.onNewIntent\(this, next\)\n {4}super/);
  assert.equal(await prebuild(out), out);
});

test("a MainActivity it can't add to stops the build", async () => {
  await assert.rejects(prebuild("class MainActivity : ReactActivity() {\n}\n"), /MainActivity has no/);
  await assert.rejects(prebuild(GENERATED, "java"), /isn't Kotlin/);
});
