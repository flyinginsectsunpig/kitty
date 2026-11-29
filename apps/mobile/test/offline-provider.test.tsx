import type { ExpenseWriteDto } from "@kitty/api-client";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { Alert, Text } from "react-native";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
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
  await render(
    <AuthProvider client={fakeAuthClient()} store={store}>
      <LedgerProvider client={ledger.client}>
        <OfflineProvider>
          <Probe />
        </OfflineProvider>
      </LedgerProvider>
    </AuthProvider>,
  );
  await screen.findByText(new RegExp(`user:${sub}`));
  return ledger;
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
