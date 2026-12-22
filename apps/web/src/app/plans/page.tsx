import { Halves } from "@/components/frame/Halves";
import { PlanDetail } from "@/components/plans/PlanDetail";
import { PlanList, PlanNotice, PlansIntro } from "@/components/plans/Plans";
import { getLedger } from "@/lib/ledger";
import { allRows, localDay, memberNames, PLAN_MESSAGES, planDetailView, planHref, planQuery, readMyPlans, readPlanDetail, splitFeed, type PlanDetailView } from "@/lib/plan-feed";
import { currentUser } from "@/lib/user";

/**
 * Every group's plans, for whoever's signed in: Needs you then On track. `?plan=` opens one plan's details in place of
 * the list, at that address, with the way back to it. A plan opens only when it's one of theirs.
 */
export default async function PlansPage({ searchParams }: { searchParams: Promise<{ plan?: string | string[] }> }) {
  const ledger = await getLedger();
  const [{ plan }, user, read] = await Promise.all([searchParams, currentUser(), readMyPlans(ledger)]);
  const today = localDay(new Date());
  const feed = read.ok ? splitFeed(allRows(read.plans, today)) : null;
  const planId = planQuery(plan);

  let body;
  if (plan === undefined) {
    body = <PlanList feed={feed} error={read.ok ? null : read.error} selected={null} retryHref="/plans" />;
  } else {
    body = await detailFor(planId, read, today, ledger);
  }

  return (
    <Halves colour="sky" user={user} title="Plans" back={plan === undefined ? "/groups" : "/plans"} left={<PlansIntro feed={feed} />}>
      {body}
    </Halves>
  );
}

const BACK = { back: "/plans", backLabel: "All plans" };

/** The details of a plan in the caller's own plans, or why they can't be shown. */
async function detailFor(planId: string | null, read: Awaited<ReturnType<typeof readMyPlans>>, today: string, ledger: Awaited<ReturnType<typeof getLedger>>) {
  if (!read.ok) return <PlanNotice message={read.error} {...BACK} />;
  // Only a plan the ledger lists as the caller's is read: an ID from anywhere else is just not there.
  const mine = planId === null ? undefined : read.plans.find((p) => p.plan.id.toLowerCase() === planId);
  if (!mine) return <PlanNotice message={PLAN_MESSAGES.missing} {...BACK} />;

  const [detail, group] = await Promise.all([
    readPlanDetail(ledger, mine.groupId, mine.plan.id),
    ledger.GET("/groups/{groupId}", { params: { path: { groupId: mine.groupId } } }).then((r) => r.data ?? null, () => null),
  ]);
  if (!detail.ok) return <PlanNotice message={detail.error} {...BACK} />;
  // Its people are named only from its own group: a group that didn't come back, or came back as another, shows nothing.
  if (!group || group.id.toLowerCase() !== mine.groupId.toLowerCase()) return <PlanNotice message={PLAN_MESSAGES.detailFailed} {...BACK} />;

  const view: PlanDetailView = planDetailView(detail.detail, {
    groupId: mine.groupId,
    groupName: mine.groupName,
    needsYou: mine.needsYou,
    names: memberNames(group.members),
    today,
    href: planHref.all(mine.plan.id),
  });
  const inGroup = planHref.group(mine.groupId, mine.plan.id);
  return <PlanDetail view={view} {...BACK} board={`/groups/${encodeURIComponent(mine.groupId)}/planning?view=board`} group={inGroup} />;
}
