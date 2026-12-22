import { isUuid, myPlans, type MyPlan, type PlanResource } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, BackHandler, Pressable, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { keepWhole, setWidth, unbroken } from "../groups/HouseholdFridge";
import { Icon } from "../components/Icon";
import { OfflineNote } from "../components/OfflineNote";
import { Card, Screen } from "../components/Screen";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../hooks/useReloadOnReturn";
import { useLedger } from "../ledger";
import { readCache, writeCache } from "../offline/cache";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { ListScreen } from "./ListScreen";
import { PlanDetail } from "./PlanDetail";
import {
  createFeedLoader, FEED_MESSAGES, findRow, keyOf, localDay, planFeed, PLANS_CACHE, withConfirmed, type FeedRow, type PlanReactions,
  type PlanTarget,
} from "./planFeed";
import { PlannerKitty, PotBar, Scribble, usePlanReaction, type Playing } from "./PlannerKitty";
import { PlanMark } from "./PlanMark";
import { BellRing, BudgetPeek, CoinDrop, FishConfetti, goalMarks, momentTap, PaidStamp, Picture, TornStub } from "./PlanMoments";
import { budgetMood, momentTiming, type BudgetMood, type GoalMarks, type MomentTiming } from "./planMomentsModel";
import { StartPlan, useStartSubmitter } from "./StartPlan";
import { usePlanMotion } from "./usePlanMotion";
import type { EditorAction } from "./planManagementModel";
import type { StartedPlan } from "./startPlanModel";

export const feedMoney = { format: formatMoney };

type FeedState = { user: string | null; plans: MyPlan[] | null; savedAt: number | null; error: string | null; loading: boolean };
const nothing = (user: string | null): FeedState => ({ user, plans: null, savedAt: null, error: null, loading: true });

export type PlanFeed = Omit<FeedState, "user"> & {
  reload(): Promise<void>;
  /** Shows `plan` as the ledger confirmed it in reply to a save, here and in the phone's copy, until the next read. */
  confirmed(groupId: string, plan: PlanResource): void;
};

/**
 * The signed-in account's plans from /me/plans, for the Plans tab and Home's Next up. Saved on the phone for that account
 * only; without a connection it shows that copy and when it was saved. Only the newest read lands, and a read answering
 * after the account changed is dropped unseen and unsaved. Reads again after a sync sent something.
 */
