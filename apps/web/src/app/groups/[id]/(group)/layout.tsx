import type { ReactNode } from "react";
import { GroupScene } from "@/components/group/GroupScene";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";
import type { SceneData } from "@/lib/scene";
import { currentUser } from "@/lib/user";

/** The group's pages share the table: it's loaded here once, and stays while the tabs change. */
export default async function GroupLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ledger, group, me } = await loadGroup(id);
  const [balances, newest, groups, activity, user] = await Promise.all([
    ledger.GET("/groups/{groupId}/balances", { params: { path: { groupId: id } } }).then(unwrap),
    ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId: id }, query: { limit: 1 } } }).then(unwrap),
    ledger.GET("/groups").then(unwrap),
    ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: id }, query: { limit: 10 } } }).then(unwrap),
    currentUser(),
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
  };
  return (
    <GroupScene data={data} user={user}>
      {children}
    </GroupScene>
  );
}
