import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createGroup } from "@/app/groups/actions";
import { GroupKindPicker } from "@/components/group/GroupKindPicker";

const { post, redirect } = vi.hoisted(() => ({
  post: vi.fn(),
  // Like Next's: it throws, so nothing after it runs.
  redirect: vi.fn((url: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/ledger", () => ({
  getLedger: async () => ({ POST: post }),
  problemCode: (error?: { code?: string }) => error?.code ?? "unexpected",
}));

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

  test.each(["casual", "household"])("posts the picked kind, %s, with the form's id, name, currency and key, then opens the group", async (kind) => {
    await expect(createGroup(form({ kind }))).rejects.toMatchObject({ url: "/groups/g1" });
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
