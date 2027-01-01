import config from "../app.config";
import { light } from "../src/theme";

/** The config as a build for this website reads it. */
function configFor(webUrl: string): typeof config {
  const before = process.env.EXPO_PUBLIC_WEB_URL;
  process.env.EXPO_PUBLIC_WEB_URL = webUrl;
  try {
    let built = config;
    jest.isolateModules(() => {
      built = jest.requireActual<{ default: typeof config }>("../app.config").default;
    });
    return built;
  } finally {
    if (before === undefined) delete process.env.EXPO_PUBLIC_WEB_URL;
    else process.env.EXPO_PUBLIC_WEB_URL = before;
  }
}

test("0.1.2 installs over the published 0.1.1: the same app, with a higher version code", () => {
  expect(config).toMatchObject({ name: "Kitty", slug: "kitty", scheme: "kitty", version: "0.1.2" });
  expect(config.android).toMatchObject({ package: "za.kitty.app", versionCode: 3 }); // 0.1.1 was 2
});

test("a release build asks Android to verify the site's group links, with the invite, table and draft ones", () => {
  expect(configFor("https://kitty.example").android?.intentFilters).toEqual([
    {
      action: "VIEW",
      autoVerify: true,
      data: ["/invite/", "/t/", "/d/", "/groups"].map((pathPrefix) => ({ scheme: "https", host: "kitty.example", pathPrefix })),
      category: ["BROWSABLE", "DEFAULT"],
    },
  ]);
});

test("a build for a site without https claims no web links", () => {
  expect(configFor("http://localhost:3000").android?.intentFilters).toEqual([]);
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
