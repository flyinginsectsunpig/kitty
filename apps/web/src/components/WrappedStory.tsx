"use client";

import type { WrappedDto } from "@kitty/api-client";
import { cardFacts, datesLabel, moments, type WrappedWords } from "@kitty/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBanner } from "./ErrorBanner";

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

type Picture = { file: File } | { error: string };

/** Kitty Wrapped (phase 6c): the group's story, one moment at a time, and a card to share. */
export function WrappedStory({ facts, words }: { facts: WrappedDto; words: WrappedWords }) {
  const shown = moments(facts, words);
  const [at, setAt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const dates = datesLabel(facts.firstOn, facts.lastOn);
  const moment = shown[at]!;
  const title = shown[0]!.line;

  // The picture is made as the story opens, so Share can hand it over straight away: Safari only lets a page share
  // inside the tap itself, not after waiting on a download.
  const picture = useRef<Promise<Picture> | null>(null);
  const makePicture = useCallback((): Promise<Picture> => {
    picture.current ??= fetch("/wrapped/card", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Kitty's own lines on the card, so each fact carries its number; no balances, nothing of yours.
      body: JSON.stringify({ title: clip(title, 60), dates: clip(dates || "All time", 40), facts: cardFacts(facts).map((l) => clip(l, 80)) }),
    })
      .then(async (r): Promise<Picture> => {
        if (!r.ok) return { error: ((await r.json().catch(() => null)) as { code?: string } | null)?.code ?? "unexpected" };
        return { file: new File([await r.blob()], "kitty-wrapped.png", { type: "image/png" }) };
      })
      .catch((): Picture => ({ error: "network" }))
      .then((p) => {
        if ("error" in p) picture.current = null; // try again on the next tap
        return p;
      });
    return picture.current;
  }, [title, dates, facts]);
  const [ready, setReady] = useState<File | null>(null);
  useEffect(() => {
    let live = true;
    void makePicture().then((p) => live && "file" in p && setReady(p.file));
    return () => {
      live = false;
    };
  }, [makePicture]);

  const go = useCallback((step: number) => setAt((i) => Math.min(shown.length - 1, Math.max(0, i + step))), [shown.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const download = (file: File) => {
    const url = URL.createObjectURL(file);
    const a = Object.assign(document.createElement("a"), { href: url, download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const shareFile = (file: File) => {
    if (!navigator.canShare?.({ files: [file] })) return download(file);
    // Called within the tap when the picture was ready; anything the browser refuses falls back to a download.
    navigator.share({ files: [file], title }).catch((e: unknown) => {
      if ((e as Error).name !== "AbortError") download(file); // closing the share sheet isn't an error
    });
  };

  const share = async () => {
    setError(undefined);
    if (ready) return shareFile(ready);
    setSharing(true);
    const p = await makePicture();
    setSharing(false);
    if ("error" in p) return setError(p.error);
    setReady(p.file);
    shareFile(p.file);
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
          <>
            {moment.figure && <p data-testid="wrapped-figure" className="text-4xl font-extrabold tabular-nums">{moment.figure}</p>}
            <p data-testid="wrapped-moment" className="text-xl font-semibold leading-snug">{moment.line}</p>
          </>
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
