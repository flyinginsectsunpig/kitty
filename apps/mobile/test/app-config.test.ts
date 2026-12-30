import config from "../app.config";
import { light } from "../src/theme";

test("0.1.1 installs over the published 0.1.0: the same app, with a higher version code", () => {
  expect(config.version).toBe("0.1.1");
  expect(config.android).toMatchObject({ package: "za.kitty.app", versionCode: 2 });
});

test("Android's date dialog uses Kitty's orange, not the system teal", () => {
  const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === "@react-native-community/datetimepicker");
  expect(plugin).toEqual(["@react-native-community/datetimepicker", { android: { datePicker: { colorAccent: { light: light.brand600 } } } }]);
});

test("the fonts are embedded at build time", () => {
  const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-font");
  expect(plugin).toEqual([
    "expo-font",
    { fonts: ["./assets/fonts/PlusJakartaSans-Regular.ttf", "./assets/fonts/PlusJakartaSans-SemiBold.ttf", "./assets/fonts/PlusJakartaSans-Bold.ttf"] },
  ]);
});

test("Kitty has its own icon: the cat hugging a coin, with Android's adaptive and themed versions", () => {
  expect(config.icon).toBe("./assets/icon/icon.png");
  expect(config.android?.adaptiveIcon).toEqual({
    foregroundImage: "./assets/icon/adaptive-foreground.png",
    monochromeImage: "./assets/icon/adaptive-monochrome.png",
    backgroundColor: "#092342",
  });
});
