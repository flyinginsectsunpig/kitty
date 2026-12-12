import type { ExpenseDto } from "@kitty/api-client";
import { errorMessage } from "@kitty/core";
import { useRef, useState } from "react";
import { problemMessage } from "../hooks/useAction";
import { useLedger } from "../ledger";

export const EXPENSE_PAGE = 30;

type Page = { items: ExpenseDto[]; nextCursor: string | null };

/**
 * The first page comes with the screen; `more` appends the next. A reload that changed the first page (an edit, a new
 * expense) starts the list over from it.
 */
export function useExpensePages(groupId: string, first: Page | null): { items: ExpenseDto[]; more: (() => void) | null; busy: boolean; error: string | null } {
  const ledger = useLedger();
  const key = (first?.items ?? []).map((e) => `${e.id}:${e.version}`).join(",");
  const [older, setOlder] = useState<(Page & { key: string }) | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const latestKey = useRef(key);
  latestKey.current = key;

  const mine = older?.key === key ? older : null;
  const cursor = mine ? mine.nextCursor : (first?.nextCursor ?? null);
  const items = [...(first?.items ?? []), ...(mine?.items ?? [])];

  async function more() {
    if (!cursor || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const { data, error } = await ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId }, query: { cursor, limit: EXPENSE_PAGE } } });
      if (latestKey.current !== key) return; // the list started over while this was loading
      if (!data) return setFailed({ key, message: problemMessage(error) });
      setOlder({ key, items: [...(mine?.items ?? []), ...data.items.filter((e) => !items.some((x) => x.id === e.id))], nextCursor: data.nextCursor });
    } catch {
      setFailed({ key, message: errorMessage("network")! });
    } finally {
      setBusy(false);
    }
  }

  return { items, more: cursor ? () => void more() : null, busy, error: failed?.key === key ? failed.message : null };
}
