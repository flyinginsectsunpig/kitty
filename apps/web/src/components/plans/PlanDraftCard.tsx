"use client";

import {
  PLAN_DRAFT_MESSAGES as M,
  planCardLines,
  planDraftOf,
  planDraftReducer,
  planDraftStart,
  type PlainDraft,
  type PlanDraftCheck,
  type PlanDraftOutcome,
  type PlanDraftState,
  type PlanTarget,
} from "@kitty/core";
import Link from "next/link";
import { useReducer, useRef } from "react";
import { confirmPlanDraftAction, reviewPlanDraftAction } from "@/app/plain-entry/actions";
import { planHref } from "@/lib/plan-feed";

export type PlanDraftActions = {
  review: (draft: PlainDraft) => Promise<PlanDraftCheck>;
  confirm: (ticket: unknown, retry: boolean) => Promise<PlanDraftOutcome>;
};

const SERVER: PlanDraftActions = { review: reviewPlanDraftAction, confirm: confirmPlanDraftAction };

/**
 * A planning card (a bill, a pot contribution or a list item) from a sentence or an assistant's link. Opening it reads and
 * writes nothing. Check reads the group as it is now, on the server; Confirm then sends exactly what was checked, once, and
 * Try again after no answer sends that very request again. onDone: it saved (an assistant's link stops working then).
 */
export function PlanDraftCard({
  draft,
  groupName,
  onDone,
  onCancel,
  actions = SERVER,
}: {
  draft: PlainDraft;
  groupName?: string;
  onDone: () => void;
  onCancel: () => void;
  actions?: PlanDraftActions;
}) {
  const [state, dispatch] = useReducer(planDraftReducer, planDraftStart);
  // One request at a time, whatever the taps: set before anything is sent, cleared when its answer is in.
  const out = useRef(false);
  const target = planDraftOf(draft);

  const check = async () => {
    if (out.current || !target || !(state.step === "draft" || (state.step === "problem" && !state.final))) return;
    out.current = true;
    dispatch({ type: "check" });
    let result: PlanDraftCheck;
    try {
      result = await actions.review(draft);
    } catch {
      result = { ok: false, reason: "offline", message: M.offline };
    }
    out.current = false;
    dispatch({ type: "checked", result });
  };

  const confirm = async () => {
    if (out.current || (state.step !== "review" && state.step !== "uncertain")) return;
    const { review } = state;
    const retry = state.step === "uncertain";
    out.current = true;
    dispatch({ type: "confirm" });
    let outcome: PlanDraftOutcome;
    try {
      outcome = await actions.confirm(review.ticket, retry);
    } catch {
      outcome = { kind: "uncertain", message: M.uncertain }; // it may have reached the server: only ever the same request again
    }
    out.current = false;
    dispatch({ type: "sent", outcome });
    if (outcome.kind === "done") onDone();
  };

  return (
    <PlanDraftPanel
      target={target}
      groupName={groupName}
      state={state}
      onCheck={() => void check()}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    />
  );
}

/** The card at one step: what it says and which buttons it has. */
export function PlanDraftPanel({
  target,
  groupName,
  state,
  onCheck,
  onConfirm,
  onCancel,
}: {
  target: PlanTarget | null;
  groupName?: string;
  state: PlanDraftState;
  onCheck: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!target) {
    return (
      <div className="space-y-3 rounded-xl border border-stone-200 p-3 dark:border-stone-700" aria-label="Plan draft">
        <p role="alert" className="text-sm font-semibold text-owes">{M.invalid}</p>
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    );
  }
  const where = "review" in state ? state.review.groupName || groupName : groupName;
  const lines = "review" in state ? state.review.lines : planCardLines(target.card);
  const sending = state.step === "sending" || state.step === "checking";

  return (
    <div className="space-y-3 rounded-xl border border-stone-200 p-3 dark:border-stone-700" aria-label="Check before confirming" aria-busy={sending}>
      {where && <p className="text-xs text-stone-500">In {where}</p>}
      <p className="font-semibold tabular-nums">{lines[0]}</p>
      {lines.slice(1).map((line) => (
        <p key={line} className="text-sm text-stone-600 dark:text-stone-400">{line}</p>
      ))}

      {state.step === "draft" && <p className="text-sm">Nothing is saved yet. Check it against the group first.</p>}
      {(state.step === "review" || state.step === "sending") && (
        <p className="text-sm">Checked just now. Confirm saves exactly this.</p>
      )}
      {(state.step === "uncertain" || state.step === "problem") && (
        <p role="alert" className="text-sm font-semibold text-owes">{state.message}</p>
      )}
      {state.step === "done" && (
        <p role="status" className="rounded-xl bg-green-50 p-3 text-sm text-owed dark:bg-green-950">{state.message}</p>
      )}

      <div className="flex flex-wrap gap-2">
        {(state.step === "draft" || state.step === "checking") && (
          <button type="button" className="btn-primary" disabled={state.step === "checking"} onClick={onCheck}>
            {state.step === "checking" ? "Checking…" : "Check and confirm"}
          </button>
        )}
        {state.step === "problem" && !state.final && (
          <button type="button" className="btn-primary" onClick={onCheck}>Check again</button>
        )}
        {(state.step === "review" || state.step === "sending") && (
          <button type="button" className="btn-primary" disabled={state.step === "sending"} aria-label={`Confirm: ${lines[0]}`} onClick={onConfirm}>
            {state.step === "sending" ? "Saving…" : "Confirm"}
          </button>
        )}
        {state.step === "uncertain" && (
          <button type="button" className="btn-primary" onClick={onConfirm}>Try again</button>
        )}
        {state.step === "done" ? (
          <>
            <Link className="btn-primary" href={planHref.group(state.groupId, state.planId)}>Open {target.card.title.trim()}</Link>
            <button type="button" className="btn-secondary" onClick={onCancel}>Close</button>
          </>
        ) : (
          <button type="button" className="btn-secondary" disabled={sending} onClick={onCancel}>Cancel</button>
        )}
      </div>
    </div>
  );
}
