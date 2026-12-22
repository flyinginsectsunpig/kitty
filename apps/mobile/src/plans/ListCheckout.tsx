import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { inBox, PlanRequestError, type planResources, type PlanResourceDetail } from "@kitty/core";
import { formatMoney, parseMoney, previewSplit } from "@kitty/money";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, useWindowDimensions, View } from "react-native";
import { AmountInput } from "../components/AmountInput";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card } from "../components/Screen";
import { TextField } from "../components/TextField";
import { useLedger } from "../ledger";
import { font, makeStyles, radius, space } from "../theme";
import {
  budgetScope,
  budgetsFor,
  checkoutContext,
  MESSAGES,
  newDraft,
  review,
  shareLine,
  sharePreview,
  sharesText,
  stale,
  summary,
  withScan,
  type CheckoutContext,
  type CheckoutDraft,
  type CheckoutMoney,
  type CheckoutOutcome,
  type CheckoutReview,
  type CheckoutSubmitter,
  type Destination,
} from "./listCheckoutModel";
import { figureTitle, fit, roomFor } from "./planTextFit";
import { SLIP_MESSAGES, slipMessage, type SlipRead, type SlipSource } from "./slipTotal";

const money: CheckoutMoney = {
  parse: parseMoney,
  format: (minor, currency) => formatMoney(minor, currency),
  box: inBox,
  split: (totalMinor, participants) => previewSplit(totalMinor, "shares", participants),
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const kindOf = (e: unknown) => (e instanceof PlanRequestError ? e.kind : "network");
const messageOf = (e: unknown) => (e instanceof PlanRequestError ? e.message : new PlanRequestError("network", 0, undefined, undefined).message);

/** The group, its members and currency, failing as the plan client does. */
async function readGroup(ledger: LedgerClient, groupId: string): Promise<GroupDto> {
  let reply;
  try {
    reply = await ledger.GET("/groups/{groupId}", { params: { path: { groupId } } });
  } catch (cause) {
    throw new PlanRequestError("network", 0, undefined, undefined, cause);
  }
  if (reply.data) return reply.data;
  const status = reply.response.status;
  throw new PlanRequestError(status === 403 ? "forbidden" : status === 404 ? "not-found" : "http", status, undefined, undefined);
}

const destinationKey = (d: Destination) => (d.kind === "pot" ? `pot:${d.potId}` : d.kind);
const destinationOf = (key: string): Destination =>
  key.startsWith("pot:") ? { kind: "pot", potId: key.slice(4) } : key === "household" ? { kind: "household" } : { kind: "split" };
const NO_BUDGET = "none";
/** The list screen's padding and the card's border and padding, each side: the card's inside until it's measured. */
const AROUND = space.lg + space.lg + 1;
/** A button's own border and padding, each side, inside the card. */
const BUTTON_INSET = space.lg + 1;
const UNTICKED = "Unticked items stay on the list.";

type Props = {
  groupId: string;
  planId: string;
  plans: ReturnType<typeof planResources>;
  /** Kept by the list screen, so a shop without an answer outlives closing this. */
  submitter: CheckoutSubmitter;
  /** Online, with the ledger's copy on screen. */
  connected: boolean;
  waitingTicks: number;
  /** The list version on screen: a new shop is checked against it. */
  shownVersion: number;
  /** Reads the total off a photo of the slip, on the phone (readSlip.ts); absent in a build that can't. */
  readSlip?: (from: SlipSource, currency: string) => Promise<SlipRead>;
  /** A fresh copy of the list, read on the way in. */
  onFresh: (detail: PlanResourceDetail) => void;
  onDone: (detail: PlanResourceDetail, shop: CheckoutReview) => void;
  onGone: () => void;
  onClose: () => void;
};

/**
 * Done shopping (phase 4), inside the list screen: the ticked items, the total paid, and how it was paid, checked on a
 * review before one checkout request goes. Nothing is sent offline, with ticks still waiting, or against a list that
 * moved on; a shop without an answer can only be sent again as it was. With `readSlip` (phase 5), the shopper may ask
 * for the total to be read off a photo of the slip on the phone: it only ever fills the box, to be checked and corrected
 * like any typed total, and a read that lands after the total was typed, reviewed or the form closed is let go.
 */
export function ListCheckout(props: Props) {
  const { groupId, planId, plans, submitter, connected, waitingTicks, shownVersion, readSlip, onFresh, onDone, onGone, onClose } = props;
  const styles = useStyles();
  const ledger = useLedger();
  // Where the card's words and figures have to fit, measured from its heading; it follows the phone turning or its text size.
  const screenSize = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const room = roomFor(measured || screenSize.width - 2 * AROUND, screenSize.fontScale);
  const [ctx, setCtx] = useState<CheckoutContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<CheckoutDraft>(() => newDraft(today()));
  const [shop, setShop] = useState<CheckoutReview | null>(submitter.pending);
  const [pending, setPending] = useState(submitter.pending !== null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [scanning, setScanning] = useState(false);
  // Reading the slip: asked for only once the shopper chooses camera or photo; one read out at a time.
  const [asking, setAsking] = useState(false);
  const scanOut = useRef(false);
  // A read lands only while it's the latest: typing the total, reviewing or reloading the list since lets it go.
  const slipRun = useRef(0);
  const alive = useRef(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    slipRun.current += 1;
    const request = ++latest.current;
    const current = () => alive.current && request === latest.current;
    setCtx(null);
    setLoadError(null);
    try {
      const [detail, group, list] = await Promise.all([plans.get(planId), readGroup(ledger, groupId), plans.list()]);
      if (!current()) return;
      const next = checkoutContext(detail, group, list);
      if ("problem" in next) return next.problem === "gone" ? onGone() : setLoadError(MESSAGES.currency);
      onFresh(detail);
      setCtx(next);
    } catch (e) {
      if (!current()) return;
      const kind = kindOf(e);
      if (kind === "forbidden" || kind === "not-found") return onGone();
      setLoadError(messageOf(e));
    }
  }, [plans, planId, ledger, groupId, onFresh, onGone]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = (next: Partial<CheckoutDraft>) => {
    setError(null);
    setDraft((d) => ({ ...d, ...next }));
  };

  const scan = async (from: SlipSource) => {
    if (!readSlip || scanOut.current || !ctx) return;
    scanOut.current = true;
    const run = ++slipRun.current;
    const current = () => alive.current && run === slipRun.current;
    const { currency } = ctx;
    setAsking(false);
    setScanning(true);
    setError(null);
    try {
      const read = await readSlip(from, currency);
      if (!current()) return;
      // Only ever into the box, still to be checked: never reviewed or recorded for the shopper.
      if (read.kind === "total" && Number.isSafeInteger(read.minor) && read.minor > 0) setDraft((d) => withScan(d, read.minor, currency, money));
      else setError(read.kind === "total" ? SLIP_MESSAGES.none : slipMessage(read, currency));
    } catch {
      if (current()) setError(SLIP_MESSAGES.failed);
    } finally {
      scanOut.current = false;
      if (alive.current) setScanning(false);
    }
  };

  const typeTotal = (amount: string) => {
    slipRun.current += 1; // typed while a read was out: what was typed stands
    change({ amount });
  };

  const toReview = () => {
    if (!ctx) return;
    slipRun.current += 1;
    const checked = review(ctx, draft, money);
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setShop(checked);
  };

  const settle = (result: CheckoutOutcome) => {
    setPending(submitter.pending !== null);
    switch (result.kind) {
      case "done":
        return onDone(result.detail, result.review);
      case "gone":
        return onGone();
      case "uncertain":
      case "offline":
        return setError(result.message);
      case "stale":
        setShop(null);
        setError(result.message);
        return void load();
      case "refused":
        setShop(null);
        return setError(result.message);
    }
  };

  const record = async () => {
    if (!shop || sending || submitter.sending) return;
    setError(null);
    if (!submitter.pending) {
      // A new shop: only against the ledger's list as it's on screen, with every tick in.
      if (!connected) return setError(MESSAGES.offline);
      if (waitingTicks > 0) return setError(MESSAGES.waiting);
      if (stale(shop, shownVersion)) return settle({ kind: "stale", message: MESSAGES.stale });
    }
    setSending(true);
    try {
      const result = await (submitter.pending ? submitter.retry() : submitter.submit(shop));
      if (alive.current) settle(result);
    } finally {
      if (alive.current) setSending(false);
    }
  };

  const header = (
    <Text accessibilityRole="header" style={styles.heading} onLayout={(e) => setMeasured(Math.max(0, Math.round(e.nativeEvent.layout.width)))}>
      Done shopping
    </Text>
  );

  if (shop) {
    const kept = shop.keeping === 0 ? null : shop.keeping === 1 ? "1 unticked item stays on the list." : `${shop.keeping} unticked items stay on the list.`;
    const items = shop.items.map((i) => i.label).join(", ");
    const budget = shop.budget === null ? null : `Budget: ${shop.budget}`;
    // Every line keeps its figures' digits and its words whole in the card at the phone's text size, each figure on the
    // line with its label; a figure on its own is kept on one line, smaller, past that (fit).
    return (
      <Card>
        {header}
        {/* Read out as one, with everything it shows: what stays on the list too. */}
        <View accessible accessibilityLabel={kept ? `${summary(shop)} ${kept}` : summary(shop)}>
          <Text style={styles.small}>Check before recording</Text>
          <Text style={styles.amount} {...fit(shop.amountText, font.xl, room)}>{shop.amountText}</Text>
          <Text style={styles.body} {...fit(items, font.base, room)}>{items}</Text>
          <Text style={styles.body} {...fit(shop.destination, font.base, room)}>{shop.destination}</Text>
          {shop.shares?.map((l) => <Text key={l.id} style={styles.body} {...fit(shareLine(l), font.base, room)}>{shareLine(l)}</Text>)}
          {budget !== null && <Text style={styles.body} {...fit(budget, font.base, room)}>{budget}</Text>}
          <Text style={styles.small} {...fit(shop.scope, font.sm, room)}>{shop.scope}</Text>
          <Text style={styles.small} {...fit(shop.owing, font.sm, room)}>{shop.owing}</Text>
          {kept && <Text style={styles.small} {...fit(kept, font.sm, room)}>{kept}</Text>}
        </View>
        <ErrorBanner message={error} />
        {pending ? (
          <>
            <Button title="Send it again" accessibilityLabel="Send the same shop again" onPress={() => void record()} busy={sending} />
            <Button title="Close" variant="secondary" onPress={onClose} disabled={sending} />
          </>
        ) : (
          <>
            {/* The figure in the title only while it fits whole inside the button; its spoken name always says it. */}
            <Button title={figureTitle("Record", shop.amountText, font.base, room, room.width - 2 * BUTTON_INSET)} accessibilityLabel={`Record the shop: ${shop.amountText}`} onPress={() => void record()} busy={sending} />
            <Button title="Back" variant="secondary" onPress={() => setShop(null)} disabled={sending} />
          </>
        )}
      </Card>
    );
  }

  if (!ctx) {
    return (
      <Card>
        {header}
        <ErrorBanner message={error} />
        {loadError ? (
          <>
            <ErrorBanner message={loadError} />
            <Button title="Try again" accessibilityLabel="Load the shop again" variant="secondary" onPress={() => void load()} />
          </>
        ) : (
          <ActivityIndicator accessibilityLabel="Loading the shop" />
        )}
        <Button title="Cancel" variant="secondary" onPress={onClose} />
      </Card>
    );
  }

  const options = ["split", ...(ctx.household ? ["household"] : []), ...ctx.pots.map((p) => `pot:${p.id}`)];
  const optionName = (key: string) => {
    if (key === "split") return ctx.household ? "Split by shares" : "Split with the group";
    if (key === "household") return "Household · I paid";
    return `From ${ctx.pots.find((p) => `pot:${p.id}` === key)?.title ?? "a pot"}`;
  };
  const budgets = budgetsFor(ctx, draft.date);
  const budgetName = (key: string) => (key === NO_BUDGET ? "No budget" : (budgets.find((b) => b.id === key)?.title ?? "A budget"));
  // While the picked budget still covers the date; one that no longer does is said on review, never swapped.
  const picked = draft.budgetId === null ? null : budgets.find((b) => b.id === draft.budgetId);
  const splitting = ctx.household && draft.destination.kind === "split";
  const preview = sharePreview(ctx, draft, money);
  const bought = ctx.items.map((i) => i.label).join(", ");
  const scope = picked === undefined ? null : budgetScope(ctx, picked, draft.date);
  const setShares = (memberId: string, text: string) => {
    setError(null);
    setDraft((d) => ({ ...d, shares: { ...d.shares, [memberId]: text } }));
  };
  return (
    <Card>
      {header}
      {ctx.items.length === 0 ? (
        <Text style={styles.body}>{MESSAGES.nothing}</Text>
      ) : (
        <View accessible accessibilityLabel={`Bought: ${bought}`}>
          <Text style={styles.small}>{ctx.items.length === 1 ? "1 ticked item" : `${ctx.items.length} ticked items`}</Text>
          <Text style={styles.body} {...fit(bought, font.base, room)}>{bought}</Text>
        </View>
      )}
      {ctx.keeping > 0 && <Text style={styles.small} {...fit(UNTICKED, font.sm, room)}>{UNTICKED}</Text>}

      <View style={styles.field}>
        <Text style={styles.small}>Total paid ({ctx.currency})</Text>
        <AmountInput label="Total paid" currency={ctx.currency} value={draft.amount} onChange={typeTotal} style={styles.input} />
      </View>
      {readSlip && !asking && (
        // Named while busy too, when the spinner replaces the title.
        <Button title="Read the slip" accessibilityLabel="Read the slip" variant="secondary" onPress={() => !scanOut.current && setAsking(true)} busy={scanning} />
      )}
      {readSlip && asking && (
        <View style={styles.field}>
          <Text style={styles.small}>{SLIP_MESSAGES.privacy}</Text>
          <Button title="Take a photo" accessibilityLabel="Take a photo of the slip" variant="secondary" onPress={() => void scan("camera")} />
          <Button title="Choose a photo" accessibilityLabel="Choose a photo of the slip" variant="secondary" onPress={() => void scan("library")} />
          <Button title="Not now" accessibilityLabel="Type the total instead" variant="secondary" onPress={() => setAsking(false)} />
        </View>
      )}
      {draft.scannedMinor !== null && (
        <>
          <Text style={styles.small}>{SLIP_MESSAGES.check}</Text>
          <Checkbox label="I've checked this total against the slip" checked={draft.reviewed} onChange={(reviewed) => change({ reviewed })} />
        </>
      )}

      <Text style={styles.small}>Paid by you</Text>
      <Chips
        label="How was it paid?"
        options={options}
        value={destinationKey(draft.destination)}
        onChange={(key) => change({ destination: destinationOf(key) })}
        render={optionName}
      />
      {draft.destination.kind === "split" && !ctx.household && (
        <Text style={styles.small}>Split equally between everyone in the group, as usual.</Text>
      )}
      {splitting && (
        <View style={styles.field}>
          <Text style={styles.small}>Give each person a whole number of shares. Everyone starts with 1.</Text>
          {ctx.members.map((m) => (
            <TextField
              key={m.id}
              label={`Shares for ${m.name}`}
              value={sharesText(draft, m.id)}
              onChangeText={(text) => setShares(m.id, text)}
              keyboardType="number-pad"
              maxLength={4}
            />
          ))}
          {preview && (
            <View accessible accessibilityLabel={`Each person's part: ${preview.map(shareLine).join(". ")}.`}>
              {preview.map((l) => <Text key={l.id} style={styles.small} {...fit(shareLine(l), font.sm, room)}>{shareLine(l)}</Text>)}
            </View>
          )}
        </View>
      )}

      {/* Kept while a picked budget has gone, so it can be changed rather than dropped unseen. */}
      {(budgets.length > 0 || draft.budgetId !== null) && (
        <Chips
          label="Count it against a budget?"
          options={[NO_BUDGET, ...budgets.map((b) => b.id)]}
          value={draft.budgetId ?? NO_BUDGET}
          onChange={(key) => change({ budgetId: key === NO_BUDGET ? null : key })}
          render={budgetName}
        />
      )}
      {scope !== null && <Text style={styles.small} {...fit(scope, font.sm, room)}>{scope}</Text>}

      <ErrorBanner message={error} />
      <Button title="Review" onPress={toReview} disabled={ctx.items.length === 0} />
      <Button title="Cancel" variant="secondary" onPress={onClose} />
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  amount: { fontSize: font.xl, fontWeight: "700", color: c.text },
  field: { gap: space.xs },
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
}));
