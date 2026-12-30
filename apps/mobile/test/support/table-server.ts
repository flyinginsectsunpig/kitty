import type { TableSession } from "@kitty/core";
import { previewItemized } from "@kitty/money";
import { act } from "expo-router/testing-library";
import { fakeLedger, json, type Handler } from "./fake-ledger";
import { connections } from "./fake-signalr";
import { G, group, groupRoutes, ME } from "./group";

type Scan = NonNullable<TableSession["scan"]>;
type Items = NonNullable<Scan["suggestedItems"]>;
type Charges = NonNullable<Scan["suggestedCharges"]>;
export const SCAN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const UPLOAD = "http://localhost:10000/kitty/receipts/x?sig=1";

const nameOf = (id: string) => group.members.find((m) => m.id === id)?.displayName ?? "Someone";

/**
 * The ledger's table endpoints over one bill, keeping the server's rules the app leans on: a bill exists once it's
 * created, saving items keeps who took them, versions go up, a photo fills only an empty bill, and a confirm needs the
 * bill locked at the version it names (one that's confirmed already is only returned). `fail` makes the next requests
 * to a path answer otherwise: each handler in the list is used once, then the server is itself again.
 */
export function tableServer(initial: TableSession | null = null, extra: Record<string, Handler> = {}) {
  const state: { bill: TableSession | null; scanNo: number } = { bill: initial, scanNo: 0 };
  const failures: { method: string; path: RegExp; handlers: Handler[] }[] = [];

  const change = (over: Partial<TableSession>): TableSession => {
    const next = { ...state.bill!, ...over, version: state.bill!.version + 1 };
    const people = [...new Map(next.items.flatMap((i) => i.claimants).map((c) => [c.id, c])).values()];
    const shares = previewItemized(
      next.items.map((i) => ({ itemId: i.id, lineTotalMinor: i.lineTotalMinor, claimerIds: i.claimants.map((c) => c.id) })),
      next.charges.reduce((sum, c) => sum + c.amountMinor, 0),
      people.map((p) => p.id),
    );
    next.preview = Array.isArray(shares) && people.length ? shares.map((s) => ({ ...people.find((p) => p.id === s.memberId)!, amountMinor: s.minor })) : [];
    return (state.bill = next);
  };
  const filled = (items: Items) => items.map((i) => ({ ...i, claimants: [] }));
  const tables = `/groups/${G}/table-sessions`;

  async function answer(req: Request, path: string): Promise<Response> {
    const at = `${req.method} ${path.slice(tables.length)}`;
    const body = req.method === "GET" || req.method === "DELETE" ? null : await req.text().then((t) => (t ? JSON.parse(t) : null));
    if (at === "GET ") return json(200, state.bill ? [{ id: state.bill.id, title: state.bill.title, status: state.bill.status, hostedByMe: true }] : []);
    if (at === "POST ") {
      if (state.bill) return json(409, { code: "already_exists" });
      state.bill = {
        id: body.id, title: body.title, currency: body.currency, status: "open", version: 1, payerMemberId: body.payerMemberId, payerDisplayName: nameOf(body.payerMemberId),
        expenseId: null, viewer: { kind: "member", id: ME }, items: [], charges: [], guests: [], preview: [], scan: null,
      };
      return json(201, state.bill);
    }
    const [, id, rest = ""] = /^\w+ \/([^/]+)(\/.*)?$/.exec(at) ?? [];
    if (!state.bill || id !== state.bill.id) return json(404, { code: "not_found" });
    const b = state.bill;
    const op = `${req.method} ${rest}`;
    const claim = /^(PUT|DELETE) \/items\/([^/]+)\/claim$/.exec(op);
    if (claim) {
      if (b.status !== "open") return json(409, { code: "session_not_open" });
      const others = (i: TableSession["items"][number]) => i.claimants.filter((c) => c.id !== ME);
      change({ items: b.items.map((i) => (i.id !== claim[2] ? i : { ...i, claimants: claim[1] === "PUT" ? [...others(i), { kind: "member", id: ME, displayName: "Zee" }] : others(i) })) });
      return json(204);
    }
    const guest = /^POST \/guests\/([^/]+)\/map$/.exec(op);
    if (guest) {
      // From here on the guest's claims are that member's, for everyone.
      const was = b.guests.find((g) => g.id === guest[1])!.mappedMemberId ?? guest[1];
      const is = (c: TableSession["items"][number]["claimants"][number]) => (c.id === was ? { kind: "member", id: body.memberId, displayName: nameOf(body.memberId) } : c);
      return json(200, change({ guests: b.guests.map((g) => (g.id === guest[1] ? { ...g, mappedMemberId: body.memberId } : g)), items: b.items.map((i) => ({ ...i, claimants: i.claimants.map(is) })) }));
    }
    if (op === "GET ") return json(200, b);
    if (op === "GET /listen-token") return json(200, { token: "listen-1", expiresAt: "2026-12-13T23:00:00Z" });
    if (op === "PUT /items") return json(200, change({ items: body.items.map((i: Items[number]) => ({ ...i, claimants: b.items.find((x) => x.id === i.id)?.claimants ?? [] })) }));
    if (op === "PUT /charges") return json(200, change({ charges: body.charges }));
    if (op === "POST /scans") return json(201, { scanId: `${SCAN.slice(0, -1)}${(state.scanNo += 1)}`, uploadUrl: UPLOAD, expiresAt: "2026-12-13T23:00:00Z", maxBytes: 10485760 });
    if (/^POST \/scans\/[^/]+\/uploaded$/.test(op))
      return json(200, change({ scan: { id: rest.split("/")[2]!, status: "parsing", failureReason: null, suggestedItems: null, suggestedCharges: null } }));
    if (/^POST \/scans\/[^/]+\/apply$/.test(op)) return json(200, change({ items: filled(b.scan!.suggestedItems!), charges: b.scan!.suggestedCharges ?? [] }));
    const to = { "POST /lock": "locked", "POST /unlock": "open", "POST /cancel": "cancelled", "POST /confirm": "confirmed" }[op];
    if (to === b.status) return json(200, b);
    if (to === "confirmed") {
      const expected = new URL(req.url).searchParams.get("expectedVersion");
      if (b.status !== "locked" || expected === null) return json(409, { code: "review_required" });
      if (Number(expected) !== b.version) return json(409, { code: "split_changed" });
    }
    if (to) return json(200, change({ status: to, ...(to === "confirmed" ? { expenseId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" } : {}) }));
    return json(404, { code: "not_found" });
  }

  const handlers = groupRoutes(extra);
  const routes = new Proxy(handlers, {
    get(target, key: string): Handler | undefined {
      const [method, path] = key.split(" ") as [string, string];
      const failure = failures.find((f) => f.handlers.length > 0 && f.method === method && f.path.test(path));
      if (failure) return failure.handlers.shift();
      return target[key] ?? (path.startsWith(tables) ? (req) => answer(req, path) : undefined);
    },
  });
  const ledger = fakeLedger(routes);

  /** Something happened on the server that this phone didn't do: the hub announces it. */
  const elsewhere = async (over: Partial<TableSession>) => {
    const next = change(over);
    await act(async () => connections[connections.length - 1]?.emit("SessionChanged", { version: next.version, status: next.status }));
  };

  return {
    ...ledger,
    state,
    elsewhere,
    fail: (method: string, path: RegExp, ...handlers: Handler[]) => void failures.push({ method, path, handlers }),
    /** The ai service read the photo: an empty bill is filled, anything else gets a suggestion. */
    scanRead: (items: Items, charges: Charges = []) => {
      const b = state.bill!;
      const empty = b.items.length === 0 && b.charges.length === 0;
      const scan = { ...b.scan!, status: "parsed", suggestedItems: empty ? null : items, suggestedCharges: empty ? null : charges };
      return elsewhere(empty ? { items: filled(items), charges, scan } : { scan });
    },
    scanFailed: (failureReason: string) => elsewhere({ scan: { ...state.bill!.scan!, status: "failed", failureReason } }),
    /** The requests that changed something, as "METHOD /path-after-the-bill". */
    sent: () => ledger.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path.replace(tables, "").replace(/^\/[0-9a-f-]{36}/, "") || "/"}`),
    body: (method: string, end: string) => ledger.calls.filter((c) => c.method === method && c.path.endsWith(end)).at(-1)?.body,
  };
}

export const dropped: Handler = () => {
  throw new TypeError("Network request failed");
};
export const refused: Handler = () => json(500, { code: "unexpected" });
