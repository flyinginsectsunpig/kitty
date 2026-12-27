import { planResources, PlanRequestError, type PlanResourceDetail, type PlanWrite } from "@kitty/core";
import { formatMoney, parseMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, AppState, Pressable, Text, View } from "react-native";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { ErrorBanner } from "../components/ErrorBanner";
import { OfflineNote } from "../components/OfflineNote";
import { Card, Screen } from "../components/Screen";
import { TextField } from "../components/TextField";
import { useLivePlan } from "../hooks/useLivePlan";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useLedger } from "../ledger";
import { readCache, writeCache } from "../offline/cache";
import { listCacheName, listKey } from "../offline/listTicks";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space } from "../theme";
import { ListCheckout } from "./ListCheckout";
import { blocked, createCheckoutSubmitter, type CheckoutReview } from "./listCheckoutModel";
import { ListItemDetails } from "./ListItemDetails";
import { factsLine, itemAdd, listFacts, needsNames, type ListFacts } from "./listItemModel";
import { listAddSignal } from "./planActions";
import type { PlanReactions } from "./planFeed";
import { PlanManagement, usePlanManagement } from "./PlanManagement";
import { creationOf, listManageContext, MANAGE_MESSAGES } from "./planManagementModel";
import { planReactions } from "./PlannerKitty";
import { CrumpledSlip, momentTap, PawStrike, tickMoments } from "./PlanMoments";
import { momentTiming, type MomentTiming, type TickMoments } from "./planMomentsModel";
import { PlanPeople } from "./PlanPeople";
import { readSlip, slipReading } from "./readSlip";
import { usePlanMotion } from "./usePlanMotion";

/**
 * What the screen keeps of a list, on screen and on the phone: no prices, no activity, nothing about money. Who the caller
 * is, who started the list (from its own creation entry) and whether it's closed say who may rename or close it. Each
 * item's rough price and who added it are the ledger's answer only (ListFacts), held in memory and never saved.
 */
type ListItemCopy = { id: string; text: string; quantity: number | null; position: number; ticked: boolean };
type ListCopy = { version: number; title: string; items: ListItemCopy[]; meId: string | null; creatorId: string | null; closed: boolean };

function copyOf(detail: PlanResourceDetail): ListCopy {
  const items = (detail.items ?? []).map(({ id, text, quantity, position, ticked }) => ({ id, text, quantity, position, ticked }));
  return {
    version: detail.version, title: detail.plan.title, items: items.sort((a, b) => a.position - b.position), meId: detail.meId,
    creatorId: creationOf(detail.plan.id, detail.activity)?.actorId ?? null, closed: detail.plan.closed === true,
  };
}

/** A copy from the phone, or null; one saved before it kept who's who says nobody, and open. */
function copyFrom(v: unknown): ListCopy | null {
  const c = v as Partial<ListCopy> | null;
  if (typeof c !== "object" || c === null || !Number.isInteger(c.version) || typeof c.title !== "string" || !Array.isArray(c.items)) return null;
  const id = (s: unknown) => (typeof s === "string" && s.trim() !== "" ? s : null);
  return { version: c.version!, title: c.title, items: c.items, meId: id(c.meId), creatorId: id(c.creatorId), closed: c.closed === true };
}

const kindOf = (e: unknown) => (e instanceof PlanRequestError ? e.kind : "network");
const messageOf = (e: unknown) => (e instanceof PlanRequestError ? e.message : new PlanRequestError("network", 0, undefined, undefined).message);
const label = (item: ListItemCopy) => (item.quantity !== null && item.quantity > 1 ? `${item.text} × ${item.quantity}` : item.text);
const itemMoney = { parse: parseMoney, format: formatMoney };
const NO_DETAILS = { quantity: "", price: "" };

