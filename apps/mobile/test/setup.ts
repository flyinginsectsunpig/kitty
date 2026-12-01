// expo-crypto is a native module (stubbed under jest); give tests real UUIDs from Node.
jest.mock("expo-crypto", () => ({ randomUUID: () => require("node:crypto").randomUUID() }));
// expo-network is native too: no network events under jest.
// Online by default; tests that go offline capture the listener (jest.requireMock("expo-network")) and call it.
jest.mock("expo-network", () => ({
  addNetworkStateListener: jest.fn(() => ({ remove: () => {} })),
  getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
}));
// Hermes (React Native's engine) has no global `crypto`; Node does. Remove it so tests fail the way a phone would.
Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
// expo-notifications is native: by default nobody has said yes to notifications, and there's no Firebase config.
// Tests that need more set these mocks up themselves.
jest.mock("expo-notifications", () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false })),
  getDevicePushTokenAsync: jest.fn(async () => Promise.reject(new Error("no Firebase config"))),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: () => {} })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  unregisterForNotificationsAsync: jest.fn(async () => {}),
}));
// AsyncStorage (the offline cache and queue) is native: its official in-memory mock, emptied before every test.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
beforeEach(() => require("@react-native-async-storage/async-storage").clear());

// Kitty Wrapped's share (phase 6c): native modules, so stand-ins that record what was written and shared.
jest.mock("expo-sharing", () => ({ shareAsync: jest.fn(async () => {}), isAvailableAsync: jest.fn(async () => true) }));
jest.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  File: class {
    uri: string;
    write = jest.fn(async () => {});
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
  },
}));

// The date picker is Android's native dialog: tests choose a date with test/support/pick-date.ts.
jest.mock("@react-native-community/datetimepicker", () => ({ DateTimePickerAndroid: { open: jest.fn(), dismiss: jest.fn() } }));

// expo-system-ui paints the native window behind the app: a recording stand-in.
jest.mock("expo-system-ui", () => ({ setBackgroundColorAsync: jest.fn(async () => {}) }));
