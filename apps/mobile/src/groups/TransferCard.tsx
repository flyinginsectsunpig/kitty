import type { LedgerProblem } from "@kitty/api-client";
import { accountingDay, allocateCovers, coverLines, coverNote, describeRate, draftMoney, errorMessage, type OpenItem, dayMonth, type Transfer } from "@kitty/core";
import { convertMinor, formatMoney, parseRate } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { CopyButton } from "../components/CopyButton";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { TextField } from "../components/TextField";
import { useGroup } from "../group/GroupContext";
import { useAction } from "../hooks/useAction";
import { useFetchRate } from "../hooks/useFetchRate";
import { useLedger } from "../ledger";
import { font, makeStyles, space, useColors } from "../theme";
import { Folding, PaidStamp } from "./Stamp";

const FACE = 40;

/** What the ledger answers when something was recorded since the card was loaded: the balances, or this very payment. */
const OUTDATED = ["suggestion_changed", "already_exists"] as const;
export type OutdatedCode = (typeof OUTDATED)[number];

type Props = {
  transfer: Transfer;
  /** Goes up when the page has loaded again: what's open is fetched again, and what was ticked and typed stays. */
  reloads: number;
  /** Someone who owes me: their first card has Remind. */
  remind: boolean;
  /** It's been saved. */
  onPaid: (settlementId: string) => void;
  /** The ledger didn't record it, because the balances it came from are out of date. */
  onOutdated: (code: OutdatedCode) => void;
  /** It's been paid, and is being stamped: nothing on it can be pressed. Then it folds away. */
  stamped: boolean;
  onGone: () => void;
  reduceMotion: boolean;
};

