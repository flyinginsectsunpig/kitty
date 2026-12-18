import { randomUUID } from "node:crypto";
import { planning } from "@kitty/core";
import { loadGroup } from "@/lib/group-context";
import { PlanBoard } from "./PlanBoard";

export default async function PlanningPage({params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  const {ledger, group} = await loadGroup(id);
  const [plan, expenses] = await Promise.all([
    planning(ledger,id,randomUUID).read(),
    ledger.GET("/groups/{groupId}/expenses",{params:{path:{groupId:id},query:{limit:100}}}),
  ]);
  return <PlanBoard key={id} group={group} initial={plan} expenses={expenses.data?.items ?? []} />;
}
