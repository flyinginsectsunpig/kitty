/** The bar at the bottom: folded into its + or not. `from`: where the current direction started. */
export type Fold = { folded: boolean; from: number };
export const OPEN: Fold = { folded: false, from: 0 };

const TURN = 24; // px one way before the bar follows, so a wobbling finger doesn't flap it
const TOP = 8;
const SHORT = 80; // a page that scrolls less than this keeps its bar

/** What the bar does at scroll position `y`: folds on the way down, comes back on the way up and at the top. */
export function nextFold(prev: Fold, y: number, contentHeight: number, viewHeight: number): Fold {
  const end = contentHeight - viewHeight;
  if (y <= TOP || end < SHORT) return { folded: false, from: Math.max(0, y) };
  if (y > end) return prev; // bouncing
  const from = prev.folded ? Math.max(prev.from, y) : Math.min(prev.from, y);
  return Math.abs(y - from) >= TURN ? { folded: !prev.folded, from: y } : { ...prev, from };
}
