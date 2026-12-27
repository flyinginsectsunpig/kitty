/**
 * One mark per kind of plan, as the app draws them (apps/mobile/src/plans/PlanMark.tsx): a pot's bowl with a coin over it,
 * a budget's tin, a bill's bell, a list's clipboard. Anything else gets the list's. Decoration: the row says what it is.
 */
export const MARK_PATHS: Record<string, string> = {
  pot: "M3 11h18q-1 9-9 9t-9-9M9 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  budget: "M4 7h16v13H4zM7 4h10M9 13h6",
  bill: "M5 16h14l-2-4V9a5 5 0 0 0-10 0v3zM10 19q2 3 4 0",
  list: "M5 6h14v15H5zM9 4h6v4H9zM8 14l3 3 5-6",
};

export function PlanMark({ kind, size = 22 }: { kind: string; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d={MARK_PATHS[kind] ?? MARK_PATHS.list!} />
    </svg>
  );
}
