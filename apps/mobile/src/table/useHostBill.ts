import type { LedgerProblem } from "@kitty/api-client";
import { type ConnectionStatus, errorMessage, SLOW_SCAN_MS, uploadReceipt, type TableSession, scanQuestion, someoneTapped, itemsTotal, tipBehind, tipMemory, tipMinor, tipOn, withTip, type TipChoice } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useGroup } from "../group/GroupContext";
import type { LedgerResult } from "../hooks/useAction";
import { useTableSession } from "../hooks/useTableSession";
import { useLedger } from "../ledger";
import { preparePhoto } from "../lib/photo";
import { loadAnswered, saveAnswered } from "./keptScan";
import { useClaims } from "./useClaims";

export const CAMERA_DENIED = "Allow camera access in Settings, or choose a photo instead.";

export type ItemWrite = { id: string; description: string; quantity: number; lineTotalMinor: number };
export type HostBill = {
  session: TableSession;
  /** Null for a bill that has ended or isn't created yet. */
  connection: ConnectionStatus | null;
  created: boolean;
  /** The name, payer and currency can't change any more: the bill exists, or may (a create had no answer). */
  fixed: boolean;
  busy: boolean;
  uploading: boolean;
  waitedMs: number;
  error: string | null;
  setError: (e: string | null) => void;
  change: (d: Partial<Pick<TableSession, "title" | "currency">> & { payerMemberId?: string }) => void;
  scan: (from: "camera" | "library") => Promise<void>;
  /** `next` is given the bill's items when its turn comes, so a photo that filled the slip meanwhile isn't overwritten. */
  saveItems: (next: (items: ItemWrite[]) => ItemWrite[]) => Promise<boolean>;
  tip: TipChoice | null;
  setTip: (c: TipChoice) => Promise<boolean>;
  retryTip: () => Promise<boolean>;
  question: string | null;
  takeScan: () => Promise<boolean>;
  keepMine: () => void;
  claim: (itemId: string, on: boolean) => Promise<boolean>;
  lock: () => Promise<boolean>;
  unlock: () => Promise<boolean>;
  cancel: () => Promise<boolean>;
  /** The version of the split the host has checked. Only that one can be confirmed; null when there's none. */
  reviewed: number | null;
  /** The host has checked the split as it is at this version. */
  review: (version: number) => void;
  /** Saves the split the host checked. If the bill has moved on since, the ledger refuses and nothing is saved. */
  confirm: (expectedVersion: number) => Promise<boolean>;
  matchGuest: (guestId: string, name: string, memberId: string | null) => Promise<void>;
  leave: () => void;
};

/** A bill that exists only on this screen: version 0, until the first photo or item is sent. */
export function draftBill(o: { id: string; title: string; currency: string; payer: { id: string; displayName: string }; meId: string }): TableSession {
  return {
    id: o.id, title: o.title, currency: o.currency, status: "open", version: 0, payerMemberId: o.payer.id, payerDisplayName: o.payer.displayName, expenseId: null,
    viewer: { kind: "member", id: o.meId }, items: [], charges: [], guests: [], preview: [], scan: null,
  };
}

const codeOf = (error: unknown) => (error as LedgerProblem | undefined)?.code ?? "unexpected";

