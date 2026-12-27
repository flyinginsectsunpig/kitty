"use client";

import { isGroupKind } from "@kitty/core";
import { supportedCurrencies } from "@kitty/money";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useReducer, useRef, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { confirmStart, reviewStart } from "@/app/plans/actions";
import { GroupKindPicker } from "@/components/group/GroupKindPicker";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  CARDS, categoryName, checkForm, closedStart, countingNote, currencyOf, FIELD_ORDER, fieldsOf, isCategory, MAX_GROUP_NAME, MAX_TITLE, MESSAGES, NEW_GROUP,
  PLACEHOLDERS, PLAN_CATEGORIES, START_KINDS, startReducer, type Field, type FieldErrors, type ReviewResult, type StartForm, type StartFrom, type StartGroup,
  type StartKind, type StartResult, type StartReview, type StartedPlan,
} from "@/lib/start-plan";
import d from "./dealer.module.css";
import { PlanMark } from "./PlanMark";

/** How long the dealt card stays before its plan opens; shorter when still, as there's nothing to watch. */
const HOLD = 1300;
const HOLD_STILL = 600;

/**
 * Start a plan, on Plans and on a group's Plans tab: Kitty deals four cards, Pot, Budget, Bill and List. Picking one raises
 * it and opens one short form for its name, the group (one of mine, or a new Table or Fridge made with it), what it's for,
 * and the amounts and dates its kind takes, in the group's currency. Review shows every amount exactly as it'll be kept, and
 * nothing is sent until it's confirmed. Once the ledger confirms it, and only then, Kitty deals the card to its group,
 * briefly, and the plan opens. A plan sent without an answer is kept, and only ever sent again as it was.
 */
export function StartPlan({ groups, preset = null, open = false, today, from, retryHref }: {
  /** My groups as last read, or null when they couldn't be. */
  groups: readonly StartGroup[] | null;
  /** The group to start it in, when it's one of mine: a group's own tab, or its fridge's Start a plan. */
  preset?: string | null;
  /** Whether the cards are out when the page opens. */
  open?: boolean;
  /** The server's day, YYYY-MM-DD, as the summary is checked against it. */
  today: string;
  from: StartFrom;
  /** This page, to read my groups again. */
  retryHref: string;
}) {
  const [state, dispatch] = useReducer(startReducer, open, closedStart);
  const router = useRouter();
  const still = useReducedMotion();
  const stillNow = useRef(still);
  stillNow.current = still;
  // A second press while something's on its way does nothing: the state's busy flag only arrives with the next render.
  const busy = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const id = useId();
  const locked = state.busy !== null || state.started !== null;
  const step = state.started ? "dealt" : state.review ? "review" : state.form && state.picked ? "form" : state.open ? "cards" : "closed";

  // Asked for again (the fridge's Start a plan), the cards come out, with whatever was there still there.
  useEffect(() => {
    if (open) dispatch({ type: "open" });
  }, [open]);

  // Each step takes the focus to its heading, so a keyboard or screen reader carries on from there; put away, back to the button.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      if (!open) return;
    }
    (step === "closed" ? toggle.current : heading.current)?.focus();
  }, [step, state.picked, open]);

  // What's wrong, said at once and focused, each linked to its field.
  useEffect(() => {
    if (Object.keys(state.errors).length > 0) summary.current?.focus();
  }, [state.errors]);

  // Confirmed: the pages behind are read again, the card is dealt, then the plan opens.
  useEffect(() => {
    const started = state.started;
    if (!started) return;
    router.refresh();
    const timer = setTimeout(() => router.push(started.href), stillNow.current ? HOLD_STILL : HOLD);
    return () => clearTimeout(timer);
  }, [state.started, router]);

  const pick = (kind: StartKind) => dispatch({ type: "pick", kind, groups, preset });

  async function review(form: StartForm, note: string | null = null) {
    if (busy.current) return;
    const local = checkForm(form, { groups: groups ?? [], today });
    if (!local.ok) return dispatch({ type: "checked", form, result: { ok: false, errors: local.errors } });
    busy.current = true;
    dispatch({ type: "check" });
    let result: ReviewResult;
    try {
      result = await reviewStart({ form });
    } catch {
      result = { ok: false, message: MESSAGES.offline };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "checked", form, result, note });
  }

  async function confirm() {
    const shown = state.review;
    if (busy.current || !shown) return;
    busy.current = true;
    const attempt = state.attempts;
    dispatch({ type: "send" });
    let result: StartResult;
    try {
      result = await confirmStart({ form: shown.form, ticket: shown.view.ticket, attempt, from });
    } catch {
      // No answer from the server at all: it may have gone through. Kept, to be sent again as it was.
      result = { kind: "uncertain", message: MESSAGES.uncertain };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "sent", result });
    // Not saved, as the board moved on: the summary is made again against it, to confirm again. Never sent on its own.
    if (result.kind === "stale") void review(shown.form, result.message);
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (state.form) void review(state.form);
  };

  if (step === "closed") {
    return (
      <div className="space-y-2">
        <button ref={toggle} type="button" aria-expanded={false} onClick={() => dispatch({ type: "open" })} className="go" data-start="">
          <span aria-hidden="true">＋</span> Start a plan
        </button>
        {state.pending && <p className="text-sm text-(--muted)">A plan is waiting to be sent again: start a plan to see it.</p>}
      </div>
    );
  }

  const announce = state.started ? dealtWords(state.started) : state.busy === "sending" ? "Starting your plan…" : state.busy === "checking" ? "Checking…" : "";
  return (
    <section aria-labelledby={`${id}-deal`} className={`panel ${d.stage}`} data-start-plan={step}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={`${id}-deal`} ref={step === "cards" || step === "dealt" ? heading : undefined} tabIndex={-1} className="text-lg font-bold">What are we planning?</h2>
        {!state.started && (
          <button type="button" aria-expanded={true} aria-disabled={locked || undefined} onClick={() => dispatch({ type: "close" })} className="quiet text-sm">
            {state.pending ? "Not now" : "Put the cards away"}
          </button>
        )}
      </div>
      <p role="status" className="sr-only">{announce}</p>
      {state.started ? <Dealt plan={state.started} /> : <Dealer picked={state.picked} locked={locked} onPick={pick} />}
      {step === "form" && state.form && (
        <PlanFields
          form={state.form}
          groups={groups}
          errors={state.errors}
          message={state.message}
          checking={state.busy === "checking"}
          today={today}
          retryHref={retryHref}
          id={id}
          headingRef={heading}
          summaryRef={summary}
          onChange={(patch) => dispatch({ type: "change", patch })}
          onSubmit={submit}
        />
      )}
      {step === "review" && state.review && (
        <ReviewPanel
          review={state.review.view}
          pending={state.pending}
          sending={state.busy === "sending"}
          message={state.message}
          id={id}
          headingRef={heading}
          onConfirm={() => void confirm()}
          onEdit={() => dispatch({ type: "edit" })}
          onLater={() => dispatch({ type: "close" })}
        />
      )}
    </section>
  );
}

