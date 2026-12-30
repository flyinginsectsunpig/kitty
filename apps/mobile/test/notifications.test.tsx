import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { Redirect, router } from "expo-router";
import { useEffect } from "react";
import { AccessibilityInfo, Animated, AppState, Text } from "react-native";
import Index from "../src/app/index";
import Account from "../src/app/(app)/(tabs)/account";
import GroupsIndex from "../src/app/(app)/(tabs)/groups";
import NotificationsScreen from "../src/app/(app)/notifications";
import { SIGNED_OUT_NOTICE, subjectOf, useAuth } from "../src/auth/AuthProvider";
import { SessionRejected, SignedOut, type Tokens } from "../src/auth/tokens";
import { RING_MS } from "../src/mascot/BellCat";
import { newsSummary } from "../src/notifications/summary";
import { deleteOwedToken, forgetDevice, registerDevice } from "../src/notifications/registerDevice";
import { fakeLedger, json } from "./support/fake-ledger";
import { renderApp } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

/** What the phone keeps on disk (KittyMessagingService.kt's PushGate), and `erase`, Firebase's own token deletion. */
type Gate = { binding: string | null; clean: boolean; blocks: number; erase: jest.Mock<Promise<void>, []> };
type Push = Record<"block" | "owesDeletion" | "deleteToken" | "activate" | "pendingTap" | "tapOpened" | "addListener", jest.Mock>;
jest.mock("../modules/kitty-push", () => {
  const gate: Gate = { binding: null, clean: true, blocks: 0, erase: jest.fn(async () => {}) };
  const kittyPush: Push = {
    block: jest.fn(() => {
      Object.assign(gate, { binding: null, clean: false, blocks: gate.blocks + 1 });
    }),
    owesDeletion: jest.fn(() => !gate.binding && !gate.clean),
    deleteToken: jest.fn(async () => {
      const since = gate.blocks;
      await gate.erase();
      if (since === gate.blocks) Object.assign(gate, { binding: null, clean: true });
    }),
    activate: jest.fn((token: string) => {
      if (!gate.binding && !gate.clean) return false;
      gate.binding = token;
      return true;
    }),
    pendingTap: jest.fn(() => null),
    tapOpened: jest.fn(),
    addListener: jest.fn(() => ({ remove: () => {} })),
  };
  return { gate, kittyPush };
});
const { gate, kittyPush: push } = jest.requireMock<{ gate: Gate; kittyPush: Push }>("../modules/kitty-push");

/** What the OS secure store keeps (renderApp's sign-in tokens are in a store of their own). */
jest.mock("expo-secure-store", () => {
  const kept = new Map<string, string>();
  return {
    kept,
    getItemAsync: jest.fn(async (key: string) => kept.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void kept.set(key, value)),
    deleteItemAsync: jest.fn(async (key: string) => void kept.delete(key)),
  };
});
const secure = jest.requireMock<{ kept: Map<string, string> } & Record<"getItemAsync" | "setItemAsync" | "deleteItemAsync", jest.Mock>>("expo-secure-store");
const DEVICES = "kitty.push-devices.";

const n = jest.mocked(Notifications);

const settings = {
  expensePush: true, expenseEmail: false, paymentPush: true, paymentEmail: false, weeklyPush: false, weeklyEmail: false,
  emailAvailable: true,
};

function allowNotifications(token = "fcm-1") {
  n.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as any);
  n.getDevicePushTokenAsync.mockResolvedValue({ type: "android", data: token } as any);
}

/** The phone reports its connection to everything that listens. */
const networkIs = (up: boolean) =>
  act(async () => jest.mocked(Network.addNetworkStateListener).mock.calls.forEach(([hear]) => hear({ isConnected: up, isInternetReachable: up } as any)));
// React Native's jest setup already mocks AppState.addEventListener.
const toForeground = () =>
  act(async () => (AppState.addEventListener as jest.Mock).mock.calls.filter(([type]) => type === "change").forEach(([, hear]) => hear("active")));

beforeEach(() => {
  jest.clearAllMocks();
  secure.kept.clear();
  Object.assign(gate, { binding: null, clean: true, blocks: 0 });
});
afterEach(() => {
  n.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as any);
  n.getDevicePushTokenAsync.mockRejectedValue(new Error("no Firebase config"));
});

test("registers the FCM token after permission is granted", async () => {
  n.requestPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as any);
  n.getDevicePushTokenAsync.mockResolvedValueOnce({ type: "android", data: "fcm-1" } as any);
  const { client, calls } = fakeLedger({ "POST /me/devices": () => json(204) });

  expect(await registerDevice(client)).toBe("registered");

  expect(n.requestPermissionsAsync).toHaveBeenCalled();
  expect(calls.find((c) => c.path === "/me/devices")?.body).toEqual({ token: "fcm-1", platform: "android" });
});

test("denied permission registers nothing", async () => {
  const { client, calls } = fakeLedger({});
  expect(await registerDevice(client)).toBe("denied");
  expect(n.getDevicePushTokenAsync).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);
});

test("no Firebase config means push is unavailable", async () => {
  n.getPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as any);
  const { client, calls } = fakeLedger({});
  expect(await registerDevice(client)).toBe("unavailable");
  expect(calls).toHaveLength(0);
});

