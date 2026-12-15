import type { BalancesDto, GroupDto, GroupSummaryDto } from "@kitty/api-client";

/** What the group's pages are drawn from: the layout loads it, and the table and the middle show it. */
export type SceneData = {
  group: GroupDto;
  meId: string;
  meUserId: string;
  balances: BalancesDto;
  hasExpenses: boolean;
  groups: GroupSummaryDto[];
  /** The ids of the newest steps in Activity, for telling what's new. */
  newestActivity: string[];
};