/** One payment that would settle a debt: who pays whom, how, what it covers, and "Mark as paid". */
export function TransferCard({ transfer: t, reloads, remind, onPaid, onOutdated, stamped, onGone, reduceMotion }: Props) {
  const styles = useStyles();
  const c = useColors();
  const ledger = useLedger();
  const { group, me, nameOf } = useGroup();
  const id = useRef(randomUUID()).current; // one settlement per card, however many times it's retried
  const foreign = t.currency !== group.baseCurrency;
  const [inGroupCurrency, setInGroupCurrency] = useState(false);
  const [typedRate, setTypedRate] = useState("");
  const quote = useTodaysRate(foreign ? t.currency : null);
  const ecb = quote && quote !== "failed" ? quote : null;
  // The ledger couldn't look up a rate: ask for one.
  const [needsRate, setNeedsRate] = useState(false);
  const showRateBox = inGroupCurrency || quote === "failed" || needsRate;
  // A rate the person typed (only while its box is showing); paying in the group's currency otherwise sends the ECB rate
  // they were shown, so the amount stored is the amount they confirmed. Nothing sent: the ledger uses today's ECB rate.
  // Something typed that isn't a rate is sent as typed, so the ledger rejects it: never swapped for the ECB rate.
  const typed = showRateBox ? typedRate.trim() : "";
  const fxRate = typed ? (parseRate(typed) ?? typed) : foreign && inGroupCurrency ? ecb?.rate : undefined;
  const { items, ticked, setTicked } = useOpenItems(t, reloads, stamped);
  const covers = useMemo(() => allocateCovers(items, ticked, t.amountMinor).covers, [items, ticked, t.amountMinor]);
  const body = {
    id, fromMemberId: t.fromMemberId, toMemberId: t.toMemberId, currency: t.currency, amountMinor: t.amountMinor,
    ...(fxRate ? { fxRate } : {}),
    paidInGroupCurrency: foreign && inGroupCurrency,
    // Nothing ticked: a payment not tied to an item, as before.
    ...(covers.length > 0 ? { covers } : {}),
    // The ledger records it only while this is still what it suggests, so two people can't both mark it as paid.
    ...(t.suggestionVersion ? { suggestionVersion: t.suggestionVersion } : {}),
  };
  const refusal = useRef<string | undefined>(undefined); // the last answer's problem code
  const pay = useAction(async (key: string) => {
    refusal.current = undefined;
    const result = await ledger.POST("/groups/{groupId}/settlements", { params: { path: { groupId: group.id } }, body, headers: { "Idempotency-Key": key } });
    refusal.current = (result.error as LedgerProblem | undefined)?.code;
    return result;
  });
  useEffect(() => {
    if (pay.error === errorMessage("fx_rate_required")) setNeedsRate(true);
  }, [pay.error]);
  const mine = t.fromMemberId === me.id;
  const words = `${mine ? "You pay" : `${nameOf(t.fromMemberId)} pays`} ${t.toMemberId === me.id ? "you" : nameOf(t.toMemberId)}`;
  const money = formatMoney(t.amountMinor, t.currency);
  const details = group.members.find((m) => m.id === t.toMemberId)?.paymentDetails ?? null;

  const [folding, setFolding] = useState(false);
  const told = useRef({ onPaid, onOutdated }); // the page may have changed by the time the payment is saved
  told.current = { onPaid, onOutdated };
  const sent = useRef<string | null>(null);
  const markPaid = async () => {
    // Retried after no answer, the same request replays under its key. One changed since (a tick, newer balances) needs a
    // new key; its id stays, so if the first did get through the ledger says so instead of recording another.
    const request = JSON.stringify(body);
    if (sent.current !== null && sent.current !== request) pay.renew();
    sent.current = request;
    const r = await pay.run();
    if (r.ok) return told.current.onPaid(id);
    const outdated = OUTDATED.find((code) => code === refusal.current);
    if (outdated) told.current.onOutdated(outdated);
  };

  return (
    <Folding folding={folding} onFolded={onGone}>
      <View style={styles.card}>
        <View style={styles.head} accessible accessibilityLabel={`${words} ${money}`}>
          <Avatar name={nameOf(t.fromMemberId)} size={FACE} />
          <Icon name="arrow" color={c.muted} size={20} />
          <Avatar name={nameOf(t.toMemberId)} size={FACE} />
          <View style={styles.words}>
            <Text style={styles.who}>{words}</Text>
            <Text style={styles.amount}>{money}</Text>
          </View>
        </View>
        <View>
          <View style={styles.body} pointerEvents={stamped ? "none" : "auto"} importantForAccessibility={stamped ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={stamped}>
            {t.toMemberId !== me.id &&
              (details ? (
                <View style={styles.details}>
                  <Text style={styles.detailsText} selectable>
                    {details}
                  </Text>
                  <CopyButton text={details} label="Copy payment details" icon />
                </View>
              ) : (
                <Text style={styles.muted}>{nameOf(t.toMemberId)} hasn't added payment details yet.</Text>
              ))}
            {foreign && (
              <ForeignFields transfer={t} groupCurrency={group.baseCurrency} quote={quote} inGroupCurrency={inGroupCurrency}
                onInGroupCurrency={setInGroupCurrency} typedRate={typedRate} onTypedRate={setTypedRate} showRateBox={showRateBox}
              />
            )}
            {items.length > 0 && <CoversPicker items={items} ticked={ticked} onTicked={setTicked} covers={covers} currency={t.currency} />}
            <ErrorBanner message={pay.error} />
            <Button title="Mark as paid" variant={mine ? "primary" : "secondary"} busy={pay.busy} onPress={() => void markPaid()} />
            {remind && <Remind memberId={t.fromMemberId} />}
          </View>
          {stamped && <PaidStamp reduceMotion={reduceMotion} onDone={() => (reduceMotion ? onGone() : setFolding(true))} />}
        </View>
      </View>
    </Folding>
  );
}

/** Reminds someone what they owe you (the ledger works out the amount; once a day). */
function Remind({ memberId }: { memberId: string }) {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, nameOf } = useGroup();
  const [sent, setSent] = useState(false);
  const remind = useAction(
    useCallback(
      (key: string) =>
        ledger.POST("/groups/{groupId}/reminders", {
          params: { path: { groupId: group.id } },
          body: { memberId },
          headers: { "Idempotency-Key": key },
        }),
      [ledger, group.id, memberId],
    ),
  );
  if (sent) return <Text style={styles.sent}>Reminder sent to {nameOf(memberId)}.</Text>;
  return (
    <>
      <ErrorBanner message={remind.error} />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: remind.busy, busy: remind.busy }}
        disabled={remind.busy}
        onPress={() => void remind.run().then((r) => r.ok && setSent(true))}
        style={[styles.remind, remind.busy && styles.off]}
      >
        <Text style={styles.remindText}>{`Remind ${nameOf(memberId)}`}</Text>
      </Pressable>
    </>
  );
}

/**
 * What the payer still owes the receiver item by item, in the transfer's currency, and which of them are ticked. Empty
 * while loading and when the ledger can't list them: the ticks are optional, and the transfer is marked as paid without.
 * The ticks are kept as ticked, not read back from the covers: an item the amount doesn't reach stays ticked.
 */