test("the phone shows alerts only once the ledger has its token", async () => {
  allowNotifications();
  let status = 500;
  let during: string | null = "not asked";
  const { client } = fakeLedger({
    "POST /me/devices": () => {
      during = gate.binding;
      return status === 204 ? json(204) : json(status, { code: "oops" });
    },
  });

  await expect(registerDevice(client)).rejects.toThrow("500");
  expect(gate.binding).toBeNull();

  status = 204;
  expect(await registerDevice(client)).toBe("registered");
  expect(during).toBeNull();
  expect(gate.binding).toBe("fcm-1");
});

test("a token owed a deletion is deleted before the phone is registered, and never registered if it can't be", async () => {
  allowNotifications();
  gate.clean = false;
  gate.erase.mockRejectedValueOnce(new Error("SERVICE_NOT_AVAILABLE"));
  const { client, calls } = fakeLedger({ "POST /me/devices": () => json(204) });

  expect(await registerDevice(client)).toBe("unavailable");
  expect(n.getDevicePushTokenAsync).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);
  expect(gate).toMatchObject({ binding: null, clean: false });

  expect(await registerDevice(client)).toBe("registered");
  expect(gate.erase).toHaveBeenCalledTimes(2);
  expect(gate.erase.mock.invocationCallOrder[1]).toBeLessThan(n.getDevicePushTokenAsync.mock.invocationCallOrder[0]!);
});

test("a deletion that a sign-out overtook still counts as owed", async () => {
  gate.clean = false;
  let finish!: () => void;
  gate.erase.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
  const deleting = deleteOwedToken();
  await waitFor(() => expect(gate.erase).toHaveBeenCalled());
  push.block!();
  finish();
  await deleting;
  expect(gate.clean).toBe(false);
});

test("the token is kept in the secure store before the ledger is sent it, apart for each person", async () => {
  allowNotifications();
  const during: number[] = [];
  const { client } = fakeLedger({
    "POST /me/devices": () => {
      during.push(secure.kept.size);
      return json(204);
    },
  });
  // Any `sub`, though the store only takes letters, digits, ".", "-" and "_" in a key.
  await registerDevice(client, undefined, true, "f:1:ann");
  await registerDevice(client, undefined, true, "f_3a_1_3a_ann");
  expect(during).toEqual([1, 2]);
  expect([...secure.kept.values()]).toEqual(['["fcm-1"]', '["fcm-1"]']);
  for (const key of secure.kept.keys()) expect(key).toMatch(/^[\w.-]+$/);
});

test("a damaged entry starts again, and only the latest ten tokens are kept", async () => {
  secure.kept.set(`${DEVICES}ann`, "{not json");
  const { client } = fakeLedger({ "POST /me/devices": () => json(204) });
  for (let i = 1; i <= 12; i++) {
    allowNotifications(`fcm-${i}`);
    await registerDevice(client, undefined, true, "ann");
  }
  expect(JSON.parse(secure.kept.get(`${DEVICES}ann`)!)).toEqual(Array.from({ length: 10 }, (_, i) => `fcm-${i + 3}`));
});

test("the app registers the phone once signed in", async () => {
  allowNotifications();
  const { client, calls } = fakeLedger({ "GET /groups": () => json(200, []), "POST /me/devices": () => json(204) });
  await renderApp({ "(app)/(tabs)/groups": GroupsIndex }, client, "/groups");
  await waitFor(() => expect(calls.some((c) => c.path === "/me/devices")).toBe(true));
});

describe("a phone that couldn't be registered at the start", () => {
  afterEach(() => jest.useRealTimers());

  /** Opens the app with `register` answering for the ledger; gives the registrations it was sent. */
  async function open(register: () => Response | Promise<Response>) {
    const { client, calls } = fakeLedger({ "GET /groups": () => json(200, []), "POST /me/devices": register });
    await renderApp({ "(app)/(tabs)/groups": GroupsIndex }, client, "/groups");
    await screen.findByText(/^No groups yet/);
    return () => calls.filter((c) => c.path === "/me/devices").length;
  }

  test.each([
    ["the connection comes back", () => networkIs(true)],
    ["the app returns to the foreground", toForeground],
  ])("is registered once %s, and then left alone", async (_, happens) => {
    allowNotifications();
    gate.clean = false; // updated from a build that never deleted its token, with no connection
    gate.erase.mockRejectedValueOnce(new Error("SERVICE_NOT_AVAILABLE"));
    const sent = await open(() => json(204));
    await waitFor(() => expect(gate.erase).toHaveBeenCalledTimes(1));
    expect(sent()).toBe(0);

    await happens();
    await waitFor(() => expect(gate.binding).toBe("fcm-1"));
    await networkIs(false);
    await networkIs(true);
    await toForeground();
    expect(sent()).toBe(1);
    expect(gate.erase).toHaveBeenCalledTimes(2);
  });

  test("tries again straight away when the connection came back during a first try that then failed", async () => {
    jest.useFakeTimers();
    allowNotifications();
    let drop!: () => void;
    const answers = [() => new Promise<Response>((_, reject) => (drop = () => reject(new TypeError("Network request failed")))), () => json(204)];
    const sent = await open(() => answers.shift()!());
    await waitFor(() => expect(sent()).toBe(1));

    await networkIs(true);
    expect(sent()).toBe(1); // one at a time
    await act(async () => drop());
    await waitFor(() => expect(gate.binding).toBe("fcm-1"));
    expect(sent()).toBe(2);
  });

  test("keeps trying for a while after the connection is back, then waits for the next reconnect", async () => {
    jest.useFakeTimers();
    allowNotifications();
    let status = 503;
    const sent = await open(() => (status === 204 ? json(204) : json(status, { code: "oops" })));
    await waitFor(() => expect(sent()).toBe(1));
    const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

    await networkIs(true);
    await networkIs(true); // Android reports the same connection more than once
    expect(sent()).toBe(2);
    await pass(600_000);
    expect(sent()).toBe(5);

    await networkIs(false);
    await pass(600_000);
    expect(sent()).toBe(5);
    await networkIs(true);
    expect(sent()).toBe(6);
    status = 204;
    await pass(600_000);
    expect(sent()).toBe(7);
    expect(gate.binding).toBe("fcm-1");
  });

  test("is asked about notifications once, and registered when they're switched on in Android's settings", async () => {
    const sent = await open(() => json(204));
    n.requestPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as any);
    await waitFor(() => expect(n.requestPermissionsAsync).toHaveBeenCalledTimes(1));
    await toForeground();
    await networkIs(true);
    await toForeground();
    expect(n.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(sent()).toBe(0);

    allowNotifications();
    await toForeground();
    await waitFor(() => expect(gate.binding).toBe("fcm-1"));
    n.requestPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false } as any);
  });
});

