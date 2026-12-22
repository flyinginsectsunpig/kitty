import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { switchGroupKind } from "@/app/groups/[id]/(group)/planning/actions";
import { createGroup } from "@/app/groups/actions";
import GroupsPage from "@/app/groups/page";
import { GroupKindPicker } from "@/components/group/GroupKindPicker";

const { get, patch, post, redirect } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  // Like Next's: it throws, so nothing after it runs.
  redirect: vi.fn((url: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/ledger", () => ({
  getLedger: async () => ({ GET: get, PATCH: patch, POST: post }),
  problemCode: (error?: { code?: string }) => error?.code ?? "unexpected",
  unwrap: (result: { data?: unknown }) => result.data,
}));
// The list page's frame and links, as plain markup.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, className, children }: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href, className }, children) };
});
vi.mock("@/components/frame/PlainPage", async () => {
  const { createElement } = await import("react");
  return { PlainPage: ({ title, children }: { title: string; children?: ReactNode }) => createElement("main", null, createElement("h1", null, title), children) };
});
vi.mock("@/components/PlainEntry", () => ({ PlainEntry: () => null }));

const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const radios = (markup: string) =>
  [...markup.matchAll(/<input\b[^>]*>/g)].map(([tag]) => ({
    type: /type="([^"]*)"/.exec(tag)?.[1],
    name: /name="([^"]*)"/.exec(tag)?.[1],
    value: /value="([^"]*)"/.exec(tag)?.[1],
    checked: / checked=""/.test(tag),
  }));
const CASUAL = "Expenses come first, and costs split equally.";
const HOUSEHOLD = "Plans come first, and costs split by shares, with everyone's share shown before anything is confirmed.";

describe("the kind picker", () => {
  test("offers Table then Fridge as one radio group sent as kind, with Casual picked", () => {
    const markup = renderToStaticMarkup(<GroupKindPicker />);
    expect(radios(markup)).toEqual([
      { type: "radio", name: "kind", value: "casual", checked: true },
      { type: "radio", name: "kind", value: "household", checked: false },
    ]);
    expect(words(markup)).toMatch(/^Kind of group Table Casual Fridge Household /);
  });

  test("says what the picked kind means, and only that", () => {
    const casual = words(renderToStaticMarkup(<GroupKindPicker />));
    expect(casual).toContain(CASUAL);
    expect(casual).not.toContain(HOUSEHOLD);
    const household = renderToStaticMarkup(<GroupKindPicker defaultValue="household" />);
    expect(radios(household).map((r) => r.checked)).toEqual([false, true]);
    expect(words(household)).toContain(HOUSEHOLD);
    expect(words(household)).not.toContain(CASUAL);
  });

  test("the group is described by that line", () => {
    const markup = renderToStaticMarkup(<GroupKindPicker />);
    const about = /<fieldset aria-describedby="([^"]+)"/.exec(markup)?.[1];
    expect(about).toBeTruthy();
    expect(markup).toContain(`<p id="${about}" aria-live="polite"`);
  });

  test("the scenes are drawings hidden from screen readers, and keyboard focus shows on the tile", () => {
    const markup = renderToStaticMarkup(<GroupKindPicker />);
    expect(markup.match(/aria-hidden="true"/g)).toHaveLength(2);
    expect(markup).not.toMatch(/<img|<svg|url\(/);
    for (const [tag] of markup.matchAll(/<input\b[^>]*>/g)) expect(tag).toContain('class="peer sr-only"');
    expect(markup.match(/peer-focus-visible:ring-2/g)).toHaveLength(2);
  });
});

const form = (fields: Record<string, string | Blob> = {}) => {
  const data = new FormData();
  for (const [k, v] of Object.entries({ groupId: "g1", idempotencyKey: "k1", name: "Flat 4B", baseCurrency: "ZAR", ...fields })) data.set(k, v);
  return data;
};
const sent = (kind: string) => ({ body: { id: "g1", name: "Flat 4B", baseCurrency: "ZAR", kind }, headers: { "Idempotency-Key": "k1" } });

