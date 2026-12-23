"use client";

import { useState } from "react";
import { createLedgerClient } from "@kitty/api-client";
import { documents, documentError, documentLabel, documentLimit, documentTypes, paymentStatus,
  type Attachment, type DocumentTarget, type Folder } from "@kitty/core";

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export function Documents(target: DocumentTarget) {
  const [folder, setFolder] = useState<Folder>();
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState(false);
  const [message, setMessage] = useState("");
  const proof = target.kind === "payment" || target.kind === "entry";
  const payment = target.kind === "payment";
  const action = "quiet min-h-[40px] px-3 text-sm";
  const client = createLedgerClient("/web-api", async () => "session", (request) => {
    request.headers.delete("Authorization");
    request.headers.set("X-Kitty-Documents", "1");
    return fetch(request);
  });
  const api = documents(client, target, () => crypto.randomUUID());

  async function run(task?: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await task?.();
      setFolder(await api.list());
      setShared(false);
    } catch (error) {
      setMessage(documentError(error) + (payment ? " Payment unchanged." : ""));
      setFolder(undefined);
    } finally { setBusy(false); }
  }

  async function download(doc: Attachment) {
    const { content, mediaType } = await api.read(doc.id);
    const bytes = Uint8Array.from(atob(content), c => c.charCodeAt(0));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
    link.download = "kitty-" + doc.id + "." + mediaType.split("/")[1];
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  function picker(replace?: Attachment) {
    if (!folder?.canUpload) return null;
    const current = folder;
    const audience = replace ? replace.groupVisible : shared;
    return <label className="block text-sm">
      {replace ? "Replace file" : proof ? "Attach proof" : "Attach receipt"}
      <input type="file" className="block w-full py-2" accept={documentTypes.join(",")} disabled={busy}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          if (file.size > documentLimit) return setMessage("Choose a file up to 10 MiB.");
          const who = audience ? "everyone in this group" : proof && current.recipientId ? "you and the recipient" : "you only";
          if (confirm("Upload for " + who + "? Redact sensitive details first.")) {
            void run(async () => api.upload(current, await encode(file), audience, replace?.id));
          }
        }} />
    </label>;
  }

  return <section className="w-full min-w-0 space-y-2 text-sm" aria-busy={busy}>
    <button type="button" className={action} disabled={busy} onClick={() => void run()}>
      {busy ? "Checking…" : folder ? "Refresh documents" : payment ? "Proof and acknowledgement" : proof ? "Supporting proof" : target.kind === "bill" ? "Invoices" : "Expense receipts"}
    </button>
    {message && <p role="alert">{message}</p>}
    {folder && <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-xl border border-current/15 p-3">
      {payment && <p role="status">{paymentStatus(folder)}. Recorded in Kitty, without bank verification.</p>}
      {folder.documents.map(doc => <div className="space-y-1" key={doc.id}>
        <p>{documentLabel(doc)}</p>
        <button type="button" className={action} onClick={() => void run(() => download(doc))}>Download</button>
        {doc.canWithdraw && <>
          <button type="button" className={action} onClick={() => {
            if (confirm("Withdraw this file for everyone?")) void run(() => api.withdraw(folder.version, doc.id));
          }}>Withdraw</button>
          {picker(doc)}
        </>}
      </div>)}
      {!folder.documents.length && <p>No files to show.</p>}
      {folder.canUpload && <>
        <p>JPEG, PNG, WebP or simple PDF · 10 MiB maximum · cleaned copy kept for 12 months. PDF signatures are not retained.</p>
        {!proof && <label><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} /> Share new receipt with the entire group</label>}
        {picker()}
      </>}
      {folder.canRespond && <div className="flex flex-wrap gap-2">
        <button type="button" className={action} onClick={() => void run(() => api.respond(folder.version, true))}>I received it</button>
        <button type="button" className={action} onClick={() => void run(() => api.respond(folder.version, false))}>Report a problem</button>
      </div>}
    </fieldset>}
  </section>;
}
