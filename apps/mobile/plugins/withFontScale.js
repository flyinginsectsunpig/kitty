// React Native handles fontScale changes in place. Recreating MainActivity
// during a resize mounts another Expo Router root and loses the current route.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

module.exports = function withFontScale(config) {
  return withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const changes = new Set((activity.$["android:configChanges"] || "").split("|").filter(Boolean));
    changes.add("fontScale");
    activity.$["android:configChanges"] = [...changes].join("|");
    return mod;
  });
};
