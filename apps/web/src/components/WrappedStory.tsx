"use client";

import type { WrappedDto } from "@kitty/api-client";
import { datesLabel, moments, type WrappedWords } from "@kitty/core";
import { useCallback, useEffect, useState } from "react";
import { ErrorBanner } from "./ErrorBanner";

const SHARED = ["total", "bigOne", "banker"] as const; // the card's three facts: no balances, nothing of yours
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Kitty Wrapped (phase 6c): the group's story, one moment at a time, and a card to share. */
export function WrappedStory({ facts, words }: { facts: WrappedDto; words: WrappedWords }) {
  const shown = moments(facts, words);
  const [at, setAt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const dates = datesLabel(facts.firstOn, facts.lastOn);
  const moment = shown[at]!;

  const go = useCallback((step: number) => setAt((i) => Math.min(shown.length - 1, Math.max(0, i + step))), [shown.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const share = async () => {
    setSharing(true);
    setError(undefined);
    try {
      const facts = SHARED.map((key) => shown.find((m) => m.key === key)?.line).filter((l): l is string => !!l).map((l) => clip(l, 80));
      const response = await fetch("/wrapped/card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: clip(shown[0]!.line, 60), dates: clip(dates || "All time", 40), facts }),
      });
      if (!response.ok) {
        setError(((await response.json().catch(() => null)) as { code?: string } | null)?.code ?? "unexpected");
        return;
      }
      const file = new File([await response.blob()], "kitty-wrapped.png", { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: shown[0]!.line }).catch((e: unknown) => {
          if ((e as Error).name !== "AbortError") throw e; // closing the share sheet isn't an error
        });
      } else {
        const url = URL.createObjectURL(file);
        const a = Object.assign(document.createElement("a"), { href: url, download: file.name });
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch {
      setError("network");
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="card flex min-h-64 flex-col justify-center gap-3 bg-gradient-to-br from-brand-500 to-brand-600 p-8 text-white" aria-live="polite">
        {moment.key === "title" ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-widest opacity-85">Kitty Wrapped</p>
            <p data-testid="wrapped-moment" className="text-3xl font-extrabold leading-tight">{moment.line}</p>
            {dates && <p className="text-sm opacity-90">{dates}</p>}
            {facts.excludedCount > 0 && (
              <p className="text-xs opacity-85">
                {facts.excludedCount} older {facts.excludedCount === 1 ? "expense has" : "expenses have"} no exchange rate yet, so {facts.excludedCount === 1 ? "it isn't" : "they aren't"} counted.
              </p>
            )}
          </>
        ) : (
          <p data-testid="wrapped-moment" className="text-2xl font-bold leading-snug">{moment.line}</p>
        )}
      </div>

      <div className="flex items-center justify-between gap-3">
        <button type="button" className="btn-secondary" onClick={() => go(-1)} disabled={at === 0}>Back</button>
        <span className="text-sm tabular-nums text-stone-500">{at + 1} of {shown.length}</span>
        <button type="button" className="btn-primary" onClick={() => go(1)} disabled={at === shown.length - 1}>Next</button>
      </div>

      <ErrorBanner code={error} />
      <button type="button" className="btn-secondary w-full" onClick={() => void share()} disabled={sharing}>
        {sharing ? "Making the picture…" : "Share"}
      </button>
    </div>
  );
}
