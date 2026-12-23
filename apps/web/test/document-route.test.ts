import { expect, test, vi, afterEach } from "vitest";
import { GET, POST } from "@/app/web-api/groups/[id]/documents/[kind]/[parent]/[[...action]]/route";

vi.mock("@/auth/token", () => ({ getAccessToken: async () => "local-test" }));

const id = "12345678-1111-4111-8111-123456789abc";
const params = Promise.resolve({ id, kind: "payment", parent: id });
const headers = { "X-Kitty-Documents": "1", "Idempotency-Key": id, "Sec-Fetch-Site": "same-origin" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("does not forward cross-site or out-of-scope document requests", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const url = "https://example.test";
  expect((await GET(new Request(url), { params })).status).toBe(403);
  expect((await POST(new Request(url, { method: "POST", headers: { ...headers, "Sec-Fetch-Site": "cross-site" } }), { params })).status).toBe(403);
  expect((await GET(new Request(url, { headers }), { params: Promise.resolve({ ...await params, kind: "other" }) })).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});

test("forwards a private upload with the session identity and the same request key", async () => {
  vi.stubEnv("LEDGER_URL", "https://ledger.test");
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://ledger.test/groups/" + id + "/documents/payment/" + id);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer local-test");
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe(id);
    expect(await new Response(init.body).text()).toBe("{}");
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  const result = await POST(new Request("https://example.test", { method: "POST", headers, body: "{}" }), { params });
  expect(result.status).toBe(204);
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  expect(fetch).toHaveBeenCalledOnce();
});
