"use client";

import type { SpinDto, SpinPreviewDto } from "@kitty/api-client";
import { errorMessage, highlightSteps, keepSpinKey, percentages, ticketsLabel } from "@kitty/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { previewSpin, spin } from "@/app/groups/[id]/roulette/actions";
import { ErrorBanner } from "./ErrorBanner";

type Mode = "equal" | "weighted";
type Member = { id: string; displayName: string };

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: "equal", label: "Equal", hint: "Everyone has the same chance." },
  { value: "weighted", label: "Weighted", hint: "Whoever owes the most is likelier to pay." },
];
const STEP_MS = 120;
const STEPS = 16;
const HOLD_MS = 600; // the winner stays lit for a moment before the result shows

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * "Who pays?" (phase 6b): pick who's at the table and how, see the chances the ledger will use, spin. The ledger
 * picks the winner and records it; the highlight that steps through the names only shows a result already chosen.
 */
export function Roulette({ groupId, members }: { groupId: string; members: Member[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("equal");
  const [inIt, setInIt] = useState<string[]>(members.map((m) => m.id));
  const [preview, setPreview] = useState<SpinPreviewDto | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<SpinDto | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [loading, startLoading] = useTransition();
  const [spinning, setSpinning] = useState(false);
  const key = useRef(crypto.randomUUID());
  const latest = useRef(0); // only the newest preview request may set the chances
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? "Someone";

  // From the members prop, so a refresh that drops someone also reloads the chances.
  const ids = members.map((m) => m.id).filter((id) => inIt.includes(id));
  const idsKey = ids.join(",");
  const enough = ids.length >= 2;
  const locked = spinning || revealing; // nothing changes while a spin is on its way or being shown

  const load = (m: Mode, people: string[]) => {
    const request = ++latest.current;
    setPreview(null);
    if (people.length < 2) return;
    startLoading(async () => {
      try {
        const r = await previewSpin(groupId, m, people);
        if (request !== latest.current) return; // a newer choice of people or mode is on its way
        if ("error" in r) setError(r.error);
        else setPreview(r.preview);
      } catch {
        if (request === latest.current) setError("network");
      }
    });
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => load(mode, ids), [mode, idsKey]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const stopHighlight = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setHighlight(null);
    setRevealing(false);
  };

  const changed = (next: { mode?: Mode; inIt?: string[] }) => {
    stopHighlight();
    setResult(null);
    setError(undefined);
    setNotice(null);
    if (next.mode) setMode(next.mode);
    if (next.inIt) setInIt(next.inIt);
  };

  const reveal = (s: SpinDto) => {
    if (reducedMotion()) return setResult(s);
    // Step down the list as it's shown and stop on the winner the ledger already picked; hold it, then say so.
    const order = ids.filter((id) => s.entries.some((e) => e.memberId === id));
    const steps = highlightSteps(order, s.winnerMemberId, Math.floor(Math.random() * order.length), STEPS);
    setRevealing(true);
    steps.forEach((id, i) => timers.current.push(setTimeout(() => setHighlight(id), i * STEP_MS)));
    timers.current.push(
      setTimeout(() => {
        setHighlight(null);
        setRevealing(false);
        setResult(s);
      }, (steps.length - 1) * STEP_MS + HOLD_MS),
    );
  };

  const onSpin = async () => {
    if (!preview || !enough || locked) return;
    setSpinning(true);
    setError(undefined);
    setNotice(null);
    setResult(null);
    try {
      const r = await spin(groupId, {
        id: key.current,
        mode,
        memberIds: preview.entries.map((e) => e.memberId),
        expectedTickets: preview.entries.map((e) => ({ memberId: e.memberId, tickets: e.tickets })),
      }, key.current);
      if ("spin" in r) {
        key.current = crypto.randomUUID(); // the next tap is a new spin
        return reveal(r.spin);
      }
      if (!keepSpinKey(r.status, r.error)) key.current = crypto.randomUUID();
      if (r.error === "chances_changed") {
        setNotice(errorMessage("chances_changed") ?? null);
        return load(mode, ids);
      }
      setError(r.error);
      if (r.error === "member_not_in_group") {
        router.refresh(); // the people may have changed: fresh list, fresh chances
        load(mode, ids);
      }
    } catch {
      setError("network"); // no answer: keep the key, so a retry replays rather than spins again
    } finally {
      setSpinning(false);
    }
  };

  const shares = preview ? percentages(preview.entries.map((e) => e.tickets)) : [];
  const ticketsOf = new Map(preview?.entries.map((e, i) => [e.memberId, ticketsLabel({ displayName: nameOf(e.memberId), tickets: e.tickets }, shares[i]!)]));
  const winner = result ? nameOf(result.winnerMemberId) : null;

  return (
    <div className="space-y-4">
      <fieldset className="card space-y-3">
        <legend className="label">How</legend>
        <div role="radiogroup" className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1 text-sm dark:bg-stone-800">
          {MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} disabled={locked} onClick={() => changed({ mode: m.value })}
              className="rounded-lg py-1.5 font-medium text-stone-600 aria-checked:bg-white aria-checked:text-stone-900 aria-checked:shadow-sm dark:text-stone-300 dark:aria-checked:bg-stone-900 dark:aria-checked:text-stone-100">
              {m.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-stone-500">{MODES.find((m) => m.value === mode)!.hint}</p>
      </fieldset>

      <fieldset className="card space-y-2">
        <legend className="label">Who&apos;s at the table</legend>
        <ul className="space-y-2">
          {members.map((m) => {
            const ticked = inIt.includes(m.id);
            return (
              <li key={m.id}
                className={`flex items-center justify-between gap-3 rounded-lg px-2 py-1 ${highlight === m.id ? "bg-brand-100 dark:bg-brand-900" : ""}`}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-brand-600" checked={ticked} disabled={locked}
                    onChange={(e) => changed({ inIt: e.target.checked ? [...inIt, m.id] : inIt.filter((id) => id !== m.id) })} />
                  <span>{m.displayName}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {!enough && <p className="text-xs text-stone-500">Pick at least two people.</p>}
      </fieldset>

      {preview && enough && (
        <div className="card space-y-2">
          <h2 className="label">Chances</h2>
          <ul className="space-y-1 text-sm tabular-nums">
            {preview.entries.map((e) => <li key={e.memberId}>{ticketsOf.get(e.memberId)}</li>)}
          </ul>
        </div>
      )}

      {notice && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm dark:bg-amber-950">{notice}</p>}
      <ErrorBanner code={error} />

      <button type="button" className="btn-primary w-full text-base" onClick={() => void onSpin()}
        disabled={!enough || !preview || loading || locked}>
        Spin
      </button>

      {result && winner && (
        <div className="card space-y-3 text-center" aria-live="polite">
          <p data-testid="spin-result" className="text-2xl font-bold">{winner === "You" ? "You pay." : `${winner} pays.`}</p>
          <Link href={`/groups/${groupId}/expenses/new?payer=${result.winnerMemberId}`} className="btn-secondary w-full">
            Add the bill, paid by {winner === "You" ? "you" : winner}
          </Link>
        </div>
      )}
    </div>
  );
}