/** Everything the host's slip can do, and the bill behind it. Nothing here throws: what went wrong is in `error`. */
export function useHostBill(initial: TableSession, groupId: string): HostBill {
  const ledger = useLedger();
  const { me, nameOf, reload: reloadGroup } = useGroup();
  const [created, setCreated] = useState(initial.version > 0);
  const { session, connection, apply, refresh } = useTableSession(initial, groupId, created);
  const [pending, setPending] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, tipPicked] = useReducer((n: number) => n + 1, 0); // the remembered tip isn't React state

  const id = initial.id;
  const path = { params: { path: { groupId, sessionId: id } } };

  // The newest bill we know of, for work that spans several requests (and may outlive the screen).
  const latest = useRef(initial);
  if (session.version >= latest.current.version) latest.current = session;
  const take = useCallback(
    (next: TableSession) => {
      if (next.version < latest.current.version) return;
      latest.current = next;
      if (next.version > 0) setCreated(true);
      apply(next);
    },
    [apply],
  );
  const claims = useClaims({ groupId, session, myName: me.displayName, apply: take, refresh, onError: setError });

  const left = useRef(false);
  const working = useRef(0);
  const sending = useRef(false);

  /** Counts as busy while `work` runs. If the screen has gone meanwhile, what it left behind is tidied up after. */
  async function whileBusy<T>(work: () => Promise<T>): Promise<T> {
    working.current += 1;
    setPending((n) => n + 1);
    try {
      return await work();
    } finally {
      working.current -= 1;
      setPending((n) => n - 1);
      if (left.current) tidyUp();
    }
  }

  /** One request that answers with the bill. Shows its problem; null when it didn't work. */
  async function send(request: () => Promise<LedgerResult<TableSession> | LedgerResult<unknown>>): Promise<TableSession | null> {
    setError(null);
    try {
      const r = await request();
      if (r.response.ok && r.data) {
        take(r.data as TableSession);
        return r.data as TableSession;
      }
      setError(errorMessage(codeOf(r.error)));
    } catch {
      setError(errorMessage("network"));
    }
    return null;
  }

  // ---- Creating ----
  const creating = useRef<Promise<string | null> | null>(null);
  const maybeCreated = useRef(false); // a create had no answer: it may have worked
  const [maybe, setMaybe] = useState(false); // the same, for the screen

  async function find(): Promise<string | null> {
    const r = await ledger.GET("/groups/{groupId}/table-sessions/{sessionId}", path);
    if (r.data) take(r.data);
    return r.data ? null : r.response.status === 404 ? "not_found" : codeOf(r.error);
  }

  async function create(): Promise<string | null> {
    try {
      if (maybeCreated.current) {
        const missing = await find();
        if (missing !== "not_found") return missing;
      }
      const { title, currency, payerMemberId } = latest.current;
      maybeCreated.current = true;
      const r = await ledger.POST("/groups/{groupId}/table-sessions", { params: { path: { groupId } }, body: { id, title, currency, payerMemberId } });
      if (r.data) {
        take(r.data);
        return null;
      }
      if (codeOf(r.error) === "already_exists") return await find();
      maybeCreated.current = r.response.status >= 500;
      return codeOf(r.error);
    } catch {
      return "network";
    } finally {
      setMaybe(maybeCreated.current);
    }
  }

  /** Every photo and item waits for this. One request however many ask at once; null, or what went wrong. */
  async function ensureCreated(): Promise<string | null> {
    if (latest.current.version > 0) return null;
    creating.current ??= create().finally(() => (creating.current = null));
    return creating.current;
  }

  function change(d: Parameters<HostBill["change"]>[0]) {
    if (latest.current.version > 0 || creating.current || maybeCreated.current) return;
    take({ ...latest.current, ...d, payerDisplayName: nameOf(d.payerMemberId ?? latest.current.payerMemberId) });
  }

  // ---- Items and tip: one after another, so a slow save can't undo a newer one ----
  const edits = useRef<Promise<unknown>>(Promise.resolve());
  const editing = useRef(0);
  function inTurn(work: () => Promise<boolean>): Promise<boolean> {
    editing.current += 1;
    const next = edits.current.then(() => whileBusy(work)).finally(() => (editing.current -= 1));
    edits.current = next.catch(() => {});
    return next;
  }
  /** Waits for the saves still on their way: false when the last of those didn't work. */
  const saved = async () => editing.current === 0 || (await edits.current) !== false;

  const putCharges = (charges: TableSession["charges"]) => ledger.PUT("/groups/{groupId}/table-sessions/{sessionId}/charges", { ...path, body: { charges } });

  /** Brings the saved tip up to date. If that fails the slip says so itself (`tipBehind`), so it isn't an `error` too. */
  async function syncTip(): Promise<boolean> {
    const bill = latest.current;
    const choice = tipMemory.get(id);
    if (!choice || !tipBehind(bill)) return true;
    try {
      const tip = bill.charges.find((c) => c.kind === "tip");
      const r = await putCharges(withTip(bill.charges, tipMinor(choice, itemsTotal(bill)), tip?.id ?? randomUUID()));
      if (!r.data) return false;
      take(r.data);
      return true;
    } catch {
      return false;
    }
  }

  const saveItems: HostBill["saveItems"] = (next) =>
    inTurn(async () => {
      setError(null);
      const problem = await ensureCreated();
      if (problem) {
        setError(errorMessage(problem));
        return false;
      }
      const items = next(latest.current.items.map((i) => ({ id: i.id, description: i.description, quantity: i.quantity, lineTotalMinor: i.lineTotalMinor })));
      if (!(await send(() => ledger.PUT("/groups/{groupId}/table-sessions/{sessionId}/items", { ...path, body: { items } })))) return false;
      if (items.length > 0) await syncTip();
      else {
        // An empty slip has no tip or service charge either; left on, the next photo couldn't fill it.
        tipMemory.forget(id);
        if (latest.current.charges.length > 0) return (await send(() => putCharges([]))) !== null;
      }
      return true;
    });

  function setTip(choice: TipChoice): Promise<boolean> {
    tipMemory.set(id, choice);
    const saving = inTurn(syncTip); // before the redraw, so the slip never says the tip is behind when it's only on its way
    tipPicked();
    return saving;
  }

  // ---- Photos ----
  const reading = uploading || session.scan?.status === "parsing";
  const [waitedMs, setWaitedMs] = useState(0);
  useEffect(() => {
    if (!reading) return;
    const since = Date.now();
    const timer = setInterval(() => {
      const waited = Date.now() - since;
      setWaitedMs(waited);
      if (waited >= SLOW_SCAN_MS) clearInterval(timer);
    }, 1000);
    return () => {
      clearInterval(timer);
      setWaitedMs(0);
    };
  }, [reading]);

  async function scan(from: "camera" | "library") {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    try {
      if (from === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return setError(CAMERA_DENIED);
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false };
      const picked = from === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const asset = picked?.canceled ? null : picked?.assets?.[0];
      if (!asset) return;
      setUploading(true);
      const problem = await whileBusy(() => upload(asset));
      setError(errorMessage(problem ?? undefined));
    } catch {
      setError(errorMessage("unexpected"));
    } finally {
      sending.current = false;
      setUploading(false);
      if (left.current) tidyUp();
    }
  }

  async function upload(asset: ImagePicker.ImagePickerAsset): Promise<string | null> {
    const photo = await preparePhoto(asset).catch(() => null);
    if (!photo) return "upload_not_image";
    const problem = await ensureCreated();
    if (problem) return problem;
    const result = await uploadReceipt(
      photo,
      async (contentType) => {
        const r = await ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/scans", { ...path, body: { id: randomUUID(), contentType } });
        return r.data ? { scanId: r.data.scanId, uploadUrl: r.data.uploadUrl } : { error: codeOf(r.error) };
      },
      async (scanId) => {
        const r = await ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/scans/{scanId}/uploaded", { params: { path: { groupId, sessionId: id, scanId } } });
        // (This route declares no error body, so `error` is untyped.)
        return r.data ? { session: r.data, error: null } : { session: null, error: codeOf((r as { error?: unknown }).error) };
      },
    );
    if (result.session) take(result.session);
    return result.error;
  }

  // ---- A second photo's question ----
  const [answered, setAnswered] = useState<string | null | undefined>(undefined); // undefined until it's read: ask nothing yet
  useEffect(() => {
    let current = true;
    void loadAnswered(id).then(
      (scanId) => current && setAnswered((now) => now ?? scanId),
      () => current && setAnswered((now) => now ?? null),
    );
    return () => void (current = false);
  }, [id]);

  function answer(scanId: string) {
    setAnswered(scanId);
    void saveAnswered(id, scanId).catch(() => {});
  }

  const takeScan = () =>
    inTurn(async () => {
      const photo = latest.current.scan;
      if (!photo) return true;
      const before = tipOn(latest.current);
      const applied = await send(() => ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/scans/{scanId}/apply", { params: { path: { groupId, sessionId: id, scanId: photo.id } } }));
      if (!applied) return false;
      answer(photo.id);
      // The photo's charges replaced the bill's. Its own tip wins; without one, the tip from before goes back on.
      if (photo.suggestedCharges?.some((c) => c.kind === "tip" && c.amountMinor > 0)) tipMemory.forget(id);
      else if (!tipMemory.get(id) && before > 0) tipMemory.set(id, { kind: "amount", minor: before });
      await syncTip(); // (the slip says so itself if this fails)
      return true;
    });

  // ---- The split ----
  // A bill that's already locked opens on its split, so that's the one being checked.
  const [reviewed, setReviewed] = useState(initial.status === "locked" ? initial.version : null);
  function review(version: number) {
    setError(null);
    setReviewed(version);
  }
  const lock = () =>
    whileBusy(async () => {
      // A tap or a save still on its way belongs in the split. If one didn't work, the host sees that first.
      const landed = [await claims.settled(), await saved()];
      if (landed.includes(false)) return false;
      if (!someoneTapped(latest.current) || tipBehind(latest.current)) return false;
      const locked = await send(() => ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/lock", path));
      if (locked) setReviewed(locked.version);
      return locked !== null;
    });
  const unlock = () =>
    whileBusy(async () => {
      const unlocked = await send(() => ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/unlock", path));
      if (unlocked) setReviewed(null);
      return unlocked !== null;
    });
  const end = (request: () => Promise<LedgerResult<TableSession>>) =>
    whileBusy(async () => {
      const done = await send(request);
      if (done) tipMemory.forget(id);
      return done !== null;
    });
  const cancel = () => end(() => ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/cancel", path));
  const confirm = async (expectedVersion: number) => {
    // Ship the reviewed version before the ledger rollout. The current generated client only knows the path.
    // Remove this type projection when ConfirmTableSession declares expectedVersion in the live schema.
    const params = { ...path.params, query: { expectedVersion } } as typeof path.params;
    const done = await end(() => ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/confirm", { params }));
    // Never sent again from here: the bill may have changed, or be confirmed already, so show how it is now.
    if (!done) refresh();
    return done;
  };

  // One key per guest being added, kept until the ledger answers, so a retry or a double tap can't add them twice.
  const addKeys = useRef(new Map<string, string>());
  const matching = useRef(false);

  async function matchGuest(guestId: string, name: string, memberId: string | null) {
    if (matching.current) return; // already matching someone: ignore the second tap
    matching.current = true;
    try {
      await whileBusy(async () => {
        const target = memberId ?? (await addToGroup(guestId, name));
        if (target)
          await send(() =>
            ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/guests/{guestId}/map", { params: { path: { groupId, sessionId: id, guestId } }, body: { memberId: target } }),
          );
      });
    } finally {
      matching.current = false;
    }
  }

  /** A placeholder member the guest can take over later. Their id, or null with the problem shown. */
  async function addToGroup(guestId: string, displayName: string): Promise<string | null> {
    const key = addKeys.current.get(guestId) ?? randomUUID();
    addKeys.current.set(guestId, key);
    try {
      const added = await ledger.POST("/groups/{groupId}/members", { params: { path: { groupId } }, body: { displayName }, headers: { "Idempotency-Key": key } });
      if (added.response.status < 500) addKeys.current.delete(guestId);
      if (added.data) {
        void reloadGroup();
        return added.data.id;
      }
      setError(errorMessage(codeOf(added.error)));
    } catch {
      setError(errorMessage("network"));
    }
    return null;
  }

  // ---- Leaving ----
  /** A bill that never got any items doesn't stay behind. While something is being sent or read it might still get some. */
  function tidyUp() {
    if (working.current > 0 || sending.current) return; // asked again when that finishes
    const bill = latest.current;
    const exists = bill.version > 0 || maybeCreated.current;
    if (!exists || bill.status !== "open" || bill.items.length > 0 || bill.scan?.status === "parsing") return;
    left.current = false;
    tipMemory.forget(id);
    // If this fails the bill stays in the group's list, where it can be cancelled later.
    void ledger.POST("/groups/{groupId}/table-sessions/{sessionId}/cancel", path).catch(() => {});
  }
  function leave() {
    left.current = true;
    tidyUp();
  }

  const remembered = tipMemory.get(id);
  const savedTip = tipOn(session);
  return {
    session: claims.session,
    connection, created, fixed: created || maybe, busy: pending > 0, uploading, waitedMs, error, setError, change, scan, saveItems,
    tip: remembered ?? (savedTip > 0 ? { kind: "amount", minor: savedTip } : null),
    setTip, retryTip: () => inTurn(syncTip),
    question: answered === undefined ? null : scanQuestion(claims.session, answered),
    takeScan, keepMine: () => session.scan && answer(session.scan.id),
    claim: claims.claim, lock, unlock, cancel, reviewed, review, confirm, matchGuest, leave,
  };
}
