import type { PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { screen as routed } from "expo-router/testing-library";
import type { ReactNode } from "react";
import Plans from "../src/app/(app)/(tabs)/plans";
import { AuthProvider, useAuth } from "../src/auth/AuthProvider";
import { DOCUMENT_MESSAGES } from "../src/groups/Documents";
import { LedgerProvider } from "../src/ledger";
import { OfflineProvider } from "../src/offline/OfflineProvider";
import { PlanDetail } from "../src/plans/PlanDetail";
import { fakeLedger, json, type Handler } from "./support/fake-ledger";
import { documentCalls, documentsServer, native, pickedFile, watchAlerts, withDocuments, type StoredDoc } from "./support/plan-documents";
import { fakeAuthClient, memoryStore, renderApp } from "./support/render-app";
import { fakeAccessToken } from "./support/token";

jest.mock("@microsoft/signalr", () => require("./support/fake-signalr"));
jest.mock("expo-file-system", () => require("./support/plan-documents").fileSystem);

const hub = jest.requireMock("@microsoft/signalr") as typeof import("./support/fake-signalr");
const network = jest.requireMock("expo-network");
let networkListeners: ((s: { isConnected: boolean; isInternetReachable: boolean }) => void)[] = [];
let alerts: ReturnType<typeof watchAlerts>;

beforeEach(() => {
  hub.connections.splice(0);
  native.reset();
  alerts = watchAlerts();
  networkListeners = [];
  network.addNetworkStateListener.mockImplementation((cb: (typeof networkListeners)[number]) => {
    networkListeners.push(cb);
    return { remove: () => void (networkListeners = networkListeners.filter((l) => l !== cb)) };
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  network.addNetworkStateListener.mockImplementation(() => ({ remove: () => {} }));
});

const G = "11111111-1111-4111-8111-111111111111";
const BILL = "22222222-2222-4222-8222-222222222222";
const POT = "22222222-2222-4222-8222-222222222221";
const ME = "33333333-3333-4333-8333-333333333333";
const BOB = "33333333-3333-4333-8333-333333333334";
const MINE = "55555555-5555-4555-8555-000000000001";
const BOBS = "55555555-5555-4555-8555-000000000002";
const UNDONE = "55555555-5555-4555-8555-000000000003";
const CLAIM = "55555555-5555-4555-8555-000000000004";
const REFUND = "55555555-5555-4555-8555-000000000005";
const R = (minor: number) => formatMoney(minor, "ZAR");

const bill = (over: Partial<PlanResource> = {}): PlanResource => ({
  id: BILL, kind: "bill", title: "Electricity", category: "utilities", targetMinor: 124000, usedMinor: 50000, remainingMinor: 74000, dueOn: "2099-12-24",
  monthly: false, estimated: false, claimedBy: ME, holderId: null, closed: false, custody: null, pledgedMinor: 0, askPerMemberMinor: null,
  askLeftMinor: null, budgetPeriod: null, budgetEndsOn: null, itemCount: null, itemsLeft: null, ...over,
});
const pot = () => bill({ id: POT, kind: "pot", title: "Rates fund", category: "other", dueOn: null, claimedBy: null, custody: "holder", holderId: BOB,
  targetMinor: 200000, usedMinor: 90000, remainingMinor: 110000 });
const event = (id: string, itemId: string, action: string, actorId: string, amountMinor: number, date: string, over: Record<string, unknown> = {}) => ({
  id, itemId, action, actorId, amountMinor, date, sourceId: null, reversed: false, note: "", memberId: null, listItemId: null, ...over,
});
/** The bill's history: my payment, Bob's, one of mine reversed, and my claim. */
const billHistory = () => [
  event(MINE, BILL, "pay", ME, 50000, "2026-12-05"),
  event(BOBS, BILL, "pay", BOB, 30000, "2026-12-03"),
  event(UNDONE, BILL, "pay", ME, 20000, "2026-12-02", { reversed: true }),
  event(CLAIM, BILL, "claim", ME, 0, "2026-12-01"),
];
const member = (id: string, displayName: string) => ({ id, displayName, userId: id, isPlaceholder: false, paymentDetails: null });

const LABEL = {
  mine: `You paid ${R(50000)}, 5 Dec 2026`,
  bobs: `Bob paid ${R(30000)}, 3 Dec 2026`,
  undone: `You paid ${R(20000)}, 2 Dec 2026, reversed`,
  refund: `Bob refunded ${R(10000)} to you, 4 Dec 2026`,
};
const PROOF = (label: string) => `Supporting proof, ${label}`;

/**
 * Alice's household and one of its plans, with the Plans tab's own reads. The documents routes are the ledger's, by its
 * rules (support/plan-documents): Alice, who claimed the bill, may add its invoices. Every entry in the plan's history is
 * known to them, so a reversal is seen there too.
 */
function household(plan: PlanResource = bill(), activity: ReturnType<typeof event>[] = billHistory()) {
  const state = { plan, activity, version: 5 };
  const docs = documentsServer(G, {
    as: ME,
    bills: { [BILL]: [ME] },
    entries: Object.fromEntries(activity.map((e) => [e.id, { actorId: e.actorId, memberId: e.memberId, reversed: e.reversed, amountMinor: e.amountMinor }])),
  });
  const base = `/groups/${G}/plans/${plan.id}`;
  const routes: Record<string, Handler> = {
    "GET /me/plans": () => json(200, [{ groupId: G, groupName: "17 Acacia Rd", groupKind: "household", currency: "ZAR", needsYou: true, plan: state.plan }]),
    "GET /groups": () => json(200, [{ id: G, name: "17 Acacia Rd", baseCurrency: "ZAR", memberCount: 2, myNet: [] }]),
    [`GET /groups/${G}`]: () => json(200, {
      id: G, name: "17 Acacia Rd", baseCurrency: "ZAR", colour: null, kind: "household", coordinatorMemberId: ME, members: [member(ME, "Alice"), member(BOB, "Bob")],
    }),
    [`GET ${base}`]: () => json(200, { version: state.version, currency: "ZAR", month: "2026-12", meId: ME, missingRates: 0, activity: state.activity, plan: state.plan, items: null }),
  };
  const ledger = fakeLedger(withDocuments(routes, docs));
  return {
    ...ledger, state, docs: docs.state,
    documents: () => documentCalls(ledger.calls),
    writes: () => ledger.calls.filter((c) => c.method !== "GET"),
    planGets: () => ledger.calls.filter((c) => c.method === "GET" && c.path === base).length,
  };
}
type Server = ReturnType<typeof household>;

/** Opens the plan where the app does: the Plans tab, sent to it by group and plan. */
async function open(server: Server, title = "Electricity") {
  const { app } = await renderApp({ "(app)/(tabs)/plans": Plans }, server.client, `/plans?groupId=${G}&planId=${server.state.plan.id}`);
  expect(await routed.findByRole("header", { name: title })).toBeTruthy();
  await waitFor(() => expect(hub.connections.some((c) => c.handlers.has("PlanChanged"))).toBe(true));
  return app;
}

const doc = (over: Partial<StoredDoc>): StoredDoc => ({
  id: "66666666-6666-4666-8666-000000000001", kind: "bill", parentId: BILL, ownerId: ME, recipientId: null, groupVisible: false,
  mediaType: "image/png", content: "aW52b2ljZQ==", withdrawn: false, ...over,
});
const press = (name: string) => fireEvent.press(routed.getByRole("button", { name }));
const answer = (text: string) => act(async () => alerts.answer(text));
const lastAsked = () => alerts.asked[alerts.asked.length - 1]?.title;
const proofButtons = () =>
  routed.queryAllByRole("button").map((b) => String(b.props.accessibilityLabel)).filter((l) => /^(Supporting proof|Refresh documents|Checking…), /.test(l));
const connection = (up: boolean) => act(async () => networkListeners.forEach((l) => l({ isConnected: up, isInternetReachable: up })));
const EXPIRES = "expires 2027-12-22";

describe("a household bill's invoices", () => {
  test("nothing is read until asked; then only the bill's own folder, and each upload says who sees it before anything goes", async () => {
    const server = household();
    await open(server);
    expect(routed.getByRole("header", { name: "Documents" })).toBeTruthy();
    expect(server.documents()).toEqual([]);

    await press("Invoices");
    expect(await routed.findByText("No files to show.")).toBeTruthy();
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`]);

    // Shared with the group: asked first, and cancelling sends nothing and opens no picker.
    await press("Share receipt with group");
    expect(lastAsked()).toBe("Upload for everyone in this group?");
    await answer("Cancel");
    expect(native.picks).toBe(0);
    expect(server.writes()).toEqual([]);

    native.files = [pickedFile("c2hhcmVk")];
    await press("Share receipt with group");
    await answer("Choose file");
    expect(await routed.findByText(`PNG · Group · ${EXPIRES}`)).toBeTruthy();

    native.files = [pickedFile("cHJpdmF0ZQ==")];
    await press("Attach private receipt");
    expect(lastAsked()).toBe("Upload for you only?");
    await answer("Choose file");
    expect(await routed.findByText(`PNG · Only you · ${EXPIRES}`)).toBeTruthy();

    const writes = server.writes();
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([`POST /groups/${G}/documents/bill/${BILL}`, `POST /groups/${G}/documents/bill/${BILL}`]);
    expect(writes.map((c) => c.body)).toEqual([
      { id: expect.any(String), version: 0, expectedRecipientId: null, content: "c2hhcmVk", groupVisible: true },
      { id: expect.any(String), version: 0, expectedRecipientId: null, content: "cHJpdmF0ZQ==", groupVisible: false },
    ]);
    expect(writes[0]!.body.id).not.toBe(writes[1]!.body.id);
    // Only this group's routes, for this bill: no plan writes, nothing elsewhere.
    expect(server.documents().every((c) => c.endsWith(`/groups/${G}/documents/bill/${BILL}`))).toBe(true);
  });

  test("someone who can't add invoices sees the group's, never anyone's private ones", async () => {
    const server = household(bill({ claimedBy: BOB }));
    server.docs.bills[BILL] = [BOB];
    server.docs.docs = [doc({ ownerId: BOB, groupVisible: true }), doc({ id: "66666666-6666-4666-8666-000000000002", ownerId: BOB, content: "Ym9icw==" })];
    await open(server);
    await press("Invoices");
    expect(await routed.findByText(`PNG · Group · ${EXPIRES}`)).toBeTruthy();
    expect(routed.queryByText(/Only you/)).toBeNull();
    expect(routed.getAllByRole("button", { name: "Save a copy" })).toHaveLength(1);
    for (const name of ["Attach private receipt", "Share receipt with group", "Withdraw", "Replace file"]) {
      expect(routed.queryByRole("button", { name })).toBeNull();
    }
  });

  test("saving a copy: no folder chosen reads nothing; one chosen reads just that file", async () => {
    const server = household();
    server.docs.docs = [doc({})];
    await open(server);
    await press("Invoices");
    await routed.findByText(`PNG · Only you · ${EXPIRES}`);

    await press("Save a copy");
    await waitFor(() => expect(native.folders).toBe(1));
    await act(async () => {});
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`]);
    expect(native.saved).toEqual([]);

    native.folder = true;
    await press("Save a copy");
    expect(await routed.findByText("File saved to the selected folder.")).toBeTruthy();
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`, `GET /groups/${G}/documents/bill/${BILL}/${doc({}).id}`]);
    expect(native.saved).toEqual([{ name: expect.stringMatching(/^kitty-.+\.png$/), mediaType: "image/png", content: "aW52b2ljZQ==" }]);
    expect(server.writes()).toEqual([]);
  });

  test("cancelling the file picker, or a file too big, sends nothing and reads nothing more", async () => {
    const server = household();
    await open(server);
    await press("Invoices");
    await routed.findByText("No files to show.");

    await press("Attach private receipt");
    await answer("Choose file"); // nothing picked
    expect(native.picks).toBe(1);

    native.files = [pickedFile("Ymln", 10 * 1024 * 1024 + 1)];
    await press("Attach private receipt");
    await answer("Choose file");
    expect(await routed.findByText("Choose a file up to 10 MiB.")).toBeTruthy();
    expect(native.picks).toBe(2);
    expect(server.writes()).toEqual([]);
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`]);
    expect(routed.getByText("No files to show.")).toBeTruthy(); // the folder stays as it was
  });
});

