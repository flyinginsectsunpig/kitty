"use client";

import { convertMinor, formatMoney, parseMoney, parseRate, previewSplit, supportedCurrencies, type SplitMethod } from "@kitty/money";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  CATEGORIES,
  dayMonth,
  draftToForm,
  describeRate,
  describeRule,
  inBox,
  splitProblemMessage,
  toExpenseWriteDto,
  toRecurringWriteDto,
  type ExpenseFormState,
  type PlainDraft,
  type Repeat,
} from "@kitty/core";
import { changeRecurring, deleteExpense, saveExpense, saveRecurring } from "@/app/groups/[id]/actions";
import { useScene } from "@/components/group/scene-context";
import { Figure, Line, Title } from "@/components/table/Middle";
import { ConfirmInline } from "@/components/ui/ConfirmInline";
import { Face } from "@/components/ui/Face";
import { Icon } from "@/components/ui/Icon";
import { useSave } from "@/hooks/useSave";
import { evenPercent, keepTyped, leftOver, levelShares, withShares } from "@/lib/level";
import { notes } from "@/lib/moments";

type Member = { id: string; displayName: string };

/** The rate a saved expense already has (edit only). */
export type SavedRate = { currency: string; occurredOn: string; fxRate: string | null; fxRateDate: string | null; fxRateSource: string | null };

type Quote = { rate: string; rateDate: string } | "failed" | null;

/** Offer "Repeat" (new expenses and schedules). `required`: editing a schedule, which can't stop repeating here. */
export type RepeatOptions = { initial: Repeat; endsOn: string; dateLocked?: boolean; required?: boolean };

const REPEATS: Record<Repeat, string> = { none: "Doesn't repeat", weekly: "Every week", monthly: "Every month" };
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** A saved amount as it's typed in the app: "640,00", and ¥1000 as "1000". */
function amountText(amount: string, currency: string): string {
  const minor = parseMoney(amount, currency);
  return minor === null ? amount : inBox(minor, currency);
}

/** What someone has typed: a saved "exact" expense opens with every share typed. */
function typedOf(state: ExpenseFormState): Record<string, number> {
  const typed: Record<string, number> = {};
  if (state.method !== "exact") return typed;
  for (const p of state.participants) {
    const minor = p.included ? parseMoney(p.value, state.currency) : null;
    if (minor !== null) typed[p.memberId] = minor;
  }
  return typed;
}

const opened = (state: ExpenseFormState): ExpenseFormState => ({ ...state, amount: amountText(state.amount, state.currency) });

