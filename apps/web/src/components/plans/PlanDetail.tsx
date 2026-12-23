"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties } from "react";
import { Icon } from "@/components/ui/Icon";
import type { DetailBill } from "@/lib/bill-actions";
import type { ListActions } from "@/lib/list-actions";
import type { DetailActions } from "@/lib/plan-actions";
import type { PlanDetailView } from "@/lib/plan-feed";
import { BillActions } from "./BillActions";
import { PlanActions } from "./PlanActions";
import { PlanListItems } from "./PlanListItems";
import { PlanMark } from "./PlanMark";
import s from "./plans.module.css";

/**
 * One plan's details, beside the list or the fridge: what it is, the figure that matters and its bar, the facts behind
 * it, a pot's or bill's money actions when `actions` has them, a bill's handling and invoices when `bill` has them, a
 * list's items (to tick, add to and shop from when `list` has its shopping) and the latest entries. Everything else is on
 * the plan board, with the plan's history and receipts, which `board` links to. Opening a plan moves the focus to its
 * title, so a keyboard or screen reader carries on from there.
 */
export function PlanDetail({ view, back, backLabel, board, group, actions = null, bill = null, list = null }: {
  view: PlanDetailView;
  back: string;
  backLabel: string;
  /** The group's plan board, with its history, receipts and the changes made there. */
  board: string;
  /** Its group's Plans tab, when this isn't it. */
  group?: string;
  /** Its money actions, read just now as the caller, or why they can't be taken; none for a plan that takes none. */
  actions?: DetailActions;
  /** A bill's claim, release, confirmed total and invoices, read just now as the caller; none for any other plan. */
  bill?: DetailBill;
  /** A list's shopping, read just now as the caller, or why it can't be done; none for a closed list or any other plan. */
  list?: ListActions;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), [view.planId]);
  const headingId = `plan-${view.planId}`;

  return (
    <article aria-labelledby={headingId} className="space-y-4" data-plan-detail={view.planId}>
      <BackLink href={back} label={backLabel} />

      <div className="panel space-y-4 p-4 wide:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <span className={`flex size-11 shrink-0 items-center justify-center rounded-2xl bg-(--subtle) ${view.needsYou ? "text-(--link)" : "text-(--owed)"}`}>
            <PlanMark kind={view.kind} size={24} />
          </span>
          <div className="min-w-[min(100%,10em)] flex-1">
            <p className="text-sm font-semibold text-(--muted)">
              {[view.kindName, view.groupName].join(" · ")}
              {view.needsYou && <span className="ml-2 rounded-full bg-[#c2410c] px-2 py-0.5 text-xs font-bold text-white">Needs you</span>}
              {view.closed && <span className="ml-2 rounded-full border border-(--field) px-2 py-0.5 text-xs font-bold">Closed</span>}
            </p>
            <h2 id={headingId} ref={title} tabIndex={-1} className="text-2xl leading-tight font-bold tracking-[-.02em] wrap-anywhere">
              {view.title}
            </h2>
          </div>
        </div>

        {(view.amount !== null || view.note !== null) && (
          <p>
            {view.amount !== null && <span className="block text-[32px] leading-[1.1] font-bold tracking-[-.02em] tabular-nums">{view.amount}</span>}
            {view.note !== null && <span className="block font-semibold text-(--muted)">{view.note}</span>}
          </p>
        )}
        {view.subtitle !== view.groupName && <p className="text-sm text-(--muted) wrap-anywhere">{view.subtitle}</p>}
        {view.bar !== null && (
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className={`${s.rowTrack} flex-1`}>
              <span className={`${s.rowFill} block`} style={{ "--fill": `${Math.round(view.bar.fraction * 1000) / 10}%` } as CSSProperties} />
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums">{view.barText}</span>
          </div>
        )}

        {view.facts.length > 0 && (
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11em),1fr))] gap-3">
            {view.facts.map((f) => (
              <div key={f.label} className="rounded-2xl bg-(--subtle) px-3 py-2">
                <dt className="text-sm text-(--muted)">{f.label}</dt>
                <dd className="font-semibold tabular-nums wrap-anywhere">{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {view.incomplete && <p role="note" className="text-sm text-(--muted)">{view.incomplete}</p>}
      </div>

      {actions !== null && ("ctx" in actions ? (
        <PlanActions key={`${actions.ctx.groupId}:${actions.ctx.planId}`} ctx={actions.ctx} today={actions.today} />
      ) : (
        <p role="note" className="panel p-4 text-sm font-semibold">{actions.notice}</p>
      ))}

      {bill !== null && <BillActions key={`${bill.ctx.groupId}:${bill.ctx.planId}`} ctx={bill.ctx} />}

      {list !== null && "notice" in list && <p role="note" className="panel p-4 text-sm font-semibold">{list.notice}</p>}
      {list !== null && "ctx" in list ? (
        <PlanListItems key={`${list.ctx.groupId}:${list.ctx.planId}`} ctx={list.ctx} today={list.today} />
      ) : view.things !== null && (
        <section aria-labelledby={`${headingId}-items`} className="space-y-2">
          <h3 id={`${headingId}-items`} className="font-bold">On the list</h3>
          {view.things.length === 0 ? (
            <p className="text-sm text-(--muted)">Nothing on the list yet.</p>
          ) : (
            <ul className="panel divide-y divide-(--line) overflow-hidden">
              {view.things.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                  <span className={`min-w-[min(100%,10em)] flex-1 wrap-anywhere ${t.ticked ? "text-(--muted) line-through" : "font-semibold"}`}>{t.text}</span>
                  {t.detail && <span className="text-sm text-(--muted) tabular-nums">{t.detail}</span>}
                  <span className="text-sm font-semibold">{t.ticked ? "Got" : "To get"}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby={`${headingId}-latest`} className="space-y-2">
        <h3 id={`${headingId}-latest`} className="font-bold">Latest</h3>
        {view.activity.length === 0 ? (
          <p className="text-sm text-(--muted)">Nothing recorded yet.</p>
        ) : (
          <ol className="panel divide-y divide-(--line) overflow-hidden">
            {view.activity.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
                <span className={`min-w-[min(100%,10em)] flex-1 wrap-anywhere ${a.reversed ? "line-through" : ""}`}>{a.text}</span>
                {a.reversed && <span className="text-sm font-semibold">Reversed</span>}
                <span className="text-sm text-(--muted)">{a.date}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <div className="flex flex-wrap gap-2">
        <Link href={board} className="quiet text-center whitespace-normal! wrap-anywhere">History, receipts and more on the plan board</Link>
        {group && <Link href={group} className="quiet text-center whitespace-normal! wrap-anywhere">Open in {view.groupName}</Link>}
      </div>
    </article>
  );
}

/** The way back from a plan to the list it was chosen from. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="quiet px-4 whitespace-normal!" data-back="">
      <Icon name="back" size={18} />
      {label}
    </Link>
  );
}
