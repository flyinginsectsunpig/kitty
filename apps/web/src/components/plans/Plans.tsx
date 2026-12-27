import { art, drawnViewBox } from "@kitty/core/art";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { ArtPaths } from "@/components/ui/Cat";
import { Icon } from "@/components/ui/Icon";
import { PLAN_MESSAGES, type Feed, type PlanRow } from "@/lib/plan-feed";
import { BackLink } from "./PlanDetail";
import { PlanMark } from "./PlanMark";
import s from "./plans.module.css";

/**
 * The plans as a list: Needs you, then On track, each in the ledger's order, with the figure that matters and a bar when
 * there's a target. Each row opens its plan's details at an address of its own. `error` when they couldn't be read.
 */
export function PlanList({ feed, error, selected, empty = PLAN_MESSAGES.empty, retryHref, inGroup = false, start = null }: {
  feed: Feed | null;
  error: string | null;
  selected: string | null;
  empty?: string;
  retryHref: string;
  /** On a group's own page, where each row needn't say which group it's in. */
  inGroup?: boolean;
  /** Start a plan, above the plans, whether or not they could be read. */
  start?: ReactNode;
}) {
  const listed = feed !== null && (feed.needsYou.length > 0 || feed.onTrack.length > 0);
  const body =
    feed === null ? (
      <div role="alert" className="panel space-y-3 p-4">
        <p>{error ?? PLAN_MESSAGES.failed}</p>
        <a href={retryHref} className="quiet">Try again</a>
      </div>
    ) : !listed ? (
      <p className="panel p-4 text-(--muted)">{empty}</p>
    ) : (
      <>
        <Section id="plans-needs-you" title="Needs you" rows={feed.needsYou} selected={selected} none="Nothing needs you right now." inGroup={inGroup} />
        <Section id="plans-on-track" title="On track" rows={feed.onTrack} selected={selected} none="Nothing else is open." inGroup={inGroup} />
      </>
    );
  if (!listed && start === null) return body;
  return (
    // On a phone the right half starts over the colour's edge: the first heading waits below it.
    <div className="space-y-6 pt-9 wide:pt-0">
      {start}
      {body}
    </div>
  );
}