export function usePlanFeed(): PlanFeed {
  const ledger = useLedger();
  const { userKey, version } = useOffline();
  const [state, setState] = useState<FeedState>(() => nothing(userKey));
  const loader = useMemo(
    () =>
      userKey === null
        ? null
        : createFeedLoader({
            fetch: () => myPlans(ledger),
            store: { read: () => readCache<unknown>(userKey, PLANS_CACHE), write: (plans) => writeCache(userKey, PLANS_CACHE, plans) },
            warn: (message, e) => console.warn(message, e),
          }),
    [ledger, userKey],
  );
  useEffect(() => () => loader?.close(), [loader]);

  const update = useCallback((user: string | null, change: (was: FeedState) => Partial<FeedState>) => {
    setState((was) => {
      const base = was.user === user ? was : nothing(user);
      return { ...base, ...change(base) };
    });
  }, []);

  const reload = useCallback(async () => {
    if (!loader) return;
    const user = userKey;
    update(user, () => ({ loading: true }));
    const outcome = await loader.load();
    if (!outcome) return; // overtaken by a newer read, or the account is gone
    update(user, () =>
      outcome.kind === "fresh" ? { plans: outcome.plans, savedAt: null, error: null, loading: false }
      : outcome.kind === "cached" ? { plans: outcome.plans, savedAt: outcome.savedAt, error: outcome.error, loading: false }
      : { error: outcome.error, loading: false },
    );
  }, [loader, userKey, update]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const firstVersion = useRef(version);
  useEffect(() => {
    if (version !== firstVersion.current) void reload();
  }, [version, reload]);

  const mine = state.user === userKey ? state : nothing(userKey);
  const shown = useRef(mine.plans);
  shown.current = mine.plans;
  const confirmed = useCallback((groupId: string, plan: PlanResource) => {
    if (userKey === null || shown.current === null) return;
    const next = withConfirmed(shown.current, groupId, plan);
    update(userKey, () => ({ plans: next }));
    void writeCache(userKey, PLANS_CACHE, next).catch((e) => console.warn("plans: couldn't save the copy", e));
  }, [userKey, update]);

  return { plans: mine.plans, savedAt: mine.savedAt, error: mine.error, loading: mine.loading, reload, confirmed };
}

export type PlansScreenProps = {
  /** A plan to open once the feed has it (Home's Next up): both, or neither. */
  groupId?: string;
  planId?: string;
  /** Opens a plan that isn't a list. Without it, a pot, bill or budget opens right here in its details (PlanDetail), as a list does. */
  onOpenPlan?: (target: PlanTarget) => void;
  /** Starts a plan somewhere else. Without it, Kitty deals the cards right here (StartPlan) and the new plan opens as a row would. */
  onStartPlan?: () => void;
  /** The target was opened, or found missing: it isn't opened again. */
  onTargetHandled?: () => void;
  /** A group's Start a plan: Kitty deals the cards right here with that group chosen (one of mine; never guessed at). */
  startIn?: string;
  /** The cards for `startIn` were dealt: they aren't dealt again for it. */
  onStartHandled?: () => void;
  /** Where confirmed saves come from; the app's one queue by default. */
  reactions?: PlanReactions;
  /** Which pots already had their goal confetti; the app's one copy on the phone by default. */
  marks?: GoalMarks;
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

/** The Plans tab. Home's Next up and a group's plans open it with ?groupId=…&planId=…, and a group's Start a plan with ?start=…. */
export default function PlansRoute() {
  const params = useLocalSearchParams<{ groupId?: string | string[]; planId?: string | string[]; start?: string | string[] }>();
  const router = useRouter();
  const navigation = useNavigation();
  // The design's own big title and Kitty take the place of the tab's header.
  useLayoutEffect(() => navigation.setOptions({ headerShown: false }), [navigation]);
  const handled = useCallback(() => router.setParams({ groupId: undefined, planId: undefined }), [router]);
  const started = useCallback(() => router.setParams({ start: undefined }), [router]);
  // A pot's, bill's or budget's details open right here, as a list does; Home's target included.
  return <PlansScreen groupId={one(params.groupId)} planId={one(params.planId)} onTargetHandled={handled} startIn={one(params.start)} onStartHandled={started} />;
}

/**
 * Every plan I'm in across my groups (phase 5): Needs you, then On track, as the ledger orders them. A list opens right
 * here, with a way back (Android's back too), and so do other plans' details; `onOpenPlan` takes those instead when given.
 * Coming back reads the feed again, and the plan open, if any. After a save the ledger confirmed, there or in a list, Kitty
 * reacts on its row, once, back on the feed, with one light haptic (PlanMoments): a coin into a pot's bowl and its bar
 * drawn (fish confetti the first time it reaches its goal), a bill's bell and torn stub or its PAID stamp, a list's
 * scribble. A budget at 90% or over has Kitty peeking over its tin or covering its eyes, from the ledger's figures. Start a plan deals Kitty's cards right here (StartPlan), unless `onStartPlan`
 * takes it; a plan started there opens as its row would once the ledger has confirmed it. What a plan's details can't do
 * (stopping a monthly bill, some reversals) opens the group's focused editor, and back here after it.
 */
export function PlansScreen(props: PlansScreenProps) {
  const { userKey } = useOffline();
  // Another account is another screen: no list, notice, target or reaction carries over.
  return <PlansView key={userKey ?? ""} {...props} />;
}

/** `newGroup` while the group made with it is only known to be me: once its People page was opened, it isn't. */
type Open = PlanTarget & { groupName: string; newGroup?: boolean };

function PlansView({ groupId, planId, onOpenPlan, onStartPlan, onTargetHandled, startIn, onStartHandled, reactions, marks = goalMarks }: PlansScreenProps) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { userKey, online, syncNow } = useOffline();
  const feed = usePlanFeed();
  const { reload, confirmed } = feed;
  const motion = usePlanMotion();
  // Until the phone has said whether animations are removed, a moment waits; if it never says, nothing moves.
  const reduceMotion = motion !== false;
  // Only while the feed is the screen in view: a moment confirmed meanwhile plays on coming back, once.
  const [focused, setFocused] = useState(false);
  // The same, at once: a plan dealt as the screen is left is opened once it's back, never out of sight.
  const seen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      seen.current = true;
      setFocused(true);
      return () => {
        seen.current = false;
        setFocused(false);
      };
    }, []),
  );
  const [open, setOpen] = useState<Open | null>(null);
  const [starting, setStarting] = useState(false);
  // The cards are checking, sending or dealing: they aren't put away or dealt again, as Android's back leaves them.
  const [cardsBusy, setCardsBusy] = useState(false);
  const locked = starting && cardsBusy;
  const cardsLocked = useRef(locked);
  cardsLocked.current = locked;
  // The group a group's Start a plan chose for the cards, kept while they're out.
  const [startGroup, setStartGroup] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const starter = useStartSubmitter(); // this account's, so a plan sent without an answer outlives the cards
  const today = localDay(new Date());
  const model = useMemo(() => (feed.plans === null ? null : planFeed(feed.plans, { money: feedMoney, today })), [feed.plans, today]);
  const pull = usePullToRefresh(() => syncNow().finally(reload));
  // Back from the group's focused editor, a new group or a group's People page: the feed, and the plan open, if any, read again.
  const [returns, setReturns] = useState(0);
  useReloadOnReturn(() => {
    setReturns((n) => n + 1);
    return reload();
  });

  // The reaction whose pot reached its goal for the first time on this account (goalMarks): its fish confetti, once.
  const [confetti, setConfetti] = useState<string | null>(null);
  const rows = useRef(model);
  rows.current = model;
  const now = useRef<string | null>(null);
  const playing = usePlanReaction({
    user: userKey,
    // A list or plan saved to while open, or a save while the feed is out of view, under the cards or still loading,
    // reacts once it's back.
    paused: open !== null || starting || !focused || motion === null || model === null,
    reduceMotion,
    reactions,
    onStart: (r, timing) => {
      now.current = r.id;
      confirmed(r.groupId, r.plan);
      void reload();
      if (r.kind === "pencil" && r.celebrate && userKey !== null) {
        // Marked even with animations removed, so the goal never throws confetti later. Thrown only if the mark is in
        // while this reaction still plays and before the pencil has finished, so it's never late or on another row.
        const by = Date.now() + timing.delay + timing.draw;
        void marks.claim(userKey, r.key).then(
          (first) => first && timing.animate && now.current === r.id && Date.now() <= by && setConfetti(r.id),
          () => {},
        );
      }
      // One light haptic per confirmed save, as its moment starts on its row; a plan not on the feed is only announced.
      if (rows.current !== null && findRow(rows.current, r.groupId, r.planId) !== null) momentTap();
    },
  });
  now.current = playing?.reaction.id ?? null;
  const fish = useMemo(() => momentTiming("confetti", reduceMotion), [reduceMotion]);
  // What each budget's Kitty looks like, from the ledger's figures for that plan.
  const moods = useMemo(() => {
    const all = new Map<string, BudgetMood>();
    for (const p of feed.plans ?? []) {
      const mood = budgetMood(p.plan);
      if (mood) all.set(keyOf(p.groupId, p.plan.id), mood);
    }
    return all;
  }, [feed.plans]);

  const later = useRef<StartedPlan | null>(null);
  const openRow = useCallback(
    ({ groupId: group, planId: plan, kind, groupName, newGroup = false }: Open) => {
      later.current = null;
      setNotice(null);
      setStarting(false);
      setStartGroup(null);
      if (kind !== "list" && onOpenPlan) onOpenPlan({ groupId: group, planId: plan, kind });
      else setOpen({ groupId: group, planId: plan, kind, groupName, newGroup });
    },
    [onOpenPlan],
  );

  // A plan the ledger confirmed: the feed is read again for it, and it opens as its row would, once the screen's in view.
  const started = useCallback(
    (p: StartedPlan) => {
      if (!seen.current) return void (later.current = p);
      void reload();
      openRow({ groupId: p.groupId, planId: p.planId, kind: p.kind, groupName: p.groupName, newGroup: p.newGroup });
    },
    [reload, openRow],
  );
  useEffect(() => {
    if (focused && later.current !== null) started(later.current);
  }, [focused, started]);

  const close = useCallback(() => {
    setOpen(null);
    void reload(); // what was ticked, added, paid or pledged there
  }, [reload]);

  // The open plan's own group's People page, by the ID its details were read with; the plan stays open under it.
  const people = useCallback(
    (target: Open) => {
      if (!isUuid(target.groupId)) return;
      setOpen((o) => (o !== null && o.groupId === target.groupId && o.planId === target.planId ? { ...o, newGroup: false } : o));
      router.push(`/groups/${target.groupId}/members`);
    },
    [router],
  );

  // The open plan's own group's Activity, on its Plans filter and narrowed to this plan, by the IDs its details were read with.
  const history = useCallback(
    (target: Open) => {
      if (!isUuid(target.groupId) || !isUuid(target.planId)) return;
      router.push(`/groups/${target.groupId}/activity?show=plans&plan=${target.planId}`);
    },
    [router],
  );

  // What the open plan's details can't do, in its own group's focused editor, by the IDs and month its details were read with.
  const edit = useCallback(
    (target: Open, action: EditorAction, month: string) => {
      if (!isUuid(target.groupId) || !isUuid(target.planId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
      router.push({ pathname: "/groups/[id]/planning", params: { id: target.groupId, action, plan: target.planId, month } });
    },
    [router],
  );

  // A group's Start a plan: the cards, with that group chosen, once for each time it's asked.
  useEffect(() => {
    if (!startIn) return;
    onStartHandled?.();
    if (!isUuid(startIn) || onStartPlan || cardsLocked.current) return;
    setOpen(null);
    setNotice(null);
    setStartGroup(startIn);
    setStarting(true);
  }, [startIn, onStartHandled, onStartPlan]);

  // Only while the Plans screen is the one in view: on a page opened over it, Android's back is that page's.
  useFocusEffect(
    useCallback(() => {
      if (!open) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        close();
        return true;
      });
      return () => back.remove();
    }, [open, close]),
  );

  // Home's target opens once the feed has it; one it never has is said once the ledger has answered.
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!groupId || !planId) {
      handled.current = null;
      return;
    }
    const key = keyOf(groupId, planId);
    if (handled.current === key || model === null) return;
    const row = findRow(model, groupId, planId);
    if (!row && feed.loading) return;
    handled.current = key;
    if (row) openRow(row);
    else setNotice(FEED_MESSAGES.missing);
    onTargetHandled?.();
  }, [groupId, planId, model, feed.loading, openRow, onTargetHandled]);

  if (open) {
    return (
      <View style={styles.page}>
        <View style={[styles.backBar, { paddingTop: insets.top + space.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to Plans" onPress={close} hitSlop={12} style={styles.back}>
            <Icon name="back" color={c.text} size={22} />
            <Text style={styles.backText}>Plans</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="History"
            accessibilityHint={online ? `Opens this plan's history in ${open.groupName}'s Activity` : "Needs a connection"}
            accessibilityState={{ disabled: !online }}
            disabled={!online}
            onPress={() => history(open)}
            hitSlop={12}
            style={[styles.back, !online && styles.off]}
          >
            <Text style={styles.backText}>History</Text>
          </Pressable>
        </View>
        {open.kind === "list" ? (
          <ListScreen
            groupId={open.groupId}
            planId={open.planId}
            reactions={reactions}
            people={{ groupName: open.groupName, fresh: open.newGroup === true, onOpen: () => people(open) }}
          />
        ) : (
          <PlanDetail
            groupId={open.groupId}
            planId={open.planId}
            groupName={open.groupName}
            reactions={reactions}
            onPeople={() => people(open)}
            onEdit={(action, month) => edit(open, action, month)}
            returns={returns}
          />
        )}
      </View>
    );
  }

  const reaction = playing?.reaction ?? null;
  // Kitty's down on a row (drawing a pot's bar or scribbling on a list), or dealing the cards; a bill's bell and stamp are the bill's own.
  const away = starting || (playing !== null && playing.timing.animate && (reaction?.kind === "pencil" || reaction?.kind === "scribble"));
  // Fish only while this pot's own reaction still moves: stilled halfway, they never come back.
  const throwing = confetti !== null && reaction?.id === confetti && playing!.timing.animate;
  const rowProps = (row: FeedRow) => ({ mood: moods.get(row.key) ?? null, confetti: throwing && reaction?.key === row.key ? fish : null });
  const cheering = reaction?.kind === "pencil" && reaction.celebrate && !playing!.timing.animate;
  const start = () => {
    if (onStartPlan) return onStartPlan();
    if (locked) return;
    setStartGroup(null);
    setStarting((was) => !was);
  };
  const stopStarting = () => {
    setStarting(false);
    setStartGroup(null);
  };

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Text accessibilityRole="header" style={styles.h1}>Plans</Text>
        <View style={styles.headerEnd}>
          <View style={away ? styles.away : undefined} testID={away ? "header-kitty-away" : cheering ? "header-kitty-cheering" : "header-kitty"}>
            <PlannerKitty size={56} glasses={cheering ? "off" : "on"} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Start a plan"
            accessibilityState={onStartPlan ? undefined : { expanded: starting, disabled: locked }}
            disabled={locked}
            onPress={start}
            hitSlop={6}
            style={({ pressed }) => [styles.start, pressed && styles.startPressed]}
          >
            <Text style={styles.startText}>＋ Start a plan</Text>
          </Pressable>
        </View>
      </View>

      {starting && (
        <StartPlan
          key={startGroup ?? ""}
          submitter={starter}
          online={online}
          reduceMotion={reduceMotion}
          paused={!focused}
          groupId={startGroup}
          onClose={stopStarting}
          onStarted={started}
          onBusy={setCardsBusy}
        />
      )}
      {feed.savedAt !== null && feed.error === null && <OfflineNote since={feed.savedAt} />}
      {notice && (
        <View style={styles.notice} accessibilityRole="alert">
          <Text style={styles.sub}>{notice}</Text>
        </View>
      )}

      {model === null ? (
        feed.error && !feed.loading ? (
          <View style={styles.center}>
            <ErrorBanner message={feed.error} />
            <Button title="Try again" variant="secondary" onPress={() => void reload()} />
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator accessibilityLabel="Loading your plans" />
          </View>
        )
      ) : (
        <>
          <ErrorBanner message={feed.error} />
          {model.needsYou.length === 0 && model.onTrack.length === 0 ? (
            <Card>
              <Text style={styles.empty}>{FEED_MESSAGES.empty}</Text>
            </Card>
          ) : (
            <>
              {model.needsYou.length > 0 && (
                <Section title="Needs you" count={model.needsYou.length}>
                  {model.needsYou.map((row, i) => (
                    <PlanRow key={row.key} row={row} last={i === model.needsYou.length - 1} playing={playing} onPress={openRow} {...rowProps(row)} />
                  ))}
                </Section>
              )}
              {model.onTrack.length > 0 && (
                <Section title="On track">
                  {model.onTrack.map((row, i) => (
                    <PlanRow key={row.key} row={row} last={i === model.onTrack.length - 1} playing={playing} onPress={openRow} {...rowProps(row)} />
                  ))}
                </Section>
              )}
            </>
          )}
        </>
      )}
    </Screen>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const styles = useStyles();
  const said = count === undefined ? title : `${title}, ${count === 1 ? "1 plan" : `${count} plans`}`;
  return (
    <View>
      <View style={styles.h2Row} accessible accessibilityRole="header" accessibilityLabel={said}>
        <Text style={styles.h2}>{title}</Text>
        {count !== undefined && <Text style={styles.count}>{count}</Text>}
      </View>
      {children}
    </View>
  );
}

type RowProps = {
  row: FeedRow;
  last: boolean;
  playing: Playing | null;
  onPress: (row: FeedRow) => void;
  /** A budget's Kitty over its tin, from the ledger's figures. */
  mood: BudgetMood | null;
  /** This pot's first goal confetti, while its reaction plays. */
  confetti: MomentTiming | null;
};

const TILE = 40;

type Place = "beside" | "under" | "below";

/**
 * Where a row's figure goes in `width` points with the phone's text at `scale` (1 is 100%), so no word and no figure's
 * digits have to split (setWidth, on the generous side): "beside", the design's, on the right while it fits there whole
 * and leaves the title and subtitle room for their longest word or figure; "under", under the subtitle, when it doesn't;
 * "below", the subtitle and figure under the tile too, across the whole row, when a figure won't fit whole even under the title.
 */
function placeOf(shown: { title: string; subtitle: string; amount: string | null; note: string | null }, width: number, scale: number): Place {
  const words = width - TILE - space.md;
  const amount = shown.amount === null ? 0 : setWidth(shown.amount, font.base) * scale;
  const note = shown.note === null ? 0 : unbroken(shown.note, font.sm) * scale;
  const subtitle = unbroken(shown.subtitle, font.sm) * scale;
  // The figure's column takes what it needs, up to 45% of the row (styles.end); the title and subtitle have the rest.
  const most = width * 0.45;
  const end = Math.min(most, Math.max(amount, shown.note === null ? 0 : setWidth(shown.note, font.sm) * scale));
  const middle = words - space.md - end;
  if (Math.max(amount, note) <= most && Math.max(unbroken(shown.title, font.base) * scale, subtitle) <= middle) return "beside";
  return Math.max(amount, note, subtitle) <= words ? "under" : "below";
}

/**
 * One plan on the feed: its tile, title and subtitle, and its figure on the right, or under the subtitle, or under the
 * whole line, wherever it fits whole (placeOf). Measured, so it follows the phone turning or its text size changing, a
 * confirmed figure included, while the tile's moment and the bar's drawing carry on in place.
 */
function PlanRow({ row, last, playing, onPress, mood, confetti }: RowProps) {
  const styles = useStyles();
  const c = useColors();
  const screenSize = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const mine = playing !== null && playing.reaction.key === row.key ? playing : null;
  const reaction = mine?.reaction ?? null;
  const ink = row.needsYou ? c.brand700 : c.owed;
  // The coin drops into the bowl in place of the pot's own coin, while the bar is drawn.
  const coin = reaction?.kind === "pencil" && mine!.timing.animate ? reaction : null;
  const mark = <PlanMark kind={row.kind} color={ink} />;
  const note = row.note === null ? null : row.kind === "list" ? `${row.note} ›` : row.note;
  // Until the row is measured, the page's width less its padding.
  const width = measured || Math.max(0, screenSize.width - 2 * space.lg);
  const scale = Math.max(1, screenSize.fontScale);
  const place = placeOf({ title: row.title, subtitle: row.subtitle, amount: row.amount, note }, width, scale);
  // Smaller on one line, never split, only when even the whole row is too narrow for it at this text size.
  const whole = (natural: number) => keepWhole(natural * scale <= width);
  const subtitle = (
    <Text style={styles.sub} {...whole(unbroken(row.subtitle, font.sm))}>
      {row.subtitle}
    </Text>
  );
  const figure = (row.amount !== null || note !== null) && (
    <View testID="feed-figure" style={place === "beside" ? styles.end : styles.under}>
      {row.amount !== null && (
        <Text style={[styles.amount, place !== "beside" && styles.amountUnder]} {...whole(setWidth(row.amount, font.base))}>
          {row.amount}
        </Text>
      )}
      {note !== null && (
        <Text style={styles.sub} {...whole(unbroken(note, font.sm))}>
          {note}
        </Text>
      )}
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint={row.kind === "list" ? "Opens the list" : "Opens the plan"}
      onPress={() => onPress(row)}
      onLayout={(e: LayoutChangeEvent) => setMeasured(Math.round(e.nativeEvent.layout.width))}
      style={({ pressed }) => [styles.row, last && styles.lastRow, pressed && styles.pressed]}
    >
      {/* Every child keeps its place whatever the layout, so the tile and the bar are never remounted mid-moment. */}
      <View style={[styles.line, place !== "beside" && styles.stacked]}>
        {/* Pictures only, the mark and every moment on it: the row's label and the announcement say what happened. */}
        <Picture testID={`tile-${row.key}`} style={[styles.tile, { backgroundColor: row.needsYou ? c.brand100 : c.successBg }]}>
          {reaction?.kind === "ring" ? <BellRing timing={mine!.timing}>{mark}</BellRing> : coin ? null : mark}
          {coin && <CoinDrop from={coin.from} to={coin.to} timing={mine!.timing} color={ink} />}
          {confetti && <FishConfetti timing={confetti} />}
          {reaction?.kind === "ring" && <TornStub timing={mine!.timing} />}
          {reaction?.kind === "check" && <PaidStamp animate={mine!.timing.animate} />}
          {mood && <BudgetPeek mood={mood} />}
        </Picture>
        <View testID="feed-words" style={styles.middle}>
          <Text style={styles.title}>{row.title}</Text>
          {place !== "below" && subtitle}
          {place === "under" && figure}
        </View>
        {place === "beside" && figure}
      </View>
      {place === "below" && (
        <View testID="feed-below" style={styles.below}>
          {subtitle}
          {figure}
        </View>
      )}
      {row.progress !== null && (
        <PotBar fraction={row.progress.fraction} pencil={reaction?.kind === "pencil" ? reaction : null} timing={mine?.timing ?? null} />
      )}
      {reaction?.kind === "scribble" && <Scribble timing={mine!.timing} />}
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flex: 1, backgroundColor: c.bg },
  backBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.xs, backgroundColor: c.bg },
  off: { opacity: 0.4 },
  back: { flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: 44, alignSelf: "flex-start" },
  backText: { fontSize: font.base, fontWeight: "600", color: c.text },
  header: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: space.sm, flexWrap: "wrap" },
  h1: { fontSize: font.title, fontWeight: "700", letterSpacing: -1.5, color: c.text },
  headerEnd: { flexDirection: "row", alignItems: "flex-end", gap: space.xs, flexShrink: 1 },
  away: { opacity: 0 },
  start: { minHeight: 44, justifyContent: "center", paddingHorizontal: space.lg, borderRadius: 30, backgroundColor: c.brand600, marginBottom: space.xs },
  startPressed: { opacity: 0.85 },
  startText: { fontSize: font.sm, fontWeight: "600", color: c.onBrand },
  notice: { paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.field, backgroundColor: c.border },
  center: { gap: space.md, paddingVertical: space.xxl, alignItems: "stretch", justifyContent: "center" },
  empty: { fontSize: font.base, color: c.muted, textAlign: "center" },
  h2Row: { flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.sm, marginBottom: space.xs },
  h2: { fontSize: font.lg, fontWeight: "700", letterSpacing: -0.6, color: c.text },
  count: { fontSize: font.sm, fontWeight: "600", color: c.brand700, backgroundColor: c.brand100, paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: 20, overflow: "hidden" },
  row: { paddingVertical: space.lg, borderBottomWidth: 1, borderColor: c.border },
  lastRow: { borderBottomWidth: 0 },
  pressed: { backgroundColor: c.brand50 },
  line: { flexDirection: "row", alignItems: "center", gap: space.md },
  stacked: { alignItems: "flex-start" },
  tile: { width: TILE, height: TILE, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  middle: { flex: 1, gap: space.xs },
  end: { alignItems: "flex-end", gap: space.xs, flexShrink: 1, maxWidth: "45%" },
  under: { alignItems: "flex-start", gap: space.xs, marginTop: space.xs },
  below: { gap: space.xs, marginTop: space.sm },
  title: { fontSize: font.base, fontWeight: "700", letterSpacing: -0.3, color: c.text },
  // Grows with the phone's text and takes another line rather than be cut; even digits, so a new figure doesn't shift.
  amount: { fontSize: font.base, fontWeight: "700", letterSpacing: -0.3, color: c.text, textAlign: "right", fontVariant: ["tabular-nums"] },
  amountUnder: { textAlign: "left" },
  sub: { fontSize: font.sm, color: c.muted },
}));
