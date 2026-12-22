import { GROUP_KINDS, groupDefaults, planResources, PlanRequestError, startGroup, type GroupDefaults, type GroupKind } from "@kitty/core";
import { formatMoney, parseMoney, supportedCurrencies } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, BackHandler, Easing, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { AmountInput } from "../components/AmountInput";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { CurrencyPicker } from "../components/CurrencyPicker";
import { DateField } from "../components/DateField";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card } from "../components/Screen";
import { Sheet } from "../components/Sheet";
import { TextField } from "../components/TextField";
import { useGroupBalances } from "../home/useGroupBalances";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { localDay } from "./planFeed";
import { PlannerKitty } from "./PlannerKitty";
import { PlanMark } from "./PlanMark";
import { momentTap } from "./PlanMoments";
import { fit, roomFor } from "./planTextFit";
import {
  ASK_NOTE,
  CARDS,
  CATEGORY_HINT,
  categoryName,
  check,
  confirmLabel,
  countingNote,
  ESTIMATE_NOTE,
  createStartSubmitter,
  currencyOf,
  fieldsOf,
  MAX_GROUP_NAME,
  MAX_TITLE,
  MESSAGES,
  NEW_GROUP,
  newForm,
  PLAN_CATEGORIES,
  review,
  START_KINDS,
  startGroups,
  summary,
  type PlanCategory,
  type StartedPlan,
  type StartForm,
  type StartKind,
  type StartMoney,
  type StartOutcome,
  type StartReview,
  type StartSubmitter,
} from "./startPlanModel";

const money: StartMoney = { parse: parseMoney, format: (minor, currency) => formatMoney(minor, currency) };
const networkMessage = new PlanRequestError("network", 0, undefined, undefined).message;

/**
 * The Plans screen's one way to send new plans, kept by the screen (one per account) rather than the dealer, so a plan
 * sent without an answer outlives closing it and can only be sent again as it was.
 */
export function useStartSubmitter(): StartSubmitter {
  const ledger = useLedger();
  const { online } = useOffline();
  const reachable = useRef(online);
  useEffect(() => {
    reachable.current = online;
  }, [online]);
  return useMemo(
    () =>
      createStartSubmitter({
        create: (groupId, plan) => planResources(ledger, groupId, randomUUID).create(plan),
        start: (draft) => startGroup(ledger, randomUUID, draft),
        find: async (groupId, planId) => {
          try {
            return await planResources(ledger, groupId, randomUUID).get(planId);
          } catch (e) {
            if (e instanceof PlanRequestError && (e.kind === "not-found" || e.kind === "forbidden")) return null;
            throw e;
          }
        },
        online: () => reachable.current,
      }),
    [ledger],
  );
}

type Props = {
  submitter: StartSubmitter;
  online: boolean;
  /** Still, as the screen has it: true while the phone hasn't said too. */
  reduceMotion: boolean;
  /** The screen isn't in view: a plan the ledger confirmed meanwhile is dealt, said and opened once it's back. */
  paused?: boolean;
  /** The group to start it in, as a group's Start a plan asks: chosen once my groups are read, if it's one of them. */
  groupId?: string | null;
  /** Put the cards away. */
  onClose: () => void;
  /** The ledger confirmed it, and Kitty has dealt it to its group: open it. */
  onStarted: (plan: StartedPlan) => void;
  /** Whether the cards can't be put away just now (checking, sending or dealing), as Android's back can't; false once gone. */
  onBusy?: (busy: boolean) => void;
};

const PLACEHOLDERS: Record<StartKind, string> = { pot: "Cape Town trip", budget: "Groceries", bill: "Electricity", list: "Saturday shop" };

/**
 * Start a plan (phase 5), on the Plans tab: Kitty deals four cards, Pot, Budget, Bill and List. Picking one raises it and
 * opens one short sheet for its name, amount and date as its kind takes them, and the group: one of mine, or a new Table
 * or Fridge made with it. A summary is confirmed before one request goes. Once the ledger confirms it, Kitty deals the card
 * to its group, briefly, and the plan opens. Android's back puts the sheet, then the cards, away; never while sending or
 * dealing.
 */
