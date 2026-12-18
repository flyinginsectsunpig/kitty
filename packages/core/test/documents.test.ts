import { expect, test } from "vitest";
import { createLedgerClient } from "@kitty/api-client";
import { documents, paymentStatus, type Folder } from "../src/documents";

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
