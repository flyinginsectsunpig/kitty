import { randomUUID } from "expo-crypto";
import { Directory, File } from "expo-file-system";
import { useEffect, useRef, useState } from "react";
import { Alert, Text, View } from "react-native";
import { documentError, documentLabel, documentLimit, documents, documentTypes, paymentStatus,
  type Attachment, type DocumentTarget, type Folder } from "@kitty/core";
import { Button } from "../components/Button";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, space } from "../theme";

export const DOCUMENT_MESSAGES = {
  offline: "Files need a connection. Nothing was sent.",
} as const;

export type DocumentsProps = DocumentTarget & {
  /** What the files belong to, said with each button where one screen has several sets ("You paid R 50,00, 5 Dec 2026"). */
  about?: string;
};

/**
 * One account's files for one record. A new account or record is a new set of controls: no folder, message or pick
 * carries over, and replies to the last one's requests land nowhere.
 */
export function Documents(props: DocumentsProps) {
  const { userKey } = useOffline();
  if (!userKey) return null;
  return <Files key={[userKey, props.groupId, props.kind, props.parentId].join(":")} {...props} />;
}

function Files({ about, ...target }: DocumentsProps) {
  const api = documents(useLedger(), target, randomUUID);
  const { online } = useOffline();
  const [folder, setFolder] = useState<Folder>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false); // a second tap before the first re-renders sends nothing
  const alive = useRef(true);
  const reachable = useRef(online);
  const proof = target.kind === "payment" || target.kind === "entry";
  const payment = target.kind === "payment";
  const styles = useStyles();

  useEffect(() => {
    reachable.current = online;
  }, [online]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Runs `task`, then reads the folder again unless it says nothing changed (false). Nothing goes out offline or once gone. */
  async function run(task?: () => Promise<boolean | void>) {
    if (working.current || !alive.current) return;
    if (!reachable.current) return setMessage(DOCUMENT_MESSAGES.offline);
    working.current = true;
    setBusy(true);
    setMessage("");
    try {
      if ((await task?.()) === false) return;
      const next = await api.list();
      if (alive.current) setFolder(next);
    } catch (error) {
      if (!alive.current) return;
      setFolder(undefined);
      setMessage(documentError(error) + (payment ? " Payment unchanged." : ""));
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function pick(current: Folder, shared: boolean, replace?: Attachment) {
    if (!reachable.current) return setMessage(DOCUMENT_MESSAGES.offline);
    const audience = shared ? "everyone in this group" : proof && current.recipientId ? "you and the recipient" : "you only";
    Alert.alert("Upload for " + audience + "?", "Redact sensitive details first. Kitty stores a cleaned copy for 12 months. PDF signatures are not retained.", [
      { text: "Cancel", style: "cancel" },
      { text: "Choose file", onPress: () => void run(async () => {
        const picked = await File.pickFileAsync({ mimeTypes: documentTypes });
        if (picked.canceled || !alive.current) return false;
        if (picked.result.size > documentLimit) {
          setMessage("Choose a file up to 10 MiB.");
          return false;
        }
        const content = await picked.result.base64();
        if (!alive.current) return false;
        if (!reachable.current) {
          setMessage(DOCUMENT_MESSAGES.offline);
          return false;
        }
        await api.upload(current, content, shared, replace?.id);
      }) },
    ]);
  }

  async function download(doc: Attachment) {
    const dir = await Directory.pickDirectoryAsync().catch(() => null);
    if (!dir || !alive.current) return false; // no folder chosen: nothing is read
    const { content, mediaType } = await api.read(doc.id);
    if (!alive.current) return false;
    const file = dir.createFile("kitty-" + randomUUID() + "." + mediaType.split("/")[1], mediaType);
    file.write(content, { encoding: "base64" });
    setMessage("File saved to the selected folder.");
    return false;
  }

  const button = (title: string, press: () => void) =>
    <Button title={title} accessibilityLabel={about ? `${title}, ${about}` : undefined} variant="secondary" disabled={busy} onPress={press} />;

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
