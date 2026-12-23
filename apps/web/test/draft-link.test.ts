import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/auth/token", () => ({ getAccessToken: async () => "tok-1" }));
vi.mock("@/lib/ledger", () => ({ getLedger: vi.fn(), problemCode: () => "unexpected" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
// The page's frame reads the signed-in user; here it's only its title and contents.
vi.mock("@/components/frame/PlainPage", async () => {
  const { createElement } = await import("react");
  return { PlainPage: ({ title, children }: { title: string; children: ReactNode }) => createElement("section", null, createElement("h1", null, title), children) };
});

const { finishDraft, getDraft } = await import("@/lib/ai");
const { getLedger } = await import("@/lib/ledger");
const { default: DraftLinkPage } = await import("@/app/d/[id]/page");

function respond(status: number, body: object | null) {
  const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchFn);
  return fetchFn;
}

describe("draft links", () => {
  beforeEach(() => {
    process.env.AI_URL = "http://ai.test/";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.AI_URL;
  });

  test("getDraft fetches the card as the signed-in person", async () => {
    const card = { intent: "expense", groupId: "g-flat", issues: [], members: [] };
    const fetchFn = respond(200, card);

    expect(await getDraft("abcDEF123_-xyz7890")).toEqual({ draft: card });

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe("http://ai.test/drafts/abcDEF123_-xyz7890");
    expect(init!.method ?? "GET").toBe("GET");
    expect(new Headers(init!.headers).get("authorization")).toBe("Bearer tok-1");
  });

  test("getDraft says the draft is gone on 404", async () => {
    respond(404, { code: "not_found" });
    expect(await getDraft("abcDEF123_-xyz7890")).toEqual({ error: "draft_gone" });
  });

  test("getDraft without the ai service is unavailable", async () => {
    delete process.env.AI_URL;
    expect(await getDraft("abcDEF123_-xyz7890")).toEqual({ error: "ai_unavailable" });
  });

  test("finishDraft deletes it with the token and ignores failures", async () => {
    const fetchFn = respond(204, null);
    await finishDraft("abcDEF123_-xyz7890");
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe("http://ai.test/drafts/abcDEF123_-xyz7890");
    expect(init!.method).toBe("DELETE");
    expect(new Headers(init!.headers).get("authorization")).toBe("Bearer tok-1");

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    await expect(finishDraft("abcDEF123_-xyz7890")).resolves.toBeUndefined();
  });
});

describe("reopening an assistant's planning draft", () => {
  const ID = "abcDEF123_-xyz7890";
  const G = "11111111-1111-4111-8111-111111111111";
  const ME = "c0000000-0000-4000-8000-000000000001";
  const LIST = "aaaaaaaa-0000-4000-8000-000000000002";
  const POT = "aaaaaaaa-0000-4000-8000-000000000001";
  const listPlan = { kind: "list", action: "add_item", planId: LIST, title: "Woolies", currency: null, amountMinor: null, dueOn: null, custody: null, item: { text: "rusks", quantity: 2 } };
  const potPlan = { kind: "pot", action: "contribute", planId: POT, title: "Holiday", currency: "ZAR", amountMinor: 50000, dueOn: null, custody: "holder", item: null };
  const planning = (plan: unknown, legacy: unknown = null) => ({
    intent: "planning", groupId: G, planningMemberId: ME, planning: legacy, plan, issues: [], members: [], groups: [{ id: G, name: "Flat 4B" }], parsed: null,
  });
  const open = async () => renderToStaticMarkup(await DraftLinkPage({ params: Promise.resolve({ id: ID }) })).replace(/\s+/g, " ");

  beforeEach(() => {
    process.env.AI_URL = "http://ai.test/";
    vi.mocked(getLedger).mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.AI_URL;
  });

  test("a list item opens on its card, to check and confirm: the link only reads the draft, and the ledger isn't touched", async () => {
    const fetchFn = respond(200, planning(listPlan));
    const shown = await open();
    expect(shown).toContain("Check and save");
    expect(shown).toContain("Nothing is saved until you check it and tap Confirm.");
    expect(shown).toContain("Add to list · Woolies · rusks ×2");
    expect(shown).toContain("Check and confirm");
    expect(fetchFn.mock.calls.map(([url, init]) => [String(url), init?.method ?? "GET"])).toEqual([[`http://ai.test/drafts/${ID}`, "GET"]]);
    expect(getLedger).not.toHaveBeenCalled();
  });

  test("a pot deposit opens with what it means for money held by the collector", async () => {
    respond(200, planning(potPlan));
    const shown = await open();
    expect(shown).toMatch(/Add to pot · Holiday · R\s500,00/);
    expect(shown).toContain("Record only money you actually gave the collector.");
  });

  test("a revoked member's link says the draft is gone, with nothing from it", async () => {
    respond(404, { code: "not_found" });
    const shown = await open();
    expect(shown).toContain("This draft has expired or was already used.");
    expect(shown).not.toContain("Woolies");
  });

  test.each([
    ["a malformed plan", planning({ ...listPlan, planId: "../../groups" })],
    ["a plan with money it can't have", planning({ ...listPlan, amountMinor: 100, currency: "ZAR" })],
    ["a reply that isn't a card", { hello: "rusks" }],
  ])("%s opens nothing, and shows none of it", async (_, body) => {
    respond(200, body);
    const shown = await open();
    expect(shown).toContain("Couldn&#x27;t open this draft");
    expect(shown).toContain("This plan draft can&#x27;t be used.");
    expect(shown).not.toContain("rusks");
    expect(shown).not.toContain("Check and confirm");
  });

  test("an older service's card keeps Review in Planning", async () => {
    const legacy = planning(undefined, { kind: "bill", title: "Water", amountMinor: 35000, currency: "ZAR", dueOn: null, itemId: null });
    delete (legacy as { plan?: unknown }).plan;
    respond(200, legacy);
    const shown = await open();
    expect(shown).toContain("Review in Planning");
    expect(shown).toContain("Nothing is saved until you tap Save.");
  });
});