test("sign-out forgets the device", async () => {
  allowNotifications("fcm-2");
  const { client, calls } = fakeLedger({
    "GET /groups": () => json(200, []),
    "POST /me/devices": () => json(204),
    "POST /me/devices/forget": () => json(204),
  });
  const { store } = await renderApp({ "(app)/(tabs)/account": Account }, client, "/account");
  await fireEvent.press(await screen.findByText("Sign out"));

  await waitFor(() => expect(store.data.has("kitty.tokens")).toBe(false));
  const forget = calls.find((c) => c.path === "/me/devices/forget");
  expect(forget?.body).toEqual({ token: "fcm-2" });
  expect(gate.erase).toHaveBeenCalled();
});

test("signing out offline, or with notifications switched off, still stops this phone's notifications", async () => {
  n.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false } as any); // revoked in Android settings
  n.getDevicePushTokenAsync.mockResolvedValue({ type: "android", data: "fcm-3" } as any);
  const { client, calls } = fakeLedger({
    "GET /groups": () => json(200, []),
    "POST /me/devices/forget": () => {
      throw new TypeError("Network request failed");
    },
  });
  const { store } = await renderApp({ "(app)/(tabs)/account": Account }, client, "/account");
  await fireEvent.press(await screen.findByText("Sign out"));

  await waitFor(() => expect(store.data.has("kitty.tokens")).toBe(false));
  expect(calls.find((c) => c.path === "/me/devices/forget")?.body).toEqual({ token: "fcm-3" });
  // The token itself is deleted: pulse forgets it the next time a push to it fails.
  expect(gate.erase).toHaveBeenCalled();
});

test("the phone's token is deleted even when the phone can't say what it is", async () => {
  const { client, calls } = fakeLedger({});
  await forgetDevice(client);
  expect(gate.erase).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(0);
});

