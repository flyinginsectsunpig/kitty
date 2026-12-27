"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useReducer, useRef, type FormEvent, type Ref } from "react";
import { confirmPlanAction, reviewPlanAction } from "@/app/plans/money-actions";
import {
  ACTION_MESSAGES, ACTION_NAMES, actionReducer, actionsFor, heldByMe, idleActions, newDraft, paidAsName, paidAsOptions, payDefault, reviewAction, sharePreview, sharesText, showIn, type ActionCheck, type ActionContext, type ActionDraft, type ActionKind, type ActionOutcome, type ActionReview,
  type ActionState, type PaidAs,
} from "@/lib/plan-actions";
import d from "./dealer.module.css";

const CONFIRM: Record<ActionKind, string> = { contribute: "Confirm and add", pledge: "Confirm the pledge", spend: "Confirm and spend", pay: "Confirm the payment" };

/**
 * A pot's or bill's money actions, under its figures: add money, pledge, spend what you hold, or record a payment. Pressing
 * one opens its form; Review reads the plan again on the server and shows every amount exactly as it'll be kept, each
 * person's part and who'll owe whom. Nothing is sent until it's confirmed, and a second press while it's on its way does
 * nothing. One sent without an answer stays as it was, to send again or leave. Once saved, the page is read again.
 */
export function PlanActions({ ctx, today }: { ctx: ActionContext; today: string }) {
  const [state, dispatch] = useReducer(actionReducer, undefined, idleActions);
  const router = useRouter();
  // A second press while something's on its way does nothing: the state's busy flag only arrives with the next render.
  const busy = useRef(false);
  const id = useId();
  const top = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const sharesRef = useRef<HTMLFieldSetElement>(null);
  const offered = actionsFor(ctx);
  const step = state.gone !== null ? "gone" : state.review ? "review" : state.draft ? "form" : "idle";
  const locked = state.busy !== null;

  // Each step takes the focus to its heading, so a keyboard or screen reader carries on from there; done, back to the top.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    (step === "form" || step === "review" ? heading.current : top.current)?.focus();
  }, [step, state.draft?.kind]);

  // What's wrong goes to its field, which says why.
  useEffect(() => {
    if (state.errors.amount) amountRef.current?.focus();
    else if (state.errors.shares) sharesRef.current?.querySelector("input")?.focus();
  }, [state.errors]);

  if (offered.length === 0 && step === "idle" && state.saved === null) return null;

  async function review(draft: ActionDraft, note: string | null = null) {
    if (busy.current) return;
    const local = reviewAction(ctx, draft, today);
    if (!local.ok) return dispatch({ type: "checked", draft, result: local });
    busy.current = true;
    dispatch({ type: "check" });
    let result: ActionCheck;
    try {
      result = await reviewPlanAction({ groupId: ctx.groupId, planId: ctx.planId, draft });
    } catch {
      result = { ok: false, message: ACTION_MESSAGES.offline };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "checked", draft, result, note });
  }

  async function confirm(current: ActionState) {
    const shown = current.review;
    if (busy.current || !shown) return;
    busy.current = true;
    const retry = current.pending;
    dispatch({ type: "send" });
    let result: ActionOutcome;
    try {
      result = await confirmPlanAction({ groupId: ctx.groupId, planId: ctx.planId, draft: shown.draft, ticket: shown.view.ticket, retry });
    } catch {
      // No answer from the server at all: it may have gone through. Kept, to be sent again as it was.
      result = { kind: "uncertain", message: ACTION_MESSAGES.uncertain };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "sent", result });
    if (result.kind === "done") router.refresh();
    // Not saved, as the plan moved on: the summary is made again against it, to confirm again. Never sent on its own.
    if (result.kind === "stale") void review(shown.draft, result.message);
  }

  const open = (kind: ActionKind) => dispatch({ type: "open", draft: newDraft(kind, kind === "pay" ? payDefault(ctx) : "mine") });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (state.draft) void review(state.draft);
  };
  const announce = state.busy === "checking" ? "Checking…" : state.busy === "sending" ? "Saving…" : state.saved ?? "";
  const title = ctx.plan.kind === "bill" ? "Pay towards it" : "Money in and out";

  return (
    <section aria-labelledby={`${id}-money`} className="panel space-y-4 p-4 wide:p-6" data-plan-actions={ctx.planId}>
      <h3 id={`${id}-money`} ref={top} tabIndex={-1} className="font-bold">{title}</h3>
      <p role="status" className="sr-only">{announce}</p>
      {state.saved && <p className="font-semibold text-(--owed)" data-saved="">{state.saved}</p>}
      {state.gone !== null ? (
        <p role="alert" className="font-semibold">{state.gone}</p>
      ) : (
        <>
          {offered.length > 0 && (
            <div role="group" aria-label={`What to do with ${ctx.plan.title.trim() || "this plan"}`} className="flex flex-wrap gap-2">
              {offered.map((kind) => {
                const pressed = state.draft?.kind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={pressed}
                    aria-disabled={locked || undefined}
                    onClick={() => !locked && open(kind)}
                    className={`${pressed ? "go" : "quiet"} grow wide:grow-0`}
                    data-action={kind}
                  >
                    {ACTION_NAMES[kind]}
                  </button>
                );
              })}
            </div>
          )}
          {step === "form" && state.draft && (
            <ActionForm
              ctx={ctx}
              draft={state.draft}
              state={state}
              id={id}
              headingRef={heading}
              amountRef={amountRef}
              sharesRef={sharesRef}
              onSubmit={submit}
              onAmount={(amount) => dispatch({ type: "change", patch: { amount } })}
              onPaidAs={(paidAs) => dispatch({ type: "change", patch: { paidAs } })}
              onShare={(memberId, text) => dispatch({ type: "share", memberId, text })}
              onCancel={() => dispatch({ type: "close" })}
            />
          )}
          {step === "review" && state.review && (
            <ActionReviewPanel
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
        </>
      )}
    </section>
  );
}