/**
 * One shared list (phase 4), for embedding in a route. Ticks work offline: they're saved on the phone for this account
 * and sync on reconnect, foreground or pull to refresh, shown as waiting until then. Adding, reordering and finishing
 * the shop need a connection. It stays live through the plan hub, re-reading on each change, and never shows an older
 * copy over a newer one. An item the ledger confirmed adding goes to `reactions` (the app's one queue by default), once.
 * Whoever started the list, or the group's coordinator (read from the group), can rename it or close it for good
 * (PlanManagement), never beside another change to it; a closed list takes no more ticks, items, moves or shops.
 * With `people`, it leads to the group's People page, without reading the group for it. An item can be added with a
 * quantity and rough price (ListItemDetails); the ledger's own copy says each item's price and who added it, reading the
 * group for names only when someone else added one. The phone's copy says neither, and a price is never a payment.
 */
export function ListScreen(props: ListScreenProps) {
  const { userKey } = useOffline();
  // A new account, group or list is a new screen: no draft, busy state, copy or error carries over, and replies to the
  // last one's requests land on a screen that's gone.
  return <ListView key={`${userKey}:${listKey(props.groupId, props.planId)}`} {...props} />;
}

export type ListScreenProps = {
  groupId: string;
  planId: string;
  reactions?: PlanReactions;
  /** Ticks the ledger applied, for Kitty's paw strike; the app's one channel by default. */
  strikes?: TickMoments;
  /** The group's name and the way to its People page; `fresh` when the group was made with this list just now. */
  people?: { groupName: string; fresh: boolean; onOpen: () => void };
};

/** A moment playing on the list: a paw strike on one item, or a recorded shop's slip; `id` tells one from the next. */
type Moment = { id: string; timing: MomentTiming };

/** The slip held still in the pencil cat's paws: one timing, so a moment stilled halfway keeps it across renders. */
const STILL_SLIP = momentTiming("crumple", true);
/** In front of the person: anything AppState says but in the background or covered by the system (a picker, the shade). */
const awake = (state: unknown) => state !== "background" && state !== "inactive";

