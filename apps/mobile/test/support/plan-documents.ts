import { Alert, type AlertButton } from "react-native";
import { json, type Handler } from "./fake-ledger";

/**
 * Phase 5's plan files without a phone or a server: expo-file-system's pickers, React Native's Alert, and the ledger's
 * documents routes for one group, by the ledger's own rules. Nothing is uploaded or shared anywhere.
 */

// Native -----------------------------------------------------------------------------------------------------------

export type Picked = { canceled: true } | { canceled: false; result: { size: number; base64: () => Promise<string> } };

/**
 * What the pickers answer: each file pick takes the next of `files` (none left: cancelled), a folder pick succeeds only
 * with `folder` set, and each copy saved there lands in `saved`. `picks` and `folders` count how often each was opened.
 */
export const native = {
  files: [] as Picked[],
  folder: false,
  saved: [] as { name: string; mediaType: string; content: string }[],
  picks: 0,
  folders: 0,
  reset() {
    native.files = [];
    native.folder = false;
    native.saved = [];
    native.picks = 0;
    native.folders = 0;
  },
};

/** A picked file of `content` (base64), `size` bytes as the picker reports it. */
export const pickedFile = (content: string, size = 1024): Picked => ({ canceled: false, result: { size, base64: async () => content } });

/** Stands in for expo-file-system: jest.mock("expo-file-system", () => require("./support/plan-documents").fileSystem). */
export const fileSystem = {
  Paths: { cache: "file:///cache" },
  File: class {
    uri: string;
    write = async () => {};
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    static async pickFileAsync(): Promise<Picked> {
      native.picks += 1;
      return native.files.shift() ?? { canceled: true };
    }
  },
  Directory: {
    async pickDirectoryAsync() {
      native.folders += 1;
      if (!native.folder) throw new Error("No folder was chosen.");
      return {
        createFile: (name: string, mediaType: string) => ({
          write: (content: string) => void native.saved.push({ name, mediaType, content }),
        }),
      };
    },
  },
};

export type Asked = { title?: string | null; message?: string | null; buttons: AlertButton[] };

/** Records every Alert instead of showing it; `answer` presses a button on the newest one. Call in beforeEach. */
export function watchAlerts() {
  const asked: Asked[] = [];
  jest.spyOn(Alert, "alert").mockImplementation((title, message, buttons) => void asked.push({ title, message, buttons: buttons ?? [] }));
  return {
    asked,
    answer(text: string) {
      const button = asked[asked.length - 1]?.buttons.find((b) => b.text === text);
      if (!button) throw new Error(`No "${text}" on the last alert.`);
      button.onPress?.();
    },
  };
}

// The ledger's documents routes ------------------------------------------------------------------------------------

/** A plan entry as the ledger keeps it, for its documents' access rules. */
export type LedgerEntry = { actorId: string; memberId: string | null; reversed: boolean; amountMinor: number };
export type StoredDoc = {
  id: string;
  kind: "bill" | "entry";
  parentId: string;
  ownerId: string;
  recipientId: string | null;
  groupVisible: boolean;
  mediaType: string;
  content: string;
  withdrawn: boolean;
};

/**
 * A reply as Android's fetch hands it back: a working Response, but from another realm than the test's, so
 * `instanceof Response` is false, as it is on the phone.
 */
