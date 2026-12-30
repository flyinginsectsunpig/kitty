import type { ExpenseWriteDto } from "@kitty/api-client";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { Alert, Text } from "react-native";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
import { SessionRejected, SignedOut, type Tokens } from "../src/auth/tokens";
import { LedgerProvider } from "../src/ledger";
import { readCache, writeCache } from "../src/offline/cache";
import { OfflineProvider, useOffline } from "../src/offline/OfflineProvider";
import { enqueue, listQueue } from "../src/offline/queue";
import { fakeLedger, json } from "./support/fake-ledger";
import { fakeAuthClient, memoryStore } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

const GROUP = "11111111-1111-4111-8111-111111111111";
const body = (id: string) => ({ id, description: id, category: "food", currency: "ZAR", amountMinor: 100, occurredOn: "2026-11-30",
  payers: [{ memberId: "m1", amountMinor: 100 }], split: { method: "equal", participants: [{ memberId: "m1", value: null }] }, version: null }) as ExpenseWriteDto;
const item = (id: string) => ({ id, groupId: GROUP, groupName: "Braai", idempotencyKey: `k-${id}`, body: body(id) });

afterEach(() => jest.restoreAllMocks());

let offline!: ReturnType<typeof useOffline>;
let auth!: ReturnType<typeof useAuth>;
function Probe() {
  offline = useOffline();
  auth = useAuth();
  return <Text>{`user:${offline.userKey} queue:${offline.queue.length} online:${offline.online}`}</Text>;
}

