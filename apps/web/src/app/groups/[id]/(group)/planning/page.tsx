import { randomUUID } from "node:crypto";
import { planning } from "@kitty/core";
import { PlanDetail, BackLink } from "@/components/plans/PlanDetail";
import { PlanList, PlanNotice, PlanTools } from "@/components/plans/Plans";
import { loadGroup } from "@/lib/group-context";
import { groupRows, localDay, memberNames, PLAN_MESSAGES, planDetailView, planHref, planQuery, readMyPlans, readPlanDetail, splitFeed } from "@/lib/plan-feed";
import { PlanBoard, PlanDraftHandoff } from "./PlanBoard";

type Search = { plan?: string | string[]; view?: string | string[] };

/**
 * The group's Plans tab: its plans, Needs you then On track, and `?plan=` one plan's details in their place. The plan
 * board and plan settings from before are `?view=board` and `?view=settings`, as they were.
 */
export default async function PlanningPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const { ledger, group } = await loadGroup(id);
  const here = `/groups/${encodeURIComponent(group.id)}/planning`;

  if (search.view === "board" || search.view === "settings") {
    const [plan, expenses] = await Promise.all([
      planning(ledger, id, randomUUID).read(),
      ledger.GET("/groups/{groupId}/expenses", { params: { path: { groupId: id }, query: { limit: 100 } } }),
    ]);
    return (
      <div className="space-y-4">
        <BackLink href={here} label="Plans" />
        <PlanBoard key={`${id}:${search.view}`} group={group} initial={plan} expenses={expenses.data?.items ?? []} initialTab={search.view === "settings" ? "settings" : "bill"} />
      </div>
    );
  }

  const today = localDay(new Date());
  const read = await readMyPlans(ledger);
  const feed = read.ok ? splitFeed(groupRows(read.plans, group.id, today)) : null;

  if (search.plan !== undefined) {
    const planId = planQuery(search.plan);
    const detail = planId === null ? null : await readPlanDetail(ledger, group.id, planId);
    if (detail === null || !detail.ok) return <PlanNotice message={detail?.error ?? PLAN_MESSAGES.missing} back={here} backLabel="Plans" />;
    const listed = read.ok ? read.plans.find((p) => p.groupId === group.id && p.plan.id.toLowerCase() === planId) : undefined;
    const view = planDetailView(detail.detail, {
      groupId: group.id,
      groupName: group.name,
      needsYou: listed?.needsYou ?? false,
      names: memberNames(group.members),
      today,
      href: planHref.group(group.id, detail.detail.plan.id),
    });
    return <PlanDetail key={view.planId} view={view} back={here} backLabel="Plans" board={`${here}?view=board`} />;
  }

  return (
    <div className="space-y-6">
      <PlanDraftHandoff groupId={group.id} />
      <PlanList feed={feed} error={read.ok ? null : read.error} selected={null} empty={PLAN_MESSAGES.groupEmpty} retryHref={here} inGroup />
      <PlanTools groupId={group.id} />
    </div>
  );
}
