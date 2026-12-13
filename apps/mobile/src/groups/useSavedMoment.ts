import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { takeSaved, type SavedExpense } from "./justSaved";

const LIT = 2000;
export const QUEUED_LINE = "Saved. It'll sync when you're back online.";
const LIT_QUEUED = 5000; // long enough to read that line

/** `before`: what the page showed when it was saved. `landed`: the coin is done, or there never was one. */
type Moment<T> = { saved: SavedExpense; before: T | null; held: T | null; landed: boolean };

/**
 * What the Overview does about an expense that was just saved: drop a coin, hold the old figures while it's in the
 * air, then show the newest and light up the expense's row. Only figures the ledger sent are ever shown, old or new.
 */
export function useSavedMoment<T>({ groupId, data, reduceMotion }: { groupId: string; data: T | null; reduceMotion: boolean }): {
  /** What the page draws. */
  shown: T | null;
  coin: SavedExpense | null;
  litId: string | null;
  /** Anything just saved? On focus, and when the panel over the page has saved. */
  check: () => void;
  landed: () => void;
  /** The person left: nothing more to show. */
  cancel: () => void;
} {
  const [moment, setMoment] = useState<Moment<T> | null>(null);
  const latest = useRef(data);
  latest.current = data;

  const check = useCallback(() => {
    const saved = takeSaved(groupId);
    if (!saved) return;
    AccessibilityInfo.announceForAccessibility(saved.queued ? QUEUED_LINE : "Saved.");
    setMoment({ saved, before: latest.current, held: latest.current, landed: false });
  }, [groupId]);
  const landed = useCallback(() => setMoment((m) => m && { ...m, landed: true }), []);
  const cancel = useCallback(() => setMoment(null), []);

  // The page was still loading (arriving from Home): the coin flies over the first figures it gets.
  if (moment && moment.held === null && data !== null) setMoment({ ...moment, held: data });

  const flying = moment !== null && !moment.landed && !reduceMotion && moment.held !== null;
  const done = moment !== null && (moment.landed || reduceMotion);
  // The row lights once the figures that include it are on show. A queued one isn't in any figures.
  const litId = done && data !== null && (moment.saved.queued || data !== moment.before) ? moment.saved.expenseId : null;
  const queued = moment?.saved.queued ?? false;
  useEffect(() => {
    if (!litId) return;
    const t = setTimeout(() => setMoment(null), queued ? LIT_QUEUED : LIT);
    return () => clearTimeout(t);
  }, [litId, queued]);

  return { shown: flying ? moment.held : data, coin: flying ? moment.saved : null, litId, check, landed, cancel };
}
