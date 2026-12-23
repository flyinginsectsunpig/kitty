import { Halves } from "@/components/frame/Halves";
import { PlanDetail } from "@/components/plans/PlanDetail";
import { PlanList, PlanNotice, PlansIntro } from "@/components/plans/Plans";
import { StartPlan } from "@/components/plans/StartPlan";
import { detailBill } from "@/lib/bill-actions";
import { getLedger } from "@/lib/ledger";
import { detailList } from "@/lib/list-actions";
import { detailActions } from "@/lib/plan-actions";
import { allRows, localDay, memberNames, PLAN_MESSAGES, planDetailView, planHref, planQuery, readMyPlans, readPlanDetail, splitFeed, type PlanDetailView } from "@/lib/plan-feed";
import { readStartGroups } from "@/lib/start-plan";
import { currentUser } from "@/lib/user";

type Search = { plan?: string | string[]; start?: string | string[] };

/**
 * Every group's plans, for whoever's signed in: Start a plan, then Needs you then On track. `?plan=` opens one plan's
 * details in place of the list, at that address, with the way back to it. A plan opens only when it's one of theirs.
 * `?start=` has Kitty's cards out, with a group chosen when it's a group of theirs, as a group's Start a plan asks.
 */
export default async function PlansPage({ searchParams }: { searchParams: Promise<Search> }) {
  const ledger = await getLedger();
  const { plan, start } = await searchParams;
  // My groups only for the list, where the cards are: a plan's details don't deal them.
  const [user, read, groups] = await Promise.all([currentUser(), readMyPlans(ledger), plan === undefined ? readStartGroups(ledger) : null]);
  const today = localDay(new Date());
  const feed = read.ok ? splitFeed(allRows(read.plans, today)) : null;
  const planId = planQuery(plan);

  let body;
  if (groups !== null) {
    const cards = (
      <StartPlan groups={groups.ok ? groups.groups : null} preset={planQuery(start)} open={start !== undefined} today={today} from="plans" retryHref="/plans?start=1" />
    );
    body = <PlanList feed={feed} error={read.ok ? null : read.error} selected={null} retryHref="/plans" start={cards} />;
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
  // A pot's or bill's money actions, from the plan and its group just read: the server reads both again before any write.
  const actions = detailActions(mine.groupId, detail.detail, group, today);
  // A bill's claim, release, confirmed total and invoices, from the same reads: the server reads both again before any write.
  const bill = detailBill(mine.groupId, detail.detail, group);
  // A list's shopping, with its group's open budgets from the plans just read; the server reads them all again to check a shop.
  const budgets = read.plans.filter((p) => p.groupId.toLowerCase() === mine.groupId.toLowerCase()).map((p) => p.plan);
  const list = detailList(mine.groupId, detail.detail, group, budgets, today);
  return <PlanDetail view={view} {...BACK} board={`/groups/${encodeURIComponent(mine.groupId)}/planning?view=board`} group={inGroup} actions={actions} bill={bill} list={list} />;
}