describe("creating a group", () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: {}, error: undefined });
    redirect.mockClear();
  });

  test.each([
    ["casual", "/groups/g1"],
    ["household", "/groups/g1/planning"],
  ])("posts the picked kind, %s, with the form's id, name, currency and key, then opens the group at %s", async (kind, url) => {
    await expect(createGroup(form({ kind }))).rejects.toMatchObject({ url });
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith("/groups", sent(kind));
  });

  test("a form with no kind makes a casual group", async () => {
    await expect(createGroup(form())).rejects.toMatchObject({ url: "/groups/g1" });
    expect(post).toHaveBeenCalledWith("/groups", sent("casual"));
  });

  test.each([
    ["empty", ""],
    ["capitalised", "Household"],
    ["padded", " casual"],
    ["unknown", "personal"],
    ["a file", new Blob(["casual"])],
  ])("a kind that's %s goes back to the form without reaching the ledger", async (_, kind) => {
    await expect(createGroup(form({ kind }))).rejects.toMatchObject({ url: "/groups/new?error=unexpected" });
    expect(post).not.toHaveBeenCalled();
  });

  test("a ledger error still goes back to the form with its code", async () => {
    post.mockResolvedValue({ error: { code: "validation_failed" } });
    await expect(createGroup(form({ kind: "household" }))).rejects.toMatchObject({ url: "/groups/new?error=validation_failed" });
    expect(redirect).toHaveBeenCalledOnce();
  });
});

describe("the groups list", () => {
  test("opens a household on its plans, and every other group, even one listed before kinds, on the group itself; every group's plans are a link away", async () => {
    get.mockReset().mockResolvedValue({
      data: [
        { id: "g1", name: "Flat 4B", baseCurrency: "ZAR", memberCount: 3, myNet: [], kind: "household", coordinatorMemberId: null },
        { id: "g2", name: "Trip", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "casual", coordinatorMemberId: null },
        { id: "g3", name: "Old", baseCurrency: "ZAR", memberCount: 2, myNet: [] },
        { id: "g4", name: "Odd", baseCurrency: "ZAR", memberCount: 2, myNet: [], kind: "personal", coordinatorMemberId: null },
      ],
    });
    const markup = renderToStaticMarkup(await GroupsPage());
    expect([...markup.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)).toEqual([
      "/groups/new", "/plans", "/groups/g1/planning", "/groups/g2", "/groups/g3", "/groups/g4",
    ]);
    expect(markup).toMatch(/<a href="\/plans"[^>]*>Your plans<\/a>/);
    expect(get).toHaveBeenCalledWith("/groups");
  });
});

const G = "11111111-1111-4111-8111-111111111111";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const answer = (status: number, data?: unknown, error?: unknown) => ({ data, error, response: new Response(null, { status }) });

describe("switching a group's kind", () => {
  beforeEach(() => {
    patch.mockReset().mockResolvedValue(answer(200, { id: G }));
  });

  test.each(["household", "casual"])("asks the ledger to make the group %s, with a fresh key each time, and says it worked only when the ledger does", async (kind) => {
    expect(await switchGroupKind(G, kind)).toEqual({ ok: true });
    expect(await switchGroupKind(G, kind)).toEqual({ ok: true });
    expect(patch).toHaveBeenCalledTimes(2);
    const [route, first] = patch.mock.calls[0]!;
    const [, second] = patch.mock.calls[1]!;
    expect(route).toBe("/groups/{groupId}");
    expect(first).toEqual({ params: { path: { groupId: G } }, body: { kind }, headers: { "Idempotency-Key": expect.stringMatching(UUID) } });
    expect(second.headers["Idempotency-Key"]).toMatch(UUID);
    expect(second.headers["Idempotency-Key"]).not.toBe(first.headers["Idempotency-Key"]);
  });

  test.each([
    ["a group id that isn't a UUID", "g1", "household"],
    ["a group id that reaches for another path", `${G}/members`, "household"],
    ["a capitalised kind", G, "Household"],
    ["an unknown kind", G, "personal"],
    ["no kind", G, undefined],
  ])("%s is refused before reaching the ledger", async (_, id, kind) => {
    expect(await switchGroupKind(id, kind)).toEqual({ error: "Kitty couldn't switch this group. Refresh and try again." });
    expect(patch).not.toHaveBeenCalled();
  });

  test.each([
    [403, "household", "Only the person who created this group can make it a household."],
    [403, "casual", "Only the coordinator can switch this household back to Casual."],
    [409, "casual", "Empty every pot first, then switch back to Casual. Refresh to check what's still held."],
    [409, "household", "This group changed. Refresh and check its type before trying again."],
    [404, "casual", "This group is no longer available to you."],
  ])("a %i refusal of %s says what to do, in Kitty's words rather than the ledger's", async (status, kind, said) => {
    patch.mockResolvedValue(answer(status, undefined, { code: "refused", detail: "Sam still holds R 500,00 in House pot" }));
    const result = await switchGroupKind(G, kind);
    expect(result).toEqual({ error: said });
    expect(JSON.stringify(result)).not.toMatch(/Sam|500/);
  });

  test("a call that never comes back says to check the connection and refresh, not that it failed", async () => {
    patch.mockRejectedValue(new TypeError("fetch failed"));
    expect(await switchGroupKind(G, "household")).toEqual({
      error: "Couldn't reach Kitty. Check your connection, then refresh to see whether the group switched.",
    });
  });
});
