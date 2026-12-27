import type { ExpenseWriteDto, RecurringWriteDto } from "@kitty/api-client";
import {
  CATEGORIES,
  describeRate,
  describeRule,
  splitProblemMessage,
  toExpenseWriteDto,
  toRecurringWriteDto,
  type ExpenseFormState,
  type Repeat,
} from "@kitty/core";
import { convertMinor, exponent, formatMoney, parseMoney, parseRate, previewSplit, supportedCurrencies, type SplitMethod } from "@kitty/money";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { FormPerson } from "../group/people";
import { useBand } from "../groups/colour";
import { ListCard, SectionTitle } from "../groups/ListCard";
import { useAction, type LedgerResult } from "../hooks/useAction";
import { font, makeStyles, radius, SNUG, space, useColors } from "../theme";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Chips } from "./Chips";
import { DateField, openCalendar, shownDate } from "./DateField";
import { ErrorBanner } from "./ErrorBanner";
import { BudgetRow, hasBudgetRow, useBudgetTag, type BudgetSource } from "./ExpenseBudget";
import { BigInput, FormPage } from "./FormPage";
import { categoryIcon, Icon } from "./Icon";
import { OptionRow } from "./OptionRow";
import { Card } from "./Screen";
import { TextField } from "./TextField";

/** The rate a saved expense already has (edit only). */
export type SavedRate = { currency: string; occurredOn: string; fxRate?: string | null; fxRateDate?: string | null; fxRateSource?: string | null };

export type FetchRate = (currency: string, date: string) => Promise<{ rate: string; rateDate: string } | null>;

type Quote = { rate: string; rateDate: string } | "failed" | null;

/** Offer "Repeat" (new expenses and schedules). `required`: editing a schedule, which can't stop repeating here. */
export type RepeatOptions = { initial: Repeat; endsOn: string; dateLocked?: boolean; required?: boolean };

const REPEAT_LABELS: Record<Repeat, string> = { none: "Doesn't repeat", weekly: "Every week", monthly: "Every month" };