describe("proof for plan payments", () => {
  test("only for my own payment: never someone else's, a reversed one, or one without an amount", async () => {
    const server = household();
    await open(server);
    expect(proofButtons()).toEqual([PROOF(LABEL.mine)]);
    expect(server.documents()).toEqual([]);

    await press(PROOF(LABEL.mine));
    expect(await routed.findByText("No files to show.")).toBeTruthy();
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/entry/${MINE}`]);
    expect(routed.queryByRole("button", { name: `Share receipt with group, ${LABEL.mine}` })).toBeNull(); // proof is never for the group

    native.files = [pickedFile("cHJvb2Y=")];
    await press(`Attach proof, ${LABEL.mine}`);
    expect(lastAsked()).toBe("Upload for you only?");
    await answer("Choose file");
    expect(await routed.findByText(`PNG · Only you · ${EXPIRES}`)).toBeTruthy();
    expect(server.writes().map((c) => [`${c.method} ${c.path}`, c.body])).toEqual([
      [`POST /groups/${G}/documents/entry/${MINE}`, { id: expect.any(String), version: 0, expectedRecipientId: null, content: "cHJvb2Y=", groupVisible: false }],
    ]);
  });

  test("paid to me: the payer's proof shared with me shows, and I can't add or withdraw any", async () => {
    const server = household(pot(), [event(REFUND, POT, "refund", BOB, 10000, "2026-12-04", { memberId: ME })]);
    server.docs.docs = [doc({ kind: "entry", parentId: REFUND, ownerId: BOB, recipientId: ME })];
    await open(server, "Rates fund");
    expect(routed.queryByRole("header", { name: "Documents" })).toBeNull(); // a pot has no invoices
    expect(proofButtons()).toEqual([PROOF(LABEL.refund)]);

    await press(PROOF(LABEL.refund));
    expect(await routed.findByText(`PNG · Payer and recipient · ${EXPIRES}`)).toBeTruthy();
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/entry/${REFUND}`]);
    expect(routed.queryByRole("button", { name: `Attach proof, ${LABEL.refund}` })).toBeNull();
    expect(routed.queryByRole("button", { name: `Withdraw, ${LABEL.refund}` })).toBeNull();
  });

  test("reversed while open: its proof goes at once, and nothing more is read for it", async () => {
    const server = household();
    await open(server);
    await press(PROOF(LABEL.mine));
    await routed.findByText("No files to show.");

    server.state.activity = server.state.activity.map((e) => (e.id === MINE ? { ...e, reversed: true } : e));
    server.state.version = 6;
    server.docs.entries[MINE]!.reversed = true;
    await act(async () => hub.connections.forEach((c) => c.emit("PlanChanged", { groupId: G, version: 6 })));
    await waitFor(() => expect(proofButtons()).toEqual([]));
    expect(routed.queryByText("No files to show.")).toBeNull();
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/entry/${MINE}`]);
  });

  test("access lost meanwhile: the ledger's no is said, and nothing it showed stays", async () => {
    const server = household();
    server.docs.docs = [doc({ kind: "entry", parentId: MINE })];
    await open(server);
    await press(PROOF(LABEL.mine));
    await routed.findByText(`PNG · Only you · ${EXPIRES}`);

    server.docs.entries[MINE]!.reversed = true; // reversed on the ledger before this screen hears of it
    await press(`Refresh documents, ${LABEL.mine}`);
    expect(await routed.findByText("This document or record is no longer available.")).toBeTruthy();
    expect(routed.queryByText(/PNG/)).toBeNull();
    expect(routed.queryByRole("button", { name: `Save a copy, ${LABEL.mine}` })).toBeNull();
    expect(server.writes()).toEqual([]);
  });
});

describe("connection, failures and leaving", () => {
  test("offline: nothing goes out, a question already open sends nothing; back online it works", async () => {
    const server = household();
    await open(server);
    await connection(false);
    await press("Invoices");
    expect(await routed.findByText(DOCUMENT_MESSAGES.offline)).toBeTruthy();
    expect(server.documents()).toEqual([]);

    await connection(true);
    await press("Invoices");
    await routed.findByText("No files to show.");
    await press("Attach private receipt");
    await connection(false);
    native.files = [pickedFile("bGF0ZQ==")];
    await answer("Choose file");
    expect(await routed.findByText(DOCUMENT_MESSAGES.offline)).toBeTruthy();
    expect(native.picks).toBe(0);

    await press("Attach private receipt"); // asks nothing while offline
    expect(alerts.asked).toHaveLength(1);
    expect(server.writes()).toEqual([]);
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`]);
  });

  test("a failed read says so and shows no folder", async () => {
    const server = household();
    server.docs.down = true;
    await open(server);
    await press("Invoices");
    expect(await routed.findByText("Couldn’t finish. Check your connection and refresh before retrying.")).toBeTruthy();
    expect(routed.queryByText("No files to show.")).toBeNull();
    expect(routed.getByRole("button", { name: "Invoices" })).not.toBeDisabled();
  });

  test("the file checks down (a 503 from another realm, as Android hands it back): said as such, nothing kept; once they're back, the same steps work", async () => {
    const SCANNER = "File checks are unavailable right now, so nothing was changed. Try again in a few minutes.";
    const server = household();
    server.docs.scanner = false;
    await open(server);
    await press("Invoices");
    await routed.findByText("No files to show.");

    native.files = [pickedFile("aW52b2ljZQ==")];
    await press("Attach private receipt");
    expect(lastAsked()).toBe("Upload for you only?"); // still asked who sees it first
    await answer("Choose file");
    expect(await routed.findByText(SCANNER)).toBeTruthy();
    // Never a lost connection, nor the raw reply.
    expect(routed.queryByText("Couldn’t finish. Check your connection and refresh before retrying.")).toBeNull();
    expect(routed.queryByText(/inspection_unavailable|503/)).toBeNull();
    expect(server.docs.docs).toEqual([]);
    expect(routed.queryByText("No files to show.")).toBeNull(); // read again before anything more goes
    expect(routed.getByRole("button", { name: "Invoices" })).not.toBeDisabled();

    // Back up: the invoices read again, the same private upload, a new request that's stored once.
    server.docs.scanner = true;
    await press("Invoices");
    await routed.findByText("No files to show.");
    expect(routed.queryByText(SCANNER)).toBeNull();
    native.files = [pickedFile("aW52b2ljZQ==")];
    await press("Attach private receipt");
    await answer("Choose file");
    expect(await routed.findByText(`PNG · Only you · ${EXPIRES}`)).toBeTruthy();
    const writes = server.writes();
    expect(writes.map((c) => c.body.groupVisible)).toEqual([false, false]);
    expect(writes[0]!.body.id).not.toBe(writes[1]!.body.id);
    expect(server.docs.docs).toHaveLength(1);
  });

  test("back to Plans with a question or a read open: nothing more is sent, and no answer shows", async () => {
    const server = household();
    await open(server);
    await press("Invoices");
    await routed.findByText("No files to show.");
    await press("Attach private receipt");
    let release!: () => void;
    server.docs.hold = new Promise<void>((r) => (release = r));
    await press(PROOF(LABEL.mine)); // its folder read is held

    await press("Back to Plans");
    await waitFor(() => expect(routed.queryByRole("header", { name: "Electricity" })).toBeNull());
    native.files = [pickedFile("Z29uZQ==")];
    await answer("Choose file");
    await act(async () => release());
    await act(async () => {});
    expect(native.picks).toBe(0);
    expect(server.writes()).toEqual([]);
    expect(server.documents()).toEqual([`GET /groups/${G}/documents/bill/${BILL}`, `GET /groups/${G}/documents/entry/${MINE}`]);
    expect(routed.queryByText("No files to show.")).toBeNull();
  });
});

