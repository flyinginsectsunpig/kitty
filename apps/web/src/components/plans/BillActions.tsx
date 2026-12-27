"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useReducer, useRef, type FormEvent, type Ref } from "react";
import { confirmBillAction, reviewBillAction } from "@/app/plans/bill-actions";
import { Documents } from "@/components/group/Documents";
import {
  BILL_MESSAGES, BILL_NAMES, billOffers, billReducer, finaliseWithheld, finaliseWords, idleBill, newBillDraft, reviewBill, type BillCheck, type BillContext,
  type BillDraft, type BillKind, type BillOutcome, type BillReview, type BillState,
} from "@/lib/bill-actions";
import d from "./dealer.module.css";

const CONFIRM: Record<BillKind, string> = { claim: "Confirm: I'll handle it", release: "Confirm the release", finalise: "Confirm the total" };

/**
 * A bill's handling, under its payments: say you'll handle it or let go of that claim, confirm an estimate's total, and its
 * invoices. A claim or a release is checked on the server as soon as it's pressed; a total is typed first. Either way the
 * summary shows what it does, a total's exact figures in the group's currency, and nothing is sent until it's confirmed. A
 * second press while it's on its way does nothing; one sent without an answer stays as it was, to send again or leave.
 * Once saved, the page is read again. Paying is the section above's: never offered here as well.
 */
