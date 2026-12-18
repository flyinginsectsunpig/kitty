import type { LedgerClient, Schemas } from "@kitty/api-client";

export type DocumentTarget = { groupId: string; kind: "payment" | "expense" | "entry" | "bill"; parentId: string };
export type Folder = Schemas["FolderDto"];
export type Attachment = Schemas["DocumentDto"];
export const documentTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
export const documentLimit = 10 * 1024 * 1024;

export function documentLabel(doc: Attachment) {
  const audience = doc.groupVisible ? "Group" : doc.sharedWithRecipient ? "Payer and recipient" : "Only you";
  return doc.mediaType.slice(doc.mediaType.indexOf("/") + 1).toUpperCase() + " · " + audience +
    " · expires " + doc.expiresAt.slice(0, 10);
}

export function paymentStatus(folder: Folder) {
  if (!folder.recipientId) return "No linked recipient. Your proof stays private.";
  const status = folder.status === "received" ? "Recipient acknowledged receipt" :
    folder.status === "disputed" ? "Recipient reported a problem" : "Awaiting acknowledgement";
  return status + (folder.responseVersion && folder.version > folder.responseVersion ? " · Evidence changed since response" : "");
}

export function documentError(error: unknown) {
  const status = error instanceof Response ? error.status : 0;
  if (status === 409) return "This record changed. Refresh before trying again.";
  if (status === 413) return "File or storage limit reached. Use a smaller file or withdraw an old one.";
  if (status === 400) return "File rejected. Choose a simple PDF, JPEG, PNG or WebP up to 10 MiB.";
  if (status === 503) return "File checks are unavailable. Try again later.";
  if (status === 404) return "This document or record is no longer available.";
  return "Couldn’t finish. Check your connection and refresh before retrying.";
}

export function documents(client: LedgerClient, target: DocumentTarget, uuid: () => string) {
  const base = "/groups/{groupId}/documents/{kind}/{parentId}" as const;
  const file = "/groups/{groupId}/documents/{kind}/{parentId}/{documentId}" as const;
  const params = { path: target };
  const path = (documentId: string) => ({ ...target, documentId });
  function check(response: Response) {
    if (!response.ok) throw response;
  }
  return {
    async list() {
      const result = await client.GET(base, { params });
      check(result.response);
      return result.data!;
    },
    async read(id: string) {
      const result = await client.GET(file, { params: { path: path(id) } });
      check(result.response);
      return result.data!;
    },
    async upload(folder: Folder, content: string, groupVisible: boolean, replaceId?: string) {
      check((await client.POST(base, { params, body: { id: uuid(), version: folder.version, expectedRecipientId: folder.recipientId, content, groupVisible, replaceId } })).response);
    },
    async withdraw(version: number, id: string) {
      check((await client.DELETE(file, { params: { path: path(id), query: { version } } })).response);
    },
    async respond(version: number, received: boolean) {
      check((await client.POST("/groups/{groupId}/documents/{kind}/{parentId}/response", {
        params, body: { id: uuid(), version, received },
      })).response);
    },
  };
}
