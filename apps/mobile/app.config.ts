import type { ExpoConfig } from "expo/config";

// Android App Links: the site's /invite, /t (table), /d (an assistant's draft) and /groups (what emails link to) links open in the app. Only for an
// https site (the deployed one); the site confirms it with /.well-known/assetlinks.json once ANDROID_CERT_SHA256 is set there.
const web = new URL(process.env.EXPO_PUBLIC_WEB_URL ?? "http://localhost:3000");
const appLinks =
  web.protocol === "https:"
    ? [
        {
          action: "VIEW",
          autoVerify: true,
          data: ["/invite/", "/t/", "/d/", "/groups"].map((pathPrefix) => ({ scheme: "https", host: web.host, pathPrefix })),
          category: ["BROWSABLE", "DEFAULT"],
        },
      ]
    : [];

// Push needs the Firebase app's google-services.json; GOOGLE_SERVICES_JSON is its path (./google-services.json, which
// git ignores). Without it the app builds and runs with push off.
const googleServicesFile = process.env.GOOGLE_SERVICES_JSON || undefined;

const config: ExpoConfig = {
  name: "Kitty",
  slug: "kitty",
  scheme: "kitty",
  version: "0.1.1",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  // The cat hugging a coin, from the shared iconBack and iconFront artwork.
  icon: "./assets/icon/icon.png",
  android: {
    package: "za.kitty.app",
    versionCode: 2, // one more for every release, or phones refuse the update
    adaptiveIcon: {
      foregroundImage: "./assets/icon/adaptive-foreground.png",
      monochromeImage: "./assets/icon/adaptive-monochrome.png",
      backgroundColor: "#092342",
    },
    intentFilters: appLinks,
    ...(googleServicesFile ? { googleServicesFile } : {}),
  },
  ios: { bundleIdentifier: "za.kitty.app" },
  plugins: [
    "expo-router",
    "./plugins/withFontScale",
    "expo-secure-store",
    // Plus Jakarta Sans (SIL Open Font License, assets/fonts/OFL.txt), built into the app: nothing loads at runtime.
    [
      "expo-font",
      { fonts: ["./assets/fonts/PlusJakartaSans-Regular.ttf", "./assets/fonts/PlusJakartaSans-SemiBold.ttf", "./assets/fonts/PlusJakartaSans-Bold.ttf"] },
    ],
    // Photos only: no microphone (the picker asks for it by default, for video).
    ["expo-image-picker", { cameraPermission: "Kitty uses the camera to read receipts.", microphonePermission: false }],
    // The channel src/notifications/registerDevice.ts creates.
    ["expo-notifications", { defaultChannel: "default" }],
    "./plugins/withKittyPush",
    // The date dialog's header, selected day and buttons in Kitty's orange (a native style: needs a rebuild).
    // theme.ts's brand600; Expo can't import src/ here, and test/app-config.test.ts keeps the two the same.
    ["@react-native-community/datetimepicker", { android: { datePicker: { colorAccent: { light: "#ea580c" } } } }],
  ],
};

export default config;
