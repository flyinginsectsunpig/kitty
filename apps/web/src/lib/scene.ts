import type { BalancesDto, GroupDto, GroupSummaryDto } from "@kitty/api-client";
import type { Note } from "./moments";
import type { PlanRow } from "./plan-feed";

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
  /** A household's plans for its fridge, in fridge order, or why they couldn't be read; null for any other group. */
  fridge?: { rows: PlanRow[] | null; error: string | null } | null;
};

/** Whether a path is the group's Plans tab, its details and old tools included. */
export function onPlans(pathname: string, groupId: string): boolean {
  const rest = pathname.slice(`/groups/${groupId}`.length);
  return pathname.startsWith(`/groups/${groupId}/`) && (rest === "/planning" || rest.startsWith("/planning/"));
}

/** Whether the left half is the fridge in place of the table: on a household's Plans tab, once its plans were asked for. */
export function showsFridge(data: Pick<SceneData, "group" | "fridge">, pathname: string): boolean {
  return data.group.kind === "household" && data.fridge != null && onPlans(pathname, data.group.id);
}

/**
 * What the table shows is `shown`, which can be older than `latest` while a save is on its way or a moment plays, so a new balance never
 * shows before the cat has dealt it. Whatever ends that, `latest` is what's shown.
 */
export type SceneState = { shown: SceneData; latest: SceneData; holds: number; playing: Note | null };

export type SceneEvent =
  | { type: "data"; data: SceneData }
  | { type: "hold" }
  | { type: "release" }
  | { type: "play"; note: Note }
  | { type: "done" };

export function sceneReducer(s: SceneState, e: SceneEvent): SceneState {
  switch (e.type) {
    case "data":
      // Another group's figures never wait behind this one's save or moment: its table, fridge and title show at once.
      if (e.data.group.id !== s.latest.group.id) return { shown: e.data, latest: e.data, holds: 0, playing: null };
      return s.holds === 0 && !s.playing ? { ...s, shown: e.data, latest: e.data } : { ...s, latest: e.data };
    case "hold":
      return { ...s, holds: s.holds + 1 };
    case "release": {
      const holds = Math.max(0, s.holds - 1);
      return holds === 0 && !s.playing ? { ...s, holds, shown: s.latest } : { ...s, holds };
    }
    // A moment that's already playing is ended on its final state before the next begins.
    case "play":
      return { ...s, playing: e.note, shown: s.playing ? s.latest : s.shown };
    case "done":
      return { ...s, playing: null, shown: s.latest };
  }
}