describe("when a session ends", () => {
  const ANN = "test-user"; // who renderApp signs in
  const BOB = "bob";
  const tokensOf = (sub: string, left = 3600): Tokens => ({
    accessToken: fakeAccessToken(sub), refreshToken: `r-${sub}`, expiresAt: Math.floor(Date.now() / 1000) + left,
  });

  let auth!: ReturnType<typeof useAuth>;
  function Home() {
    auth = useAuth();
    return <Text>Home screen</Text>;
  }
  function SignIn() {
    auth = useAuth();
    return auth.status === "signedIn" ? <Redirect href="/home" /> : <Text>Sign in</Text>;
  }

  /** The phone's Firebase token is `fcm-<made>`: deleting it means the next one asked for is new. */
  let made: number;
  const phoneToken = () => ({ type: "android", data: `fcm-${made}` }) as any;
  /** Every ledger request, with whose token it carried. */
  let sent: { path: string; user: string | null; token: string }[];
  let answer: (path: string, user: string | null) => Response | Promise<Response>;
  const to = (path: string) => sent.filter((s) => s.path === path);
  let network: jest.SpyInstance;

  beforeEach(() => {
    allowNotifications();
    made = 1;
    n.getDevicePushTokenAsync.mockImplementation(async () => phoneToken());
    gate.erase.mockImplementation(async () => void made++);
    sent = [];
    answer = () => json(204);
    network = jest.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input as Request;
      const path = new URL(request.url).pathname;
      const user = subjectOf(request.headers.get("Authorization")?.replace("Bearer ", ""));
      sent.push({ path, user, token: JSON.parse(await request.clone().text()).token });
      return answer(path, user);
    });
  });
  afterEach(() => {
    network.mockRestore();
    gate.erase.mockImplementation(async () => {});
    jest.useRealTimers();
  });

  async function open() {
    const { store, authClient } = await renderApp({ "(app)/(tabs)/home": Home, "sign-in": SignIn }, undefined, "/home");
    await screen.findByText("Home screen");
    return {
      store,
      authClient,
      signInAs: async (sub: string) => {
        jest.mocked(authClient.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokensOf(sub) });
        await act(async () => void (await auth.login({ email: `${sub}@example.com`, password: "pw" })));
      },
      /** The session runs out and the server won't renew it, as two requests at once find out. */
      expire: async () => {
        await store.set("kitty.tokens", JSON.stringify(tokensOf(ANN, -10)));
        jest.mocked(authClient.refresh).mockRejectedValue(new SessionRejected("invalid_grant"));
        let asked: PromiseSettledResult<string>[] = [];
        await act(async () => void (asked = await Promise.allSettled([auth.getAccessToken(), auth.getAccessToken()])));
        return asked.map((a) => (a.status === "rejected" ? a.reason : a.value));
      },
    };
  }

  test("a refused refresh deletes the phone's token once, asks the ledger nothing and doesn't loop", async () => {
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toEqual([{ path: "/me/devices", user: ANN, token: "fcm-1" }]));
    sent.length = 0;

    expect(await app.expire()).toEqual([expect.any(SignedOut), expect.any(SignedOut)]);

    expect(await screen.findByText("Sign in")).toBeTruthy();
    expect(auth).toMatchObject({ status: "signedOut", userKey: null, notice: SIGNED_OUT_NOTICE });
    expect(gate.binding).toBeNull();
    await act(async () => void (await auth.getAccessToken().catch(() => {}))); // a straggler asks again
    expect(gate.erase).toHaveBeenCalledTimes(1);
    expect(app.authClient.refresh).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  test("a sign-out the ledger never answers takes 5 s, and nothing late touches the next person's token", async () => {
    jest.useFakeTimers();
    let finishDelete!: () => void;
    gate.erase.mockImplementation(() => new Promise<void>((resolve) => {
      finishDelete = () => {
        made++;
        resolve();
      };
    }));
    answer = (path) => (path === "/me/devices/forget" ? new Promise<Response>(() => {}) : json(204));
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toHaveLength(1));

    await act(async () => void auth.signOut());
    await act(async () => void jest.advanceTimersByTime(4_999));
    expect(auth.status).toBe("signedIn");
    await act(async () => void jest.advanceTimersByTime(1));
    expect(auth.status).toBe("signedOut");
    expect(app.store.data.size).toBe(0);

    await app.signInAs(BOB);
    await act(async () => {});
    expect(auth.userKey).toBe(BOB);
    expect(to("/me/devices").filter((s) => s.user === BOB)).toEqual([]); // the old token is still being deleted

    await act(async () => finishDelete());
    await waitFor(() => expect(to("/me/devices").at(-1)).toEqual({ path: "/me/devices", user: BOB, token: "fcm-2" }));
    await act(async () => void jest.advanceTimersByTime(20_000)); // past the ledger's own 15 s limit
    expect(gate.erase).toHaveBeenCalledTimes(1);
    expect(made).toBe(2); // Bob's token is still the phone's
    expect(to("/me/devices/forget")).toEqual([{ path: "/me/devices/forget", user: ANN, token: "fcm-1" }]);
  });

  test("a registration still waiting for the phone's token when the session ends registers no one", async () => {
    let giveToken!: () => void;
    n.getDevicePushTokenAsync.mockImplementationOnce(() => new Promise((resolve) => (giveToken = () => resolve(phoneToken()))));
    const app = await open();
    await waitFor(() => expect(n.getDevicePushTokenAsync).toHaveBeenCalledTimes(1));

    await app.expire();
    await app.signInAs(BOB);
    await act(async () => {});
    expect(gate.erase).not.toHaveBeenCalled();
    expect(sent).toEqual([]);

    await act(async () => giveToken());
    await waitFor(() => expect(sent).toEqual([{ path: "/me/devices", user: BOB, token: "fcm-2" }]));
    expect(gate.erase).toHaveBeenCalledTimes(1);
  });

  test("a sign-out waiting over 5 s for the phone's token forgets it on the phone only, before the next person's", async () => {
    jest.useFakeTimers();
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toHaveLength(1));
    let giveToken!: () => void;
    n.getDevicePushTokenAsync.mockImplementationOnce(() => new Promise((resolve) => (giveToken = () => resolve(phoneToken()))));

    await act(async () => void auth.signOut());
    await act(async () => void jest.advanceTimersByTime(5_000));
    await app.signInAs(BOB);
    await act(async () => giveToken());

    await waitFor(() => expect(to("/me/devices").at(-1)).toEqual({ path: "/me/devices", user: BOB, token: "fcm-2" }));
    expect(gate.erase).toHaveBeenCalledTimes(1);
    expect(to("/me/devices/forget")).toEqual([]); // Ann's session was over by then, and Bob's isn't used for it
  });

  test("signing in over another account gives the phone a new token, registered to the new person", async () => {
    answer = (_path, user) => (user === ANN ? new Promise<Response>(() => {}) : json(204)); // Ann's is still on its way
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toHaveLength(1));

    await app.signInAs(BOB);

    await waitFor(() => expect(sent).toEqual([
      { path: "/me/devices", user: ANN, token: "fcm-1" },
      { path: "/me/devices", user: BOB, token: "fcm-2" },
    ]));
    expect(gate.erase).toHaveBeenCalledTimes(1);
  });

  test("a sign-out blocks this phone's alerts before it asks the network anything", async () => {
    let during: string | null = "not asked";
    answer = (path) => {
      if (path === "/me/devices/forget") during = gate.binding;
      return json(204);
    };
    await open();
    await waitFor(() => expect(gate.binding).toBe("fcm-1"));

    await act(async () => void (await auth.signOut()));

    expect(during).toBeNull();
    expect(push.block!.mock.invocationCallOrder[0]).toBeLessThan(gate.erase.mock.invocationCallOrder[0]!);
  });

  test("signed out offline with the token undeleted: its alerts stay blocked, and it's never the next person's", async () => {
    const app = await open();
    await waitFor(() => expect(gate.binding).toBe("fcm-1"));
    gate.erase.mockRejectedValue(new Error("SERVICE_NOT_AVAILABLE"));
    answer = () => {
      throw new TypeError("Network request failed");
    };
    await act(async () => void (await auth.signOut()));
    expect(auth.status).toBe("signedOut");
    expect(gate).toMatchObject({ binding: null, clean: false });

    answer = () => json(204);
    await app.signInAs(BOB); // the ledger is back, Firebase isn't
    await waitFor(() => expect(gate.erase).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(to("/me/devices").filter((s) => s.user === BOB)).toEqual([]);
    expect(gate.binding).toBeNull();

    gate.erase.mockImplementation(async () => void made++);
    await deleteOwedToken();
    expect(await registerDevice(fakeLedger({ "POST /me/devices": () => json(204) }).client)).toBe("registered");
    expect(gate.binding).toBe("fcm-2");
  });

  test("a registration answered after someone else signed in doesn't let the old token's alerts through", async () => {
    let answerAnn!: () => void;
    answer = (_path, user) => (user === ANN ? new Promise<Response>((resolve) => (answerAnn = () => resolve(json(204)))) : json(204));
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toHaveLength(1));

    await app.signInAs(BOB);
    await waitFor(() => expect(gate.binding).toBe("fcm-2"));
    await act(async () => answerAnn());

    expect(push.activate!.mock.calls).toEqual([["fcm-2"]]);
    expect(gate.binding).toBe("fcm-2");
  });

  test.each([
    ["a sign-out", async () => void (await act(async () => void (await auth.signOut())))],
    ["a refused session", async (app: Awaited<ReturnType<typeof open>>) => void (await app.expire())],
  ])("%s ends the tries to register, and the next person gets their own", async (_, end) => {
    jest.useFakeTimers();
    answer = (path) => (path === "/me/devices" ? json(503, { code: "oops" }) : json(204));
    const app = await open();
    await waitFor(() => expect(to("/me/devices")).toHaveLength(1)); // and another try is waiting
    await end(app);
    expect(auth.status).toBe("signedOut");

    answer = () => json(204);
    await networkIs(true);
    await toForeground();
    await act(async () => void (await jest.advanceTimersByTimeAsync(600_000)));
    expect(to("/me/devices")).toHaveLength(1);
    expect(gate.binding).toBeNull();

    await app.signInAs(BOB);
    await waitFor(() => expect(gate.binding).toBe("fcm-2"));
    expect(to("/me/devices").slice(1)).toEqual([{ path: "/me/devices", user: BOB, token: "fcm-2" }]);
  });

  describe("the ledger may still have an earlier token of theirs", () => {
    const FORGET = "/me/devices/forget";
    const forgot = () => to(FORGET).map((s) => [s.user, s.token]);
    /** The tokens this phone still has to account for, and what an earlier run of the app left. */
    const known = (sub: string): string[] => JSON.parse(secure.kept.get(DEVICES + sub) ?? "[]");
    const leave = (sub: string, ...tokens: string[]) => secure.kept.set(DEVICES + sub, JSON.stringify(tokens));
    const settled = () => act(async () => {});

    test("a refused session's token is forgotten when the same person signs in again, not before", async () => {
      const app = await open();
      await waitFor(() => expect(gate.binding).toBe("fcm-1"));
      await app.expire();
      expect(known(ANN)).toEqual(["fcm-1"]);
      expect(forgot()).toEqual([]);

      await app.signInAs(ANN);
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-2"]));
      expect(forgot()).toEqual([[ANN, "fcm-1"]]);
      expect(gate.binding).toBe("fcm-2");
    });

    test("a token Firebase gives out again is registered, not forgotten", async () => {
      gate.erase.mockImplementation(async () => {});
      const app = await open();
      await waitFor(() => expect(gate.binding).toBe("fcm-1"));
      await app.expire();
      await app.signInAs(ANN);
      await waitFor(() => expect(gate.binding).toBe("fcm-1"));
      await settled();
      expect(to("/me/devices")).toHaveLength(2);
      expect(forgot()).toEqual([]);
      expect(known(ANN)).toEqual(["fcm-1"]);
    });

    test("after a restart only the tokens the phone no longer has are forgotten", async () => {
      leave(ANN, "fcm-old", "fcm-1", "fcm-older");
      await open();
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-1"]));
      expect(forgot()).toEqual([[ANN, "fcm-old"], [ANN, "fcm-older"]]);
      await networkIs(true);
      await toForeground();
      expect(forgot()).toHaveLength(2);
    });

    test.each([
      ["offline", "the connection comes back", () => networkIs(true)],
      ["offline", "the app returns to the foreground", toForeground],
      ["refused", "the connection comes back", () => networkIs(true)],
      ["refused", "the app returns to the foreground", toForeground],
    ])("%s at first, it's forgotten once %s, and the new token never waits for it", async (how, _, happens) => {
      leave(ANN, "fcm-old");
      let working = false;
      answer = (path) => {
        if (path !== FORGET || working) return json(204);
        if (how === "refused") return json(503, { code: "oops" });
        throw new TypeError("Network request failed");
      };
      await open();
      await waitFor(() => expect(forgot()).toHaveLength(1));
      await settled();
      expect(gate.binding).toBe("fcm-1");
      expect(known(ANN)).toEqual(["fcm-old", "fcm-1"]);

      working = true;
      await happens();
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-1"]));
      await happens();
      expect(forgot()).toEqual([[ANN, "fcm-old"], [ANN, "fcm-old"]]);
      expect(to("/me/devices")).toHaveLength(1);
    });

    test("a reconnect while the ledger hasn't answered counts: it's tried again straight after", async () => {
      leave(ANN, "fcm-old");
      let drop!: () => void;
      const answers = [() => new Promise<Response>((_, reject) => (drop = () => reject(new TypeError("Network request failed")))), () => json(204)];
      answer = (path) => (path === FORGET ? answers.shift()!() : json(204));
      await open();
      await waitFor(() => expect(forgot()).toHaveLength(1));
      expect(gate.binding).toBe("fcm-1");
      await networkIs(true);
      expect(forgot()).toHaveLength(1); // one at a time
      await act(async () => drop());
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-1"]));
      expect(forgot()).toHaveLength(2);
    });

    test("someone else signing in meanwhile never sends it, and their sign-in stops the asking", async () => {
      leave(ANN, "fcm-old", "fcm-older");
      answer = (path, user) => (path === FORGET && user === ANN ? new Promise<Response>(() => {}) : json(204));
      const app = await open();
      await waitFor(() => expect(forgot()).toEqual([[ANN, "fcm-old"]]));

      await app.signInAs(BOB);
      await waitFor(() => expect(gate.binding).toBe("fcm-2"));
      await networkIs(true);
      await toForeground();
      expect(forgot()).toEqual([[ANN, "fcm-old"]]);
      expect(known(ANN)).toEqual(["fcm-old", "fcm-older", "fcm-1"]);
      expect(known(BOB)).toEqual(["fcm-2"]);

      answer = () => json(204);
      await act(async () => void (await auth.signOut()));
      expect(known(BOB)).toEqual([]);
      await app.signInAs(ANN);
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-3"]));
      expect(forgot().slice(1)).toEqual([[BOB, "fcm-2"], [ANN, "fcm-old"], [ANN, "fcm-older"], [ANN, "fcm-1"]]);
    });

    test("a sign-out the ledger heard leaves nothing to forget", async () => {
      const app = await open();
      await waitFor(() => expect(gate.binding).toBe("fcm-1"));
      await act(async () => void (await auth.signOut()));
      expect(forgot()).toEqual([[ANN, "fcm-1"]]);
      expect(secure.kept.size).toBe(0);

      await app.signInAs(ANN);
      await waitFor(() => expect(gate.binding).toBe("fcm-2"));
      await settled();
      expect(forgot()).toHaveLength(1);
    });

    test.each([
      ["offline", () => Promise.reject(new TypeError("Network request failed"))],
      ["with the ledger failing", () => json(500, { code: "oops" })],
    ])("signed out %s, it's forgotten at the next sign-in", async (_, fails) => {
      const app = await open();
      await waitFor(() => expect(gate.binding).toBe("fcm-1"));
      secure.kept.clear(); // registered by a version of the app that didn't keep it
      answer = (path) => (path === FORGET ? fails() : json(204));
      await act(async () => void (await auth.signOut()));
      expect(known(ANN)).toEqual(["fcm-1"]);

      answer = () => json(204);
      await app.signInAs(ANN);
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-2"]));
      expect(forgot()).toEqual([[ANN, "fcm-1"], [ANN, "fcm-1"]]);
    });

    test("nothing is forgotten while the phone may still have the old token", async () => {
      leave(ANN, "fcm-1");
      gate.clean = false;
      gate.erase.mockRejectedValueOnce(new Error("SERVICE_NOT_AVAILABLE"));
      await open();
      await waitFor(() => expect(gate.erase).toHaveBeenCalledTimes(1));
      await settled();
      expect(sent).toEqual([]);

      await networkIs(true);
      await waitFor(() => expect(known(ANN)).toEqual(["fcm-2"]));
      expect(forgot()).toEqual([[ANN, "fcm-1"]]);
    });

    test("with notifications switched off it's forgotten all the same", async () => {
      n.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false } as any);
      leave(ANN, "fcm-old");
      await open();
      await waitFor(() => expect(secure.kept.size).toBe(0));
      expect(sent).toEqual([{ path: FORGET, user: ANN, token: "fcm-old" }]);
    });

    test("a secure store that fails doesn't stop push, and the token is kept nowhere else", async () => {
      const failing = [secure.getItemAsync, secure.setItemAsync, secure.deleteItemAsync].map((f) => [f, f.getMockImplementation()] as const);
      for (const [f] of failing) f.mockRejectedValue(new Error("Keystore unavailable"));
      const storage = jest.requireMock("@react-native-async-storage/async-storage");
      try {
        await open();
        await waitFor(() => expect(gate.binding).toBe("fcm-1"));
        await act(async () => void (await auth.signOut()));
        expect(auth.status).toBe("signedOut");
        expect(forgot()).toEqual([[ANN, "fcm-1"]]);
        const plain = await storage.multiGet(await storage.getAllKeys());
        expect(JSON.stringify(plain)).not.toContain("fcm-1");
      } finally {
        for (const [f, works] of failing) f.mockImplementation(works);
      }
    });
  });
});

