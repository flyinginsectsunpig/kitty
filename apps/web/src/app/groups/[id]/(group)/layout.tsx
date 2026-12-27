import type { ReactNode } from "react";
import { GroupScene } from "@/components/group/GroupScene";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import { fridgeOrder, groupRows, localDay, readMyPlans } from "@/lib/plan-feed";
import type { SceneData } from "@/lib/scene";
import { currentUser } from "@/lib/user";

/** The group's pages share the table: it's loaded here once, and stays while the tabs change. A household's fridge too. */
export default async function GroupLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ledger, group, me } = await loadGroup(id);
  const household = group.kind === "household";
  const [balances, newest, groups, activity, user, plans] = await Promise.all([
    ledger.GET("/groups/{groupId}/balances", { params: { path: { groupId: id } } }).then(unwrap),
    ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId: id }, query: { limit: 1 } } }).then(unwrap),
    ledger.GET("/groups").then(unwrap),
    ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: id }, query: { limit: 10 } } }).then(unwrap),
    currentUser(),
    // Only a household has a fridge; its plans failing to load never stops the group's pages.
    household ? readMyPlans(ledger) : null,
  ]);
  const userId = me.userId;
  if (!userId) throw new Error("The signed-in member has no user.");
  const data: SceneData = {
    group,
    meId: me.id,
    meUserId: userId,
    balances,
    hasExpenses: newest.items.length > 0,
    groups,
    newestActivity: activity.map((a) => a.id),
    fridge: plans === null ? null : plans.ok ? { rows: fridgeOrder(groupRows(plans.plans, group.id, localDay(new Date()))), error: null } : { rows: null, error: plans.error },
  };
  // A scene of its own for each group, so nothing of one household's fridge or table carries over to the next.
  return (
    <GroupScene key={group.id} data={data} user={user}>
      {children}
    </GroupScene>
  );
}
