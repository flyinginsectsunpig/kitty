import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import DraftLinkPage, { generateMetadata as draftMetadata } from "@/app/d/[id]/page";
import * as groups from "@/app/groups/actions";
import * as planning from "@/app/groups/[id]/(group)/planning/actions";
import * as group from "@/app/groups/[id]/actions";
import * as redirecting from "@/app/groups/[id]/redirecting";
import * as roulette from "@/app/groups/[id]/roulette/actions";
import * as host from "@/app/groups/[id]/table/actions";
import * as scans from "@/app/groups/[id]/table/scan-actions";
import InvitePage, { generateMetadata as inviteMetadata } from "@/app/invite/[token]/page";
import NotFound from "@/app/not-found";
import OpenPage from "@/app/open/page";
import Home from "@/app/page";
import * as plainEntry from "@/app/plain-entry/actions";
import * as plans from "@/app/plans/actions";
import * as bills from "@/app/plans/bill-actions";
import * as lists from "@/app/plans/list-actions";
import * as money from "@/app/plans/money-actions";
import PrivacyPage from "@/app/privacy/page";
import * as notifications from "@/app/settings/notifications/actions";
import SignInPage from "@/app/sign-in/page";
import SupportPage from "@/app/support/page";
import * as table from "@/app/t/[sessionId]/actions";
import TablePage from "@/app/t/[sessionId]/page";
import TermsPage from "@/app/terms/page";
import { GET as readDocument } from "@/app/web-api/groups/[id]/documents/[kind]/[parent]/[[...action]]/route";
import { getAccessToken, getTableAccessToken } from "@/auth/token";
import { companionRoute, sharedLink } from "@/lib/companion";
import { localDay } from "@/lib/plan-feed";
import { listenTokenFor, loadTable } from "@/lib/table";
import proxy, { config } from "@/proxy";