export function ExpenseForm({
  kind,
  groupId,
  meId,
  members,
  initial,
  today,
  groupCurrency,
  fetchRate,
  saved,
  repeat: repeatOptions,
  paused = false,
  fromDraft = false,
}: {
  kind: "new" | "edit" | "schedule";
  groupId: string;
  meId: string;
  members: Member[];
  initial: ExpenseFormState;
  today: string;
  groupCurrency: string;
  fetchRate: (groupId: string, currency: string, date: string) => Promise<{ rate: string; rateDate: string } | null>;
  saved?: SavedRate;
  repeat?: RepeatOptions;
  paused?: boolean;
  /** Fill in from the draft a typed sentence handed over (read once from session storage, never from the URL). */
  fromDraft?: boolean;
}) {
  const router = useRouter();
  const { table } = useScene();
  const { save, busy, error } = useSave();
  const change = useSave();
  const [state, setState] = useState<ExpenseFormState>(() => opened(initial));
  const [typed, setTyped] = useState<Record<string, number>>(() => typedOf(initial));
  const [raw, setRaw] = useState<{ id: string; text: string } | null>(null);
  const [more, setMore] = useState(false);
  // Once saved, Save stays off until the page has changed.
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!fromDraft) return;
    try {
      const text = sessionStorage.getItem("kitty.draft");
      sessionStorage.removeItem("kitty.draft");
      const draft = text ? (JSON.parse(text) as PlainDraft) : null;
      if (draft?.groupId === groupId && draft.expense) {
        const filled = opened(draftToForm(draft, { id: initial.id }));
        setState(filled);
        setTyped(typedOf(filled));
      }
    } catch {
      // No storage (private mode) or an unreadable draft: the form stays empty.
    }
  }, [fromDraft, groupId, initial.id]);
  const [repeat, setRepeat] = useState<Repeat>(repeatOptions?.initial ?? "none");
  const [endsOn, setEndsOn] = useState(repeatOptions?.endsOn ?? "");
  const [quote, setQuote] = useState<Quote>(null);
  const foreign = state.currency !== groupCurrency;
  // An unchanged currency and date keep the saved rate (the ledger does the same); anything else shows the ECB rate.
  const keepsSaved = !!saved?.fxRate && saved.currency === state.currency && saved.occurredOn === state.occurredOn;

  useEffect(() => {
    if (!foreign || keepsSaved || !/^\d{4}-\d{2}-\d{2}$/.test(state.occurredOn)) {
      setQuote(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      fetchRate(groupId, state.currency, state.occurredOn)
        .then((q) => live && setQuote(q ?? "failed"))
        .catch(() => live && setQuote("failed"));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [foreign, keepsSaved, groupId, state.currency, state.occurredOn, fetchRate]);

  const way = state.method === "percent" || state.method === "shares" ? state.method : null;
  const effective = useMemo(() => withShares(state, typed), [state, typed]);
  const dto = useMemo(
    () => (repeat === "none" ? toExpenseWriteDto(effective) : toRecurringWriteDto(effective, repeat, endsOn)),
    [effective, repeat, endsOn],
  );
  const labelOf = (m: Member) => (m.id === meId ? "You" : m.displayName);
  const amountMinor = parseMoney(state.amount, state.currency);
  const includedIds = state.participants.filter((p) => p.included).map((p) => p.memberId);

  // What each person gets: the levelled shares, or the ledger's own preview for percent and shares.
  const preview = useMemo(() => {
    if (!way) return levelShares(amountMinor ?? 0, includedIds, typed);
    if ("error" in dto || dto.split.method === "itemized") return null;
    return previewSplit(dto.amountMinor, dto.split.method, dto.split.participants.map((p) => ({ memberId: p.memberId, value: p.value ?? null })));
    // includedIds is derived from state.
  }, [way, amountMinor, state.participants, typed, dto]); // eslint-disable-line react-hooks/exhaustive-deps
  const shares = preview && !("error" in preview) ? preview : null;
  const shareOf = (id: string) => shares?.find((s) => s.memberId === id)?.minor;

  const typedAny = !way && includedIds.some((id) => typed[id] !== undefined);
  const left = typedAny && amountMinor ? leftOver(amountMinor, shares ?? []) : 0;
  const touched = state.amount !== "" || state.description !== "";
  const mistake =
    left > 0 ? `${formatMoney(left, state.currency)} still to split`
    : left < 0 ? `${formatMoney(-left, state.currency)} too much`
    : "error" in dto ? dto.error
    : preview && "error" in preview ? splitProblemMessage(preview.error) : null;
  const blocked = left !== 0 || "error" in dto || (way !== null && shares === null);

  const set = <K extends keyof ExpenseFormState>(key: K, value: ExpenseFormState[K]) => setState((s) => ({ ...s, [key]: value }));
  const setPerson = (memberId: string, patch: Partial<ExpenseFormState["participants"][number]>) =>
    setState((s) => ({ ...s, participants: s.participants.map((p) => (p.memberId === memberId ? { ...p, ...patch } : p)) }));
  const toggle = (memberId: string) => {
    setState((s) => {
      const now = s.participants.map((p) => (p.memberId === memberId ? { ...p, included: !p.included } : p));
      const back = now.find((p) => p.memberId === memberId)!.included;
      // Someone put back in shares mode needs a real value: 1 share, or their part of the even percent split.
      const value = s.method === "shares" ? "1" : s.method === "percent" ? (evenPercent(now.filter((p) => p.included).map((p) => p.memberId))[memberId] ?? "") : "";
      return { ...s, participants: now.map((p) => (p.memberId === memberId ? { ...p, value: back ? value : "" } : p)) };
    });
    setTyped(({ [memberId]: _gone, ...rest }) => rest);
  };
  const pickWay = (next: SplitMethod) => {
    setTyped({});
    setState((s) => {
      const ins = s.participants.filter((p) => p.included).map((p) => p.memberId);
      const even = next === "percent" ? evenPercent(ins) : {};
      const value = (id: string) => (next === "shares" ? "1" : (even[id] ?? ""));
      return { ...s, method: next, participants: s.participants.map((p) => ({ ...p, value: p.included ? value(p.memberId) : "" })) };
    });
  };
  const typeShare = (memberId: string, text: string) => {
    setRaw({ id: memberId, text });
    const minor = parseMoney(text, state.currency);
    if (text.trim() === "") setTyped(({ [memberId]: _gone, ...rest }) => rest);
    else if (minor !== null) setTyped((t) => ({ ...t, [memberId]: minor }));
  };

  // While the form is open, the table says the total, and a seat takes someone out or in.
  const total = amountMinor !== null && amountMinor > 0 ? formatMoney(amountMinor, state.currency) : null;
  const each = (() => {
    if (includedIds.length === 0) return "Nobody in";
    const all = includedIds.map(shareOf);
    return shares && all.every((m) => m === all[0]) && all[0] !== undefined ? `${formatMoney(all[0], state.currency)} each` : `Split ${includedIds.length} ways`;
  })();
  const includedKey = includedIds.join(",");
  useEffect(() => {
    table({
      all: true,
      included: includedKey ? includedKey.split(",") : [],
      toggle,
      middle: total ? (
        <>
          <Line>{kind === "new" ? "New expense" : "Expense"}</Line>
          <Figure>{total}</Figure>
          <Line>{each}</Line>
        </>
      ) : (
        <Title>How much?</Title>
      ),
    });
    // toggle only writes state through setters.
  }, [table, total, each, includedKey, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => table(null), [table]);

  async function submit(e: { preventDefault(): void }) {
    e.preventDefault();
    if (blocked || sent || "error" in dto) return;
    const recurring = repeat !== "none";
    const done = await save(async (key, signal) => {
      const form = new FormData();
      form.set("groupId", groupId);
      form.set("idempotencyKey", key);
      form.set("payload", JSON.stringify(dto));
      form.set("kind", recurring ? "recurring" : "expense");
      const result = recurring ? await saveRecurring(form) : await saveExpense(form);
      if (!result.ok) return result;
      if (!signal.aborted) {
        const expense = result.data;
        notes.leave(
          groupId,
          kind === "new" && expense
            ? { moment: { kind: "expense", payerId: dto.payers[0]!.memberId, shares: expense.shares.map((s) => ({ memberId: s.memberId, minor: s.amountMinor })), currency: expense.currency }, message: "Expense saved." }
            : { moment: null, message: recurring ? "Repeating expense saved." : kind === "new" ? "Expense saved." : "Changes saved." },
        );
      }
      return { ok: true as const, data: true };
    });
    // Replace, so Back doesn't bring back a filled-in form that would save again as new.
    if (done) {
      setSent(true);
      router.replace(`/groups/${groupId}`);
    }
  }

  async function run(op: "delete" | "pause" | "resume" | "stop") {
    const done = await change.save(async (key, signal) => {
      const form = new FormData();
      form.set("groupId", groupId);
      form.set("idempotencyKey", key);
      const result = await (kind === "edit"
        ? (form.set("expenseId", initial.id), deleteExpense(form))
        : (form.set("scheduleId", initial.id), form.set("op", op === "stop" ? "delete" : op), changeRecurring(form)));
      if (result.ok && !signal.aborted) {
        const message = { delete: "Expense deleted.", pause: "Repeating expense paused.", resume: "Repeating expense resumed.", stop: "Stopped repeating." }[op];
        notes.leave(groupId, { moment: null, message });
      }
      return result.ok ? { ok: true as const, data: true } : result;
    });
    if (done && (op === "delete" || op === "stop")) router.replace(`/groups/${groupId}`);
  }

  const dateText = state.occurredOn === today ? "Today" : dayMonth(state.occurredOn);
  const symbol = formatMoney(0, state.currency).replace(/[\d\s.,]/g, "") || state.currency;

  return (
    <form onSubmit={submit} className="space-y-5" noValidate={false}>
      {fromDraft && <p role="status" className="panel p-3 text-sm text-(--muted)">Your AI assistant filled this in. Nothing is saved until you press Save.</p>}

      <label className="flex items-baseline gap-2 text-[length:42px] leading-none font-bold tracking-[-.03em]">
        <span aria-hidden="true" className="text-(--muted)">{symbol}</span>
        <input aria-label="Amount" required inputMode="decimal" placeholder="0,00" autoFocus={kind === "new"}
          className="w-full min-w-0 bg-transparent tabular-nums outline-none placeholder:text-(--faint)"
          value={state.amount} onChange={(e) => set("amount", e.target.value)} />
      </label>

      <input aria-label="What was it for?" required maxLength={120} placeholder="What was it for?" className="box"
        value={state.description} onChange={(e) => set("description", e.target.value)} />

      <div>
        <h3 className="mb-2 text-sm font-semibold text-(--muted)">Paid by</h3>
        <div role="radiogroup" aria-label="Paid by" className="flex flex-wrap gap-2">
          {members.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={state.payerId === m.id} data-payer={m.id} onClick={() => set("payerId", m.id)}
              className="quiet gap-2 px-3 aria-checked:border-[#ea580c] aria-checked:outline aria-checked:outline-1 aria-checked:outline-[#ea580c]">
              <Face name={m.displayName} size={28} />
              {labelOf(m)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
          <h3 className="text-sm font-semibold text-(--muted)">{way || typedAny ? "Split" : "Split equally"}</h3>
          {way ? (
            <button type="button" className="font-semibold text-(--link)" onClick={() => pickWay("equal")}>Type amounts instead</button>
          ) : typedAny ? (
            <button type="button" className="font-semibold text-(--link)" onClick={() => setTyped({})}>Make it equal again</button>
          ) : (
            <span className="text-sm text-(--muted)">Click an amount to change it</span>
          )}
        </div>
        <div role="group" aria-label="Who's in" className="divide-y divide-(--line)">
          {members.map((m) => {
            const p = state.participants.find((x) => x.memberId === m.id);
            if (!p) return null;
            const share = shareOf(m.id);
            const shown = raw?.id === m.id ? raw.text : share === undefined || !amountMinor ? "" : inBox(share, state.currency);
            return (
              <div key={m.id} className={`flex min-h-[56px] items-center gap-3 py-1 ${p.included ? "" : "opacity-60"}`}>
                <Face name={m.displayName} size={30} />
                <span className="min-w-0 flex-1 truncate font-semibold">{labelOf(m)}</span>
                {p.included && way === "shares" && (
                  <span className="flex items-center gap-1">
                    <button type="button" className="quiet min-h-[36px] px-2" aria-label={`Fewer shares for ${m.displayName}`}
                      onClick={() => setPerson(m.id, { value: String(Math.max(1, Number(p.value || 1) - 1)) })}><Icon name="minus" size={16} /></button>
                    <b className="w-6 text-center tabular-nums">{p.value || "1"}</b>
                    <button type="button" className="quiet min-h-[36px] px-2" aria-label={`More shares for ${m.displayName}`}
                      onClick={() => setPerson(m.id, { value: String(Math.min(9999, Number(p.value || 1) + 1)) })}><Icon name="plus" size={16} /></button>
                  </span>
                )}
                {p.included && way === "percent" && (
                  <label className="flex items-center gap-1 font-semibold">
                    <input aria-label={`${m.displayName} percent`} inputMode="decimal" className="box w-20 min-h-[40px] py-1 text-right" value={p.value}
                      onChange={(e) => setPerson(m.id, { value: e.target.value })} />%
                  </label>
                )}
                {p.included && way && <span className="w-24 text-right tabular-nums">{share === undefined ? "" : formatMoney(share, state.currency)}</span>}
                {p.included && !way && (
                  <input aria-label={`${m.displayName}'s share`} inputMode="decimal" value={shown} onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => typeShare(m.id, e.target.value)} onBlur={() => setRaw(null)}
                    className={`box w-28 min-h-[40px] py-1 text-right tabular-nums ${typed[m.id] !== undefined ? "border-[#ea580c]" : ""}`} />
                )}
                <button type="button" role="checkbox" aria-checked={p.included} aria-label={labelOf(m)} onClick={() => toggle(m.id)}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-(--field) aria-checked:border-[#ea580c] aria-checked:bg-[#ea580c] aria-checked:text-white">
                  {p.included && <Icon name="check" size={16} />}
                </button>
              </div>
            );
          })}
        </div>
        {!way && (
          <p className="mt-3 text-sm text-(--muted)">
            Or split by{" "}
            <button type="button" className="font-semibold text-(--link)" onClick={() => pickWay("percent")}>percent</button> or{" "}
            <button type="button" className="font-semibold text-(--link)" onClick={() => pickWay("shares")}>shares</button>
          </p>
        )}
      </div>

      <div>
        <p className="text-sm text-(--muted)">
          {dateText} · {capital(state.category)}
          {repeatOptions ? ` · ${REPEATS[repeat]}` : ""} · {state.currency}{" "}
          <button type="button" className="font-semibold text-(--link)" aria-expanded={more} onClick={() => setMore((m) => !m)}>{more ? "Done" : "Change"}</button>
        </p>
        {repeat !== "none" && /^\d{4}-\d{2}-\d{2}$/.test(state.occurredOn) && (
          <p className="mt-1 text-sm text-(--muted)">{describeRule(repeat, state.occurredOn)}, starting {state.occurredOn}. Each one is added automatically on its day.</p>
        )}
        {repeatOptions?.dateLocked && <p id="date-locked" className="mt-1 text-sm text-(--muted)">It has already added expenses, so the start date stays.</p>}
        {more && (
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field id="occurredOn" label="Date">
              <input id="occurredOn" type="date" required className="box" value={state.occurredOn} readOnly={repeatOptions?.dateLocked}
                aria-describedby={repeatOptions?.dateLocked ? "date-locked" : undefined}
                onChange={(e) => setState((s) => ({ ...s, occurredOn: e.target.value, fxRate: "" }))} />
            </Field>
            <Field id="category" label="Category">
              <select id="category" className="box" value={state.category} onChange={(e) => set("category", e.target.value)}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{capital(c)}</option>)}
              </select>
            </Field>
            {repeatOptions && (
              <Field id="repeat" label="Repeat">
                <select id="repeat" className="box" value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>
                  {!repeatOptions.required && <option value="none">{REPEATS.none}</option>}
                  <option value="weekly">{REPEATS.weekly}</option>
                  <option value="monthly">{REPEATS.monthly}</option>
                </select>
              </Field>
            )}
            {repeat !== "none" && (
              <Field id="endsOn" label="Ends (optional)">
                <input id="endsOn" type="date" className="box" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            )}
            <Field id="currency" label="Currency">
              <select id="currency" className="box" value={state.currency}
                onChange={(e) => { const next = e.target.value; setTyped((t) => keepTyped(t, state.currency, next)); setState((s) => ({ ...s, currency: next, fxRate: "" })); }}>
                {supportedCurrencies.map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
          </div>
        )}
      </div>

      {foreign && repeat === "none" && (
        <RatePanel state={state} groupCurrency={groupCurrency} quote={quote} saved={keepsSaved ? saved : undefined} amountMinor={amountMinor} onRate={(v) => set("fxRate", v)} />
      )}
      {foreign && repeat !== "none" && <p className="text-sm text-(--muted)">Each time it repeats, it uses that day&apos;s ECB exchange rate.</p>}

      {(touched && mistake) || error || change.error ? (
        <p role="alert" className="text-sm text-(--owes)">{(touched && mistake) || error || change.error}</p>
      ) : null}
      <button type="submit" className="go w-full" disabled={blocked || busy || sent}>
        {fromDraft ? "Check and save" : kind === "new" ? "Save expense" : "Save changes"}
        {total ? <> · <span className="tabular-nums">{total}</span></> : null}
      </button>

      {kind === "edit" && (
        <ConfirmInline ask="Delete this expense?" yes="Delete expense" onYes={() => void run("delete")}>
          <button type="button" className="quiet w-full text-(--owes)">Delete expense</button>
        </ConfirmInline>
      )}
      {kind === "schedule" && (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="quiet" disabled={change.busy} onClick={() => void run(paused ? "resume" : "pause")}>{paused ? "Resume" : "Pause"}</button>
          <ConfirmInline ask="Stop repeating?" yes="Stop repeating" onYes={() => void run("stop")}>
            <button type="button" className="quiet text-(--owes)">Stop repeating</button>
          </ConfirmInline>
        </div>
      )}
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold text-(--muted)">{label}</label>
      {children}
    </div>
  );
}

/** A bill split item by item at the table: it can only be deleted (asks first). */
export function ItemizedExpense({ groupId, expenseId }: { groupId: string; expenseId: string }) {
  const router = useRouter();
  const { save, error } = useSave();
  const remove = async () => {
    const done = await save(async (key, signal) => {
      const form = new FormData();
      form.set("groupId", groupId);
      form.set("expenseId", expenseId);
      form.set("idempotencyKey", key);
      const result = await deleteExpense(form);
      if (result.ok && !signal.aborted) notes.leave(groupId, { moment: null, message: "Expense deleted." });
      return result.ok ? { ok: true as const, data: true } : result;
    });
    if (done) router.replace(`/groups/${groupId}`);
  };
  return (
    <div className="space-y-4">
      <p className="panel p-4 text-sm text-(--muted)">
        This bill was split item by item at the table, so it can&apos;t be edited here. To change it, delete it and split the bill again.
      </p>
      {error && <p role="alert" className="text-sm text-(--owes)">{error}</p>}
      <ConfirmInline ask="Delete this expense?" yes="Delete expense" onYes={() => void remove()}>
        <button type="button" className="quiet w-full text-(--owes)">Delete expense</button>
      </ConfirmInline>
    </div>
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
  const shown = saved?.fxRate
    ? { rate: saved.fxRate, rateDate: saved.fxRateDate, source: saved.fxRateSource ?? "ecb" }
    : quote && quote !== "failed" ? { rate: quote.rate, rateDate: quote.rateDate, source: "ecb" } : null;
  const typed = parseRate(state.fxRate.trim());
  const rate = typed ?? shown?.rate ?? null;

  return (
    <div className="panel space-y-2 p-4 text-sm">
      <p className="text-(--muted)">
        {shown ? describeRate({ from: state.currency, to: groupCurrency, ...shown })
          : quote === "failed" ? "Couldn't get the ECB rate. Type it below, or save and add it later."
          : "Getting the ECB rate…"}
      </p>
      {rate && amountMinor ? (
        <p className="font-semibold tabular-nums">≈ {formatMoney(convertMinor(amountMinor, rate, state.currency, groupCurrency), groupCurrency)}</p>
      ) : null}
      <label htmlFor="fxRate" className="block font-semibold text-(--muted)">Edit rate (1 {state.currency} in {groupCurrency})</label>
      <input id="fxRate" inputMode="decimal" className="box" placeholder={shown?.rate ?? "e.g. 19.5"} value={state.fxRate} onChange={(e) => onRate(e.target.value)} />
    </div>
  );
}