export function StartPlan({ submitter, online, reduceMotion, paused = false, groupId = null, onClose, onStarted, onBusy }: Props) {
  const ledger = useLedger();
  const { groups: loaded } = useGroupBalances();
  const groups = useMemo(() => startGroups(loaded.data), [loaded.data]);
  const known = loaded.data !== null;
  // The asked-for group, only while nothing's chosen and only if it's one of mine.
  const preset = groupId !== null && groups.some((g) => g.id === groupId) ? groupId : null;
  const waiting = submitter.pending;
  const [picked, setPicked] = useState<StartKind | null>(waiting?.kind ?? null);
  const [form, setForm] = useState<StartForm | null>(null);
  const [shown, setShown] = useState<StartReview | null>(waiting);
  const [pending, setPending] = useState(waiting !== null);
  const [error, setError] = useState<string | null>(waiting ? MESSAGES.uncertain : null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [dealt, setDealt] = useState<StartedPlan | null>(null);
  const alive = useRef(true);
  // Whether the summary on show came from the form here, rather than a plan waiting since the cards were last dealt.
  const fromForm = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A sheet opened before my groups were read: with none at all, it's a new group.
  useEffect(() => {
    if (known && groups.length === 0) setForm((f) => (f && f.group === null ? { ...f, group: NEW_GROUP } : f));
  }, [known, groups.length]);

  // A sheet opened before my groups were read, for a group's Start a plan: its group, once it's known to be mine.
  useEffect(() => {
    if (preset !== null) setForm((f) => (f && f.group === null ? { ...f, group: preset } : f));
  }, [preset]);

  // A sheet brought back for a plan still waiting for an answer has no form behind it: a new one, should it be needed.
  useEffect(() => {
    if (picked !== null && form === null) setForm({ ...newForm(picked, known ? groups : null), ...(preset !== null ? { group: preset } : {}) });
  }, [picked, form, known, groups, preset]);

  const busy = sending || checking || dealt !== null;
  const report = useRef(onBusy);
  report.current = onBusy;
  useEffect(() => report.current?.(busy), [busy]);
  useEffect(() => () => report.current?.(false), []);

  const pick = (kind: StartKind) => {
    if (busy) return;
    const unanswered = submitter.pending;
    if (unanswered) {
      // Nothing new until the one without an answer has one.
      setPicked(unanswered.kind);
      setShown(unanswered);
      setPending(true);
      setError(MESSAGES.uncertain);
      return;
    }
    setError(null);
    setShown(null);
    setForm((f) => (f ? { ...f, kind } : { ...newForm(kind, known ? groups : null), ...(preset !== null ? { group: preset } : {}) }));
    setPicked(kind);
  };

  const closeSheet = () => {
    if (busy) return;
    setPicked(null);
    setError(null);
    if (!submitter.pending) setShown(null);
  };

  const back = useRef(() => {});
  back.current = () => {
    if (busy) return;
    if (picked !== null) closeSheet();
    else onClose();
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back.current();
      return true;
    });
    return () => sub.remove();
  }, []);

  const change = (next: Partial<StartForm>) => {
    setError(null);
    setForm((f) => (f ? { ...f, ...next } : f));
  };

  /** Checks the form and, for an existing group, reads its board just now: the summary is against that version. */
  const toReview = async (note: string | null = null) => {
    if (!form || checking) return;
    const spec = check(form, { groups, today: localDay(new Date()), currencies: supportedCurrencies }, money);
    if ("error" in spec) return setError(spec.error);
    setError(null);
    if (spec.to === "new") {
      const r = review(spec, null);
      if ("error" in r) return setError(r.error);
      fromForm.current = true;
      setShown(r);
      return setError(note);
    }
    if (!online) return setError(MESSAGES.offline);
    setChecking(true);
    try {
      const board = await planResources(ledger, spec.groupId, randomUUID).list();
      if (!alive.current) return;
      const r = review(spec, board);
      if ("error" in r) {
        setError(r.error);
        return void loaded.reload(); // the group's currency as the ledger has it now
      }
      fromForm.current = true;
      setShown(r);
      setError(note);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof PlanRequestError && (e.kind === "forbidden" || e.kind === "not-found")) {
        setForm((f) => (f ? { ...f, group: null } : f));
        setError(MESSAGES.gone);
        void loaded.reload();
      } else setError(e instanceof PlanRequestError ? e.message : networkMessage);
    } finally {
      if (alive.current) setChecking(false);
    }
  };

  const settle = (result: StartOutcome) => {
    setPending(submitter.pending !== null);
    switch (result.kind) {
      case "done":
        // Said and felt as Kitty deals it (Dealt), once the screen's in view.
        setShown(null);
        setPicked(null);
        setError(null);
        return setDealt(result.plan);
      case "uncertain":
      case "offline":
        return setError(result.message);
      case "stale":
        // Not saved: read the board again and show the summary to confirm again, never sent on its own.
        setShown(null);
        return fromForm.current ? void toReview(result.message) : setError(result.message);
      case "gone":
        setShown(null);
        setForm((f) => (f ? { ...f, group: null } : f));
        setError(result.message);
        return void loaded.reload();
      case "refused":
        setShown(null);
        return setError(result.message);
    }
  };

  const confirm = async () => {
    if (!shown || sending || submitter.sending) return;
    setError(null);
    setSending(true);
    try {
      const result = await (submitter.pending ? submitter.retry() : submitter.submit(shown));
      if (alive.current) settle(result);
    } finally {
      if (alive.current) setSending(false);
    }
  };

  const edit = () => {
    setShown(null);
    setError(null);
  };

  const title = shown ? "Check and start" : picked ? `New ${CARDS[picked].name.toLowerCase()}` : "";
  const footer = shown ? (
    <>
      <ErrorBanner message={error} />
      {pending ? (
        <>
          <Button title="Send it again" accessibilityLabel="Send the same plan again" onPress={() => void confirm()} busy={sending} />
          <Button title="Not now" accessibilityLabel="Not now: keep it to send again" variant="secondary" onPress={closeSheet} disabled={sending} />
        </>
      ) : (
        <>
          <Button title="Confirm and start" accessibilityLabel={confirmLabel(shown)} onPress={() => void confirm()} busy={sending} />
          <Button title="Back" accessibilityLabel="Back to the plan" variant="secondary" onPress={edit} disabled={sending} />
        </>
      )}
    </>
  ) : (
    <>
      <ErrorBanner message={error} />
      {!online && error !== MESSAGES.offline && <OfflineLine />}
      <Button title="Review" accessibilityLabel="Review the plan" onPress={() => void toReview()} busy={checking} />
    </>
  );

  return (
    <>
      {dealt ? (
        <Dealt plan={dealt} reduceMotion={reduceMotion} paused={paused} onDone={() => onStarted(dealt)} />
      ) : (
        <Dealer picked={picked} online={online} reduceMotion={reduceMotion} paused={paused} onPick={pick} />
      )}
      <Sheet title={title} open={picked !== null && dealt === null} onClose={closeSheet} footer={footer}>
        {shown ? (
          <Summary review={shown} />
        ) : form ? (
          <PlanFields form={form} groups={groups} loaded={loaded} onChange={change} />
        ) : null}
      </Sheet>
    </>
  );
}