export function BillActions({ ctx }: { ctx: BillContext }) {
  const [state, dispatch] = useReducer(billReducer, undefined, idleBill);
  const router = useRouter();
  // A second press while something's on its way does nothing: the state's busy flag only arrives with the next render.
  const busy = useRef(false);
  const id = useId();
  const top = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const totalRef = useRef<HTMLInputElement>(null);
  const offered = billOffers(ctx);
  const withheld = finaliseWithheld(ctx);
  const step = state.gone !== null ? "gone" : state.review ? "review" : state.open === "finalise" ? "form" : "idle";
  const locked = state.busy !== null;
  const title = ctx.plan.title.trim() || "this bill";

  // Each step takes the focus to its heading, so a keyboard or screen reader carries on from there; done, back to the top.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    (step === "form" || step === "review" ? heading.current : top.current)?.focus();
  }, [step, state.review?.view.kind]);

  // What's wrong with the total goes to its field, which says why.
  useEffect(() => {
    if (state.error) totalRef.current?.focus();
  }, [state.error]);

  async function review(draft: BillDraft, note: string | null = null) {
    if (busy.current) return;
    const local = reviewBill(ctx, draft);
    if (!local.ok) return dispatch({ type: "checked", draft, result: local });
    busy.current = true;
    dispatch({ type: "check" });
    let result: BillCheck;
    try {
      result = await reviewBillAction({ groupId: ctx.groupId, planId: ctx.planId, draft });
    } catch {
      result = { ok: false, message: BILL_MESSAGES.offline };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "checked", draft, result, note });
  }

  async function confirm(current: BillState) {
    const shown = current.review;
    if (busy.current || !shown) return;
    busy.current = true;
    const retry = current.pending;
    dispatch({ type: "send" });
    let result: BillOutcome;
    try {
      result = await confirmBillAction({ groupId: ctx.groupId, planId: ctx.planId, draft: shown.draft, ticket: shown.view.ticket, retry });
    } catch {
      // No answer from the server at all: it may have gone through. Kept, to be sent again as it was.
      result = { kind: "uncertain", message: BILL_MESSAGES.uncertain };
    } finally {
      busy.current = false;
    }
    dispatch({ type: "sent", result });
    if (result.kind === "done" || result.kind === "unconfirmed") router.refresh();
    // Not saved, as the bill moved on: the summary is made again against it, to confirm again. Never sent on its own.
    if (result.kind === "stale") void review(shown.draft, result.message);
  }

  function open(kind: BillKind) {
    if (locked || busy.current) return;
    dispatch({ type: "open", kind });
    // A claim or a release has nothing to type: it's checked at once. Unanswered, the reducer keeps the one pending instead.
    if (kind !== "finalise" && !state.pending) void review(newBillDraft(kind));
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (state.open === "finalise") void review({ kind: "finalise", total: state.total });
  };
  const announce = state.busy === "checking" ? "Checking…" : state.busy === "sending" ? "Saving…" : state.saved ?? "";

  return (
    <section aria-labelledby={`${id}-bill`} className="panel space-y-4 p-4 wide:p-6" data-bill-actions={ctx.planId}>
      <h3 id={`${id}-bill`} ref={top} tabIndex={-1} className="font-bold">Handling and invoices</h3>
      <p role="status" className="sr-only">{announce}</p>
      {state.saved && <p className="font-semibold text-(--owed)" data-saved="">{state.saved}</p>}
      {state.gone !== null ? (
        <p role="alert" className="font-semibold">{state.gone}</p>
      ) : (
        <>
          {offered.length > 0 && (
            <div role="group" aria-label={`What to do about ${title}`} className="flex flex-wrap gap-2">
              {offered.map((kind) => {
                const pressed = state.open === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={pressed}
                    aria-disabled={locked || undefined}
                    onClick={() => open(kind)}
                    className={`${pressed ? "go" : "quiet"} grow wide:grow-0`}
                    data-bill-action={kind}
                  >
                    {BILL_NAMES[kind]}
                  </button>
                );
              })}
            </div>
          )}
          {withheld && <p role="note" className="text-sm text-(--muted)">{BILL_MESSAGES.monthly}</p>}
          {step === "idle" && state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
          {step === "form" && (
            <TotalForm
              ctx={ctx}
              state={state}
              id={id}
              headingRef={heading}
              totalRef={totalRef}
              onSubmit={submit}
              onTotal={(text) => dispatch({ type: "total", text })}
              onCancel={() => dispatch({ type: "close" })}
            />
          )}
          {step === "review" && state.review && (
            <BillReviewPanel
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
          <div data-bill-invoices="">
            <Documents groupId={ctx.groupId} kind="bill" parentId={ctx.planId} />
          </div>
        </>
      )}
    </section>
  );
}

type FormProps = {
  ctx: BillContext;
  state: BillState;
  id: string;
  headingRef: Ref<HTMLHeadingElement>;
  totalRef: Ref<HTMLInputElement>;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onTotal: (text: string) => void;
  onCancel: () => void;
};

/** An estimate's total: typed in the group's currency, said first what it can't be less than and, monthly, which month's bill. */
export function TotalForm({ ctx, state, id, headingRef, totalRef, onSubmit, onTotal, onCancel }: FormProps) {
  const checking = state.busy === "checking";
  const notes = finaliseWords(ctx);
  const error = state.error ? `${id}-total-error` : null;

  return (
    <form noValidate onSubmit={onSubmit} aria-labelledby={`${id}-form`} className="space-y-4" data-bill-form="finalise">
      <h4 id={`${id}-form`} ref={headingRef} tabIndex={-1} className="font-bold">{BILL_NAMES.finalise}</h4>
      {notes.length > 0 && (
        <div id={`${id}-limit`} className="space-y-1 text-sm text-(--muted)">
          {notes.map((n) => <p key={n}>{n}</p>)}
        </div>
      )}
      <div>
        <label htmlFor={`${id}-total`} className="label">{`Final total · ${ctx.currency}`}</label>
        <input
          ref={totalRef}
          id={`${id}-total`}
          inputMode="decimal"
          autoComplete="off"
          value={state.total}
          onChange={(e) => onTotal(e.target.value)}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={[notes.length > 0 ? `${id}-limit` : null, error].filter(Boolean).join(" ") || undefined}
          className="field tabular-nums"
        />
        {state.error && <p id={error!} className="mt-1 text-sm font-semibold text-(--owes)">{state.error}</p>}
      </div>
      {state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" aria-disabled={checking || undefined} className="go w-full wide:w-auto">{checking ? "Checking…" : "Review"}</button>
        <button type="button" aria-disabled={checking || undefined} onClick={() => !checking && onCancel()} className="quiet w-full wide:w-auto">Cancel</button>
      </div>
    </form>
  );
}

/**
 * The summary to confirm: what it does, a total's exact figures in the group's currency, and what follows. Once sent without
 * an answer it can only be sent again as it was, or left.
 */
export function BillReviewPanel({ review, pending, sending, message, id, headingRef, onConfirm, onEdit, onLeave }: {
  review: BillReview;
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
    <div role="group" aria-labelledby={`${id}-review`} className="space-y-3" data-bill-review={review.kind}>
      <h4 id={`${id}-review`} ref={headingRef} tabIndex={-1} className="font-bold">Check and confirm</h4>
      <p className="font-semibold wrap-anywhere">{review.heading}</p>
      {review.figures.length > 0 && (
        <>
          <dl className={d.facts}>
            {review.figures.map((f) => (
              <div key={f.label} className={d.fact}>
                <dt className="text-sm text-(--muted)">{f.label}</dt>
                <dd className={`${f.label === "Final total" ? "text-xl font-bold" : "font-semibold"} tabular-nums`}>{f.value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm font-semibold">{`Every amount is in ${review.currency}.`}</p>
        </>
      )}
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
          <button type="button" aria-disabled={sending || undefined} onClick={() => !sending && onEdit()} className="quiet w-full wide:w-auto">
            {review.kind === "finalise" ? "Back to edit" : "Cancel"}
          </button>
        )}
      </div>
    </div>
  );
}
