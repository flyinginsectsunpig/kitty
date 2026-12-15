import type { ReactNode } from "react";

/*
 * What goes in the middle of the table: a quiet line, a figure, another line, then a button (`go`). Nothing in it is wider than the space
 * between the seats. `--k` is the table's scale and `--t` that of its words, which the table sets.
 */

/** How many em wide the figures get: digits are all as wide as each other, spaces and commas are narrow, and the rest is a currency. */
const widthOf = (text: string) => [...text].reduce((em, c) => em + (/\d/.test(c) ? 0.57 : /\s/.test(c) ? 0.15 : /[.,]/.test(c) ? 0.33 : 0.75), 0);

/**
 * An amount, on one line however long it is: it shrinks to the space there is. `of` is how many of them the middle holds: with two
 * currencies each has its own line, so they're smaller.
 */
export function Figure({ tone = "plain", of = 1, children }: { tone?: "owes" | "owed" | "plain"; of?: number; children: string }) {
  const size = of === 1 ? 42 : of === 2 ? 30 : 22;
  const colour = { owes: "text-(--owes)", owed: "text-(--owed)", plain: "text-(--text)" }[tone];
  return (
    <p
      className={`leading-[1.1] font-bold tracking-[-.03em] whitespace-nowrap tabular-nums ${colour}`}
      style={{ fontSize: `min(calc(${size}px * var(--k)), 100cqw / ${widthOf(children).toFixed(2)})` }}
    >
      {children}
    </p>
  );
}

/** A quiet line over or under a figure. A name too long for it is cut. */
export function Line({ children }: { children: ReactNode }) {
  return <p className="truncate">{children}</p>;
}

/** Words in place of a figure: "Everyone's square", or a new group's name. */
export function Title({ children }: { children: ReactNode }) {
  return <p className="line-clamp-3 pb-[.15em] text-balance text-[length:calc(30px*max(var(--k),.75))] leading-[1.1] font-bold tracking-[-.03em] text-(--text) wrap-anywhere">{children}</p>;
}