function useOpenItems(t: Transfer, reloads: number, paid: boolean) {
  const ledger = useLedger();
  const { group } = useGroup();
  const [items, setItems] = useState<OpenItem[]>([]);
  const [ticked, setTicked] = useState<string[]>([]);
  const { fromMemberId: from, toMemberId: to, currency } = t;
  useEffect(() => {
    if (paid) return; // its card is going: leave it as it was
    let live = true;
    ledger
      .GET("/groups/{groupId}/open-items", { params: { path: { groupId: group.id }, query: { from, to } } })
      .then((r) => {
        if (!live || !r.data) return;
        const open = r.data.currencies.find((x) => x.currency === currency)?.fromOwes ?? [];
        setItems(open.map((o) => ({ expenseId: o.item.expenseId, description: o.item.description, date: o.item.date, openMinor: o.open.minor })));
        setTicked((was) => was.filter((id) => open.some((o) => o.item.expenseId === id))); // paid or deleted meanwhile
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ledger, group.id, from, to, currency, reloads, paid]);
  return { items, ticked, setTicked };
}

/** "What it covers": the open items, none ticked at first; the payment is spread over the ticked ones, oldest first. */
function CoversPicker({ items, ticked, onTicked, covers, currency }: {
  items: OpenItem[];
  ticked: string[];
  onTicked: (ticked: string[]) => void;
  covers: { expenseId: string; amountMinor: number }[];
  currency: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const [open, setOpen] = useState(false);
  // Before saving, say what a ticked item doesn't get: part of what's open, or nothing once the payment runs out.
  const notes = coverLines(items, ticked, covers)
    .map((l) => ({ id: l.expenseId, text: coverNote(l, currency) }))
    .filter((n) => n.text !== null);
  const toggle = (id: string) => onTicked(ticked.includes(id) ? ticked.filter((x) => x !== id) : [...ticked, id]);
  return (
    <View style={styles.part}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.toggle} hitSlop={6}>
        <Text style={styles.muted}>What it covers</Text>
        <View style={open && styles.down}>
          <Icon name="chevron" color={c.muted} size={16} />
        </View>
      </Pressable>
      {open && (
        <>
          {items.map((i) => (
            <Checkbox
              key={i.expenseId}
              label={`${i.description} · ${dayMonth(i.date)} · ${draftMoney(i.openMinor, currency)} open`}
              checked={ticked.includes(i.expenseId)}
              onChange={() => toggle(i.expenseId)}
            />
          ))}
          {notes.map((n) => (
            <Text key={n.id} style={styles.muted}>
              {n.text}
            </Text>
          ))}
        </>
      )}
    </View>
  );
}

type Quote = { rate: string; rateDate: string } | "failed" | null;

/** Today's ECB rate for a currency (null while loading, or when currency is null). */
function useTodaysRate(currency: string | null): Quote {
  const { group } = useGroup();
  const fetchRate = useFetchRate(group.id);
  const [quote, setQuote] = useState<Quote>(null);
  useEffect(() => {
    if (!currency) return;
    let live = true;
    fetchRate(currency, accountingDay())
      .then((q) => live && setQuote(q ?? "failed"))
      .catch(() => live && setQuote("failed"));
    return () => {
      live = false;
    };
  }, [fetchRate, currency]);
  return quote;
}

/**
 * Settling a debt in another currency: today's ECB rate, the option to pay in the group's currency, and a rate box —
 * shown when paying in the group's currency, when the ECB rate couldn't be fetched, or after the ledger asked for one.
 */
function ForeignFields({ transfer: t, groupCurrency, quote, inGroupCurrency, onInGroupCurrency, typedRate, onTypedRate, showRateBox }: {
  transfer: Transfer;
  groupCurrency: string;
  quote: Quote;
  inGroupCurrency: boolean;
  onInGroupCurrency: (value: boolean) => void;
  typedRate: string;
  onTypedRate: (value: string) => void;
  showRateBox: boolean;
}) {
  const styles = useStyles();
  const ecb = quote && quote !== "failed" ? quote : null;
  const rate = parseRate(typedRate.trim()) ?? ecb?.rate ?? null;
  return (
    <View style={styles.part}>
      <Text style={styles.muted}>
        {ecb ? describeRate({ from: t.currency, to: groupCurrency, rate: ecb.rate, rateDate: ecb.rateDate, source: "ecb" })
          : quote === "failed" ? "Couldn't get today's ECB rate. Enter the rate you used."
          : "Getting today's rate…"}
      </Text>
      <Checkbox label={`Pay in ${groupCurrency} instead`} checked={inGroupCurrency} onChange={onInGroupCurrency} />
      {inGroupCurrency && rate && (
        <Text style={styles.instead}>{`Pay ${formatMoney(convertMinor(t.amountMinor, rate, t.currency, groupCurrency), groupCurrency)}`}</Text>
      )}
      {showRateBox && (
        <TextField label={`Rate (1 ${t.currency} in ${groupCurrency})`} value={typedRate} onChangeText={onTypedRate}
          keyboardType="decimal-pad" placeholder={ecb?.rate ?? "e.g. 19.5"} />
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.card, borderRadius: 22, borderWidth: 1, borderColor: c.border, padding: space.lg, gap: space.md },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm },
  words: { flex: 1, alignItems: "flex-end" },
  who: { fontSize: font.sm, color: c.muted, textAlign: "right" },
  amount: { fontSize: font.xl, fontWeight: "700", color: c.text, textAlign: "right", fontVariant: ["tabular-nums"] },
  body: { gap: space.md },
  details: { flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: c.subtle, borderRadius: 12, paddingLeft: 14, minHeight: 48 },
  detailsText: { flex: 1, fontSize: font.sm + 1, color: c.text, paddingVertical: space.md },
  part: { gap: space.xs },
  toggle: { flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: 32 },
  down: { transform: [{ rotate: "90deg" }] },
  instead: { fontSize: font.base, fontWeight: "600", color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  remind: { minHeight: 44, marginBottom: -space.sm, alignItems: "center", justifyContent: "center" },
  remindText: { fontSize: font.base, fontWeight: "600", color: c.brand700 },
  off: { opacity: 0.5 },
  sent: { fontSize: font.sm, color: c.owed, textAlign: "center" },
}));