describe("the alert that started the app", () => {
  let groupShown: boolean;
  function GroupHome() {
    useEffect(() => void (groupShown = true), []);
    return <Text>Group home</Text>;
  }
  const start = (initialUrl: string) =>
    renderApp(
      {
        index: Index,
        "(app)/(tabs)/home": () => <Text>Home screen</Text>,
        "(app)/groups/[id]/index": GroupHome,
        "(app)/t/[sessionId]": () => <Text>Table link</Text>,
        "(app)/invite/[token]": () => <Text>Invitation</Text>,
      },
      fakeLedger({}).client,
      initialUrl,
    );
  let tap: { id: string; link: string } | null;
  /** The taps said to be opened, and whether the group was on show by then. */
  let opened: [string, boolean][];
  beforeEach(() => {
    tap = { id: "alert-1", link: "kitty://groups/g1" };
    groupShown = false;
    opened = [];
    push.pendingTap!.mockImplementation(() => tap);
    push.tapOpened!.mockImplementation((id: string) => {
      opened.push([id, groupShown]);
      if (tap?.id === id) tap = null;
    });
  });
  afterEach(() => {
    push.pendingTap!.mockImplementation(() => null);
    push.tapOpened!.mockImplementation(() => {});
  });

  test("opens its group over Home, once", async () => {
    const { app } = await start("/");
    await waitFor(() => expect(app.getPathname()).toBe("/groups/g1"));
    expect(opened).toEqual([["alert-1", true]]);
    await toForeground();
    expect(app.getPathname()).toBe("/groups/g1");

    expect(router.canGoBack()).toBe(true);
    await act(async () => router.back());
    expect(app.getPathname()).toBe("/home");
    await toForeground();
    expect(app.getPathname()).toBe("/home");
  });

  test("tapped again with its group on show: opened again, with Home still at the bottom", async () => {
    const { app } = await start("/");
    await waitFor(() => expect(app.getPathname()).toBe("/groups/g1"));
    tap = { id: "alert-2", link: "kitty://groups/g1" };
    await act(async () => push.addListener!.mock.calls.at(-1)![1]());
    expect(tap).toBeNull();
    expect(opened).toEqual([["alert-1", true], ["alert-2", true]]);
    while (app.getPathname() === "/groups/g1") await act(async () => router.back());
    expect(app.getPathname()).toBe("/home");
  });

  test("is still opened when Android only hands it over once the app is in front", async () => {
    const late = tap;
    tap = null;
    const { app } = await start("/");
    await waitFor(() => expect(app.getPathname()).toBe("/home"));
    tap = late;
    await toForeground();
    await waitFor(() => expect(app.getPathname()).toBe("/groups/g1"));
  });

  test.each(["/", "/t/s1?g=g1", "/invite/abc"])("none: %s opens where it always did", async (url) => {
    tap = null;
    const { app } = await start(url);
    await waitFor(() => expect(app.getPathnameWithParams()).toBe(url === "/" ? "/home" : url));
    await toForeground();
    expect(app.getPathnameWithParams()).toBe(url === "/" ? "/home" : url);
  });
});