/** What the form starts from: the figure the amount can't go past, said before it's typed. */
function limitWords(ctx: ActionContext, kind: ActionKind): string | null {
  const show = showIn(ctx.currency);
  const p = ctx.plan;
  const held = heldByMe(ctx);
  switch (kind) {
    case "contribute": return Number.isSafeInteger(p.remainingMinor) && Number.isSafeInteger(p.targetMinor) ? `${show(Math.max(0, p.remainingMinor!))} still to go.` : null;
    case "pledge": return "A promise of what you'll put in: no money moves.";
    case "spend": return held === null ? null : `You hold ${show(held)} for this pot.`;
    case "pay": return p.estimated ? "An estimate: payments can go past it until its total is confirmed." : Number.isSafeInteger(p.remainingMinor) ? `${show(p.remainingMinor!)} left to pay.` : null;
  }
}

type FormProps = {
  ctx: ActionContext;
  draft: ActionDraft;
  state: ActionState;
  id: string;
  headingRef: Ref<HTMLHeadingElement>;
  amountRef: Ref<HTMLInputElement>;
  sharesRef: Ref<HTMLFieldSetElement>;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onAmount: (text: string) => void;
  onPaidAs: (paidAs: PaidAs) => void;
  onShare: (memberId: string, text: string) => void;
  onCancel: () => void;
};

