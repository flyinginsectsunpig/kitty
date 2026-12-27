import Svg, { Path } from "react-native-svg";

/**
 * One mark per kind of plan, as drawn in docs/design/plan-together/plans-pencil.html, the same wherever a plan shows (the
 * Plans feed, Kitty's cards, a group's plans and fridge, Home's Next up): a pot's bowl with a coin over it, a budget's
 * tin, a bill's bell, a list's clipboard. Anything else gets the list's. A drawing only, never touched or read out: the
 * row around it says what it is.
 */
export const MARK_PATHS: Record<string, string> = {
  pot: "M3 11h18q-1 9-9 9t-9-9M9 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  budget: "M4 7h16v13H4zM7 4h10M9 13h6",
  bill: "M5 16h14l-2-4V9a5 5 0 0 0-10 0v3zM10 19q2 3 4 0",
  list: "M5 6h14v15H5zM9 4h6v4H9zM8 14l3 3 5-6",
};

/** The bowl alone, for a coin to drop into (PlanMoments' CoinDrop). */
export const BOWL_PATH = "M3 11h18q-1 9-9 9t-9-9";

export function PlanMark({ kind, size = 23, color, testID }: { kind: string; size?: number; color: string; testID?: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      testID={testID}
    >
      <Path d={MARK_PATHS[kind] ?? MARK_PATHS.list!} fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