const METHODS: { value: SplitMethod; label: string; hint: string }[] = [
  { value: "equal", label: "Equally", hint: "" },
  { value: "exact", label: "Amounts", hint: "amount" },
  { value: "percent", label: "Percent", hint: "%" },
  { value: "shares", label: "Shares", hint: "shares" },
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PILL = 96; // the currency beside the amount
const capital = (c: string) => c[0]!.toUpperCase() + c.slice(1);

/** "R" for ZAR; nothing for a currency written as its code, which the pill already says. */
const symbolOf = (currency: string) => {
  const symbol = formatMoney(0, currency).replace(/[\d\s.,]/g, "");
  return symbol === currency ? "" : symbol;
};

/** Saved amounts as the app writes them, "640,00". (packages/core gives "640.00", which the website still shows.) */
const withCommas = (form: ExpenseFormState): ExpenseFormState => ({
  ...form,
  amount: form.amount.replace(".", ","),
  participants: form.method === "exact" ? form.participants.map((p) => ({ ...p, value: p.value.replace(".", ",") })) : form.participants,
});

/**
 * The expense form (web's, natively), filling the screen: the amount first, on the group's colour, and Save fixed at the
 * bottom. The same id and Idempotency-Key are kept until the save succeeds, so a retry after a dropped connection can't
 * create a second expense.
 */
export function ExpenseForm({ group, title, onClose, note, after, members, initial, submitLabel, save, saveRecurring, onSaved, groupCurrency, fetchRate, saved, repeat: repeatOptions, budget }: {
  group: { id: string; colour?: string | null };
  title: string;
  onClose: () => void;
  /** Said under the amount. */
  note?: string;
  /** At the end of the fields: Delete, Pause… */
  after?: ReactNode;
  members: FormPerson[];
  initial: ExpenseFormState;
  submitLabel: string;
  /** Saves a one-off expense (absent when editing a schedule, which always repeats). */
  save?: (dto: ExpenseWriteDto, idempotencyKey: string) => Promise<LedgerResult<unknown>>;
  /** Saves it as a repeating schedule instead (when Repeat is set). */
  saveRecurring?: (dto: RecurringWriteDto, idempotencyKey: string) => Promise<LedgerResult<unknown>>;
  onSaved: () => void;
  groupCurrency: string;
  fetchRate: FetchRate;
  saved?: SavedRate;
  repeat?: RepeatOptions;
  /** Offer a budget for a one-off expense to count against (absent: none is offered and the body keeps any tag). */
  budget?: BudgetSource;
}) {
  const styles = useStyles();
  const c = useColors();
  const band = useBand(group);
  const [state, setState] = useState<ExpenseFormState>(() => withCommas(initial));
  const [startEmpty] = useState(initial.amount === "");
  const [repeat, setRepeat] = useState<Repeat>(repeatOptions?.initial ?? "none");
  const [open, setOpen] = useState<"currency" | "category" | "repeat" | "budget" | null>(null); // one at a time
  const toggle = (which: NonNullable<typeof open>) => setOpen((now) => (now === which ? null : which));
  const [endsOn, setEndsOn] = useState(repeatOptions?.endsOn ?? "");
  const [quote, setQuote] = useState<Quote>(null);
  const foreign = state.currency !== groupCurrency;
  // An unchanged currency and date keep the saved rate (the ledger does the same); anything else shows the ECB rate.
  const keepsSaved = !!saved?.fxRate && saved.currency === state.currency && saved.occurredOn === state.occurredOn;

  useEffect(() => {
    if (!foreign || keepsSaved || !DATE.test(state.occurredOn)) {
      setQuote(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      fetchRate(state.currency, state.occurredOn)
        .then((q) => live && setQuote(q ?? "failed"))
        .catch(() => live && setQuote("failed"));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [foreign, keepsSaved, state.currency, state.occurredOn, fetchRate]);
  // A one-off only: a schedule never takes a budget, so nothing is read for it and its body has no tag fields.
  const tag = useBudgetTag(budget, state.occurredOn, !!save && repeat === "none");
  const { planId, clearPlan } = tag.fields;
  const dto = useMemo(() => {
    if (repeat !== "none") return toRecurringWriteDto(state, repeat, endsOn);
    const expense = toExpenseWriteDto(state);
    return "error" in expense ? expense : { ...expense, ...(planId === undefined ? {} : { planId }), clearPlan };
  }, [state, repeat, endsOn, planId, clearPlan]);

  const preview = useMemo(() => {
    if ("error" in dto || dto.split.method === "itemized") return null;
    return previewSplit(dto.amountMinor, dto.split.method, dto.split.participants.map((p) => ({ memberId: p.memberId, value: p.value ?? null })));
  }, [dto]);

  const set = <K extends keyof ExpenseFormState>(key: K, value: ExpenseFormState[K]) => setState((s) => ({ ...s, [key]: value }));
  const setParticipant = (memberId: string, patch: Partial<ExpenseFormState["participants"][number]>) =>
    setState((s) => ({ ...s, participants: s.participants.map((p) => (p.memberId === memberId ? { ...p, ...patch } : p)) }));

  const amountMinor = parseMoney(state.amount, state.currency);
  const touched = state.amount !== "" || state.description !== "";
  const problem =
    "error" in dto
      ? dto.error
      : preview && "error" in preview
        ? splitProblemMessage(preview.error)
        : !state.description.trim()
          ? "Say what it was for."
          : !DATE.test(state.occurredOn)
            ? "Enter the date as YYYY-MM-DD."
            : tag.problem;

  // Set when the ledger refused the save for its budget, in words that say what to change.
  const refusal = useRef<string | null>(null);
  const { refuse } = tag;
  const action = useAction(
    useCallback(
      async (key: string) => {
        if (repeat !== "none") return saveRecurring!(dto as RecurringWriteDto, key);
        const result = await save!(dto as ExpenseWriteDto, key);
        refusal.current = result.error === undefined ? null : refuse(result.error);
        return result;
      },
      [save, saveRecurring, dto, repeat, refuse],
    ),
  );

  async function onSubmit() {
    if (problem) return action.setError(problem);
    refusal.current = null;
    if ((await action.run()).ok) onSaved();
    else if (refusal.current) action.setError(refusal.current);
  }

  const method = METHODS.find((m) => m.value === state.method)!;
  const money = (
    <>
      <View style={styles.amount}>
        <BigInput group={group} label="Amount" prefix={symbolOf(state.currency)} beside={PILL + space.md} value={state.amount} onChangeText={(v) => set("amount", v)}
          keyboardType="decimal-pad" placeholder={exponent(state.currency) === 0 ? "0" : "0,00"} autoFocus={startEmpty} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Currency: ${state.currency}`}
          accessibilityState={{ expanded: open === "currency" }}
          onPress={() => {
            Keyboard.dismiss(); // the list needs the room
            toggle("currency");
          }}
          style={styles.pill}
        >
          <Text maxFontSizeMultiplier={SNUG} style={[styles.pillText, { color: band.text }]}>{state.currency}</Text>
          <View style={styles.down}>
            <Icon name="chevron" color={band.text} size={16} />
          </View>
        </Pressable>
      </View>
      {note && <Text style={[styles.note, { color: band.muted }]}>{note}</Text>}
    </>
  );

  const fields = (
    <>
      {open === "currency" && (
        <Card>
          <Chips label="Currency" options={supportedCurrencies} value={state.currency}
            onChange={(v) => {
              setState((s) => ({ ...s, currency: v, fxRate: "" }));
              setOpen(null);
            }} />
        </Card>
      )}
      {foreign && (
        <Card>
          {repeat === "none" ? (
            <RatePanel state={state} groupCurrency={groupCurrency} quote={quote} saved={keepsSaved ? saved : undefined}
              amountMinor={amountMinor} onRate={(v) => set("fxRate", v)} />
          ) : (
            <Text style={styles.note}>Each time it repeats, it uses that day's ECB exchange rate.</Text>
          )}
        </Card>
      )}
      <View style={styles.what}>
        <View testID={`what-icon-${categoryIcon(state.category)}`} style={styles.tile}>
          <Icon name={categoryIcon(state.category)} color={c.brand700} />
        </View>
        <TextInput accessibilityLabel="What was it for?" placeholder="What was it for?" placeholderTextColor={c.muted} maxLength={120}
          value={state.description} onChangeText={(v) => set("description", v)} style={styles.whatInput} />
      </View>

      <View style={styles.section}>
        <SectionTitle>Paid by</SectionTitle>
        <View style={styles.faces} accessibilityRole="radiogroup" accessibilityLabel="Paid by">
          {members.map((m) => {
            const selected = m.id === state.payerId;
            return (
              <Pressable key={m.id} accessibilityRole="radio" accessibilityLabel={m.displayName} accessibilityState={{ selected }}
                onPress={() => set("payerId", m.id)} style={[styles.face, selected && styles.faceOn]}>
                <Avatar name={m.face} size={28} />
                <Text style={styles.faceName} numberOfLines={1}>
                  {m.displayName}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <SectionTitle>Split</SectionTitle>
        <View style={styles.split}>
          <View style={styles.ways} accessibilityRole="radiogroup" accessibilityLabel="Split">
            {METHODS.map((m) => {
              const selected = m.value === state.method;
              return (
                <Pressable key={m.value} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => set("method", m.value)}
                  style={[styles.way, selected && styles.wayOn]}>
                  <Text maxFontSizeMultiplier={SNUG} style={[styles.wayText, selected && styles.wayTextOn]} numberOfLines={1}>
                    {m.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {state.participants.map((p, i) => {
            const person = members.find((m) => m.id === p.memberId);
            const name = person?.displayName ?? "Someone";
            const share = preview && !("error" in preview) ? preview.find((s) => s.memberId === p.memberId) : undefined;
            const shown = share ? formatMoney(share.minor, state.currency) : "";
            const typed = state.method !== "equal" && p.included;
            const under = typed && state.method !== "exact" && shown !== "";
            const flip = () => setParticipant(p.memberId, { included: !p.included });
            return (
              <View key={p.memberId} style={[styles.person, i > 0 && styles.line]}>
                <Pressable accessibilityRole="checkbox" accessibilityLabel={name} accessibilityState={{ checked: p.included }}
                  accessibilityValue={under ? { text: shown } : undefined} onPress={flip} style={styles.who}>
                  <View style={!p.included && styles.out}>
                    <Avatar name={person?.face ?? name} size={34} />
                  </View>
                  <View style={styles.grow}>
                    <Text style={[styles.name, !p.included && styles.nameOut]} numberOfLines={1}>
                      {name}
                    </Text>
                    {under && <Text style={styles.under}>{shown}</Text>}
                  </View>
                </Pressable>
                {typed ? (
                  <TextInput
                    accessibilityLabel={`${name} ${method.hint}`}
                    keyboardType="decimal-pad"
                    placeholder={method.hint}
                    placeholderTextColor={c.faint}
                    style={styles.value}
                    value={p.value}
                    onChangeText={(value) => setParticipant(p.memberId, { value })}
                  />
                ) : (
                  <Text style={styles.share}>{shown}</Text>
                )}
                {/* The same press as the name, for the eyes: a screen reader has the checkbox already. */}
                <Pressable accessible={false} importantForAccessibility="no" onPress={flip} hitSlop={10} style={[styles.box, p.included && styles.boxOn]}>
                  {p.included && <Icon name="check" color={c.onBrand} size={16} />}
                </Pressable>
              </View>
            );
          })}
        </View>
      </View>

      <ListCard>
        <OptionRow icon="calendar" label="Date" value={shownDate(state.occurredOn)} disabled={repeatOptions?.dateLocked}
          onPress={() => openCalendar(state.occurredOn, (v) => setState((s) => ({ ...s, occurredOn: v, fxRate: "" })))}>
          {repeatOptions?.dateLocked && <Text style={styles.note}>It has already added expenses, so the start date stays.</Text>}
        </OptionRow>
        <OptionRow icon="other" label="Category" value={capital(state.category)} open={open === "category"} onPress={() => toggle("category")}>
          {open === "category" && (
            <Chips bare label="Category" options={CATEGORIES} value={state.category as (typeof CATEGORIES)[number]} render={capital}
              onChange={(v) => {
                set("category", v);
                setOpen(null);
              }} />
          )}
        </OptionRow>
        {repeatOptions && (
          <OptionRow icon="repeat" label="Repeat" value={REPEAT_LABELS[repeat]} open={open === "repeat"} onPress={() => toggle("repeat")}>
            {(open === "repeat" || repeat !== "none") && (
              <>
                {open === "repeat" && (
                  <Chips bare label="Repeat" options={repeatOptions.required ? (["weekly", "monthly"] as const) : (["none", "weekly", "monthly"] as const)}
                    value={repeat} render={(r) => REPEAT_LABELS[r]}
                    onChange={(r) => {
                      setRepeat(r);
                      setOpen(null);
                    }} />
                )}
                {repeat !== "none" && DATE.test(state.occurredOn) && (
                  <Text style={styles.note}>
                    {describeRule(repeat, state.occurredOn)}, starting {state.occurredOn}. Each one is added automatically on its day.
                  </Text>
                )}
                {repeat !== "none" && <DateField label="Ends (optional)" value={endsOn} onChange={setEndsOn} optional />}
              </>
            )}
          </OptionRow>
        )}
        {budget && hasBudgetRow(tag) && <BudgetRow tag={tag} open={open === "budget"} onToggle={() => toggle("budget")} />}
      </ListCard>
      {after}
    </>
  );

  return (
    <FormPage
      group={group}
      title={title}
      onClose={onClose}
      big={money}
      opened={open === "currency" ? null : open}
      footer={
        <>
          <ErrorBanner message={action.error} />
          {touched && problem && !action.error && (
            <Text accessibilityLiveRegion="polite" style={styles.problem}>
              {problem}
            </Text>
          )}
          <Button
            title={`${submitLabel}${amountMinor ? ` · ${formatMoney(amountMinor, state.currency)}` : ""}`}
            busy={action.busy}
            onPress={() => void onSubmit()}
          />
        </>
      }
    >
      {fields}
    </FormPage>
  );
}

/** The exchange rate for a foreign-currency expense: the saved or ECB rate, the converted amount, and an edit box. */
function RatePanel({ state, groupCurrency, quote, saved, amountMinor, onRate }: {
  state: ExpenseFormState;
  groupCurrency: string;
  quote: Quote;
  saved: SavedRate | undefined;
  amountMinor: number | null;
  onRate: (value: string) => void;
}) {
  const styles = useStyles();
  const shown = saved?.fxRate
    ? { rate: saved.fxRate, rateDate: saved.fxRateDate ?? null, source: saved.fxRateSource ?? "ecb" }
    : quote && quote !== "failed" ? { rate: quote.rate, rateDate: quote.rateDate, source: "ecb" } : null;
  const rate = parseRate(state.fxRate.trim()) ?? shown?.rate ?? null;
  return (
    <View style={styles.rate}>
      <Text style={styles.rateText}>
        {shown ? describeRate({ from: state.currency, to: groupCurrency, ...shown })
          : quote === "failed" ? "Couldn't get the ECB rate. Type it below, or save and add it later."
          : "Getting the ECB rate…"}
      </Text>
      {rate && amountMinor ? (
        <Text style={styles.converted}>≈ {formatMoney(convertMinor(amountMinor, rate, state.currency, groupCurrency), groupCurrency)}</Text>
      ) : null}
      <TextField label={`Edit rate (1 ${state.currency} in ${groupCurrency})`} value={state.fxRate} onChangeText={onRate}
        keyboardType="decimal-pad" placeholder={shown?.rate ?? "e.g. 19.5"} />
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  amount: { flexDirection: "row", alignItems: "center", gap: space.md },
  pill: { width: PILL, minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.xs, borderRadius: radius.field, backgroundColor: c.bandBox },
  pillText: { fontSize: font.base, fontWeight: "600" },
  down: { transform: [{ rotate: "90deg" }] },
  note: { fontSize: font.sm, color: c.muted },
  what: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: 14, minHeight: 66, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.card },
  tile: { width: 40, height: 40, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: c.subtle },
  whatInput: { flex: 1, minHeight: 64, fontSize: font.lg, fontWeight: "600", color: c.text },
  section: { gap: space.sm },
  faces: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  face: { flexDirection: "row", alignItems: "center", gap: space.sm, maxWidth: "100%", minHeight: 44, paddingLeft: 7, paddingRight: 14, borderRadius: 22, borderWidth: 2, borderColor: c.border, backgroundColor: c.card },
  faceOn: { borderColor: c.brand600 },
  faceName: { flexShrink: 1, fontSize: font.sm + 1, fontWeight: "600", color: c.text },
  split: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: space.xs, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.card },
  ways: { flexDirection: "row", gap: space.xs, padding: space.xs, marginBottom: space.xs, borderRadius: 12, backgroundColor: c.track },
  way: { flex: 1, minHeight: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  wayOn: { backgroundColor: c.card },
  wayText: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  wayTextOn: { color: c.text },
  person: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space.md },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.fieldBorder },
  who: { flex: 1, minHeight: 56, flexDirection: "row", alignItems: "center", gap: space.md },
  grow: { flex: 1 },
  out: { opacity: 0.4 },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  nameOut: { fontWeight: "600", color: c.muted },
  under: { fontSize: 13, color: c.muted },
  share: { fontSize: font.sm + 1, color: c.text, fontVariant: ["tabular-nums"] },
  value: { minWidth: 104, maxWidth: "60%", minHeight: 42, borderWidth: 1, borderColor: c.fieldBorder, borderRadius: radius.field, paddingHorizontal: space.sm, textAlign: "right", fontSize: font.base, color: c.text, backgroundColor: c.card },
  box: { width: 24, height: 24, borderRadius: 8, borderWidth: 1.5, borderColor: c.fieldBorder, alignItems: "center", justifyContent: "center", backgroundColor: c.card },
  boxOn: { backgroundColor: c.brand600, borderColor: c.brand600 },
  rate: { gap: space.xs },
  rateText: { fontSize: font.sm, color: c.muted },
  converted: { fontSize: font.base, fontWeight: "600", color: c.text },
  problem: { fontSize: font.sm, color: c.owes },
}));
