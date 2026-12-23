import { randomUUID } from "node:crypto";
import { planning } from "@kitty/core";
import { PlanDetail, BackLink } from "@/components/plans/PlanDetail";
import { NewGroupPeople, PlanList, PlanNotice, PlanTools } from "@/components/plans/Plans";
import { StartPlan } from "@/components/plans/StartPlan";
import { detailBill } from "@/lib/bill-actions";
import { loadGroup } from "@/lib/group-context";
import { detailList } from "@/lib/list-actions";
import { detailActions } from "@/lib/plan-actions";
import { groupRows, localDay, memberNames, PLAN_MESSAGES, planDetailView, planHref, planQuery, readMyPlans, readPlanDetail, splitFeed } from "@/lib/plan-feed";
import { readStartGroups, type StartGroup } from "@/lib/start-plan";
import { PlanBoard, PlanDraftHandoff } from "./PlanBoard";

type Search = { plan?: string | string[]; view?: string | string[]; start?: string | string[]; fresh?: string | string[] };

/**
 * The group's Plans tab: Start a plan in this group, its plans, Needs you then On track, and `?plan=` one plan's details
 * in their place. `?start=` has Kitty's cards out (the fridge's Start a plan); `&fresh=1` on a plan just started with this
 * new group says where its people come in. The plan board and plan settings from before are `?view=board` and
 * `?view=settings`, as they were.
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
  const listing = search.plan === undefined;
  const [read, groups] = await Promise.all([readMyPlans(ledger), listing ? readStartGroups(ledger) : null]);
  const feed = read.ok ? splitFeed(groupRows(read.plans, group.id, today)) : null;

  if (!listing) {
    const planId = planQuery(search.plan);
    // Only the group this address is for: a group that came back as another is never read from.
    const sameGroup = group.id.toLowerCase() === id.toLowerCase();
    const detail = planId === null || !sameGroup ? null : await readPlanDetail(ledger, group.id, planId);
    if (detail === null || !detail.ok) return <PlanNotice message={detail?.error ?? PLAN_MESSAGES.missing} back={here} backLabel="Plans" />;
    const found = read.ok ? read.plans.filter((p) => p.plan.id.toLowerCase() === planId) : [];
    // When the ledger's lists put the plan in some other group, this group's tab shows nothing of it.
    if (found.some((p) => p.groupId !== group.id)) return <PlanNotice message={PLAN_MESSAGES.missing} back={here} backLabel="Plans" />;
    const listed = found.find((p) => p.groupId === group.id);
    const view = planDetailView(detail.detail, {
      groupId: group.id,
      groupName: group.name,
      needsYou: listed?.needsYou ?? false,
      names: memberNames(group.members),
      today,
      href: planHref.group(group.id, detail.detail.plan.id),
    });
    // A pot's or bill's money actions, from the plan and this group just read: the server reads both again before any write.
    const actions = detailActions(group.id, detail.detail, group, today);
    // A bill's claim, release, confirmed total and invoices, from the same reads: the server reads both again before any write.
    const bill = detailBill(group.id, detail.detail, group);
    // A list's shopping, with this group's open budgets from the plans just read; the server reads them all again to check a shop.
    const budgets = read.ok ? read.plans.filter((p) => p.groupId.toLowerCase() === group.id.toLowerCase()).map((p) => p.plan) : null;
    const list = detailList(group.id, detail.detail, group, budgets, today);
    const detailView = <PlanDetail key={view.planId} view={view} back={here} backLabel="Plans" board={`${here}?view=board`} actions={actions} bill={bill} list={list} />;
    if (search.fresh !== "1") return detailView;
    return (
      <div className="space-y-4">
        <NewGroupPeople groupId={group.id} groupName={group.name} />
        {detailView}
      </div>
    );
  }

  // This group is one of mine (it's loaded as me), so it can always be chosen, even when the list of them couldn't be read.
  const thisGroup: StartGroup = { id: group.id.toLowerCase(), name: group.name, currency: group.baseCurrency, kind: group.kind === "household" ? "household" : "casual" };
  const mine = groups?.ok ? groups.groups : [];
  const choices = mine.some((g) => g.id === thisGroup.id) ? mine : [thisGroup, ...mine];
  const cards = <StartPlan groups={choices} preset={thisGroup.id} open={search.start !== undefined} today={today} from="group" retryHref={`${here}?start=1`} />;
  return (
    <div className="space-y-6">
      <PlanDraftHandoff groupId={group.id} />
      <PlanList feed={feed} error={read.ok ? null : read.error} selected={null} empty={PLAN_MESSAGES.groupEmpty} retryHref={here} inGroup start={cards} />
      <PlanTools groupId={group.id} />
    </div>
  );
}