test("tapping a notification opens its group", async () => {
  const { client } = fakeLedger({ "GET /groups": () => json(200, []) });
  const { app } = await renderApp(
    { "(app)/(tabs)/groups": GroupsIndex, "(app)/groups/[id]/index": () => <Text>Group home</Text> },
    client,
    "/groups",
  );
  await screen.findByText(/^No groups yet/);
  const [event, onTap] = push.addListener!.mock.calls.at(-1)!;
  expect(event).toBe("onTap");
  push.pendingTap!.mockReturnValueOnce({ id: "alert-1", link: "kitty://groups/g1" });

  await act(async () => onTap());

  await waitFor(() => expect(app.getPathname()).toBe("/groups/g1"));
  expect(push.tapOpened!.mock.calls).toEqual([["alert-1"]]);
});

test("the settings screen saves a switch", async () => {
  const { client, calls } = fakeLedger({
    "GET /me/notifications": () => json(200, settings),
    "PUT /me/notifications": () => json(204),
  });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");

  await fireEvent(await screen.findByLabelText("Someone adds you to an expense: email"), "valueChange", true);

  await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
  const { emailAvailable, ...write } = settings;
  expect(calls.find((c) => c.method === "PUT")!.body).toEqual({ ...write, expenseEmail: true });
});