async function mount(sub: string, routes: Parameters<typeof fakeLedger>[0]) {
  const store = memoryStore();
  await store.set("kitty.tokens", JSON.stringify({ accessToken: fakeAccessToken(sub), refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
  const ledger = fakeLedger(routes);
  const client = fakeAuthClient();
  await render(
    <AuthProvider client={client} store={store}>
      <LedgerProvider client={ledger.client}>
        <OfflineProvider>
          <Probe />
        </OfflineProvider>
      </LedgerProvider>
    </AuthProvider>,
  );
  await screen.findByText(new RegExp(`user:${sub}`));
  return { ...ledger, client, store };
}

it("knows who's signed in from the stored token, with no network", async () => {
  await mount("alice", {});
  expect(offline.userKey).toBe("alice");
});

it("syncs on mount and when the network comes back", async () => {
  const network = jest.requireMock("expo-network");
  let listener!: (s: { isConnected: boolean; isInternetReachable: boolean }) => void;
  network.addNetworkStateListener.mockImplementation((cb: typeof listener) => ((listener = cb), { remove: () => {} }));
  await enqueue("alice", item("e1"));
  let up = false;
  const ledger = await mount("alice", { [`POST /groups/${GROUP}/expenses`]: () => (up ? json(201, {}) : Promise.reject(new TypeError("offline"))) });
  await waitFor(() => expect(ledger.calls).toHaveLength(1)); // tried on mount, no connection
  expect(offline.queue).toHaveLength(1);
  up = true;
  await act(async () => listener({ isConnected: true, isInternetReachable: true }));
  await waitFor(() => expect(offline.queue).toHaveLength(0));
  expect(await listQueue("alice")).toEqual([]);
});

it("a late first answer about the connection doesn't undo what the phone has reported since", async () => {
  const network = jest.requireMock("expo-network");
  let listener!: (s: { isConnected: boolean; isInternetReachable: boolean }) => void;
  network.addNetworkStateListener.mockImplementation((cb: typeof listener) => ((listener = cb), { remove: () => {} }));
  const answers: ((s: object) => void)[] = [];
  network.getNetworkStateAsync.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  try {
    await mount("alice", {});
    await act(async () => listener({ isConnected: false, isInternetReachable: false }));
    await act(async () => listener({ isConnected: true, isInternetReachable: true }));
    await act(async () => answers.forEach((answer) => answer({ isConnected: false, isInternetReachable: false })));
    expect(offline.online).toBe(true);
  } finally {
    network.getNetworkStateAsync.mockImplementation(async () => ({ isConnected: true, isInternetReachable: true }));
  }
});

it("shows only the signed-in user's queue", async () => {
  await enqueue("bob", item("b1"));
  await mount("alice", {});
  expect(offline.queue).toEqual([]);
});

it("sign-out with a waiting item warns, and 'Sign out anyway' keeps the queue but clears the cache", async () => {
  await enqueue("alice", item("e1"));
  await writeCache("alice", "groups", [1]);
  await mount("alice", { [`POST /groups/${GROUP}/expenses`]: () => Promise.reject(new TypeError("offline")) });
  await waitFor(() => expect(offline.queue).toHaveLength(1));
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await act(async () => void offline.signOutSafely());
  expect(alert).toHaveBeenCalledWith(expect.stringMatching(/1 expense hasn't synced/), expect.any(String), expect.any(Array));
  expect(auth.status).toBe("signedIn"); // nothing happens until they choose
  const buttons = alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
  await act(async () => buttons.find((b) => b.text === "Sign out anyway")!.onPress!());
  await waitFor(() => expect(auth.status).toBe("signedOut"));
  expect(await listQueue("alice")).toHaveLength(1);
  expect(await readCache("alice", "groups")).toBeNull();
});

it("sign-out with nothing waiting signs out straight away", async () => {
  await mount("alice", {});
  const alert = jest.spyOn(Alert, "alert");
  await act(async () => void offline.signOutSafely());
  await waitFor(() => expect(auth.status).toBe("signedOut"));
  expect(alert).not.toHaveBeenCalled();
});

describe("a session that runs out", () => {
  const tokensOf = (sub: string, left = 3600): Tokens => ({
    accessToken: fakeAccessToken(sub), refreshToken: `r-${sub}`, expiresAt: Math.floor(Date.now() / 1000) + left,
  });
  type Mounted = Awaited<ReturnType<typeof mount>>;
  const runOut = ({ store }: Mounted) => store.set("kitty.tokens", JSON.stringify(tokensOf("alice", -10)));
  const signInAsBob = async ({ client }: Mounted) => {
    jest.mocked(client.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokensOf("bob") });
    await act(async () => void (await auth.login({ email: "bob@example.com", password: "pw" })));
  };
  /** Alice with an expense waiting, a cached copy and a sign-out hook. */
  async function mountAlice() {
    await enqueue("alice", item("e1"));
    await writeCache("alice", "groups", [1]);
    const app = await mount("alice", { [`POST /groups/${GROUP}/expenses`]: () => Promise.reject(new TypeError("offline")) });
    await waitFor(() => expect(offline.queue).toHaveLength(1));
    const hook = jest.fn(async (_usable: AbortSignal) => {});
    auth.beforeSignOut(hook);
    await runOut(app);
    return { ...app, hook };
  }

  it("refused by the server: signs out, runs the hooks once and clears the cache, but keeps the queue", async () => {
    const app = await mountAlice();
    jest.mocked(app.client.refresh).mockRejectedValue(new SessionRejected("invalid_grant"));

    await act(async () => void (await Promise.allSettled([auth.getAccessToken(), auth.getAccessToken()])));

    expect(auth).toMatchObject({ status: "signedOut", userKey: null });
    expect(offline).toMatchObject({ userKey: null, queue: [] });
    await waitFor(async () => expect(await readCache("alice", "groups")).toBeNull());
    expect(await listQueue("alice")).toHaveLength(1);
    await act(async () => void (await auth.signOut())); // nothing left to clean up
    expect(app.hook).toHaveBeenCalledTimes(1);
    expect(app.hook.mock.calls[0]![0].aborted).toBe(true); // hooks are told not to use the session
  });

  it("not renewed for lack of signal: still signed in, with the cache and the queue", async () => {
    const app = await mountAlice();
    jest.mocked(app.client.refresh).mockRejectedValue(new TypeError("Network request failed"));

    await act(async () => void (await expect(auth.getAccessToken()).rejects.toThrow("Network request failed")));

    expect(auth).toMatchObject({ status: "signedIn", userKey: "alice" });
    expect(await readCache("alice", "groups")).not.toBeNull();
    expect(offline.queue).toHaveLength(1);
    expect(app.hook).not.toHaveBeenCalled();
  });

  it.each([
    ["renewed", (resolve: (t: Tokens) => void) => resolve(tokensOf("alice"))],
    ["refused", (_: unknown, reject: (e: Error) => void) => reject(new SessionRejected("invalid_grant"))],
  ])("%s only after someone else has signed in: changes nothing for them", async (_, answer) => {
    const app = await mount("alice", {});
    await runOut(app);
    let settle!: () => void;
    jest.mocked(app.client.refresh).mockImplementationOnce(() => new Promise((resolve, reject) => (settle = () => answer(resolve, reject))));
    let late!: Promise<unknown>;
    await act(async () => void (late = auth.getAccessToken().catch((e) => e)));
    await waitFor(() => expect(app.client.refresh).toHaveBeenCalled());

    await act(async () => void (await auth.signOut()));
    await signInAsBob(app);
    await act(async () => settle());

    expect(await late).toBeInstanceOf(SignedOut);
    expect(auth).toMatchObject({ status: "signedIn", userKey: "bob" });
    expect(await auth.getAccessToken()).toBe(tokensOf("bob").accessToken);
    expect(JSON.parse(app.store.data.get("kitty.tokens")!)).toMatchObject({ refreshToken: "r-bob" });
  });

  it("someone signing in before the last sign-out has finished stays signed in", async () => {
    const app = await mount("alice", {});
    let finishHook!: () => void;
    auth.beforeSignOut(() => new Promise<void>((resolve) => (finishHook = resolve)));
    const signOutAlice = auth.signOut;
    await act(async () => void signOutAlice());
    jest.mocked(app.client.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokensOf("bob") });
    let login!: Promise<unknown>;
    await act(async () => void (login = auth.login({ email: "bob@example.com", password: "pw" })));
    await act(async () => {
      finishHook();
      await login;
    });
    await act(async () => void (await signOutAlice())); // a second tap that arrives late

    expect(auth).toMatchObject({ status: "signedIn", userKey: "bob" });
    expect(await auth.getAccessToken()).toBe(tokensOf("bob").accessToken);
  });
});
