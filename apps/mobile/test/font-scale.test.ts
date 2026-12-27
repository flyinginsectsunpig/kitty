import config from "../app.config";

jest.mock("expo/config-plugins", () => ({
  AndroidConfig: { Manifest: { getMainActivityOrThrow: (manifest: unknown) => manifest } },
  withAndroidManifest: (mod: unknown, apply: (m: unknown) => unknown) => apply(mod),
}));

test("Android handles font resizing in place and preserves existing activity settings", () => {
  expect(config.plugins).toContain("./plugins/withFontScale");
  const apply = require("../plugins/withFontScale");
  const mod = { modResults: {
    $: { "android:configChanges": "orientation|screenSize" },
  } };
  apply(mod);
  apply(mod);
  expect(mod.modResults.$["android:configChanges"]).toBe("orientation|screenSize|fontScale");
});