function Section({ id, title, rows, selected, none, inGroup }: { id: string; title: string; rows: readonly PlanRow[]; selected: string | null; none: string; inGroup: boolean }) {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="flex items-baseline gap-2 text-lg font-bold">
        {title}
        <span className="text-sm font-semibold text-(--muted)">{rows.length}</span>
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-(--muted)">{none}</p>
      ) : (
        <ul className="panel divide-y divide-(--line) overflow-hidden">
          {rows.map((r) => (
            <li key={r.key}>
              <Row row={r} current={r.planId === selected} inGroup={inGroup} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One plan: its mark and what it is on the left, the figure on the right, and its bar under both. When the figure won't
 * fit beside the words (a long amount, a narrow screen, large text) it wraps under them whole; nothing is cut off.
 */
function Row({ row, current, inGroup }: { row: PlanRow; current: boolean; inGroup: boolean }) {
  const where = inGroup && row.subtitle.startsWith(row.groupName) ? row.subtitle.slice(row.groupName.length).replace(/^ · /, "") : row.subtitle;
  const under = [where, row.kindName].filter(Boolean).join(" · ");
  return (
    <Link
      href={row.href}
      aria-current={current ? "page" : undefined}
      data-plan={row.planId}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 hover:bg-(--subtle) aria-[current=page]:bg-(--subtle) aria-[current=page]:shadow-[inset_4px_0_0_#ea580c]"
    >
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl bg-(--subtle) ${row.needsYou ? "text-(--link)" : "text-(--owed)"}`}>
        <PlanMark kind={row.kind} size={20} />
      </span>
      <span className="min-w-[min(100%,10em)] flex-1">
        <span className="block font-semibold wrap-anywhere">{row.title}</span>
        <span className="block text-sm text-(--muted) wrap-anywhere">{under}</span>
      </span>
      {(row.amount !== null || row.note !== null) && (
        <span className="ml-auto max-w-full text-right">
          {row.amount !== null && <span className="block font-bold tabular-nums">{row.amount}</span>}
          {row.note !== null && <span className="block text-sm text-(--muted)">{row.note}</span>}
        </span>
      )}
      {row.bar !== null && (
        <span className="flex w-full items-center gap-3">
          <span aria-hidden="true" className={`${s.rowTrack} flex-1`}>
            <span className={`${s.rowFill} block`} style={{ "--fill": `${Math.round(row.bar.fraction * 1000) / 10}%` } as CSSProperties} />
          </span>
          <span className="shrink-0 text-xs font-semibold text-(--muted) tabular-nums">{row.barText}</span>
        </span>
      )}
    </Link>
  );
}

/** Plans' left half: what's here, how much needs you, and Kitty asleep. */
export function PlansIntro({ feed }: { feed: Feed | null }) {
  const asleep = art.asleep;
  return (
    <div className="mt-3 space-y-3 wide:flex wide:flex-1 wide:flex-col wide:justify-center">
      <p className="text-sm font-semibold text-(--muted)">Every group&apos;s plans, each in its group&apos;s own currency.</p>
      {feed && (
        <p className="text-[length:calc(22*var(--u))] leading-tight font-bold">
          {feed.needsYou.length === 0 ? "Nothing needs you" : feed.needsYou.length === 1 ? "1 plan needs you" : `${feed.needsYou.length} plans need you`}
          <span className="block text-base font-semibold text-(--muted)">{feed.onTrack.length} on track</span>
        </p>
      )}
      <svg aria-hidden="true" viewBox={drawnViewBox(asleep)} className="hidden w-[min(40%,200px)] wide:mx-auto wide:block">
        <ArtPaths paths={asleep.paths} />
      </svg>
    </div>
  );
}

/** Where the plans' details aren't: gone, no longer theirs to see, or not read. Always a way back. */
export function PlanNotice({ message, back, backLabel }: { message: string; back: string; backLabel: string }) {
  return (
    <div className="space-y-4">
      <BackLink href={back} label={backLabel} />
      <div role="alert" className="panel p-4">
        <p>{message}</p>
      </div>
    </div>
  );
}

/**
 * Over a plan just started with a new group: the group has only its creator so far, and People is where the rest come in,
 * as placeholders for anyone not on Kitty yet and with an invite link to share.
 */
export function NewGroupPeople({ groupId, groupName }: { groupId: string; groupName: string }) {
  return (
    <div className="panel space-y-3 p-4" data-new-group="">
      <p>
        <span className="block font-semibold">{`${groupName} is ready`}</span>
        <span className="block text-sm text-(--muted)">Add its people: a placeholder for anyone not on Kitty yet, and an invite link to share.</span>
      </p>
      <Link href={`/groups/${encodeURIComponent(groupId)}/members`} className="quiet">Add people</Link>
    </div>
  );
}

/**
 * The plan tools that came before: the board where plans are added and paid, with their history and receipts, and the
 * group's plan settings. Kept as they were, a step away from the overview.
 */
export function PlanTools({ groupId }: { groupId: string }) {
  const here = `/groups/${encodeURIComponent(groupId)}/planning`;
  const tools = [
    { href: `${here}?view=board`, title: "Plan board", under: "Add bills and goals, record payments, history and receipts" },
    { href: `${here}?view=settings`, title: "Plan settings", under: "Group type, coordinator and reminders" },
    { href: "/plans", title: "All your plans", under: "Every group's plans" },
  ];
  return (
    <section aria-labelledby="plan-tools" className="space-y-2">
      <h2 id="plan-tools" className="text-lg font-bold">More plan tools</h2>
      <ul className="panel divide-y divide-(--line) overflow-hidden">
        {tools.map((t) => (
          <li key={t.href}>
            <Link href={t.href} className="flex items-center gap-3 px-4 py-3 hover:bg-(--subtle)">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{t.title}</span>
                <span className="block text-sm text-(--muted)">{t.under}</span>
              </span>
              <span className="text-(--link)"><Icon name="chevron" size={18} /></span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