function ListView({ groupId, planId, reactions = planReactions, strikes = tickMoments, people }: ListScreenProps) {
  const styles = useStyles();
  const ledger = useLedger();
  const { userKey, online, ticks, tickItem, listCopies, listNotes, dismissListNote, forgetList, syncNow } = useOffline();
  // Kitty's moments keep still until the phone says animations may move, and if it never says; one moving when they're
  // removed ends still at once and never moves again.
  const still = usePlanMotion() !== false;
  const motion = useRef(still);
  motion.current = still;
  // Only for the list in front of the person: this screen in view and the app in front, said at once for replies that land
  // between renders. Leaving ends a moment at once, and coming back never plays it or any confirmed meanwhile.
  const focused = useRef(false);
  const active = useRef(awake(AppState.currentState));
  const [inView, setInView] = useState(false);
  const look = useCallback(() => setInView(focused.current && active.current), []);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      look();
      return () => {
        focused.current = false;
        look();
      };
    }, [look]),
  );
  useEffect(() => {
    const app = AppState.addEventListener("change", (state) => {
      active.current = awake(state);
      look();
    });
    return () => app.remove();
  }, [look]);
  const [strike, setStrike] = useState<(Moment & { itemId: string }) | null>(null);
  const [slip, setSlip] = useState<Moment | null>(null);
  const plans = useMemo(() => planResources(ledger, groupId, randomUUID), [ledger, groupId]);
  const key = listKey(groupId, planId);
  const cacheName = listCacheName(groupId, planId);

  const [list, setList] = useState<ListCopy | null>(null);
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // An item's quantity and rough price, open only when asked for: closed, nothing of them is sent.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [details, setDetails] = useState(NO_DETAILS);
  // The ledger's word on each item's price and who added it, and the group's names to say who: null from the phone's copy.
  const [facts, setFacts] = useState<ListFacts | null>(null);
  const [names, setNames] = useState<ReadonlyMap<string, string> | null>(null);
  const [busy, setBusy] = useState<"add" | "order" | null>(null);
  const shown = useRef(-1); // the version on screen: older answers never replace it
  const fromCache = useRef(false); // what's on screen is the phone's copy (the offline note says so)
  const latest = useRef(0);
  const alive = useRef(true);
  const adding = useRef<{ key: string; write: PlanWrite } | null>(null);
  const groupOut = useRef(false);
  const [shopping, setShopping] = useState(false);
  const [shopNote, setShopNote] = useState<string | null>(null);
  const [leadId, setLeadId] = useState<string | null>(null);
  const leads = useRef(0);
  const reachable = useRef(false);
  // One per screen, so a shop sent without an answer stays the one to send again, however often the form closes.
  const [submitter] = useState(() =>
    createCheckoutSubmitter({ start: (request) => plans.checkout(planId, request), online: () => reachable.current }),
  );

  /**
   * Shows `next` unless an equal or newer copy is already up; saved for offline when it came from the ledger, without
   * `facts`, which only a ledger answer has.
   */
  const accept = useCallback((next: ListCopy, savedAt: number | null, nextFacts: ListFacts | null) => {
    if (!alive.current) return false; // a late reply for a screen that's gone: never saved under its account again
    if (next.version < shown.current || (savedAt !== null && next.version === shown.current)) return false;
    shown.current = next.version;
    fromCache.current = savedAt !== null;
    setList(next);
    setFacts(savedAt === null ? nextFacts : null);
    setOfflineSince(savedAt);
    setGone(false);
    setLoadError(null);
    if (savedAt === null && userKey) void writeCache(userKey, cacheName, next).catch((e) => console.warn("list: couldn't save the copy", e));
    return true;
  }, [userKey, cacheName]);

  /** The ledger's answer, with what it says of each item beyond its words. */
  const take = useCallback((detail: PlanResourceDetail) => accept(copyOf(detail), null, listFacts(detail)), [accept]);

  const goneNow = useCallback(() => {
    shown.current = Number.MAX_SAFE_INTEGER; // nothing more of this list shows
    setList(null);
    setGone(true);
    void forgetList(groupId, planId).catch((e) => console.warn("list: couldn't forget it", e));
  }, [forgetList, groupId, planId]);

  /**
   * The group's coordinator, who may rename or close the list too, and its members' names, to say who added what: read
   * from the group, never assumed, none when unread. The names are only ever held here, never saved.
   */
  const readGroup = useCallback(async () => {
    const request = ++leads.current;
    const current = () => alive.current && request === leads.current;
    groupOut.current = true;
    try {
      const reply = await ledger.GET("/groups/{groupId}", { params: { path: { groupId } } });
      if (!current()) return;
      setLeadId(typeof reply.data?.coordinatorMemberId === "string" ? reply.data.coordinatorMemberId : null);
      if (reply.data) setNames(new Map(reply.data.members.map((m) => [m.id, m.displayName.trim() || "a member"])));
    } catch {
      if (current()) setLeadId(null);
    } finally {
      if (request === leads.current) groupOut.current = false;
    }
  }, [ledger, groupId]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    const current = () => alive.current && request === latest.current;
    try {
      const detail = await plans.get(planId);
      if (!current()) return;
      if (detail.plan.kind !== "list") return goneNow();
      const next = copyOf(detail);
      // Only someone who didn't start it needs the group read to know whether they coordinate it (the names come with it).
      if (take(detail) && (next.creatorId === null || next.creatorId !== next.meId)) void readGroup();
    } catch (e) {
      if (!current()) return;
      const kind = kindOf(e);
      if (kind === "forbidden" || kind === "not-found") return goneNow();
      if (kind === "network" && fromCache.current) return; // still offline: the note already says so
      const copy = kind === "network" && userKey ? await readCache<unknown>(userKey, cacheName).catch(() => null) : null;
      if (!current()) return;
      const kept = copy ? copyFrom(copy.data) : null;
      if (copy && kept && accept(kept, copy.savedAt, null)) return;
      setLoadError(messageOf(e));
    }
  }, [plans, planId, userKey, cacheName, accept, take, goneNow, readGroup]);

  // Someone else added an item and the group's names aren't known yet: read once for them, only now it's needed.
  useEffect(() => {
    if (names === null && !groupOut.current && needsNames(facts)) void readGroup();
  }, [facts, names, readGroup]);

  // Keyed by account, group and list (ListScreen), so this runs once per screen: it starts from nothing.
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What a sync read or changed: shown when newer; null means this user can't see the list any more. Only what syncs
  // report after the screen opened: anything earlier is older than the screen's own load.
  const synced = listCopies[key];
  const before = useRef(synced);
  useEffect(() => {
    if (synced === before.current) return;
    before.current = synced;
    if (synced === null) goneNow();
    else if (synced !== undefined) take(synced);
  }, [synced, take, goneNow]);

  // Kitty's paw strike: only a tick the ledger applied, on this list, for this account, while it's open and in view with
  // that item on screen (not still loading, nor gone) and no checkout over it. Never on the tap.
  const onScreen = useRef(list);
  onScreen.current = list;
  const covered = useRef(shopping);
  covered.current = shopping;
  useEffect(
    () =>
      strikes.subscribe((t) => {
        if (!alive.current || t.user !== userKey || t.groupId !== groupId || t.planId !== planId) return;
        if (!focused.current || !active.current || covered.current) return;
        if (!onScreen.current?.items.some((i) => i.id === t.itemId)) return;
        momentTap();
        setStrike({ id: t.operationId, itemId: t.itemId, timing: momentTiming("strike", motion.current) });
      }),
    [strikes, userKey, groupId, planId],
  );
  useEffect(() => {
    if (!strike) return;
    const timer = setTimeout(() => setStrike((s) => (s === strike ? null : s)), strike.timing.total);
    return () => clearTimeout(timer);
  }, [strike]);
  useEffect(() => {
    if (!slip) return;
    const timer = setTimeout(() => setSlip((s) => (s === slip ? null : s)), slip.timing.total);
    return () => clearTimeout(timer);
  }, [slip]);
  // Left, sent to the background or covered by the checkout: what plays ends at once, never to be played again.
  const showing = inView && !shopping;
  useEffect(() => {
    if (showing) return;
    setStrike(null);
    setSlip(null);
  }, [showing]);
  // Animations removed halfway: the paw has no still picture, and the slip is in the cat's paws at once.
  useEffect(() => {
    if (!still) return;
    setStrike((s) => (s?.timing.animate ? null : s));
    setSlip((s) => (s?.timing.animate ? { id: s.id, timing: STILL_SLIP } : s));
  }, [still]);
  // The item struck has gone from the list: the strike goes with it, so it never comes back with the item.
  useEffect(() => {
    if (strike && !list?.items.some((i) => i.id === strike.itemId)) setStrike(null);
  }, [list, strike]);
  const shops = useRef(0);

  const { status } = useLivePlan(groupId, (version) => {
    if (version === null || version > shown.current) void load();
  }, !gone);

  const pull = usePullToRefresh(() => syncNow().finally(load));

  const waiting = useMemo(
    () => new Map(ticks.filter((t) => t.groupId === groupId && t.planId === planId).map((t) => [t.itemId, t.ticked])),
    [ticks, groupId, planId],
  );
  const connected = online && offlineSince === null;
  useEffect(() => {
    reachable.current = connected;
  }, [connected]);

  const fresh = useCallback((detail: PlanResourceDetail) => void take(detail), [take]);
  const shopped = useCallback((detail: PlanResourceDetail, shop: CheckoutReview) => {
    if (!alive.current) return;
    take(detail); // the ledger's answer: the ticked items gone, the rest where they were
    setShopping(false);
    const note = `Shop recorded: ${shop.amountText} · ${shop.destination}${shop.budget === null ? "" : ` · Budget: ${shop.budget}`}.`;
    setShopNote(note); // kept on screen however it was recorded
    // Recorded by the ledger's word, with the list in front of the person: said once, and the slip, crumpled, to the pencil
    // cat, beside the note, with one light haptic. Out of view, only the note: nothing is said, felt or played on return.
    if (!focused.current || !active.current) return;
    AccessibilityInfo.announceForAccessibility(note);
    momentTap();
    setSlip({ id: String(++shops.current), timing: momentTiming("crumple", motion.current) });
  }, [take]);

  // Renaming or closing: only against a copy the ledger just gave, and never beside another write to the list. A shop open,
  // sent or waiting, an add or move out, or ticks still to sync hold it back; while it's out or waiting, they all wait.
  const pendingTicks = waiting.size;
  const manage = usePlanManagement({
    plans,
    planId,
    ctx: list && list.meId !== null && offlineSince === null
      ? listManageContext({ planId, title: list.title, version: list.version, meId: list.meId, creatorId: list.creatorId, closed: list.closed }, leadId)
      : null,
    online: connected,
    held: busy !== null || shopping || submitter.sending || submitter.pending !== null ? MANAGE_MESSAGES.held
      : pendingTicks > 0 ? MANAGE_MESSAGES.ticks : null,
    money: { format: formatMoney },
    onBegin: () => {
      setShopNote(null);
      setActionError(null);
    },
    // Saved by the ledger's word: its answer straight away, then the list read again.
    onDone: (detail) => {
      take(detail);
      void load();
    },
    onGone: goneNow,
    onReload: () => void load(),
  });

  const fail = (e: unknown) => {
    const kind = kindOf(e);
    if (kind === "forbidden" || kind === "not-found") return goneNow();
    if (kind === "conflict") void load(); // show what changed; they decide again
    setActionError(messageOf(e));
  };

  const toggle = async (item: ListItemCopy) => {
    if (list?.closed || manage.isBusy()) return;
    setActionError(null);
    const now = waiting.get(item.id) ?? item.ticked;
    try {
      await tickItem({ groupId, planId, itemId: item.id, ticked: !now, observed: item.ticked });
    } catch {
      setActionError("Couldn't save that tick on this phone. Try again.");
    }
  };

  const add = async () => {
    if (!draft.trim() || !list || busy || list.closed || manage.isBusy()) return;
    // Checked against the ledger's limits first: nothing that would be refused is sent.
    const checked = itemAdd({ text: draft, ...(detailsOpen ? details : NO_DETAILS) }, facts?.currency ?? "", itemMoney);
    if ("error" in checked) return setActionError(checked.error);
    manage.reset();
    // A retry of the same words, quantity and price resends the same write, so a lost reply can't add it twice.
    if (adding.current?.key !== checked.key) adding.current = { key: checked.key, write: plans.addItem(planId, { version: list.version, ...checked.add }) };
    const { write } = adding.current;
    setBusy("add");
    setActionError(null);
    try {
      const detail = await write.send();
      if (!alive.current) return; // another account or list is on screen now
      adding.current = null;
      setDraft("");
      setDetails(NO_DETAILS);
      setDetailsOpen(false);
      take(detail);
      // Confirmed by the ledger, so Kitty scribbles on the feed; a retry's stored answer carries the same operation ID.
      if (userKey) reactions.confirm(listAddSignal(userKey, groupId, write.id, detail));
    } catch (e) {
      if (!alive.current) return;
      const err = e instanceof PlanRequestError ? e : null;
      const sameAgain = !err || err.kind === "network" || err.code === "request_in_progress";
      if (!sameAgain && adding.current?.write === write) adding.current = null;
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const move = async (index: number, by: -1 | 1) => {
    if (!list || busy || list.closed || manage.isBusy()) return;
    manage.reset();
    const order = list.items.map((i) => i.id);
    const [moved] = order.splice(index, 1);
    if (moved === undefined) return;
    order.splice(index + by, 0, moved);
    setBusy("order");
    setActionError(null);
    try {
      take(await plans.reorderItems(planId, { version: list.version, itemIds: order }).send());
    } catch (e) {
      if (alive.current) fail(e); // a failure for a screen that's gone tells no one
    } finally {
      setBusy(null);
    }
  };

  if (gone) {
    return (
      <Screen>
        <View style={styles.center} accessibilityRole="alert">
          <Text style={styles.muted}>This list is no longer available.</Text>
        </View>
      </Screen>
    );
  }

  if (!list) {
    return (
      <Screen>
        {loadError ? (
          <View style={styles.center}>
            <ErrorBanner message={loadError} />
            <Button title="Try again" variant="secondary" onPress={() => void load()} />
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator accessibilityLabel="Loading the list" />
          </View>
        )}
      </Screen>
    );
  }

  const note = listNotes[key];
  const pendingCount = pendingTicks;
  const unanswered = submitter.pending !== null;
  const why = blocked({ connected, waitingTicks: pendingCount, ticked: list.items.filter((i) => i.ticked).length });
  // A closed list takes no more changes; while a rename or close is out or waiting, nothing else on it goes either.
  const shut = list.closed || manage.busy;
  // As drawn this render, before the effects above catch up: nothing out of view, nothing moving once animations go.
  const struck = strike && showing && !(still && strike.timing.animate) ? strike : null;
  const tossed = slip && showing ? (still && slip.timing.animate ? { id: slip.id, timing: STILL_SLIP } : slip) : null;
  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <Text accessibilityRole="header" style={styles.title}>{list.title}</Text>
      {list.closed && <Text style={styles.small}>{CLOSED}</Text>}
      {offlineSince !== null && <OfflineNote since={offlineSince} />}
      {offlineSince === null && !online && (
        <View style={styles.offline} accessibilityRole="alert">
          <Text style={styles.small}>Offline · ticks save on this phone and sync when you're back</Text>
        </View>
      )}
      {loadError && <ErrorBanner message={loadError} />}
      <ErrorBanner message={actionError} />
      {note && (
        <Card>
          <Text style={styles.body} accessibilityRole="alert">{note}</Text>
          <Button title="OK" variant="secondary" accessibilityLabel="Dismiss the sync note" onPress={() => dismissListNote(key)} />
        </Card>
      )}
      {pendingCount > 0 && (
        <View style={styles.waiting} accessibilityLiveRegion="polite">
          <Text style={styles.small}>{pendingCount === 1 ? "1 tick waiting to sync" : `${pendingCount} ticks waiting to sync`}</Text>
          {online && <Button title="Sync now" variant="secondary" onPress={() => void syncNow()} />}
        </View>
      )}

      {list.items.length === 0 ? (
        <Card>
          <Text style={styles.muted}>Nothing on this list yet.</Text>
        </Card>
      ) : (
        <View style={styles.card}>
          {list.items.map((item, i) => {
            const pending = waiting.has(item.id);
            const ticked = waiting.get(item.id) ?? item.ticked;
            // Only from the ledger's own answer: the phone's copy has no prices or names to say.
            const said = offlineSince === null ? factsLine(facts, item.id, names, itemMoney) : null;
            return (
              <View key={item.id} style={[styles.row, i > 0 && styles.line]}>
                <View style={styles.grow}>
                  <Checkbox
                    label={label(item)}
                    checked={ticked}
                    accessibilityLabel={pending ? `${label(item)}, waiting to sync` : label(item)}
                    onChange={() => void toggle(item)}
                    disabled={shut}
                  />
                  {said && <Text style={styles.small}>{said}</Text>}
                  {pending && <Text style={styles.small}>Waiting to sync</Text>}
                </View>
                {struck?.itemId === item.id && <PawStrike key={struck.id} timing={struck.timing} />}
                <Mover label={`Move ${item.text} up`} glyph="↑" disabled={!connected || busy !== null || shut || i === 0} onPress={() => void move(i, -1)} />
                <Mover
                  label={`Move ${item.text} down`}
                  glyph="↓"
                  disabled={!connected || busy !== null || shut || i === list.items.length - 1}
                  onPress={() => void move(i, 1)}
                />
              </View>
            );
          })}
        </View>
      )}

      <Card>
        <TextField label="New item" value={draft} onChangeText={setDraft} editable={connected && !list.closed} returnKeyType="done" onSubmitEditing={() => void add()} />
        {facts !== null && connected && (
          <ListItemDetails
            open={detailsOpen}
            quantity={details.quantity}
            price={details.price}
            currency={facts.currency}
            disabled={shut || busy === "add"}
            onOpen={() => setDetailsOpen(true)}
            onClose={() => {
              setDetailsOpen(false);
              setDetails(NO_DETAILS);
              setActionError(null);
            }}
            onQuantity={(quantity) => setDetails((d) => ({ ...d, quantity }))}
            onPrice={(price) => setDetails((d) => ({ ...d, price }))}
          />
        )}
        <Button title="Add" onPress={() => void add()} disabled={!connected || shut || draft.trim() === ""} busy={busy === "add"} />
        {!connected && <Text style={styles.small}>Adding and reordering need a connection.</Text>}
        {connected && status === "offline" && <Text style={styles.small}>Live updates paused · pull to refresh</Text>}
      </Card>

      {people && <PlanPeople groupName={people.groupName} fresh={people.fresh} online={online} onOpen={people.onOpen} />}

      {shopping ? (
        <ListCheckout
          groupId={groupId}
          planId={planId}
          plans={plans}
          submitter={submitter}
          connected={connected}
          waitingTicks={pendingCount}
          shownVersion={list.version}
          readSlip={slipReading() ? readSlip : undefined}
          onFresh={fresh}
          onDone={shopped}
          onGone={goneNow}
          onClose={() => setShopping(false)}
        />
      ) : (
        <Card>
          {tossed && <CrumpledSlip key={tossed.id} timing={tossed.timing} />}
          {/* Said once as it's recorded (announced), not again as a live region. */}
          {shopNote && <Text style={styles.body}>{shopNote}</Text>}
          <Button
            title="Done shopping"
            onPress={() => {
              if (manage.isBusy()) return;
              manage.reset();
              setShopNote(null);
              setShopping(true);
            }}
            disabled={manage.busy || (!unanswered && (why !== null || list.closed))}
          />
          {unanswered ? <Text style={styles.small}>Your last shop is waiting for an answer.</Text> : why && <Text style={styles.small}>{why}</Text>}
        </Card>
      )}

      <PlanManagement manage={manage} />
    </Screen>
  );
}

