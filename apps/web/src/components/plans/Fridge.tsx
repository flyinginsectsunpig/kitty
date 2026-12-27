"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { CSSProperties } from "react";
import type { PlanRow } from "@/lib/plan-feed";
import { PlanMark } from "./PlanMark";
import s from "./plans.module.css";

/** Each note's tilt by its place on the door: the paper only, never the words or figures on it. */
const TILT = [-2, 1.6, 1.2, -1.7, -0.9, 2, 1.4, -1.3];
/** The freezer door holds the first notes; the rest go on the main door. */
const FREEZER = 2;

/** Kitty's colours on the fridge, the same as the app's. */
const FUR = "#ff771b";
const LINE = "#b6430c";

/**
 * A household's plans on its fridge, as in the app: Kitty asleep on the roof, each open plan a paper note held up by a
 * magnet, the freezer's notes first. Loading failed and having none show on the freezer door, so the fridge is always the
 * fridge; Start a plan is the pill at its foot, beside a plan's details or the board. On the Plans tab's own overview
 * (no `?plan=` or `?view=`) Start a plan is already the button above the plans, with Kitty's cards dealt there, so the
 * pill isn't drawn a second time. Every note opens its plan's details at its own address; the one open is marked. The art
 * is pictures only.
 */
export function Fridge({ rows, error, selected, groupName, retryHref, startHref = `${retryHref}?start=1` }: {
  /** In fridge order, or null when they couldn't be read. */
  rows: readonly PlanRow[] | null;
  error: string | null;
  /** The plan whose details are open. */
  selected: string | null;
  groupName: string;
  /** The group's Plans tab. */
  retryHref: string;
  /** Where Start a plan goes: the group's Plans tab with Kitty's cards out and this group chosen, unless given. */
  startHref?: string;
}) {
  const notes = rows ?? [];
  const search = useSearchParams();
  const overview = !search.has("plan") && !search.has("view");
  const state =
    rows === null ? (
      <div className={s.state} role="alert">
        <p>{error ?? "Couldn't load this group's plans."}</p>
        <a href={retryHref} className={s.retry}>Try again</a>
      </div>
    ) : rows.length === 0 ? (
      <p className={s.state}>No open plans in this group yet.</p>
    ) : null;

  return (
    <section aria-label={`${groupName}'s fridge`} className={s.stage} data-fridge="">
      <FridgeKitty />
      <div className={s.cabinet}>
        <div className={`${s.door} ${s.freezer}`} data-door="freezer">
          {state ?? <Notes rows={notes.slice(0, FREEZER)} from={0} selected={selected} />}
          <span aria-hidden="true" className={`${s.handle} ${s.handleUpper}`} data-handle="freezer" />
        </div>
        <div aria-hidden="true" className={s.seam} />
        <div className={`${s.door} ${s.main}`} data-door="main">
          <Notes rows={notes.slice(FREEZER)} from={FREEZER} selected={selected} />
          <div className={s.foot}>
            <span aria-hidden="true" className={s.badge}>Kitty</span>
            {!overview && (
              <Link href={startHref} className={s.pill} data-start-pill="">
                Start a plan<span className="sr-only">{` in ${groupName}`}</span>
              </Link>
            )}
          </div>
          <span aria-hidden="true" className={`${s.handle} ${s.handleLower}`} data-handle="main" />
        </div>
        <span aria-hidden="true" className={s.feet} />
      </div>
    </section>
  );
}

function Notes({ rows, from, selected }: { rows: readonly PlanRow[]; from: number; selected: string | null }) {
  if (rows.length === 0) return null;
  return (
    <ul className={s.notes}>
      {rows.map((r, i) => (
        <li key={r.key}>
          <Note row={r} tilt={TILT[(from + i) % TILT.length]!} current={r.planId === selected} />
        </li>
      ))}
    </ul>
  );
}

