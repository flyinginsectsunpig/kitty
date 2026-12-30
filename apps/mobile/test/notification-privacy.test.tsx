import { act, renderHook, waitFor } from "@testing-library/react-native";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import config from "../app.config";
import { AuthProvider, useAuth, type AuthStatus } from "../src/auth/AuthProvider";
import { blockPush, useOwedTokenDeletion } from "../src/notifications/privacy";
import { forgetDevice, registerDevice } from "../src/notifications/registerDevice";
import { fakeLedger } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

type Push = { block: jest.Mock; owesDeletion: jest.Mock<boolean, []>; deleteToken: jest.Mock<Promise<void>, []> };
jest.mock("../modules/kitty-push", () => ({ kittyPush: null }));
const native = jest.requireMock<{ kittyPush: Push | null }>("../modules/kitty-push");

jest.mock("expo/config-plugins", () => ({
  AndroidConfig: { Manifest: { getMainApplicationOrThrow: (m: any) => m.manifest.application[0] } },
  withAndroidManifest: (mod: unknown, apply: (m: unknown) => unknown) => apply(mod),
  withMainActivity: (mod: unknown) => mod, // test/kitty-push-plugin.test.mjs
}));

const n = jest.mocked(Notifications);
let push: Push;
/** The phone's token is owed a deletion. */
let owed: boolean;
beforeEach(() => {
  jest.clearAllMocks();
  owed = true;
  push = { block: jest.fn(), owesDeletion: jest.fn(() => owed), deleteToken: jest.fn(async () => void (owed = false)) };
  native.kittyPush = push;
});

describe("blocking this phone's alerts", () => {
  const authWith = (store: ReturnType<typeof memoryStore>) =>
    renderHook(() => useAuth(), {
      wrapper: ({ children }: { children: ReactNode }) => <AuthProvider client={client} store={store}>{children}</AuthProvider>,
    });
  const client = fakeAuthClient();

  test("starting signed out blocks them, in case the app was killed as the last session ended", async () => {
    const { result } = await authWith(memoryStore());
    await waitFor(() => expect(result.current.status).toBe("signedOut"));
    expect(push.block).toHaveBeenCalled();
  });

  test("starting signed in leaves them alone", async () => {
    const store = memoryStore();
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    await store.set("kitty.tokens", JSON.stringify({ accessToken: fakeAccessToken(), refreshToken: "r", expiresAt }));
    const { result } = await authWith(store);
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    expect(push.block).not.toHaveBeenCalled();
  });

  test("a failure there can't stop a sign-out", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    push.block.mockImplementation(() => {
      throw new Error("the app isn't ready");
    });
    expect(blockPush).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a token still owed a deletion", () => {
  const watch = async (status: AuthStatus) => {
    const view = await renderHook((p: { status: AuthStatus }) => useOwedTokenDeletion(p.status), { initialProps: { status } });
    await act(async () => {});
    return view;
  };
  const networkIs = (up: boolean) =>
    act(async () => jest.mocked(Network.addNetworkStateListener).mock.calls.at(-1)![0]({ isConnected: up, isInternetReachable: up } as any));
  const offline = () => push.deleteToken.mockRejectedValue(new Error("SERVICE_NOT_AVAILABLE"));
  const online = () => push.deleteToken.mockImplementation(async () => void (owed = false));

  test("is deleted when the app starts signed out, once it knows that", async () => {
    const { rerender } = await watch("loading");
    expect(push.deleteToken).not.toHaveBeenCalled();
    await rerender({ status: "signedOut" });
    await waitFor(() => expect(owed).toBe(false));
  });

  test("is tried again when the connection comes back, and then left alone", async () => {
    offline();
    await watch("signedOut");
    expect(push.deleteToken).toHaveBeenCalledTimes(1);
    await networkIs(false);
    expect(push.deleteToken).toHaveBeenCalledTimes(1);
    online();
    await networkIs(true);
    expect(owed).toBe(false);
    await networkIs(true);
    expect(push.deleteToken).toHaveBeenCalledTimes(2);
  });

  test("is tried again when the app returns to the foreground", async () => {
    const listen = jest.spyOn(AppState, "addEventListener");
    offline();
    await watch("signedOut");
    online();
    await act(async () => listen.mock.calls.filter(([type]) => type === "change").at(-1)![1]("active"));
    expect(owed).toBe(false);
  });

  test("a registered phone's token isn't touched", async () => {
    owed = false;
    await watch("signedIn");
    await networkIs(true);
    expect(push.deleteToken).not.toHaveBeenCalled();
  });
});

test("without kitty-push (iOS, an older dev client) no phone is registered, and a sign-out still deletes the token", async () => {
  native.kittyPush = null;
  n.getPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as any);
  const { client, calls } = fakeLedger({});
  expect(await registerDevice(client)).toBe("unavailable");
  await forgetDevice(client);
  expect(n.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(0);
  expect(blockPush).not.toThrow();
});

test("the Android build takes out Expo's Firebase service, however often the plugin runs", () => {
  expect(config.plugins).toContain("./plugins/withKittyPush");
  const apply = require("../plugins/withKittyPush");
  const expo = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
  const other = { $: { "android:name": "za.kitty.Other" } };
  const app: { service?: unknown[] } = { service: [other] };
  const mod = { modResults: { manifest: { $: {} as Record<string, string>, application: [app] } } };
  apply(mod);
  apply(mod);
  expect(mod.modResults.manifest.$["xmlns:tools"]).toBe("http://schemas.android.com/tools");
  expect(app.service).toEqual([other, { $: { "android:name": expo, "tools:node": "remove" } }]);
});
