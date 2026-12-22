import { expect, test } from "vitest";
import { createLedgerClient } from "@kitty/api-client";
import { documentError, documents, documentStatus, paymentStatus, type Folder } from "../src/documents";

const folder: Folder = {
  canUpload: true, canRespond: false, status: "received", version: 2, responseVersion: 1,
  recipientId: "recipient", documents: [],
};

test("file changes do not confirm a different version of evidence", () => {
  expect(paymentStatus(folder)).toContain("Evidence changed");
  expect(paymentStatus({ ...folder, recipientId: null })).toContain("private");
});

test("upload and replacement pin recipient identity and never create a second settlement", async () => {
  const requests: Request[] = [];
  const client = createLedgerClient("https://kitty.test", async () => "test", async request => {
    requests.push(request);
    return new Response(null, { status: 204 });
  }, () => "test-key");
  const api = documents(client, { groupId: "g", parentId: "p", kind: "payment" }, () => "new");
  await api.upload(folder, "eA==", false, "old");
  await api.upload({ ...folder, recipientId: null }, "eA==", false);
  expect(requests.map(r => new URL(r.url).pathname)).toEqual(Array(2).fill("/groups/g/documents/payment/p"));
  expect(await requests[0]!.json()).toMatchObject({ version: 2, replaceId: "old", expectedRecipientId: "recipient", groupVisible: false });
  expect(await requests[1]!.json()).toMatchObject({ expectedRecipientId: null });
});

/** A Response as Android's fetch hands it back: a working one, but from another realm, so `instanceof Response` is false. */
function foreign(response: Response): Response {
  class OtherRealmResponse {}
  return new Proxy(response, {
    getPrototypeOf: () => OtherRealmResponse.prototype,
    get: (target, key) => {
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const SCANNER = "File checks are unavailable right now, so nothing was changed. Try again in a few minutes.";
const GENERIC = "Couldn’t finish. Check your connection and refresh before retrying.";

test("a status from another realm is still read: the scanner being down is said as such, never as a lost connection", async () => {
  const unavailable = foreign(new Response(JSON.stringify({ code: "inspection_unavailable" }), { status: 503 }));
  expect(unavailable instanceof Response).toBe(false);
  expect(documentStatus(unavailable)).toBe(503);
  expect(documentError(unavailable)).toBe(SCANNER);

  // Through the real client, as the phone sends an upload: the error thrown carries the ledger's 503.
  const client = createLedgerClient("https://kitty.test", async () => "test", async () =>
    foreign(new Response(JSON.stringify({ status: 503, code: "inspection_unavailable" }), { status: 503 })), () => "test-key");
  const api = documents(client, { groupId: "g", parentId: "p", kind: "bill" }, () => "new");
  const thrown = await api.upload(folder, "eA==", false).then(() => null, (e: unknown) => e);
  expect(thrown).not.toBeNull();
  expect(documentError(thrown)).toBe(SCANNER);

  for (const [status, message] of [[409, "This record changed."], [413, "File or storage limit reached."], [400, "File rejected."], [404, "no longer available"]] as const) {
    expect(documentError(foreign(new Response(null, { status })))).toContain(message);
    expect(documentError({ status })).toContain(message); // any typed error with a status, such as a plan request's
  }
  expect(documentError(new Response(null, { status: 503 }))).toBe(SCANNER); // this realm's too
});

test("no status, a strange one or a hostile object: the plain connection message, never the raw error", () => {
  const hostile = Object.defineProperty({}, "status", { get: () => { throw new Error("secret token abc"); } });
  for (const error of [new TypeError("Network request failed: https://kitty.test/groups/g?token=abc"), null, undefined, "503", 503,
    { status: "503" }, { status: 503.5 }, { status: 0 }, { status: 99_999 }, { status: Number.NaN }, hostile]) {
    expect(documentStatus(error)).toBe(0);
    expect(documentError(error)).toBe(GENERIC);
  }
});
