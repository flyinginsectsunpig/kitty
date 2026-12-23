"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useReducer, useRef, type FormEvent, type Ref } from "react";
import { confirmListCheckout, reviewListCheckout } from "@/app/plans/list-actions";
import {
  LIST_MESSAGES as M, budgetsFor, idleShop, itemLabel, keepingText, reviewShop, shopPaidAsName, shopPaidAsOptions, shopReducer, shopSharePreview, shopSharesText,
  type ListContext, type ListSnapshot, type ShopCheck, type ShopDraft, type ShopOutcome, type ShopPaidAs, type ShopReview, type ShopState,
} from "@/lib/list-actions";
import d from "./dealer.module.css";

/**
 * Done shopping, under a list's items: the total paid, how it's shared (split by shares in a household, equally in a casual
 * group, or a household's shopper's own with nobody owing) and, only if they pick one, the budget it counts against. Review
 * reads the list again on the server and shows exactly what's ticked, every amount as it'll be kept, each person's part and
 * who'll owe whom; only the ticked items leave the list. Nothing is sent until it's confirmed, a second press while it's on
 * its way does nothing, and one sent without an answer stays as it was, to send again or leave. Once recorded, the page is
 * read again, its budgets' figures with it.
 */
export function ListCheckout({ ctx, list, blocked, today, onHold, onChanged }: {
  ctx: ListContext;
  /** The list on screen now, which a shop is checked against. */
  list: ListSnapshot;
  /** Why a shop can't start yet: ticks still saving, or nothing ticked. */
  blocked: string | null;
  today: string;
  /** Whether a shop is on its way or unanswered, when the list's other changes wait. */
  onHold: (held: boolean) => void;
  /** The list as the server read it, or that it's gone. */
  onChanged: (list: ListSnapshot | null, gone?: string | null) => void;
}) {
  const [state, dispatch] = useReducer(shopReducer, undefined, idleShop);
  const router = useRouter();
  // A second press while something's on its way does nothing: the state's busy flag only arrives with the next render.
  const busy = useRef(false);
  const id = useId();
  const top = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const sharesRef = useRef<HTMLFieldSetElement>(null);
  const budgetRef = useRef<HTMLFieldSetElement>(null);
  const live: ListContext = { ...ctx, list };
  const step = state.review ? "review" : state.draft ? "form" : "idle";
  const holding = state.busy === "sending" || state.pending;

  useEffect(() => onHold(holding), [holding, onHold]);

  // Each step takes the focus to its heading, so a keyboard or screen reader carries on from there; done, back to the top.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    (step === "idle" ? top : heading).current?.focus();
  }, [step]);

  // What's wrong goes to its field, which says why.
  useEffect(() => {
    if (state.errors.amount) amountRef.current?.focus();
    else if (state.errors.shares) sharesRef.current?.querySelector("input")?.focus();
    else if (state.errors.budget) budgetRef.current?.querySelector("input")?.focus();
  }, [state.errors]);

  async function review(draft: ShopDraft) {
    if (busy.current) return;
    // Exactly what's ticked on screen now: the server checks it's what's ticked on the list.
    const seen: ShopDraft = { ...draft, tickedIds: list.items.filter((i) => i.ticked).map((i) => i.id) };
    if (blocked !== null) return dispatch({ type: "checked", draft: seen, result: { ok: false, error: blocked, field: null } });
    const local = reviewShop(live, seen, today);
    if (!local.ok) return dispatch({ type: "checked", draft: seen, result: local });
    busy.current = true;
    dispatch({ type: "check" });
    let result: ShopCheck;
    try {
      result = await reviewListCheckout({ groupId: ctx.groupId, planId: ctx.planId, draft: seen });
    } catch {
      result = { ok: false, message: M.offline };
    } finally {
      busy.current = false;
    }
    if (!result.ok && result.gone) onChanged(null, result.message);
    else if (result.list) onChanged(result.list);
    dispatch({ type: "checked", draft: seen, result });
  }

  async function confirm(current: ShopState) {
    const shown = current.review;
    if (busy.current || !shown) return;
    busy.current = true;
    const retry = current.pending;
    dispatch({ type: "send" });
    let result: ShopOutcome;
    try {
      result = await confirmListCheckout({ groupId: ctx.groupId, planId: ctx.planId, draft: shown.draft, ticket: shown.view.ticket, retry });
    } catch {
      // No answer from the server at all: it may have gone through. Kept, to be sent again as it was.
      result = { kind: "uncertain", message: M.shopUncertain };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "sent", result });
    if (result.kind === "gone") onChanged(null, result.message);
    else if ((result.kind === "done" || result.kind === "stale") && result.list) onChanged(result.list);
    // Recorded: the page is read again, its budgets' figures and the plan's Latest with it.
    if (result.kind === "done") router.refresh();
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (state.draft) void review(state.draft);
  };
  const ticked = list.items.filter((i) => i.ticked);
  const announce = state.busy === "checking" ? "Checking…" : state.busy === "sending" ? "Recording the shop…" : state.saved ?? "";

  return (
    <section aria-labelledby={`${id}-shop`} className="panel space-y-4 p-4 wide:p-6" data-list-checkout={ctx.planId}>
      <h3 id={`${id}-shop`} ref={top} tabIndex={-1} className="font-bold">Finish the shop</h3>
      <p role="status" className="sr-only">{announce}</p>
      {state.saved && <p className="font-semibold text-(--owed)" data-saved="">{state.saved}</p>}
      {step === "idle" && (
        <>
          <p id={`${id}-why`} className="text-sm text-(--muted)">
            {blocked ?? `${ticked.length === 1 ? "1 item" : `${ticked.length} items`} ticked. Record what you paid for them; anything not ticked stays on the list.`}
          </p>
          <button
            type="button"
            aria-disabled={blocked !== null || undefined}
            aria-describedby={`${id}-why`}
            onClick={() => blocked === null && dispatch({ type: "open" })}
            className="go w-full wide:w-auto"
            data-shop-open=""
          >
            Done shopping
          </button>
        </>
      )}
      {step === "form" && state.draft && (
        <ShopForm
          ctx={live}
          draft={state.draft}
          state={state}
          today={today}
          id={id}
          refs={{ heading, amount: amountRef, shares: sharesRef, budget: budgetRef }}
          onSubmit={submit}
          onChange={(patch) => dispatch({ type: "change", patch })}
          onShare={(memberId, text) => dispatch({ type: "share", memberId, text })}
          onCancel={() => dispatch({ type: "close" })}
        />
      )}
      {step === "review" && state.review && (
        <ShopReviewPanel
          review={state.review.view}
          pending={state.pending}
          sending={state.busy === "sending"}
          message={state.message}
          id={id}
          headingRef={heading}
          onConfirm={() => void confirm(state)}
          onEdit={() => dispatch({ type: "edit" })}
          onLeave={() => dispatch({ type: "leave" })}
        />
      )}
    </section>
  );
}