function OfflineLine() {
  const styles = useStyles();
  return <Text style={styles.small}>{MESSAGES.offline}</Text>;
}

/** The sheet's border and its content's padding, each side: the summary's width until it's measured. */
const SHEET_INSET = space.lg + 1;

/**
 * What's about to start, read out as one with everything it shows. Each line keeps its figure on the line with its label,
 * the figure's digits and every word whole in the sheet at the phone's text size, growing only as far as they fit (fit),
 * measured from the summary itself as the phone turns or its text size changes. The sheet's actions stay at its foot.
 */
function Summary({ review: r }: { review: StartReview }) {
  const styles = useStyles();
  const screenSize = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const room = roomFor(measured || screenSize.width - 2 * SHEET_INSET, screenSize.fontScale);
  const currency = r.amountText !== null || r.askText !== null ? `In ${r.currency}, the group's currency.` : null;
  return (
    <View
      accessible
      accessibilityLabel={currency ? `${summary(r)} ${currency}` : summary(r)}
      style={styles.summary}
      onLayout={(e) => setMeasured(Math.max(0, Math.round(e.nativeEvent.layout.width)))}
    >
      <Text style={styles.small}>Check before starting</Text>
      {r.lines.map((line, i) => (
        <Text key={i} style={i === 0 ? styles.heading : styles.body} {...fit(line, i === 0 ? font.lg : font.base, room)}>{line}</Text>
      ))}
      {currency && <Text style={styles.small} {...fit(currency, font.sm, room)}>{currency}</Text>}
    </View>
  );
}