describe("another account", () => {
  /** As plan-detail.test: the screen under the app's providers, with a way to sign another account in while it's open. */
  async function mount(server: Server) {
    const store = memoryStore();
    const tokens = (user: string) => ({ accessToken: fakeAccessToken(user), refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 3600 });
    await store.set("kitty.tokens", JSON.stringify(tokens("alice")));
    const client = fakeAuthClient();
    const auth: { current: ReturnType<typeof useAuth> | null } = { current: null };
    function Probe() {
      auth.current = useAuth();
      return null;
    }
    function SignedIn({ children }: { children: ReactNode }) {
      return useAuth().userKey ? <>{children}</> : null;
    }
    await render(
      <AuthProvider client={client} store={store}>
        <Probe />
        <LedgerProvider client={server.client}>
          <OfflineProvider>
            <SignedIn>
              <PlanDetail groupId={G} planId={BILL} groupName="17 Acacia Rd" />
            </SignedIn>
          </OfflineProvider>
        </LedgerProvider>
      </AuthProvider>,
    );
    return async (user: string) => {
      jest.mocked(client.login).mockResolvedValueOnce({ kind: "signedIn", tokens: tokens(user) });
      await act(async () => void (await auth.current!.login({ email: `${user}@example.com`, password: "pw" })));
    };
  }

  test("signing in as someone else while a folder is open or being read: none of it shows to them", async () => {
    const server = household();
    server.docs.docs = [doc({})];
    const switchTo = await mount(server);
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Invoices" }));
    await screen.findByText(`PNG · Only you · ${EXPIRES}`);
    let release!: () => void;
    server.docs.hold = new Promise<void>((r) => (release = r));
    await fireEvent.press(screen.getByRole("button", { name: PROOF(LABEL.mine) }));
    await fireEvent.press(screen.getByRole("button", { name: "Attach private receipt" }));

    await switchTo("bob");
    expect(await screen.findByRole("header", { name: "Electricity" })).toBeTruthy();
    native.files = [pickedFile("Ym9i")];
    await act(async () => alerts.answer("Choose file")); // the last account's question
    await act(async () => release());
    await act(async () => {});
    expect(screen.queryByText(/PNG/)).toBeNull();
    expect(screen.getByRole("button", { name: "Invoices" })).toBeTruthy();
    expect(screen.getByRole("button", { name: PROOF(LABEL.mine) })).toBeTruthy();
    expect(native.picks).toBe(0);
    expect(server.writes()).toEqual([]);
  });
});