test("after a save the other switches can be used again", async () => {
  const { client, calls } = fakeLedger({
    "GET /me/notifications": () => json(200, settings),
    "PUT /me/notifications": () => json(204),
  });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");

  await fireEvent(await screen.findByLabelText("Someone adds you to an expense: email"), "valueChange", true);
  await waitFor(() =>
    expect(screen.getByLabelText("A payment with you is recorded: email").props.accessibilityState).toMatchObject({ disabled: false }),
  );
  await fireEvent(screen.getByLabelText("A payment with you is recorded: email"), "valueChange", true);

  await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(2));
  expect(calls.filter((c) => c.method === "PUT")[1]?.body).toMatchObject({ expenseEmail: true, paymentEmail: true });
});

test("email switches are off until the email address is verified", async () => {
  const { client } = fakeLedger({ "GET /me/notifications": () => json(200, { ...settings, emailAvailable: false }) });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");
  expect(await screen.findByText("Verify your email address to get email.")).toBeTruthy();
  expect(screen.getByLabelText("Someone adds you to an expense: email").props.accessibilityState).toMatchObject({ disabled: true });
});

test("one table: a switch for the phone and one for email on every row", async () => {
  const { client } = fakeLedger({ "GET /me/notifications": () => json(200, settings) });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");
  expect(await screen.findByText("What you owe, every Monday")).toBeTruthy();
  expect(screen.getByRole("header", { name: "Notifications" })).toBeTruthy();
  expect(screen.getAllByRole("switch")).toHaveLength(8);
  expect(screen.getByLabelText("Someone adds you to an expense: phone").props.value).toBe(true);
});