const dealtWords = (p: StartedPlan) => `${CARDS[p.kind].name} started: ${p.title}, on the ${p.groupKind === "household" ? "Fridge" : "Table"} in ${p.groupName}. Opening it.`;

/** The slight fan the cards sit in, as on the app: the outer two lower and turned further. */
const FAN = [
  { deg: -12, y: 14 },
  { deg: -4, y: 3 },
  { deg: 4, y: 3 },
  { deg: 12, y: 14 },
];

/** Kitty, cards in paw, over the fan of four. Each card a button; the picked one raised and pressed. */
export function Dealer({ picked, locked, onPick }: { picked: StartKind | null; locked: boolean; onPick: (kind: StartKind) => void }) {
  return (
    <div className={d.dealer}>
      <DealerKitty />
      <ul className={d.fan} aria-label="Kinds of plan">
        {START_KINDS.map((kind, i) => (
          <li key={kind} className={d.slot} style={{ "--i": i, "--deg": `${FAN[i]!.deg}deg`, "--y": `${FAN[i]!.y}px` } as CSSProperties}>
            <button type="button" aria-pressed={picked === kind} aria-disabled={locked || undefined} onClick={() => !locked && onPick(kind)} className={d.card} data-card={kind}>
              <PlanMark kind={kind} size={24} />
              <span className={d.cardName}>{CARDS[kind].name}</span>
              <span className={d.cardBlurb}>{CARDS[kind].blurb}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FUR = "#ff771b";
const LINE = "#b6430c";

/** The planner come down to deal: orange Kitty in round glasses with a pencil, the app's drawing. Its brows go up now and then. */
function DealerKitty() {
  return (
    <svg aria-hidden="true" viewBox="0 0 100 100" className={d.kitty} data-kitty="dealer">
      <g fill={FUR} stroke={LINE} strokeWidth={1.8}>
        <ellipse cx={49} cy={73} rx={26} ry={24} />
        <ellipse cx={49} cy={79} rx={15} ry={16} fill="#ffbc70" stroke="none" />
        <path d="M15 31Q12 -12 33 13Q50 9 66 13Q86 -12 83 32C105 79 -6 79 15 31Z" />
        <path fill="#ffb474" stroke="none" d="M20 23L20 9L29 16Z M70 16L79 9L79 23Z" />
        <g fill="#30251f" stroke="none">
          <ellipse cx={34} cy={37} rx={4} ry={5.7} />
          <ellipse cx={65} cy={37} rx={4} ry={5.7} />
          <circle cx={35} cy={35} r={1.4} fill="white" />
          <circle cx={66} cy={35} r={1.4} fill="white" />
        </g>
        <path d="M46 44Q49 42 53 44L49.5 48Z" fill="#30251f" stroke="none" />
        <path d="M42 49Q46 54 49.5 48Q53 54 57 49" fill="none" stroke="#61290f" />
        <g stroke="#233631" fill="none" strokeWidth={3}>
          <circle cx={33} cy={37} r={13} />
          <circle cx={66} cy={37} r={13} />
          <path d="M46 36Q50 33 53 36M13 33L20 36M79 36L86 33" />
        </g>
        <g transform="rotate(28 71 69)">
          <path d="M66 36H76V83L71 96L66 83Z" fill="#ffd447" stroke="#713715" />
          <path d="M66 44V36H76V44" fill="#ff8b86" />
          <path d="M66 83H76L71 96Z" fill="#ffe2a8" />
        </g>
        <ellipse cx={32} cy={73} rx={10} ry={8} />
        <ellipse cx={70} cy={72} rx={10} ry={8} />
      </g>
      <path className={d.brows} d="M24 19Q33 13 42 18M57 18Q66 13 75 19" fill="none" stroke="#30251f" strokeWidth={2.6} strokeLinecap="round" />
    </svg>
  );
}

type FieldsProps = {
  form: StartForm;
  groups: readonly StartGroup[] | null;
  errors: FieldErrors;
  message: string | null;
  checking: boolean;
  today: string;
  retryHref: string;
  id: string;
  headingRef?: Ref<HTMLHeadingElement>;
  summaryRef?: Ref<HTMLDivElement>;
  onChange: (patch: Partial<StartForm>) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
};

/** The picked card's form: its name, the group, what it's for, then what its kind takes, in the group's currency. */
export function PlanFields({ form, groups, errors, message, checking, today, retryHref, id, headingRef, summaryRef, onChange, onSubmit }: FieldsProps) {
  const fields = fieldsOf(form);
  const currency = currencyOf(form, groups ?? []);
  const bill = form.kind === "bill";
  const wrong = FIELD_ORDER.filter((f) => errors[f]);
  const at = (field: Field) => `${id}-${field}`;
  const about: About = (field, hint) => {
    const ids = [hint, errors[field] ? `${at(field)}-error` : null].filter(Boolean).join(" ");
    return { id: at(field), "aria-invalid": errors[field] ? true : undefined, "aria-describedby": ids || undefined };
  };
  const problem = (field: Field) => errors[field] && <p id={`${at(field)}-error`} className="mt-1 text-sm font-semibold text-(--owes)">{errors[field]}</p>;
  // The new group's Table or Fridge is the shared picker's own radio buttons: kept here as they change.
  const picked = (e: FormEvent<HTMLFormElement>) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "kind" && isGroupKind(t.value)) onChange({ groupKind: t.value });
  };

  return (
    <form noValidate onSubmit={onSubmit} onChange={picked} aria-labelledby={`${id}-form`} className="space-y-4" data-start-form={form.kind}>
      <h3 id={`${id}-form`} ref={headingRef} tabIndex={-1} className="text-base font-bold">{`New ${CARDS[form.kind].name.toLowerCase()}`}</h3>

      {wrong.length > 0 && (
        <div ref={summaryRef} tabIndex={-1} role="alert" className="rounded-xl border border-(--owes) p-3 text-sm">
          <p className="font-semibold">{wrong.length === 1 ? "One thing to fix:" : `${wrong.length} things to fix:`}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {wrong.map((f) => (
              <li key={f}><a href={`#${at(f)}`} className="underline">{errors[f]}</a></li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <label htmlFor={at("title")} className="label">Name</label>
        <input {...about("title")} value={form.title} onChange={(e) => onChange({ title: e.target.value })} maxLength={MAX_TITLE} placeholder={PLACEHOLDERS[form.kind]} autoComplete="off" className="field" />
        {problem("title")}
      </div>

      <div>
        <label htmlFor={at("group")} className="label">Which group?</label>
        <select {...about("group", groups === null ? `${id}-groups` : undefined)} value={form.group} onChange={(e) => onChange({ group: e.target.value })} className="field">
          <option value="" disabled>Choose a group</option>
          {(groups ?? []).map((g) => (
            <option key={g.id} value={g.id}>{`${g.name} · ${g.kind === "household" ? "Fridge" : "Table"} · ${g.currency}`}</option>
          ))}
          <option value={NEW_GROUP}>A new group</option>
        </select>
        {groups === null && (
          <p id={`${id}-groups`} className="mt-1 text-sm text-(--muted)">
            {MESSAGES.groupsFailed} <a href={retryHref} className="underline">Try again</a>
          </p>
        )}
        {problem("group")}
      </div>

      {form.group === NEW_GROUP && (
        <fieldset className="space-y-4 rounded-2xl border border-(--line) p-3">
          <legend className="px-1 text-sm font-semibold">The new group</legend>
          <div>
            <label htmlFor={at("groupName")} className="label">Group name</label>
            <input {...about("groupName")} value={form.groupName} onChange={(e) => onChange({ groupName: e.target.value })} maxLength={MAX_GROUP_NAME} placeholder="Flat 4B" autoComplete="off" className="field" />
            {problem("groupName")}
          </div>
          <GroupKindPicker defaultValue={form.groupKind} />
          <div>
            <label htmlFor={at("currency")} className="label">Main currency</label>
            <select {...about("currency")} value={form.currency} onChange={(e) => onChange({ currency: e.target.value })} className="field">
              {supportedCurrencies.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            {problem("currency")}
          </div>
          <p className="text-sm text-(--muted)">{`You can add people once it's started: placeholders for anyone not on Kitty yet, and an invite link, on the group's People page.`}</p>
        </fieldset>
      )}

      <div>
        <label htmlFor={at("category")} className="label">{"What's it for?"}</label>
        <select {...about("category", `${at("category")}-hint`)} value={form.category} onChange={(e) => onChange({ category: e.target.value })} className="field">
          <option value="" disabled>Choose what it&apos;s for</option>
          {PLAN_CATEGORIES.map((c) => (
            <option key={c} value={c}>{categoryName(c)}</option>
          ))}
        </select>
        <p id={`${at("category")}-hint`} className="mt-1 text-sm text-(--muted)">
          {isCategory(form.category) ? countingNote(form.kind, form.category, form.period) : "Pick one: Kitty never guesses it from the name."}
        </p>
        {problem("category")}
      </div>

      {bill && (
        <>
          <Choice legend="How often?" name={`${id}-often`} value={form.monthly ? "monthly" : "once"} options={[["once", "Just once"], ["monthly", "Every month"]]} onChange={(v) => onChange({ monthly: v === "monthly" })} />
          <Choice legend="The amount is" name={`${id}-exact`} value={form.estimated ? "estimated" : "exact"} options={[["exact", "Exact"], ["estimated", "An estimate"]]} onChange={(v) => onChange({ estimated: v === "estimated" })} />
        </>
      )}
      {fields.amount !== null && (
        <Money field="amount" label={fields.amount} currency={currency} value={form.amount} onChange={(amount) => onChange({ amount })} about={about} problem={problem} />
      )}
      {fields.ask !== null && <Money field="ask" label={fields.ask} currency={currency} value={form.ask} onChange={(ask) => onChange({ ask })} about={about} problem={problem} />}
      {fields.date !== null && (
        <div>
          <label htmlFor={at("date")} className="label">{fields.date}</label>
          <input type="date" {...about("date")} value={form.date} onChange={(e) => onChange({ date: e.target.value })} className="field" />
          {problem("date")}
        </div>
      )}
      {fields.period && (
        <>
          <Choice legend="How long?" name={`${id}-period`} value={form.period} options={[["monthly", "Every month"], ["until", "Until a date"]]} onChange={(v) => onChange({ period: v === "until" ? "until" : "monthly" })} />
          {form.period === "until" && (
            <div>
              <label htmlFor={at("endsOn")} className="label">Ends on</label>
              <input type="date" {...about("endsOn")} min={`${today.slice(0, 7)}-01`} value={form.endsOn} onChange={(e) => onChange({ endsOn: e.target.value })} className="field" />
              {problem("endsOn")}
            </div>
          )}
        </>
      )}

      {message && <p role="alert" className="text-sm font-semibold text-(--owes)">{message}</p>}
      <button type="submit" aria-disabled={checking || undefined} className="go w-full wide:w-auto">{checking ? "Checking…" : "Review"}</button>
    </form>
  );
}

type About = (field: Field, hint?: string) => { id: string; "aria-invalid": true | undefined; "aria-describedby": string | undefined };

/** An amount in the chosen group's currency, or a word to choose the group first. */
function Money({ field, label, currency, value, onChange, about, problem }: {
  field: "amount" | "ask";
  label: string;
  currency: string | null;
  value: string;
  onChange: (text: string) => void;
  about: About;
  problem: (field: Field) => ReactNode;
}) {
  if (currency === null) return <p className="text-sm text-(--muted)">{`${label}: choose a group first, as it's in the group's currency.`}</p>;
  return (
    <div>
      <label htmlFor={about(field).id} className="label">{`${label} · ${currency}`}</label>
      <input {...about(field)} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} className="field tabular-nums" />
      {problem(field)}
    </div>
  );
}

/** A few options as real radio buttons: arrow keys move between them. */
function Choice({ legend, name, value, options, onChange }: { legend: string; name: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <fieldset>
      <legend className="label">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, text]) => (
          <label key={v} className={d.choice}>
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} className="sr-only" />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The summary to confirm: every fact with its exact figure, in the group's currency, and what it means. Confirm sends it;
 * once sent without an answer it can only be sent again as it was, or left for now.
 */
export function ReviewPanel({ review, pending, sending, message, id, headingRef, onConfirm, onEdit, onLater }: {
  review: StartReview;
  pending: boolean;
  sending: boolean;
  message: string | null;
  id: string;
  headingRef?: Ref<HTMLHeadingElement>;
  onConfirm: () => void;
  onEdit: () => void;
  onLater: () => void;
}) {
  const where = review.newGroup ? `the new group ${review.groupName}` : review.groupName;
  return (
    <div aria-labelledby={`${id}-review`} role="group" className="space-y-3" data-start-review={review.kind}>
      <h3 id={`${id}-review`} ref={headingRef} tabIndex={-1} className="text-base font-bold">Check and start</h3>
      <dl className={d.facts}>
        {review.facts.map((f) => (
          <div key={f.label} className={d.fact}>
            <dt className="text-sm text-(--muted)">{f.label}</dt>
            <dd className="font-semibold tabular-nums wrap-anywhere">{f.value}</dd>
          </div>
        ))}
      </dl>
      {review.kind !== "list" && <p className="text-sm font-semibold">{`Every amount is in ${review.currency}, ${review.newGroup ? "the new group's" : `${review.groupName}'s`} currency.`}</p>}
      <ul className="list-disc space-y-1 pl-5 text-sm text-(--muted)">
        {review.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
      {message && <p role="alert" className="text-sm font-semibold text-(--owes)">{message}</p>}
      <p id={`${id}-confirm`} className="sr-only">{`Starts ${review.title} in ${where}.`}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-disabled={sending || undefined} aria-describedby={`${id}-confirm`} onClick={onConfirm} className="go" data-confirm="">
          {sending ? "Starting…" : pending ? "Send it again" : "Confirm and start"}
        </button>
        {pending ? (
          <button type="button" aria-disabled={sending || undefined} onClick={onLater} className="quiet">Not now</button>
        ) : (
          <button type="button" aria-disabled={sending || undefined} onClick={onEdit} className="quiet">Back to edit</button>
        )}
      </div>
    </div>
  );
}

/** Confirmed by the ledger: the picked card dealt onto its group's Table or into its Fridge, a moment, then it opens. */
export function Dealt({ plan }: { plan: StartedPlan }) {
  const household = plan.groupKind === "household";
  return (
    <div className={d.dealt} data-dealt={plan.kind}>
      <div aria-hidden="true" className={d.scene}>
        <span className={household ? d.fridge : d.table} />
        <span className={d.fly}><PlanMark kind={plan.kind} size={18} /></span>
      </div>
      <p className="text-lg font-bold wrap-anywhere">{plan.title}</p>
      <p className="text-sm text-(--muted)">{`On the ${household ? "Fridge" : "Table"} · ${plan.groupName}`}</p>
      <Link href={plan.href} className="quiet text-sm">Open it now</Link>
    </div>
  );
}