type Loaded = ReturnType<typeof useGroupBalances>["groups"];

/** The sheet's fields: the name, the group, then what the kind takes, in the chosen group's currency. */
function PlanFields({ form, groups, loaded, onChange }: { form: StartForm; groups: ReturnType<typeof startGroups>; loaded: Loaded; onChange: (next: Partial<StartForm>) => void }) {
  const styles = useStyles();
  const fields = fieldsOf(form.kind, form);
  const bill = form.kind === "bill";
  const currency = currencyOf(form, groups);
  const name = (id: string) => (id === NEW_GROUP ? "New group" : (groups.find((g) => g.id === id)?.name ?? "A group"));
  return (
    <>
      <TextField label="Name" value={form.title} onChangeText={(t) => onChange({ title: t })} maxLength={MAX_TITLE} placeholder={PLACEHOLDERS[form.kind]} />

      {loaded.data === null ? (
        loaded.error ? (
          <>
            <ErrorBanner message={loaded.error} />
            <Button title="Try again" accessibilityLabel="Load your groups again" variant="secondary" onPress={() => void loaded.reload()} />
          </>
        ) : (
          <ActivityIndicator accessibilityLabel="Loading your groups" />
        )
      ) : (
        <Chips label="Which group?" options={[...groups.map((g) => g.id), NEW_GROUP]} value={form.group ?? ""} onChange={(group) => onChange({ group })} render={name} />
      )}
      {form.group === NEW_GROUP && (
        <View style={styles.newGroup}>
          <TextField label="Group name" value={form.groupName} onChangeText={(t) => onChange({ groupName: t })} maxLength={MAX_GROUP_NAME} placeholder="Flat 4" />
          <KindTiles value={form.groupKind} onChange={(groupKind) => onChange({ groupKind })} />
          <CurrencyPicker label="Currency" value={form.currency} onChange={(c) => onChange({ currency: c })} />
        </View>
      )}

      {/* Never chosen for the person, nor guessed from the name: budgets count spending by it. */}
      <Chips<PlanCategory | "">
        label="What's it for? (category)"
        options={PLAN_CATEGORIES}
        value={form.category ?? ""}
        onChange={(category) => onChange({ category: category || null })}
        render={(c) => (c ? categoryName(c) : "")}
      />
      <Text style={styles.small}>{form.category === null ? CATEGORY_HINT : countingNote(form.kind, form.category, form.period)}</Text>

      {bill && (
        <>
          <Chips
            label="How often?"
            options={["once", "monthly"] as const}
            value={form.monthly ? "monthly" : "once"}
            onChange={(o) => onChange({ monthly: o === "monthly" })}
            render={(o) => (o === "monthly" ? "Every month" : "Just once")}
          />
          <Chips
            label="The amount is"
            options={["exact", "estimated"] as const}
            value={form.estimated ? "estimated" : "exact"}
            onChange={(o) => onChange({ estimated: o === "estimated" })}
            render={(o) => (o === "estimated" ? "An estimate" : "Exact")}
          />
        </>
      )}
      {fields.amount !== null && (
        <MoneyField label={fields.amount} currency={currency} value={form.amount} onChange={(amount) => onChange({ amount })} note={bill && form.estimated ? ESTIMATE_NOTE : undefined} />
      )}
      {fields.ask !== null && <MoneyField label={fields.ask} currency={currency} value={form.ask} onChange={(ask) => onChange({ ask })} note={ASK_NOTE} />}
      {/* A monthly bill repeats from its first due date, so it can't be left empty. */}
      {fields.date !== null && <DateField label={fields.date} value={form.date} onChange={(date) => onChange({ date })} optional={!(bill && form.monthly)} />}
      {fields.period && (
        <>
          <Chips
            label="How long?"
            options={["monthly", "until"] as const}
            value={form.period}
            onChange={(period) => onChange({ period })}
            render={(p) => (p === "monthly" ? "Every month" : "Until a date")}
          />
          {form.period === "until" && <DateField label="Ends on" value={form.endsOn} onChange={(endsOn) => onChange({ endsOn })} />}
        </>
      )}
    </>
  );
}

