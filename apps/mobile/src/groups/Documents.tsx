import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Alert, Text, View } from "react-native";
import { documentError, documentLabel, documentLimit, documents, documentTypes, paymentStatus,
  type Attachment, type DocumentTarget, type Folder } from "@kitty/core";
import { Button } from "../components/Button";
import { useLedger } from "../ledger";
import { font, makeStyles, space } from "../theme";

export function Documents(target: DocumentTarget) {
  const api = documents(useLedger(), target, randomUUID);
  const [folder, setFolder] = useState<Folder>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const proof = target.kind === "payment" || target.kind === "entry";
  const payment = target.kind === "payment";
  const styles = useStyles();

  async function run(task?: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await task?.();
      setFolder(await api.list());
    } catch (error) {
      setFolder(undefined);
      setMessage(documentError(error) + (payment ? " Payment unchanged." : ""));
    } finally { setBusy(false); }
  }

  function pick(current: Folder, shared: boolean, replace?: Attachment) {
    const audience = shared ? "everyone in this group" : proof && current.recipientId ? "you and the recipient" : "you only";
    Alert.alert("Upload for " + audience + "?", "Redact sensitive details first. Kitty stores a cleaned copy for 12 months. PDF signatures are not retained.", [
      { text: "Cancel", style: "cancel" },
      { text: "Choose file", onPress: () => void run(async () => {
        const { File } = await import("expo-file-system");
        const picked = await File.pickFileAsync({ mimeTypes: documentTypes });
        if (picked.canceled) return;
        if (picked.result.size > documentLimit) {
          setMessage("Choose a file up to 10 MiB.");
          return;
        }
        await api.upload(current, await picked.result.base64(), shared, replace?.id);
      }) },
    ]);
  }

  async function download(doc: Attachment) {
    const { Directory } = await import("expo-file-system");
    const dir = await Directory.pickDirectoryAsync();
    const { content, mediaType } = await api.read(doc.id);
    const file = dir.createFile("kitty-" + randomUUID() + "." + mediaType.split("/")[1], mediaType);
    file.write(content, { encoding: "base64" });
    setMessage("File saved to the selected folder.");
  }

  const button = (title: string, press: () => void) =>
    <Button title={title} variant="secondary" disabled={busy} onPress={press} />;

  return <View style={styles.stack}>
    {button(busy ? "Checking…" : folder ? "Refresh documents" : payment ? "Proof and acknowledgement" : proof ? "Supporting proof" : target.kind === "bill" ? "Invoices" : "Expense receipts", () => void run())}
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.text}>{message}</Text>}
    {folder && <>
      {payment && <Text style={styles.text}>{paymentStatus(folder)}. Recorded in Kitty, without bank verification.</Text>}
      {!folder.documents.length && <Text style={styles.text}>No files to show.</Text>}
      {folder.documents.map(doc => <View key={doc.id} style={styles.stack}>
        <Text style={styles.text}>{documentLabel(doc)}</Text>
        {button("Save a copy", () => void run(() => download(doc)))}
        {doc.canWithdraw && <>
          {folder.canUpload && button("Replace file", () => pick(folder, doc.groupVisible, doc))}
          {button("Withdraw", () => Alert.alert("Withdraw this file for everyone?", undefined, [
            { text: "Cancel", style: "cancel" },
            { text: "Withdraw", style: "destructive", onPress: () => void run(() => api.withdraw(folder.version, doc.id)) },
          ]))}
        </>}
      </View>)}
      {folder.canUpload && <>
        <Text style={styles.text}>JPEG, PNG, WebP or simple PDF · 10 MiB maximum</Text>
        {button(proof ? "Attach proof" : "Attach private receipt", () => pick(folder, false))}
        {!proof && button("Share receipt with group", () => pick(folder, true))}
      </>}
      {folder.canRespond && <>
        {button("I received it", () => void run(() => api.respond(folder.version, true)))}
        {button("Report a problem", () => void run(() => api.respond(folder.version, false)))}
      </>}
    </>}
  </View>;
}

const useStyles = makeStyles(c => ({
  stack: { gap: space.sm },
  text: { color: c.text, fontSize: font.sm },
}));