type FormProps = {
  ctx: ListContext;
  draft: ShopDraft;
  state: ShopState;
  today: string;
  id: string;
  refs: { heading: Ref<HTMLHeadingElement>; amount: Ref<HTMLInputElement>; shares: Ref<HTMLFieldSetElement>; budget: Ref<HTMLFieldSetElement> };
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onChange: (patch: Partial<Pick<ShopDraft, "amount" | "paidAs" | "budgetId">>) => void;
  onShare: (memberId: string, text: string) => void;
  onCancel: () => void;
};

/** The shop's form: what's ticked and what stays, the total in the group's currency, how it's shared, and the budget, if any. */
export function ShopForm({ ctx, draft, state, today, id, refs, onSubmit, onChange, onShare, onCancel }: FormProps) {
  const checking = state.busy === "checking";
  const ticked = ctx.list.items.filter((i) => i.ticked);
  const keeping = ctx.list.items.length - ticked.length;
  const options = shopPaidAsOptions(ctx);
  const byShares = draft.paidAs === "split" && ctx.household;
  const preview = byShares ? shopSharePreview(ctx, draft) : null;
  const budgets = budgetsFor(ctx.budgets, today);
  const amountError = state.errors.amount ? `${id}-amount-error` : null;
  const sharesError = state.errors.shares ? `${id}-shares-error` : null;
  const budgetError = state.errors.budget ? `${id}-budget-error` : null;
  const people = ctx.members.map((m) => m.name);
  const everyone = people.length < 2 ? people.join("") : `${people.slice(0, -1).join(", ")} and ${people[people.length - 1]}`;

  return (
    <form noValidate onSubmit={onSubmit} aria-labelledby={`${id}-form`} className="space-y-4" data-shop-form="">
      <h4 id={`${id}-form`} ref={refs.heading} tabIndex={-1} className="font-bold">Done shopping</h4>
      <div className="rounded-2xl bg-(--subtle) px-3 py-2">
        <p className="text-sm text-(--muted)">Bought, and taken off the list</p>
        <ul className="font-semibold wrap-anywhere" data-shop-items="">
          {ticked.map((t) => <li key={t.id}>{itemLabel(t)}</li>)}
        </ul>
        <p className="mt-1 text-sm">{keepingText(keeping)}</p>
      </div>

      <div>
        <label htmlFor={`${id}-amount`} className="label">{`Total paid · ${ctx.currency}`}</label>
        <input
          ref={refs.amount}
          id={`${id}-amount`}
          inputMode="decimal"
          autoComplete="off"
          value={draft.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
          aria-invalid={state.errors.amount ? true : undefined}
          aria-describedby={[`${id}-total`, amountError].filter(Boolean).join(" ")}
          className="field tabular-nums"
        />
        <p id={`${id}-total`} className="mt-1 text-sm text-(--muted)">What the slip says you paid: rough prices aren&apos;t added up.</p>
        {state.errors.amount && <p id={amountError!} className="mt-1 text-sm font-semibold text-(--owes)">{state.errors.amount}</p>}
      </div>

      {options.length > 1 ? (
        <fieldset>
          <legend className="label">How it&apos;s paid</legend>
          <div className="flex flex-wrap gap-2">
            {options.map((v: ShopPaidAs) => (
              <label key={v} className={d.choice}>
                <input type="radio" name={`${id}-paid`} value={v} checked={draft.paidAs === v} onChange={() => onChange({ paidAs: v })} className="sr-only" />
                <span>{shopPaidAsName(ctx.household, v)}</span>
              </label>
            ))}
          </div>
          {draft.paidAs === "household" && <p className="mt-1 text-sm text-(--muted)">Your own household spending: nobody owes anything.</p>}
        </fieldset>
      ) : (
        <p className="text-sm font-semibold wrap-anywhere">{`Split equally between ${everyone}.`}</p>
      )}

      {byShares && (
        <fieldset ref={refs.shares} aria-describedby={sharesError ?? undefined} className="space-y-2 rounded-2xl border border-(--line) p-3" data-shares="">
          <legend className="px-1 text-sm font-semibold">Each person&apos;s shares</legend>
          {ctx.members.map((m) => {
            const part = preview?.find((l) => l.id === m.id)?.amountText ?? null;
            const name = m.name === "you" ? "You" : m.name;
            return (
              <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label htmlFor={`${id}-share-${m.id}`} className="min-w-[min(100%,8em)] flex-1 font-semibold wrap-anywhere">{name}</label>
                <input
                  id={`${id}-share-${m.id}`}
                  inputMode="numeric"
                  autoComplete="off"
                  value={shopSharesText(draft, m.id)}
                  onChange={(e) => onShare(m.id, e.target.value)}
                  aria-invalid={state.errors.shares ? true : undefined}
                  aria-describedby={`${id}-part-${m.id}`}
                  className="field w-24! tabular-nums"
                />
                <span id={`${id}-part-${m.id}`} className="min-w-[6em] text-right text-sm tabular-nums">{part ?? "—"}</span>
              </div>
            );
          })}
          {state.errors.shares && <p id={sharesError!} className="text-sm font-semibold text-(--owes)">{state.errors.shares}</p>}
        </fieldset>
      )}

      <fieldset ref={refs.budget} aria-describedby={budgetError ?? undefined} data-budgets="">
        <legend className="label">Count it against a budget</legend>
        {ctx.budgets === null && <p className="mb-2 text-sm text-(--muted)">Budgets couldn&apos;t be read just now: it can still be recorded without one.</p>}
        {ctx.budgets !== null && budgets.length === 0 && <p className="mb-2 text-sm text-(--muted)">No open budget covers today.</p>}
        <div className="flex flex-wrap gap-2">
          {[null, ...budgets].map((b) => (
            <label key={b?.id ?? "none"} className={d.choice}>
              <input type="radio" name={`${id}-budget`} value={b?.id ?? ""} checked={draft.budgetId === (b?.id ?? null)} onChange={() => onChange({ budgetId: b?.id ?? null })} className="sr-only" />
              <span className="flex-col items-start! justify-center py-1! wrap-anywhere">
                {b ? b.title : "No budget"}
                {b?.leftText && <small className="text-sm font-normal tabular-nums">{b.leftText}</small>}
              </span>
            </label>
          ))}
        </div>
        {state.errors.budget && <p id={budgetError!} className="mt-1 text-sm font-semibold text-(--owes)">{state.errors.budget}</p>}
      </fieldset>

      {state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" aria-disabled={checking || undefined} className="go w-full wide:w-auto">{checking ? "Checking…" : "Review"}</button>
        <button type="button" aria-disabled={checking || undefined} onClick={() => !checking && onCancel()} className="quiet w-full wide:w-auto">Cancel</button>
      </div>
    </form>
  );
}

/**
 * The shop to confirm: the exact total in the group's currency, each person's part, the budget, what's bought and what
 * stays, and who owes whom. Once sent without an answer it can only be sent again as it was, or left.
 */
export function ShopReviewPanel({ review, pending, sending, message, id, headingRef, onConfirm, onEdit, onLeave }: {
  review: ShopReview;
  pending: boolean;
  sending: boolean;
  message: string | null;
  id: string;
  headingRef?: Ref<HTMLHeadingElement>;
  onConfirm: () => void;
  onEdit: () => void;
  onLeave: () => void;
}) {
  return (
    <div role="group" aria-labelledby={`${id}-review`} className="space-y-3" data-shop-review="">
      <h4 id={`${id}-review`} ref={headingRef} tabIndex={-1} className="font-bold">Check and confirm</h4>
      <p className="font-semibold wrap-anywhere">{review.heading}</p>
      <dl className={d.facts}>
        <div className={d.fact}>
          <dt className="text-sm text-(--muted)">Total</dt>
          <dd className="text-xl font-bold tabular-nums">{review.amountText}</dd>
        </div>
        {review.shares?.map((l) => (
          <div key={l.id} className={d.fact} data-share={l.id}>
            <dt className="text-sm text-(--muted) wrap-anywhere">{l.name === "you" ? "Your part" : `${l.name}'s part`}{l.weight !== null && ` · ${l.weight === 1 ? "1 share" : `${l.weight} shares`}`}</dt>
            <dd className="font-semibold tabular-nums">{l.amountText}</dd>
          </div>
        ))}
        <div className={d.fact}>
          <dt className="text-sm text-(--muted)">Budget</dt>
          <dd className="font-semibold wrap-anywhere">{review.budget ?? "None"}</dd>
        </div>
      </dl>
      <div>
        <p className="text-sm text-(--muted)">Bought, and taken off the list</p>
        <ul className="list-disc pl-5 font-semibold wrap-anywhere">
          {review.items.map((i, n) => <li key={`${n}:${i}`}>{i}</li>)}
        </ul>
      </div>
      <p className="text-sm font-semibold">{`Every amount is in ${review.currency}.`}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {[`${review.destination}.`, review.scope, review.owing, review.keepingText].map((c) => <li key={c}>{c}</li>)}
      </ul>
      {message && <p role="alert" className="text-sm font-semibold text-(--owes)">{message}</p>}
      <p id={`${id}-confirm`} className="sr-only">{review.summary}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-disabled={sending || undefined} aria-describedby={`${id}-confirm`} onClick={() => !sending && onConfirm()} className="go w-full wide:w-auto" data-confirm="">
          {sending ? "Recording…" : pending ? "Send it again" : "Confirm and record"}
        </button>
        {pending ? (
          <button type="button" aria-disabled={sending || undefined} onClick={() => !sending && onLeave()} className="quiet w-full wide:w-auto">Leave it: I&apos;ll check the list</button>
        ) : (
          <button type="button" aria-disabled={sending || undefined} onClick={() => !sending && onEdit()} className="quiet w-full wide:w-auto">Back to edit</button>
        )}
      </div>
    </div>
  );
}