/** An amount in the chosen group's currency, or a word to choose the group first. */
function MoneyField({ label, currency, value, onChange, note }: { label: string; currency: string | null; value: string; onChange: (text: string) => void; note?: string }) {
  const styles = useStyles();
  if (currency === null) return <Text style={styles.small}>{`${label}: choose a group first, as it's in the group's currency.`}</Text>;
  return (
    <View style={styles.field}>
      <Text style={styles.small}>{`${label} · ${currency}`}</Text>
      <AmountInput label={label} currency={currency} value={value} onChange={onChange} style={styles.input} />
      {note !== undefined && <Text style={styles.small}>{note}</Text>}
    </View>
  );
}

/** What the picked kind changes, worded from the shared defaults, as on the New group page. */
function blurb(d: GroupDefaults): string {
  const first = d.wording.sections[d.sections[0]!];
  return d.split.method === "equal"
    ? `${first} come first, and costs split equally.`
    : `${first} come first, and costs split by shares, with everyone's share shown before anything is confirmed.`;
}

/** Table or Fridge, side by side, one picked, with the picked one's description beneath. */
function KindTiles({ value, onChange }: { value: GroupKind; onChange: (kind: GroupKind) => void }) {
  const styles = useStyles();
  return (
    <View style={styles.picker}>
      <Text style={styles.small}>Kind of group</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Kind of group" style={styles.tiles}>
        {GROUP_KINDS.map((kind) => {
          const d = groupDefaults(kind);
          const checked = kind === value;
          return (
            <Pressable
              key={kind}
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              accessibilityLabel={`${d.wording.home}, ${d.wording.name}`}
              onPress={() => onChange(kind)}
              style={({ pressed }) => [styles.tile, checked && styles.checked, pressed && styles.pressed]}
            >
              {kind === "casual" ? <TableScene /> : <FridgeScene />}
              <Text style={styles.tileName}>{d.wording.home}</Text>
              <Text style={styles.small}>{d.wording.name}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.small}>{blurb(groupDefaults(value))}</Text>
    </View>
  );
}

const FAN = [
  { deg: -12, y: 14 },
  { deg: -4, y: 3 },
  { deg: 4, y: 3 },
  { deg: 12, y: 14 },
];
const STAGGER = 90;
const RAISE = 16;
const BROWS_EVERY = 3800;
const KITTY = 76;

/** Kitty, cards in paw, over a slight fan of the four: dealt one after another, the picked one raised. */
function Dealer({ picked, online, reduceMotion, paused, onPick }: { picked: StartKind | null; online: boolean; reduceMotion: boolean; paused: boolean; onPick: (kind: StartKind) => void }) {
  const styles = useStyles();
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>What are we planning?</Text>
      <View style={styles.dealer}>
        <DealerKitty reduceMotion={reduceMotion || paused} />
        <View style={styles.fan} testID="plan-dealer">
          {START_KINDS.map((kind, i) => (
            <FanCard key={kind} kind={kind} index={i} selected={picked === kind} reduceMotion={reduceMotion} onPress={() => onPick(kind)} />
          ))}
        </View>
      </View>
      {!online && <Text style={styles.small}>You're offline: starting a plan needs a connection.</Text>}
    </Card>
  );
}

/** The header's Kitty come down to deal; now and then its brows go up. Still, with animations removed. A picture only. */
function DealerKitty({ reduceMotion }: { reduceMotion: boolean }) {
  const styles = useStyles();
  const lift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    lift.setValue(0);
    if (reduceMotion) return;
    const run = Animated.loop(
      Animated.sequence([
        Animated.delay(BROWS_EVERY),
        Animated.timing(lift, { toValue: 1, duration: 140, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.delay(320),
        Animated.timing(lift, { toValue: 0, duration: 160, easing: Easing.in(Easing.ease), useNativeDriver: true }),
      ]),
    );
    run.start();
    return () => run.stop();
  }, [lift, reduceMotion]);
  const y = lift.interpolate({ inputRange: [0, 1], outputRange: [0, -4] });
  return (
    <View style={styles.kitty} testID="dealer-kitty" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <PlannerKitty size={KITTY} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ translateY: y }] }]}>
        <Svg width={KITTY} height={KITTY} viewBox="0 0 100 100" accessible={false}>
          <Path d="M24 19Q33 13 42 18M57 18Q66 13 75 19" fill="none" stroke="#30251f" strokeWidth={2.6} strokeLinecap="round" />
        </Svg>
      </Animated.View>
    </View>
  );
}

