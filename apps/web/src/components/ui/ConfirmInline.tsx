"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * A button that asks first. Pressing `children` (a `type="button"`) swaps it for the question, with `yes` and "Keep it"
 * beside it. Nothing happens until `yes` is pressed; "Keep it" and Esc put the button back.
 */
export function ConfirmInline({ ask, yes, onYes, children }: { ask: string; yes: string; onYes: () => void; children: ReactNode }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const question = useId();

  // The focus follows: to the answer that changes nothing, and back to the button.
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (asked.current) button.current?.querySelector("button")?.focus();
    asked.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <span ref={button} className="contents" onClick={() => setAsking(true)}>
        {children}
      </span>
    );
  }
  return (
    <span
      role="group"
      aria-labelledby={question}
      className="flex flex-wrap items-center gap-2"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        setAsking(false);
      }}
    >
      <span id={question} className="mr-1 font-semibold">
        {ask}
      </span>
      <button
        type="button"
        className="quiet text-(--owes)"
        onClick={() => {
          setAsking(false);
          onYes();
        }}
      >
        {yes}
      </button>
      <button ref={keep} type="button" className="quiet" onClick={() => setAsking(false)}>
        Keep it
      </button>
    </span>
  );
}
