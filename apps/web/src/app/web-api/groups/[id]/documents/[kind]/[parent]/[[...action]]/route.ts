import { isUuid } from "@kitty/core";
import { getAccessToken } from "@/auth/token";

type Context = { params: Promise<{ id: string; kind: string; parent: string; action?: string[] }> };

// This narrow same-origin bridge keeps session credentials on the server.
async function send(request: Request, context: Context) {
  const { id, kind, parent, action = [] } = await context.params;
  const child = action[0];
  const method = request.method;
  if (!isUuid(id) || !isUuid(parent) || !["expense", "payment", "bill", "entry"].includes(kind) || action.length > 1 ||
      (child && !isUuid(child) && child !== "response")) return new Response(null, { status: 404 });
  if (request.headers.get("X-Kitty-Documents") !== "1" ||
      (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
    return new Response(null, { status: 403 });
  const token = await getAccessToken();
  if (!token) return new Response(null, { status: 401 });
  const headers = new Headers({ Authorization: "Bearer " + token });
  let suffix = child ? "/" + child : "";
  if (method === "DELETE") {
    const version = new URL(request.url).searchParams.get("version");
    if (!version || !/^\d+$/.test(version)) return new Response(null, { status: 400 });
    suffix += "?version=" + version;
  }
  if (method !== "GET") {
    const key = request.headers.get("Idempotency-Key");
    if (!isUuid(key)) return new Response(null, { status: 400 });
    headers.set("Idempotency-Key", key);
    headers.set("Content-Type", "application/json");
  }
  const url = process.env.LEDGER_URL + "/groups/" + id + "/documents/" + kind + "/" + parent + suffix;
  const response = await fetch(url, {
    method, headers, cache: "no-store", redirect: "error",
    ...(method === "POST" ? { body: request.body, duplex: "half" } : {}),
  } as RequestInit);
  return new Response(response.body, {
    status: response.status, headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  });
}

export { send as GET, send as POST, send as DELETE };