function FanCard({ kind, index, selected, reduceMotion, onPress }: { kind: StartKind; index: number; selected: boolean; reduceMotion: boolean; onPress: () => void }) {
  const styles = useStyles();
  const c = useColors();
  const deal = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) return deal.setValue(1);
    const run = Animated.timing(deal, { toValue: 1, delay: index * STAGGER, duration: 280, easing: Easing.out(Easing.back(1.4)), useNativeDriver: true });
    run.start();
    return () => {
      run.stop();
      deal.setValue(1); // never left half dealt
    };
  }, [deal, index, reduceMotion]);
  const at = FAN[index]!;
  const card = CARDS[kind];
  const y = deal.interpolate({ inputRange: [0, 1], outputRange: [-90, at.y] });
  const turn = deal.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${at.deg}deg`] });
  return (
    <Animated.View testID={`card-${kind}`} style={[styles.slot, selected && styles.slotOn, { opacity: deal, transform: [{ translateY: y }, { translateY: selected ? -RAISE : 0 }, { rotate: turn }] }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${card.name}: ${card.blurb}`}
        accessibilityHint="Opens a short form"
        accessibilityState={{ selected }}
        onPress={onPress}
        style={({ pressed }) => [styles.playCard, selected && styles.playCardOn, pressed && styles.pressed]}
      >
        <PlanMark kind={kind} size={24} color={c.brand700} />
        <Text style={styles.cardName} maxFontSizeMultiplier={1.4}>{card.name}</Text>
        <Text style={styles.cardBlurb} maxFontSizeMultiplier={1.4}>{{ pot: 'Save up', budget: 'Set cap', bill: 'Share', list: 'Shop' }[kind]}</Text>
      </Pressable>
    </Animated.View>
  );
}

const DEAL_IN = 650;
const HOLD = 1300;
const HOLD_STILL = 900;

/**
 * After the ledger confirmed it, only then: the card goes onto the group's Table or into its Fridge, a moment, then it opens.
 * Said and felt once, the first time the screen's in view; out of view, nothing plays or opens until it's back. Animations
 * removed or the screen left mid-flight: the card is where it ends at once, and never flies again. It opens once.
 */