/** One action's form: the amount in the group's currency, and for a payment who it's for and, in a household, each person's shares. */
export function ActionForm({ ctx, draft, state, id, headingRef, amountRef, sharesRef, onSubmit, onAmount, onPaidAs, onShare, onCancel }: FormProps) {
  const checking = state.busy === "checking";
  const limit = limitWords(ctx, draft.kind);
  const byShares = draft.kind === "pay" && draft.paidAs === "split" && ctx.household;
  const preview = byShares ? sharePreview(ctx, draft) : null;
  const amountError = state.errors.amount ? `${id}-amount-error` : null;
  const sharesError = state.errors.shares ? `${id}-shares-error` : null;

  return (
    <form noValidate onSubmit={onSubmit} aria-labelledby={`${id}-form`} className="space-y-4" data-action-form={draft.kind}>
      <h4 id={`${id}-form`} ref={headingRef} tabIndex={-1} className="font-bold">{ACTION_NAMES[draft.kind]}</h4>
      {limit && <p id={`${id}-limit`} className="text-sm text-(--muted)">{limit}</p>}

      <div>
        <label htmlFor={`${id}-amount`} className="label">{`Amount · ${ctx.currency}`}</label>
        <input
          ref={amountRef}
          id={`${id}-amount`}
          inputMode="decimal"
          autoComplete="off"
          value={draft.amount}
          onChange={(e) => onAmount(e.target.value)}
          aria-invalid={state.errors.amount ? true : undefined}
          aria-describedby={[limit ? `${id}-limit` : null, amountError].filter(Boolean).join(" ") || undefined}
          className="field tabular-nums"
        />
        {state.errors.amount && <p id={amountError!} className="mt-1 text-sm font-semibold text-(--owes)">{state.errors.amount}</p>}
      </div>

      {draft.kind === "pay" && (
        <fieldset>
          <legend className="label">Who it&apos;s for</legend>
          <div className="flex flex-wrap gap-2">
            {paidAsOptions(ctx).map((v) => (
              <label key={v} className={d.choice}>
                <input type="radio" name={`${id}-paid`} value={v} checked={draft.paidAs === v} onChange={() => onPaidAs(v)} className="sr-only" />
                <span>{paidAsName(ctx.household, v)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {byShares && (
        <fieldset ref={sharesRef} aria-describedby={sharesError ?? undefined} className="space-y-2 rounded-2xl border border-(--line) p-3" data-shares="">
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
                  value={sharesText(draft, m.id)}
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

      {state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" aria-disabled={checking || undefined} className="go w-full wide:w-auto">{checking ? "Checking…" : "Review"}</button>
        <button type="button" aria-disabled={checking || undefined} onClick={() => !checking && onCancel()} className="quiet w-full wide:w-auto">Cancel</button>
      </div>
    </form>
  );
}

/**
 * The summary to confirm: what it is, the exact amount in the group's currency, what it does to the plan and who owes whom,
 * and each person's part of a split. Once sent without an answer it can only be sent again as it was, or left.
 */
export function ActionReviewPanel({ review, pending, sending, message, id, headingRef, onConfirm, onEdit, onLeave }: {
  review: ActionReview;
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
    <div role="group" aria-labelledby={`${id}-review`} className="space-y-3" data-action-review={review.kind}>
      <h4 id={`${id}-review`} ref={headingRef} tabIndex={-1} className="font-bold">Check and confirm</h4>
      <p className="font-semibold wrap-anywhere">{review.heading}</p>
      <dl className={d.facts}>
        <div className={d.fact}>
          <dt className="text-sm text-(--muted)">Amount</dt>
          <dd className="text-xl font-bold tabular-nums">{review.amountText}</dd>
        </div>
        {review.shares?.map((l) => (
          <div key={l.id} className={d.fact} data-share={l.id}>
            <dt className="text-sm text-(--muted) wrap-anywhere">{l.name === "you" ? "Your part" : `${l.name}'s part`}{l.weight !== null && ` · ${l.weight === 1 ? "1 share" : `${l.weight} shares`}`}</dt>
            <dd className="font-semibold tabular-nums">{l.amountText}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm font-semibold">{`Every amount is in ${review.currency}.`}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {review.consequences.map((c) => <li key={c}>{c}</li>)}
      </ul>
      {message && <p role="alert" className="text-sm font-semibold text-(--owes)">{message}</p>}
      <p id={`${id}-confirm`} className="sr-only">{review.summary}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-disabled={sending || undefined} aria-describedby={`${id}-confirm`} onClick={() => !sending && onConfirm()} className="go w-full wide:w-auto" data-confirm="">
          {sending ? "Saving…" : pending ? "Send it again" : CONFIRM[review.kind]}
        </button>
        {pending ? (
          <button type="button" aria-disabled={sending || undefined} onClick={() => !sending && onLeave()} className="quiet w-full wide:w-auto">Leave it: I&apos;ll check Latest</button>
        ) : (
          <button type="button" aria-disabled={sending || undefined} onClick={() => !sending && onEdit()} className="quiet w-full wide:w-auto">Back to edit</button>
        )}
      </div>
    </div>
  );
}