export function foreign(response: Response): Response {
  class OtherRealmResponse {}
  return new Proxy(response, {
    getPrototypeOf: () => OtherRealmResponse.prototype,
    get: (target, key) => {
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const ROUTE = /^(GET|POST|DELETE) \/groups\/([^/]+)\/documents\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/;

/**
 * The documents routes for `groupId` as DocumentEndpoints answers them, with `as` the caller's member ID. A bill (or pot)
 * in `bills` lists everyone's group files and the caller's own; only the members it names upload. An entry in
 * `entries` is only for the member who made it and the one it was paid to, and only while it isn't reversed and has an
 * amount; only its payer uploads, never for the group, and its recipient sees what the payer shared with them. Any other
 * target, any other group, and any document not visible to the caller is 404. `down` drops every request, `hold` keeps
 * folder reads waiting, and `scanner` false answers uploads 503 inspection_unavailable, before anything is stored, from
 * another realm as on Android.
 */
export function documentsServer(groupId: string, start: { as: string; bills?: Record<string, string[]>; entries?: Record<string, LedgerEntry> }) {
  const state = {
    as: start.as,
    bills: { ...start.bills } as Record<string, string[]>,
    entries: { ...start.entries } as Record<string, LedgerEntry>,
    docs: [] as StoredDoc[],
    down: false,
    hold: null as Promise<void> | null,
    scanner: true,
  };

  const access = (kind: string, parentId: string) => {
    if (kind === "bill") {
      const uploaders = state.bills[parentId];
      return uploaders ? { canUpload: uploaders.includes(state.as), payer: null, recipient: null } : null;
    }
    if (kind !== "entry") return null;
    const e = state.entries[parentId];
    if (!e || e.reversed || e.amountMinor <= 0 || (e.actorId !== state.as && e.memberId !== state.as)) return null;
    return { canUpload: e.actorId === state.as, payer: e.actorId, recipient: e.memberId !== e.actorId ? e.memberId : null };
  };
  const visible = (kind: string, parentId: string, a: NonNullable<ReturnType<typeof access>>) =>
    state.docs.filter((d) => d.kind === kind && d.parentId === parentId && !d.withdrawn &&
      (d.ownerId === state.as || (kind === "bill" && d.groupVisible) || (kind === "entry" && d.ownerId === a.payer && d.recipientId === state.as)));
  const missing = () => json(404, { code: "not_found" });

  const handle = (method: string, kind: string, parentId: string, documentId: string | undefined): Handler => async (req) => {
    if (state.down) throw new TypeError("Network request failed");
    if (method === "GET" && !documentId) await state.hold;
    const a = access(kind, parentId);
    if (!a) return missing();
    if (method === "GET" && !documentId) {
      return json(200, {
        version: 0, canUpload: a.canUpload, canRespond: false, recipientId: a.recipient, status: "pending", responseVersion: 0,
        documents: visible(kind, parentId, a).map((d) => ({
          id: d.id, mediaType: d.mediaType, size: 10, expiresAt: "2027-12-22T00:00:00Z", canWithdraw: d.ownerId === state.as,
          groupVisible: d.groupVisible, sharedWithRecipient: d.recipientId !== null, version: 0,
        })),
      });
    }
    if (method === "POST" && !documentId) {
      if (!a.canUpload) return missing();
      const body = await req.json();
      if (kind === "entry" && body.groupVisible) return json(400, { code: "validation_failed" });
      if ((body.expectedRecipientId ?? null) !== a.recipient) return json(409, { code: "documents_changed" });
      if (!state.scanner) return foreign(json(503, { status: 503, title: "inspection_unavailable", code: "inspection_unavailable" }));
      if (body.replaceId) {
        const old = visible(kind, parentId, a).find((d) => d.id === body.replaceId && d.ownerId === state.as);
        if (!old) return missing();
        old.withdrawn = true;
      }
      state.docs.push({ id: body.id, kind: kind as StoredDoc["kind"], parentId, ownerId: state.as, recipientId: a.recipient,
        groupVisible: body.groupVisible, mediaType: "image/png", content: body.content, withdrawn: false });
      return json(204);
    }
    const doc = documentId ? visible(kind, parentId, a).find((d) => d.id === documentId) : undefined;
    if (!doc) return missing();
    if (method === "GET") return json(200, { mediaType: doc.mediaType, content: doc.content });
    if (method === "DELETE" && doc.ownerId === state.as) {
      doc.withdrawn = true;
      return json(204);
    }
    return missing();
  };

  /** A handler for "METHOD /path" when it's one of this group's documents routes. */
  const route = (key: string): Handler | undefined => {
    const m = ROUTE.exec(key);
    if (!m || m[2] !== groupId) return undefined;
    return handle(m[1]!, m[3]!, m[4]!, m[5]);
  };
  return { state, route };
}

/** `routes` with a documents server's on top, for fakeLedger: its exact paths include document IDs only known once sent. */
export function withDocuments(routes: Record<string, Handler>, docs: { route: (key: string) => Handler | undefined }): Record<string, Handler> {
  return new Proxy(routes, { get: (target, key) => (typeof key === "string" ? target[key] ?? docs.route(key) : undefined) });
}

/** Just the documents requests among a fake ledger's calls, as "METHOD /path". */
export const documentCalls = (calls: { method: string; path: string }[]) =>
  calls.filter((c) => c.path.includes("/documents/")).map((c) => `${c.method} ${c.path}`);