function Dealt({ plan, reduceMotion, paused, onDone }: { plan: StartedPlan; reduceMotion: boolean; paused: boolean; onDone: () => void }) {
  const styles = useStyles();
  const c = useColors();
  const fly = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const finish = useRef(onDone);
  finish.current = onDone;
  const told = useRef(false);
  const flown = useRef(false);
  const hold = useRef(reduceMotion ? HOLD_STILL : HOLD);
  const fired = useRef(false);

  useEffect(() => {
    if (paused || told.current) return;
    told.current = true;
    AccessibilityInfo.announceForAccessibility(`${CARDS[plan.kind].name} started: ${plan.title}, in ${plan.groupName}.`);
    momentTap(); // confirmed by the ledger: one light haptic as Kitty deals it
  }, [paused, plan]);

  useEffect(() => {
    if (paused && !flown.current) return; // not seen yet: dealt once it is
    if (flown.current || reduceMotion || paused) {
      flown.current = true;
      fly.stopAnimation();
      return fly.setValue(1);
    }
    flown.current = true;
    const run = Animated.timing(fly, { toValue: 1, duration: DEAL_IN, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [fly, reduceMotion, paused]);

  useEffect(() => {
    if (paused || fired.current) return;
    const timer = setTimeout(() => {
      if (fired.current) return;
      fired.current = true;
      finish.current();
    }, hold.current);
    return () => {
      clearTimeout(timer);
      hold.current = HOLD_STILL; // back in view, it's already where it ends
    };
  }, [paused]);
  const household = plan.groupKind === "household";
  const home = household ? "Fridge" : "Table";
  const y = fly.interpolate({ inputRange: [0, 1], outputRange: [-70, 0] });
  const scale = fly.interpolate({ inputRange: [0, 1], outputRange: [1, 0.6] });
  const turn = fly.interpolate({ inputRange: [0, 1], outputRange: ["-14deg", "0deg"] });
  return (
    <Card>
      <View accessible accessibilityLabel={`${CARDS[plan.kind].name} ${plan.title} dealt to the ${home}, ${plan.groupName}. Opening it.`} testID="plan-dealt" style={styles.dealt}>
        <View style={styles.dealtScene}>
          {household ? <FridgeScene /> : <TableScene />}
          {/* The chosen card's own shape, dealt only now the ledger has confirmed it. */}
          <Animated.View testID={`dealt-${plan.kind}`} style={[styles.flyCard, { borderColor: c.brand600, transform: [{ translateY: y }, { scale }, { rotate: turn }] }]}>
            <PlanMark kind={plan.kind} size={18} color={c.brand700} />
          </Animated.View>
        </View>
        <Text style={styles.heading}>{plan.title}</Text>
        <Text style={styles.small}>{`On the ${home} · ${plan.groupName}`}</Text>
      </View>
    </Card>
  );
}

/** Green felt in a wood rim, with a hand of cards fanned on it. A drawing only. */
function TableScene() {
  const styles = useStyles();
  return (
    <View style={styles.scene} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.rim}>
        <View style={styles.felt}>
          {[-18, 0, 18].map((deg) => (
            <View key={deg} style={[styles.sceneCard, { transform: [{ translateX: deg / 2 }, { rotate: `${deg}deg` }] }]} />
          ))}
        </View>
      </View>
    </View>
  );
}

/** A rounded retro fridge in mint: a door seam, handles, and notes held up by magnets. A drawing only. */
function FridgeScene() {
  const styles = useStyles();
  return (
    <View style={styles.scene} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.fridge}>
        <View style={styles.seam} />
        <View style={styles.handleTop} />
        <View style={styles.handleBottom} />
        <View style={styles.noteTop} />
        <View style={[styles.magnet, styles.magnetTop]} />
        <View style={styles.noteBottom} />
        <View style={[styles.magnet, styles.magnetBottom]} />
      </View>
    </View>
  );
}

// The scenes keep their own colours in light and dark mode, as on the New group page; everything around them follows the theme.
const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", letterSpacing: -0.4, color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  summary: { gap: space.xs },
  field: { gap: space.xs },
  newGroup: { gap: space.md, padding: space.md, borderRadius: radius.field, backgroundColor: c.inset, borderWidth: 1, borderColor: c.border },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: c.fieldBorder,
    borderRadius: radius.field,
    paddingHorizontal: space.md,
    fontSize: font.base,
    color: c.text,
    backgroundColor: c.card,
  },
  dealer: { alignItems: "center", paddingBottom: space.lg },
  kitty: { width: KITTY, height: KITTY, marginBottom: -space.sm, zIndex: 3 },
  fan: { flexWrap: 'wrap', rowGap: 18, flexDirection: "row", justifyContent: "center", paddingTop: RAISE },
  slot: { marginHorizontal: 1, zIndex: 1 },
  slotOn: { zIndex: 2 },
  // Wider rather than cut, at large text: the fan wraps on a narrow phone.
  playCard: {
    minWidth: 76, minHeight: 108, padding: 6, gap: space.xs, alignItems: "flex-start", borderRadius: 12, borderWidth: 1.5,
    borderColor: c.brand100, backgroundColor: c.card,
  },
  playCardOn: { borderColor: c.brand600, backgroundColor: c.brand50 },
  pressed: { opacity: 0.8 },
  cardName: { fontSize: font.base - 1, fontWeight: "700", color: c.text },
  cardBlurb: { fontSize: font.sm - 1, color: c.muted },
  picker: { gap: space.sm },
  tiles: { flexDirection: "row", gap: space.md },
  tile: { flex: 1, minWidth: 0, alignItems: "center", gap: space.xs, padding: space.md, borderRadius: radius.field, borderWidth: 2, borderColor: c.border, backgroundColor: c.card },
  checked: { borderColor: c.brand600, backgroundColor: c.brand50 },
  tileName: { fontSize: font.base, fontWeight: "700", color: c.text, textAlign: "center" },
  dealt: { alignItems: "center", gap: space.xs, paddingVertical: space.sm },
  dealtScene: { alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  flyCard: { position: "absolute", width: 26, height: 36, borderRadius: 4, borderWidth: 2, backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center" },
  scene: { height: 60, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  rim: { width: 96, maxWidth: "100%", height: 56, borderRadius: 28, padding: 5, backgroundColor: "#8a5a32" },
  felt: { flex: 1, alignSelf: "stretch", borderRadius: 23, alignItems: "center", justifyContent: "center", backgroundColor: "#1f7a4c" },
  sceneCard: { position: "absolute", width: 16, height: 24, borderRadius: 3, borderWidth: 1, borderColor: "#d6d3d1", backgroundColor: "#ffffff" },
  fridge: { width: 44, height: 58, borderRadius: 10, borderWidth: 1, borderColor: "#5fb898", backgroundColor: "#a8e6cf", overflow: "hidden" },
  seam: { position: "absolute", left: 0, right: 0, top: 20, height: 2, backgroundColor: "#5fb898" },
  handleTop: { position: "absolute", right: 5, top: 5, width: 3, height: 11, borderRadius: 2, backgroundColor: "#3f8f73" },
  handleBottom: { position: "absolute", right: 5, top: 27, width: 3, height: 18, borderRadius: 2, backgroundColor: "#3f8f73" },
  noteTop: { position: "absolute", left: 6, top: 5, width: 14, height: 11, backgroundColor: "#fffbeb", transform: [{ rotate: "6deg" }] },
  noteBottom: { position: "absolute", left: 6, top: 28, width: 16, height: 14, backgroundColor: "#fef08a", transform: [{ rotate: "-5deg" }] },
  magnet: { position: "absolute", width: 7, height: 7, borderRadius: 4 },
  magnetTop: { left: 10, top: 2, backgroundColor: "#ef4444" },
  magnetBottom: { left: 11, top: 25, backgroundColor: "#f59e0b" },
}));