test("a switch that didn't save goes back", async () => {
  const { client } = fakeLedger({ "GET /me/notifications": () => json(200, settings), "PUT /me/notifications": () => json(500, { code: "oops" }) });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");
  const box = () => screen.getByLabelText("Someone adds you to an expense: email");
  await screen.findByText("Someone adds you to an expense");
  await fireEvent(box(), "valueChange", true);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(box().props.value).toBe(false);
});

describe("the cat's bell", () => {
  const ring = jest.spyOn(Animated, "timing");
  const rings = () => ring.mock.calls.filter(([, to]) => to.duration === RING_MS).length;
  beforeEach(() => ring.mockClear());
  const open = (put: () => Response) =>
    renderApp({ "(app)/notifications": NotificationsScreen }, fakeLedger({ "GET /me/notifications": () => json(200, settings), "PUT /me/notifications": put }).client, "/notifications");
  const flip = async (label: string, on: boolean) => fireEvent(await screen.findByLabelText(label), "valueChange", on);
  const saved = () => waitFor(() => expect(screen.getByLabelText("Someone adds you to an expense: phone").props.accessibilityState).toMatchObject({ disabled: false }));

  test("rings once when something switched on has saved", async () => {
    await open(() => json(204));
    await flip("Someone adds you to an expense: email", true);
    await waitFor(() => expect(rings()).toBe(1));
  });

  test("stays still when something is switched off", async () => {
    await open(() => json(204));
    await flip("Someone adds you to an expense: phone", false);
    await saved();
    expect(rings()).toBe(0);
  });

  test("stays still when it didn't save", async () => {
    await open(() => json(500, { code: "oops" }));
    await flip("Someone adds you to an expense: email", true);
    await screen.findByRole("alert");
    expect(rings()).toBe(0);
  });

  test("stays still with animations removed", async () => {
    const reduce = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    await open(() => json(204));
    await flip("Someone adds you to an expense: email", true);
    await saved();
    expect(rings()).toBe(0);
    reduce.mockResolvedValue(false);
  });
});

describe("in a few words", () => {
  const all = (phone: boolean, email: boolean) => ({
    expensePush: phone, paymentPush: phone, weeklyPush: phone, reminderPush: phone,
    expenseEmail: email, paymentEmail: email, weeklyEmail: email, reminderEmail: email,
    emailAvailable: true,
  });
  test.each([
    ["Phone and email", all(true, true)],
    ["Phone only", all(true, false)],
    ["Email only", all(false, true)],
    ["Off", all(false, false)],
    ["Some on", { ...all(true, false), weeklyPush: false }],
    ["Some on", { ...all(true, true), weeklyEmail: false }],
  ])("%s", (words, s) => expect(newsSummary(s)).toBe(words));

  test("no email goes out to an address that isn't verified, whatever the switches say", () => {
    expect(newsSummary({ ...all(true, true), emailAvailable: false })).toBe("Phone only");
    expect(newsSummary({ ...all(false, true), emailAvailable: false })).toBe("Off");
  });
});

// Last in the file: holding a save open across React's act() leaves the act queue unsettled for the tests after it.
test("switches wait while one is saving, so a tap is never silently undone", async () => {
  let finish!: () => void;
  const { client, calls } = fakeLedger({
    "GET /me/notifications": () => json(200, settings),
    "PUT /me/notifications": () => new Promise<Response>((resolve) => (finish = () => resolve(json(204)))),
  });
  await renderApp({ "(app)/notifications": NotificationsScreen }, client, "/notifications");

  const saving = fireEvent(await screen.findByLabelText("Someone adds you to an expense: email"), "valueChange", true); // held until finish()
  await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));

  expect(screen.getByLabelText("A payment with you is recorded: email").props.accessibilityState).toMatchObject({ disabled: true });
  finish();
  await saving;
});
