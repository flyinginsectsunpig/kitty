import type { ExpenseDto } from "@kitty/api-client";
import { errorMessage } from "@kitty/core";
import { useEffect, useRef, useState } from "react";
import { problemMessage } from "../hooks/useAction";
import { useLedger } from "../ledger";

export const EXPENSE_PAGE = 30;

type Page = { items: ExpenseDto[]; nextCursor: string | null };
/** The pages after the first, as one; `count` is how many. `key` says which first page they follow. */
type Older = Page & { key: string; count: number };

/**
 * The first page comes with the screen; `more` appends the next. A reload that changed the first page (an edit, a new
 * expense) starts the list over from it. Otherwise the older pages on show are loaded again behind it: one of theirs
 * may have been changed or deleted, which the first page can't tell.
 */
export function useExpensePages(groupId: string, first: Page | null): { items: ExpenseDto[]; more: (() => void) | null; busy: boolean; error: string | null } {
  const ledger = useLedger();
  const key = (first?.items ?? []).map((e) => `${e.id}:${e.version}`).join(",");
  const [older, setOlder] = useState<Older | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useRef(0); // only the newest load may change the list

  const mine = older?.key === key ? older : null;
  const cursor = mine ? mine.nextCursor : (first?.nextCursor ?? null);

  /** Adds pages to `from` until there are `count`, or no more. */
  async function load(from: Older, count: number) {
    const request = ++run.current;
    setFailed(null);
    let pages = from;
    try {
      while (pages.count < count && pages.nextCursor) {
        const { data, error } = await ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { cursor: pages.nextCursor, limit: EXPENSE_PAGE } } });
        if (request !== run.current) return;
        if (!data) return setFailed({ key, message: problemMessage(error) });
        const known = new Set([...(first?.items ?? []), ...pages.items].map((e) => e.id));
        pages = { ...pages, items: [...pages.items, ...data.items.filter((e) => !known.has(e.id))], nextCursor: data.nextCursor, count: pages.count + 1 };
      }
      setOlder(pages);
    } catch {
      if (request === run.current) setFailed({ key, message: errorMessage("network")! });
    } finally {
      if (request === run.current) setBusy(false);
    }
  }

  const none: Older = { key, items: [], nextCursor: first?.nextCursor ?? null, count: 0 };
  const more = () => {
    if (busy) return;
    setBusy(true);
    void load(mine ?? none, (mine?.count ?? 0) + 1);
  };

  // A new answer for the first page. A press on "Older expenses" still under way is part of what's loaded again.
  useEffect(() => {
    const count = (mine?.count ?? 0) + (busy ? 1 : 0);
    if (count > 0) void load(none, count);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  return { items: [...(first?.items ?? []), ...(mine?.items ?? [])], more: cursor ? more : null, busy, error: failed?.key === key ? failed.message : null };
}