const site = vi.hoisted(() => ({
  agent: "",
  jar: new Map<string, string>(),
  setCookie: vi.fn(),
  /** The session cookie, as Auth.js reads it. */
  jwt: vi.fn(),
  session: vi.fn(),
  refresh: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next-auth/jwt", () => ({ getToken: site.jwt }));
vi.mock("@/auth/config", () => ({ auth: (handler?: unknown) => (handler ? site.refresh : site.session()), signIn: site.signIn }));
vi.mock("@/auth/sign-out", () => ({ signOutEverywhere: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": site.agent }),
  cookies: async () => ({
    get: (name: string) => (site.jar.has(name) ? { name, value: site.jar.get(name) } : undefined),
    set: site.setCookie,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("not-found"); },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/hooks/useTableSession", () => ({ useTableSession: (session: unknown) => ({ session, closed: null, apply: () => {} }) }));

const G = "11111111-1111-4111-8111-111111111111";
const S = "22222222-2222-4222-8222-222222222222";
const M = "33333333-3333-4333-8333-333333333333";
const P = "44444444-4444-4444-8444-444444444444";
const X = "55555555-5555-4555-8555-555555555555";
const INVITE = "Inv1te_token-that-is-private";
const DRAFT = "Dr4ft_id-that-is-private";
const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36";
const LAPTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";

type Sent = { method: string; url: string; auth: string | null };
let sent: Sent[];
/** What the ledger answers, by method and path; anything else isn't found. */
let answers: Record<string, unknown>;

const full = () => vi.stubEnv("KITTY_WEB_UI", "full");
const signedIn = () => {
  site.jwt.mockResolvedValue({ accessToken: "member-token", expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  site.session.mockResolvedValue({ user: { name: "Thandi", email: "thandi@kitty.test" } });
};

beforeEach(() => {
  vi.stubEnv("KITTY_WEB_UI", undefined);
  vi.stubEnv("AUTH_URL", "https://kitty.test");
  vi.stubEnv("AUTH_SECRET", "test-secret");
  vi.stubEnv("AUTH_KEYCLOAK_ISSUER", "https://keycloak.test/realms/kitty");
  vi.stubEnv("AUTH_KEYCLOAK_ID", "kitty-web");
  vi.stubEnv("AUTH_KEYCLOAK_SECRET", "test-client-secret");
  vi.stubEnv("LEDGER_URL", "https://ledger.test");
  vi.stubEnv("LEDGER_PUBLIC_URL", undefined);
  vi.stubEnv("AI_URL", "https://ai.test");
  site.agent = PIXEL;
  site.jar.clear();
  site.setCookie.mockReset();
  site.jwt.mockReset().mockResolvedValue(null);
  site.session.mockReset().mockResolvedValue(null);
  site.refresh.mockReset().mockImplementation(async () => new Response(null, { headers: { "x-session": "refreshed" } }));
  site.signIn.mockReset();
  sent = [];
  answers = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({ method: request.method, url: request.url, auth: request.headers.get("Authorization") });
    const answer = answers[`${request.method} ${new URL(request.url).pathname}`];
    return answer === undefined ? Response.json({ code: "not_found" }, { status: 404 }) : Response.json(answer);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A page as the server sends it, with its async parts done. */
const draw = async (node: ReactNode) => new Response(await renderToReadableStream(node)).text();
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
function words(markup: string): string {
  const text: string[] = [];
  function visit(node: DefaultTreeAdapterMap["node"]) {
    if ("tagName" in node && node.tagName === "script") return;
    if ("value" in node) text.push(node.value);
    if ("tagName" in node) text.push(" ");
    if ("childNodes" in node) node.childNodes.forEach(visit);
    if ("tagName" in node) text.push(" ");
  }
  visit(parseFragment(markup));
  return text.join("").replace(/\s+/g, " ").trim();
}
const title = (markup: string) => words(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(markup)?.[1] ?? "");
const links = (markup: string) => Object.fromEntries([...markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => [words(m[2]!), decode(/href="([^"]*)"/.exec(m[1]!)?.[1] ?? "")]));
const search = <T extends object>(value: T) => Promise.resolve(value);

describe("which addresses are served", () => {
  test.each([
    "/", "/open", "/sign-in", "/privacy", "/terms", "/support", "/wrapped/card", "/.well-known/assetlinks.json",
    `/invite/${INVITE}`, `/d/${DRAFT}`, "/_next/data/x.json", "/privacy/",
  ])("%s is public", (path) => {
    expect(companionRoute("GET", path)).toEqual({ kind: "public" });
    expect(companionRoute("HEAD", path)).toEqual({ kind: "public" });
  });

  test.each([`/t/${S}/state`, `/t/${S}/listen-token`])("%s cannot renew a signed-out session", (path) => {
    expect(companionRoute("GET", path)).toEqual({ kind: "tableRequest" });
  });

  test.each([`/t/${S}`, `/t/${S}/`])("%s has its session refreshed", (path) => {
    expect(companionRoute("GET", path)).toEqual({ kind: "session" });
  });

  test.each([
    ["/groups", "/open"], [`/groups/${G}`, `/open?group=${G}`], [`/groups/${G}/settle`, `/open?group=${G}`], ["/groups/new", "/open"],
    ["/groups/https:%2F%2Fevil.test", "/open"], ["/plans", "/"], ["/plans/new", "/"], ["/settings/notifications", "/"],
  ])("the old %s goes to %s", (path, to) => {
    expect(companionRoute("GET", path)).toEqual({ kind: "redirect", to });
  });

  test.each([
    "/groupsx", "/planning", "/dev/table", "/t", "/t/not-a-table", `/t/${S}/host`, "/invite/short", `/invite/${INVITE}/more`, "/d/short", "/privacy/edit",
    "/a-page-added-later",
  ])("%s isn't there", (path) => {
    expect(companionRoute("GET", path)).toEqual({ kind: "missing" });
  });

  test.each(["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"])("members' documents are refused for %s", (method) => {
    expect(companionRoute(method, `/web-api/groups/${G}/documents/payment/${P}`)).toEqual({ kind: "refuse", status: 403 });
  });

  test("a POST, which is how a server action arrives, only gets to a table, its failed sign-in and the share card", () => {
    for (const path of [`/t/${S}`, "/sign-in", "/wrapped/card"]) expect(companionRoute("POST", path).kind).not.toBe("refuse");
    for (const path of ["/", "/open", "/privacy", "/support", `/invite/${INVITE}`, `/d/${DRAFT}`, "/groups", `/groups/${G}`, "/plans", `/t/${S}/state`, "/nowhere"])
      expect(companionRoute("POST", path)).toEqual({ kind: "refuse", status: 405 });
    for (const method of ["PUT", "PATCH", "DELETE"]) expect(companionRoute(method, `/t/${S}`)).toEqual({ kind: "refuse", status: 405 });
  });
});

describe("the proxy", () => {
  const ask = async (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    (await proxy(new NextRequest(`https://kitty.test${path}`, init), {} as never)) as Response;

  test("public pages go through without anyone's session being looked at", async () => {
    const response = await ask(`/invite/${INVITE}`);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(site.refresh).not.toHaveBeenCalled();
  });

  test("only the initial table page renews the session", async () => {
    expect((await ask(`/t/${S}?g=${G}`)).headers.get("x-session")).toBe("refreshed");
    expect((await ask(`/t/${S}?g=${G}`, { method: "POST", headers: { "Next-Action": "abc" } })).headers.get("x-session")).toBeNull();
    expect((await ask(`/t/${S}/state`)).headers.get("x-session")).toBeNull();
    expect((await ask(`/t/${S}/listen-token`)).headers.get("x-session")).toBeNull();
  });

  test("an old page goes to the app's page on this site, without what was in its query", async () => {
    const response = await ask(`/groups/${G}/members?invite=${INVITE}`, { headers: { host: "evil.test" } });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`https://kitty.test/open?group=${G}`);
  });

  test("a forged action on a public page is refused before any page runs", async () => {
    for (const path of ["/", "/open", `/invite/${INVITE}`, `/groups/${G}`]) {
      const response = await ask(path, { method: "POST", headers: { "Next-Action": "abc" } });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
      expect(await response.json()).toEqual({ code: "web_retired" });
    }
    expect(site.refresh).not.toHaveBeenCalled();
  });

  test("members' documents are refused and never kept", async () => {
    const response = await ask(`/web-api/groups/${G}/documents/payment/${P}`, { headers: { "X-Kitty-Documents": "1" } });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("anything else is the 404 page, with nothing of the address passed on", async () => {
    const response = await ask("/dev/table?secret=1");
    expect(response.headers.get("x-middleware-rewrite")).toBe("https://kitty.test/_retired");
  });

  test("the full website has every address and action back", async () => {
    full();
    for (const [path, method] of [["/groups", "GET"], ["/plans", "GET"], ["/", "POST"], [`/groups/${G}`, "POST"], [`/web-api/groups/${G}/documents/payment/${P}`, "DELETE"]] as const)
      expect((await ask(path, { method })).headers.get("x-session")).toBe("refreshed");
  });

  test("only exactly \"full\" is the full website", async () => {
    for (const value of ["", "Full", "true", "1", "companion"]) {
      vi.stubEnv("KITTY_WEB_UI", value);
      expect((await ask("/plans")).status).toBe(307);
    }
  });

  test("it sees every address but Auth.js's own and built files", () => {
    const seen = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ["/", "/groups", "/web-api/x", "/api/other", "/_retired"]) expect(seen.test(path), path).toBe(true);
    for (const path of ["/api/auth/callback/keycloak", "/_next/static/a.js"]) expect(seen.test(path), path).toBe(false);
  });
});

describe("a member's token", () => {
  test("is there for a table and for nothing retired", async () => {
    signedIn();
    expect(await getAccessToken()).toBeNull();
    expect(site.jwt).not.toHaveBeenCalled();
    expect(await getTableAccessToken()).toBe("member-token");
  });

  test("is there for everything on the full website", async () => {
    full();
    signedIn();
    expect(await getAccessToken()).toBe("member-token");
  });
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ idempotencyKey: X, ...fields })) data.set(name, value);
  return data;
};
const today = localDay(new Date());
const where = { groupId: G, planId: P };
const ticket = { operationId: X, ...where, version: 1, today };
const bill = { kind: "bill", action: "create", planId: null, title: "Water", currency: "ZAR", amountMinor: 35000, dueOn: null, custody: null, item: null };
const start = {
  kind: "pot", title: "Holiday", category: "", amount: "", ask: "", date: "", period: "monthly", endsOn: "", monthly: false, estimated: false,
  group: G, groupName: "", groupKind: "casual", currency: "ZAR",
};
const contribution = { kind: "contribute", amount: "10", paidAs: "mine", shares: {} };
const shop = { amount: "10", paidAs: "household", budgetId: null, shares: {}, tickedIds: [X] };
const card = { groupId: G, issues: [], members: [{ id: M, displayName: "Thandi" }], groups: [], parsed: {} };

type Calls<T> = { [Name in keyof T]: () => Promise<unknown> };
/** Every retired action, called as its page would. The types and the test below both fail if one is left out. */
const RETIRED = {
  "app/groups/actions.ts": [groups, {
    createGroup: () => groups.createGroup(form({ groupId: G, name: "Flat 4B", baseCurrency: "ZAR", kind: "casual" })),
    acceptInvite: () => groups.acceptInvite(form({ token: INVITE })),
  } satisfies Calls<typeof groups>],
  "app/groups/[id]/actions.ts": [group, {
    fetchRate: () => group.fetchRate(G, "EUR", today),
    saveExpense: () => group.saveExpense(form({ groupId: G, payload: '{"version":null}' })),
    saveRecurring: () => group.saveRecurring(form({ groupId: G, payload: '{"version":null}' })),
    changeRecurring: () => group.changeRecurring(form({ groupId: G, scheduleId: X, op: "pause" })),
    deleteExpense: () => group.deleteExpense(form({ groupId: G, expenseId: X })),
    addPlaceholder: () => group.addPlaceholder(form({ groupId: G, displayName: "Sipho" })),
    createInvite: () => group.createInvite(form({ groupId: G })),
    updateMyDetails: () => group.updateMyDetails(form({ groupId: G, memberId: M })),
    recordSettlement: () => group.recordSettlement(form({ groupId: G, settlementId: X, fromMemberId: M, toMemberId: P, currency: "ZAR", amountMinor: "100" })),
    deleteSettlement: () => group.deleteSettlement(form({ groupId: G, settlementId: X })),
    remindMember: () => group.remindMember(form({ groupId: G, memberId: M })),
    moreExpenses: () => group.moreExpenses(G, "next", null),
  } satisfies Calls<typeof group>],
  "app/groups/[id]/redirecting.ts": [redirecting, {
    addPlaceholderThenGo: () => redirecting.addPlaceholderThenGo(form({ groupId: G, displayName: "Sipho" })),
    createInviteThenGo: () => redirecting.createInviteThenGo(form({ groupId: G })),
    updateMyDetailsThenGo: () => redirecting.updateMyDetailsThenGo(form({ groupId: G, memberId: M })),
  } satisfies Calls<typeof redirecting>],
  "app/groups/[id]/roulette/actions.ts": [roulette, {
    previewSpin: () => roulette.previewSpin(G, "equal", [M]),
    spin: () => roulette.spin(G, { id: X, mode: "equal", memberIds: [M], expectedTickets: [] }, X),
  } satisfies Calls<typeof roulette>],
  "app/groups/[id]/table/actions.ts": [host, {
    createTableSession: () => host.createTableSession(form({ groupId: G, sessionId: S, payerMemberId: M, title: "Dinner", currency: "ZAR" })),
    saveItems: () => host.saveItems(G, S, []),
    saveTip: () => host.saveTip(G, S, 100),
    transition: () => host.transition(G, S, "lock"),
    mapGuest: () => host.mapGuest(G, S, X, null, null),
    confirmTable: () => host.confirmTable(G, S, 1),
  } satisfies Calls<typeof host>],
  "app/groups/[id]/table/scan-actions.ts": [scans, {
    startScan: () => scans.startScan(G, S, "image/jpeg"),
    confirmScan: () => scans.confirmScan(G, S, X),
    applyScan: () => scans.applyScan(G, S, X),
  } satisfies Calls<typeof scans>],
  "app/groups/[id]/(group)/planning/actions.ts": [planning, {
    updatePlan: () => planning.updatePlan(G, "2026-12", 1),
    switchGroupKind: () => planning.switchGroupKind(G, "household"),
  } satisfies Calls<typeof planning>],
  "app/plain-entry/actions.ts": [plainEntry, {
    readSentence: () => plainEntry.readSentence("dinner 300"),
    askQuestion: () => plainEntry.askQuestion([{ role: "person", text: "What do I owe?" }]),
    finishDraftAction: () => plainEntry.finishDraftAction(DRAFT),
    rematchGroup: () => plainEntry.rematchGroup({}, G),
    saveDraft: () =>
      plainEntry.saveDraft({
        ...card, intent: "expense",
        expense: { description: "Dinner", category: "food", currency: "ZAR", amountMinor: 30000, occurredOn: today, payerMemberId: M, split: "equal", participants: [{ memberId: M, name: "me", amountMinor: null }] },
      }, X),
    reviewPlanDraftAction: () => plainEntry.reviewPlanDraftAction({ ...card, intent: "planning", planningMemberId: M, plan: bill }),
    confirmPlanDraftAction: () => plainEntry.confirmPlanDraftAction({ groupId: G, memberId: M, operationId: X, version: 1, card: bill }, false),
    sendReminder: () => plainEntry.sendReminder(G, M, X),
    openItems: () => plainEntry.openItems(G, M, P),
    savePayment: () =>
      plainEntry.savePayment({
        ...card, intent: "payment",
        payment: { fromMemberId: M, toMemberId: P, currency: "ZAR", amountMinor: 100, statedAmountMinor: null, openItems: [], covers: [{ expenseId: X, amountMinor: 100 }] },
      }, X),
  } satisfies Calls<typeof plainEntry>],
  "app/plans/actions.ts": [plans, {
    reviewStart: () => plans.reviewStart({ form: start }),
    confirmStart: () => plans.confirmStart({ form: start, ticket: { ...where, version: 1, currency: "ZAR", today }, attempt: 0 }),
  } satisfies Calls<typeof plans>],
  "app/plans/money-actions.ts": [money, {
    reviewPlanAction: () => money.reviewPlanAction({ ...where, draft: contribution }),
    confirmPlanAction: () =>
      money.confirmPlanAction({
        ...where, draft: contribution, retry: false,
        ticket: { ...ticket, request: { kind: "contribute", body: { version: 1, amountMinor: 1000, date: today, note: null } } },
      }),
  } satisfies Calls<typeof money>],
  "app/plans/bill-actions.ts": [bills, {
    reviewBillAction: () => bills.reviewBillAction({ ...where, draft: { kind: "finalise", total: "10" } }),
    confirmBillAction: () =>
      bills.confirmBillAction({
        ...where, draft: { kind: "finalise", total: "10" }, retry: false,
        ticket: { operationId: X, ...where, request: { action: "finalise", version: 1, month: "2026-12", amountMinor: 1000, claimant: null } },
      }),
  } satisfies Calls<typeof bills>],
  "app/plans/list-actions.ts": [lists, {
    readListItems: () => lists.readListItems(where),
    tickListItem: () => lists.tickListItem({ ...where, itemId: X, ticked: true, ticket: { operationId: X, seen: 1 } }),
    addListItem: () => lists.addListItem({ ...where, draft: { text: "Milk", quantity: "", price: "" }, ticket: { operationId: X, seen: 1 } }),
    reviewListCheckout: () => lists.reviewListCheckout({ ...where, draft: shop }),
    confirmListCheckout: () =>
      lists.confirmListCheckout({
        ...where, draft: shop, retry: false,
        ticket: { ...ticket, request: { version: 1, mode: "household", amountMinor: 1000, date: today, tickedIds: [X], budgetId: null, potId: null, weights: null, note: null } },
      }),
  } satisfies Calls<typeof lists>],
  "app/settings/notifications/actions.ts": [notifications, {
    saveNotifications: () => notifications.saveNotifications(form({})),
  } satisfies Calls<typeof notifications>],
} as const;

const actions = Object.entries(RETIRED).flatMap(([file, [, calls]]) => Object.entries(calls).map(([name, call]) => [`${file} ${name}`, call] as const));

describe("retired actions, reached by a signed-in member however they managed it", () => {
  beforeEach(signedIn);

  test("every action in every retired file is here", () => {
    for (const [file, [module, calls]] of Object.entries(RETIRED)) expect(Object.keys(calls).sort(), file).toEqual(Object.keys(module).sort());
  });

  test.each(actions)("%s asks nothing of the ledger or the ai service", async (_, call) => {
    await call().catch(() => {});
    expect(sent).toEqual([]);
    expect(site.jwt).not.toHaveBeenCalled();
  });

  test.each(actions)("%s works as the member on the full website", async (_, call) => {
    full();
    await call().catch(() => {});
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent.map((s) => s.auth))).toEqual(new Set(["Bearer member-token"]));
  });

  test("a document has no token to be read with, even past the proxy", async () => {
    const read = () =>
      readDocument(new Request("https://kitty.test", { headers: { "X-Kitty-Documents": "1" } }), { params: Promise.resolve({ id: G, kind: "payment", parent: P }) });
    expect((await read()).status).toBe(401);
    expect(sent).toEqual([]);
    full();
    await read();
    expect(sent).toHaveLength(1);
  });
});

describe("nothing new gets past the boundary unnoticed", () => {
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => f.replaceAll("\\", "/"));
  const having = (what: RegExp) => files.filter((f) => what.test(readFileSync(`${src}/${f}`, "utf8"))).sort();

  test("server actions: a new file belongs in RETIRED above, or here with a reason", () => {
    const kept = [
      "app/page.tsx", // the old front page's sign-in: it only starts Keycloak's
      "app/t/[sessionId]/actions.ts", // the table
      "auth/sign-out.ts", // ends the caller's own session
    ];
    expect(having(/["']use server["']/)).toEqual([...Object.keys(RETIRED), ...kept].sort());
  });

  test("only these read the session's token or know where the ledger and the ai service are", () => {
    const documents = "app/web-api/groups/[id]/documents/[kind]/[parent]/[[...action]]/route.ts";
    expect(having(/\bgetToken\(/)).toEqual(["auth/sign-out.ts", "auth/token.ts"]);
    expect(having(/\bgetTableAccessToken\b/)).toEqual(["auth/token.ts", "lib/table.ts"]);
    expect(having(/\bLEDGER_URL\b/)).toEqual([documents, "lib/ledger.ts", "lib/table.ts"].sort());
    expect(having(/\bAI_URL\b/)).toEqual(["lib/ai.ts"]);
  });
});

const dinner = {
  id: S, title: "Dinner", currency: "ZAR", status: "open", version: 1, payerMemberId: M, payerDisplayName: "Megan", expenseId: null,
  viewer: { kind: "guest", id: X }, items: [{ id: P, description: "Salad", quantity: 1, lineTotalMinor: 11000, claimants: [] }],
  charges: [], guests: [], preview: [], scan: null,
};
const AS_MEMBER = `/groups/${G}/table-sessions/${S}`;
const AS_GUEST = `/guest/table-sessions/${S}`;

describe("a table", () => {
  const show = async (query: { g?: string; error?: string } = { g: G }) => draw(await TablePage({ params: search({ sessionId: S }), searchParams: search(query) }));

  test("someone new is offered a guest's place first, and a member's sign-in, without the ledger being asked", async () => {
    const markup = await show();
    expect(title(markup)).toBe("Join the table");
    expect(words(markup)).toContain("Your name Join as a guest In this group already? Sign in");
    expect(sent).toEqual([]);
  });

  test("a link without its group has only the guest's place", async () => {
    expect(words(await show({}))).not.toContain("Sign in");
  });

  test("joining needs only a name, and keeps the guest's token in a cookie for that table alone", async () => {
    answers[`POST /table-sessions/${S}/join`] = { guestToken: "guest-token", expiresAt: "2026-12-31T22:00:00Z" };
    await expect(table.joinTable(form({ sessionId: S, groupId: G, displayName: "Zoe" }))).rejects.toThrow(`redirect:/t/${S}?g=${G}`);
    expect(sent).toEqual([{ method: "POST", url: `https://ledger.test/table-sessions/${S}/join`, auth: null }]);
    expect(site.setCookie).toHaveBeenCalledWith(`kitty_guest_${S}`, "guest-token", expect.objectContaining({ httpOnly: true, secure: true, path: `/t/${S}` }));
  });

  test("a guest sees the bill, claims from it and listens to it, only ever as that guest", async () => {
    site.jar.set(`kitty_guest_${S}`, "guest-token");
    answers[`GET ${AS_GUEST}`] = dinner;
    answers[`PUT ${AS_GUEST}/items/${P}/claim`] = dinner;
    answers[`GET ${AS_GUEST}/listen-token`] = { token: "listen-1" };

    const markup = await show();
    expect(title(markup)).toBe("Dinner");
    expect(words(markup)).toContain("Salad");
    expect(await table.toggleClaim(S, null, P, true)).toEqual({ session: dinner, error: null });
    expect(await listenTokenFor(S, null)).toBe("listen-1");
    expect(new Set(sent.map((s) => s.auth))).toEqual(new Set(["Guest guest-token"]));
  });

  test("a member signed in here claims as themselves, and can sign out", async () => {
    signedIn();
    answers[`GET ${AS_MEMBER}`] = { ...dinner, viewer: { kind: "member", id: M } };
    const markup = await show();
    expect(words(markup)).toContain("Claiming as Thandi. Sign out");
    expect(markup).not.toContain("Your account");
    expect(sent).toEqual([{ method: "GET", url: `https://ledger.test${AS_MEMBER}`, auth: "Bearer member-token" }]);
  });

  test("someone signed in who isn't in the group is told so, and can still be a guest", async () => {
    signedIn();
    const markup = words(await show());
    expect(markup).toContain("Thandi can't open this bill as a member of its group. You can still join as a guest.");
    expect(markup).toContain("Join as a guest");

    site.jar.set(`kitty_guest_${S}`, "guest-token");
    answers[`GET ${AS_GUEST}`] = dinner;
    expect(await loadTable(S, G)).toMatchObject({ status: "ok", access: "guest" });
  });

  test("a guest whose bill is over is told so", async () => {
    site.jar.set(`kitty_guest_${S}`, "guest-token");
    expect(title(await show())).toBe("This bill is closed");
  });

  test("signing in comes back to the table it was for, and nowhere else", async () => {
    await table.signInAtTable(form({ sessionId: S, groupId: G }));
    expect(site.signIn).toHaveBeenCalledExactlyOnceWith("keycloak", { redirectTo: `/t/${S}?g=${G}` });
    for (const bad of [{ sessionId: "//evil.test", groupId: G }, { sessionId: S, groupId: "x&next=//evil.test" }])
      await expect(table.signInAtTable(form(bad))).rejects.toThrow(/^redirect:\/$/);
    expect(site.signIn).toHaveBeenCalledOnce();
  });

  test("a sign-in that didn't finish offers another go and the way back", async () => {
    site.jar.set("__Secure-authjs.callback-url", `https://kitty.test/t/${S}?g=${G}`);
    const markup = await draw(await SignInPage());
    expect(title(markup)).toBe("You're not signed in");
    expect(words(markup)).toContain("Try again");
    expect(links(markup)["Back to the table"]).toBe(`/t/${S}?g=${G}`);
  });

  test("with no table to go back to it sends no one anywhere", async () => {
    for (const kept of [undefined, "https://kitty.test/groups", "https://kitty.test//evil.test", "nonsense:"]) {
      if (kept) site.jar.set("authjs.callback-url", kept);
      const markup = words(await draw(await SignInPage()));
      expect(markup).toContain("scan its QR code again");
      expect(markup).not.toContain("Try again");
    }
  });
});

describe("the public pages", () => {
  const RELEASES = "https://github.com/flyinginsectsunpig/kitty/releases";
  const shared = (path: string) => `intent://kitty.test${path}#Intent;scheme=https;package=za.kitty.app;S.browser_fallback_url=${encodeURIComponent(`https://kitty.test${path}?app=missing`)};end`;
  const home = async (next?: string) => draw(await Home({ searchParams: search({ next }) }));
  const invite = async (query: { app?: string } = {}) => draw(await InvitePage({ params: search({ token: INVITE }), searchParams: search(query) }));
  const draft = async (query: { app?: string } = {}) => draw(await DraftLinkPage({ params: search({ id: DRAFT }), searchParams: search(query) }));
  const open = async (query: { group?: string; app?: string }) => draw(await OpenPage({ searchParams: search(query) }));

  // Whoever is signed in, these pages neither look nor ask.
  beforeEach(signedIn);
  afterEach(() => {
    expect(sent).toEqual([]);
    expect(site.jwt).not.toHaveBeenCalled();
  });

  test("the front page opens the app, says where to get it, and offers no sign-in", async () => {
    const markup = await home();
    expect(title(markup)).toBe("Split costs, not friendships.");
    expect(links(markup)).toMatchObject({
      "Open Kitty": `intent://groups#Intent;scheme=kitty;package=za.kitty.app;S.browser_fallback_url=${encodeURIComponent("https://kitty.test/open?app=missing")};end`,
      "Kitty's releases page": RELEASES,
      Privacy: "/privacy", Terms: "/terms", Support: "/support",
    });
    expect(words(markup)).not.toMatch(/sign in|create an account/i);
  });

  test("away from an Android phone there's no button that can't work", async () => {
    site.agent = LAPTOP;
    const markup = await home();
    expect(links(markup)).not.toHaveProperty("Open Kitty");
    expect(words(markup)).toContain("Open this page on an Android phone");
  });

  test("an old sign-in address goes on to what it was for, and to nothing else", async () => {
    await expect(home(`/invite/${INVITE}`)).rejects.toThrow(`redirect:/invite/${INVITE}`);
    await expect(home(`/t/${S}?g=${G}&x=1`)).rejects.toThrow(`redirect:/t/${S}?g=${G}`);
    for (const next of ["/groups", "//evil.test", "https://evil.test/invite/" + INVITE, "/invite/short"]) {
      expect(sharedLink(next)).toBeNull();
      expect(title(await home(next))).toBe("Split costs, not friendships.");
    }
  });

  test.each([
    ["an invite", invite, `/invite/${INVITE}`, "You're invited to a group"],
    ["a draft", draft, `/d/${DRAFT}`, "Your draft is ready"],
  ])("%s goes to Kitty by its own address, never through a scheme another app could claim", async (_, page, path, heading) => {
    const markup = await page();
    expect(title(markup)).toBe(heading);
    expect(links(markup)["Open Kitty"]).toBe(shared(path));
    expect(markup).not.toMatch(/kitty:\/\/|scheme=kitty/);
    expect(words(markup)).toContain("Copy link");
    expect(links(markup)["Kitty's releases page"]).toBe(RELEASES);
    expect(words(markup)).not.toContain("Kitty didn't open");

    const back = words(await page({ app: "missing" }));
    expect(back).toContain("Kitty didn't open. It may not be on this phone yet.");
    expect(back).toContain("Get Kitty, then come back");
  });

  test("an invite's or a draft's address is kept from other sites and search engines", () => {
    for (const metadata of [inviteMetadata(), draftMetadata()]) expect(metadata).toMatchObject({ referrer: "no-referrer", robots: { index: false } });
    full();
    expect([inviteMetadata(), draftMetadata()]).toEqual([{}, {}]);
  });

  test("a group opens in the app at that group", async () => {
    const markup = await open({ group: G });
    expect(title(markup)).toBe("This group is in the app");
    expect(links(markup)["Open Kitty"]).toMatch(new RegExp(`^intent://groups/${G}#Intent;scheme=kitty;package=za\\.kitty\\.app;`));
    expect(title(await open({ group: '"><script>' }))).toBe("Your groups are in the app");
  });

  test.each([["Privacy", PrivacyPage], ["Terms", TermsPage], ["Support", SupportPage]])("%s has its page, with no address nobody reads", async (heading, Page) => {
    const markup = await draw(<Page />);
    expect(title(markup)).toBe(heading);
    expect(markup).not.toContain("mailto:");
  });

  test("a page that isn't there shows no account menu to someone signed in", async () => {
    expect(await draw(await NotFound())).not.toContain("Your account");
  });
});

test("the full website asks for a sign-in at an invite and a draft, as it did", async () => {
  full();
  await expect(InvitePage({ params: search({ token: INVITE }), searchParams: search({}) })).rejects.toThrow(`redirect:/?next=${encodeURIComponent(`/invite/${INVITE}`)}`);
  await expect(DraftLinkPage({ params: search({ id: DRAFT }) })).rejects.toThrow(`redirect:/?next=${encodeURIComponent(`/d/${DRAFT}`)}`);
  await expect(OpenPage({ searchParams: search({ group: G }) })).rejects.toThrow(`redirect:/groups/${G}`);
  await expect(SignInPage()).rejects.toThrow("redirect:/");
});