/** One plan as a paper note: its kind, title, the figure that matters, and a bar when it has a target. Read out as its words. */
function Note({ row, tilt, current }: { row: PlanRow; tilt: number; current: boolean }) {
  const kindClass = s[row.kind as "bill" | "budget" | "list" | "pot"] ?? s.list;
  return (
    <Link href={row.href} aria-current={current ? "page" : undefined} className={`${s.note} ${kindClass}`} data-note={row.planId}>
      <span aria-hidden="true" className={s.paper} style={{ "--tilt": `${tilt}deg` } as CSSProperties} />
      <span aria-hidden="true" className={s.magnet} data-magnet={row.kind} />
      <span className={`${s.kindLine} ${row.needsYou ? s.needs : ""}`}>
        <span className={s.mark}>
          <PlanMark kind={row.kind} size={20} />
        </span>
        {row.needsYou ? `${row.kindName} · Needs you` : row.kindName}
      </span>
      <span className={s.noteTitle}>{row.title}</span>
      {row.amount !== null && <span className={s.noteAmount}>{row.amount}</span>}
      {row.note !== null && <span className={s.noteSmall}>{row.note}</span>}
      {row.bar !== null && (
        <>
          <span aria-hidden="true" className={s.track}>
            <span className={s.fill} style={{ "--fill": `${Math.round(row.bar.fraction * 1000) / 10}%` } as CSSProperties} />
          </span>
          <span className="sr-only">{row.barText}</span>
        </>
      )}
    </Link>
  );
}

/** Kitty curled up asleep on the fridge's roof: ears up, eyes shut, tail wrapped round. The app's drawing. */
export function FridgeKitty() {
  return (
    <div aria-hidden="true" className={s.kitty} data-kitty="asleep">
      <svg viewBox="0 0 120 62">
        <defs>
          <linearGradient id="fridge-fur" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffa457" />
            <stop offset="0.55" stopColor={FUR} />
            <stop offset="1" stopColor="#df5c0b" />
          </linearGradient>
        </defs>
        <ellipse cx={64} cy={60.5} rx={48} ry={2.4} fill="#000000" opacity={0.22} />
        <path d="M30 60C18 60 16 44 26 36C38 24 62 18 84 22C102 25 112 38 110 50C109 57 104 60 96 60Z" fill="url(#fridge-fur)" stroke={LINE} strokeWidth={1.8} />
        <g fill="none" stroke={LINE} strokeLinecap="round">
          <path d="M84 30C98 32 104 44 100 58" strokeWidth={1.4} opacity={0.7} />
          <path d="M58 22C60 27 60 31 58 35M70 21C72 26 72 30 70 34M82 23C84 27 84 31 82 35" strokeWidth={1.6} />
        </g>
        <path d="M42 29C56 22 76 20 92 25" fill="none" stroke="#ffd7b0" strokeWidth={2.4} strokeLinecap="round" opacity={0.75} />
        <path d="M104 55C98 63 70 62 48 59C41 58 37 56 35 54" fill="none" stroke={LINE} strokeWidth={9} strokeLinecap="round" />
        <path d="M104 55C98 63 70 62 48 59C41 58 37 56 35 54" fill="none" stroke={FUR} strokeWidth={6.2} strokeLinecap="round" />
        <path d="M42 58C39 57.5 37 56 35 54" fill="none" stroke="#c4520e" strokeWidth={6.2} strokeLinecap="round" />
        <g stroke={LINE} strokeWidth={1.6} strokeLinejoin="round">
          <path d="M20 37L17 21L30 31Z" fill={FUR} />
          <path d="M39 30L51 21L50 37Z" fill={FUR} />
          <path d="M21 33L20 25.5L26 30.5Z" fill="#ffb474" stroke="none" />
          <path d="M42 31L48 26L48 34Z" fill="#ffb474" stroke="none" />
        </g>
        <ellipse cx={34.5} cy={44} rx={19} ry={15} fill="url(#fridge-fur)" stroke={LINE} strokeWidth={1.8} />
        <ellipse cx={34.5} cy={51} rx={7.5} ry={4.6} fill="#ffc787" />
        <g fill="none" stroke="#30251f" strokeWidth={1.8} strokeLinecap="round">
          <path d="M24 43.5Q27.5 47 31 43.5M38 43.5Q41.5 47 45 43.5" />
        </g>
        <path d="M32.6 48.6H36.4L34.5 50.8Z" fill="#30251f" />
        <path d="M22 50.5L12 49.5M22 53L13 55.5M47 50.5L57 49.5M47 53L56 55.5" stroke={LINE} strokeWidth={0.8} strokeLinecap="round" opacity={0.6} />
        <ellipse cx={53} cy={57} rx={8} ry={3.6} fill="#ffc787" stroke={LINE} strokeWidth={1.2} />
      </svg>
    </div>
  );
}