const CLOSED = "This list is closed: nothing more can be added, ticked, reordered or shopped.";

function Mover({ label: name, glyph, disabled, onPress }: { label: string; glyph: string; disabled: boolean; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [styles.mover, pressed && styles.pressed, disabled && styles.off]}
    >
      <Text style={styles.glyph}>{glyph}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  center: { gap: space.md, paddingVertical: space.xxl, alignItems: "stretch", justifyContent: "center" },
  title: { fontSize: font.xl, fontWeight: "700", color: c.text },
  muted: { color: c.muted, fontSize: font.base, textAlign: "center" },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  offline: { paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.field, backgroundColor: c.border },
  waiting: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md, padding: space.md, borderRadius: radius.field, backgroundColor: c.warnBg },
  card: { backgroundColor: c.card, borderRadius: radius.card, borderWidth: 1, borderColor: c.border, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: space.xs, paddingHorizontal: space.md, minHeight: 56 },
  line: { borderTopWidth: 1, borderColor: c.border },
  grow: { flex: 1 },
  mover: { width: 44, height: 44, borderRadius: radius.field, alignItems: "center", justifyContent: "center" },
  pressed: { backgroundColor: c.brand50 },
  off: { opacity: 0.4 },
  glyph: { fontSize: font.lg, color: c.text },
}));
