import type { MyPlan } from "@kitty/core";
import { Link, useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { Button } from "../components/Button";
import { useGroup } from "../group/GroupContext";
import { PotBar } from "../plans/PlannerKitty";
import { cleanPlans, feedRow, localDay, percentOf, type FeedRow } from "../plans/planFeed";
import { PlanMark } from "../plans/PlanMark";
import { BudgetPeek, FridgeKitty, FridgeMagnet } from "../plans/PlanMoments";
import { budgetMood, type BudgetMood } from "../plans/planMomentsModel";
import { feedMoney, type PlanFeed } from "../plans/PlansScreen";
import { font, makeStyles, radius, space, useColors } from "../theme";
import { LinkRow, ListCard, SectionTitle } from "./ListCard";

/** On the fridge, a household's plans go by kind in this order; each kind keeps the ledger's order. */
const FRIDGE = ["bill", "budget", "list", "pot"] as const;
const KIND: Record<string, string> = { bill: "Bill", budget: "Budget", list: "List", pot: "Pot" };

export type GroupPlanRow = FeedRow & {
  /** How full a pot is or how much of a budget is spent, from the ledger's own figures; null when there's no target. */
  bar: { fraction: number; percent: number } | null;
  /** A budget's Kitty over its tin at 90% spent or over, as on Plans. */
  mood: BudgetMood | null;
};

/** This group's open plans from the account's feed (/me/plans), in the ledger's order. Another group's never get in. */
export function groupPlanRows(plans: readonly MyPlan[], groupId: string, today: string): GroupPlanRow[] {
  return cleanPlans(plans)
    .filter((p) => p.groupId === groupId)
    .map((p) => {
      const row = feedRow(p, { money: feedMoney, today });
      const target = p.plan.targetMinor;
      const spent = p.plan.kind === "budget" && Number.isSafeInteger(target) && target! > 0
        ? { fraction: Math.min(1, Math.max(0, p.plan.usedMinor / target!)), percent: percentOf(p.plan.usedMinor, target!) }
        : null;
      const label = [row.label, spent && `${spent.percent}% spent`, row.needsYou && "needs you"].filter(Boolean).join(", ");
      return { ...row, bar: spent ?? row.progress, label, mood: budgetMood(p.plan) };
    });
}

/** A household's plans in fridge order: bills, budgets, lists, then pots. */
export const fridgeOrder = (rows: readonly GroupPlanRow[]) =>
  [...FRIDGE.flatMap((k) => rows.filter((r) => r.kind === k)), ...rows.filter((r) => !(FRIDGE as readonly string[]).includes(r.kind))];

const hhmm = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/**
 * The group's own plans, from the Plans tab's feed: on the Overview, a household's as a compact fridge at the top, a casual
 * group's as rows below the balances; on the group's plans page, first. Each has its kind's mark, as on Plans and Home;
 * the fridge holds each up with a magnet, with the planner sitting on top. Pressing one opens its details on the Plans tab,
 * and Start a plan deals Kitty's cards there with this group chosen. Read only: the plans' history is Activity's Plans
 * filter, and the group's type, coordinator and reminders are its plan settings (`settings` false: already on that page).
 */
export function GroupPlans({ feed, online, settings = true }: { feed: PlanFeed; online: boolean; settings?: boolean }) {
  const styles = useStyles();
  const router = useRouter();
  const { group } = useGroup();
  const household = group.kind === "household";
  const today = localDay(new Date());
  const rows = useMemo(() => (feed.plans === null ? null : groupPlanRows(feed.plans, group.id, today)), [feed.plans, group.id, today]);
  const open = (r: GroupPlanRow) => router.navigate({ pathname: "/plans", params: { groupId: r.groupId, planId: r.planId } });

  const body =
    rows === null ? (
      feed.error && !feed.loading ? (
        <View style={styles.state}>
          <Text style={styles.muted}>Couldn't load this group's plans.</Text>
          <Button title="Reload plans" variant="secondary" onPress={() => void feed.reload()} />
        </View>
      ) : (
        <View style={styles.state}>
          <ActivityIndicator accessibilityLabel="Loading this group's plans" />
        </View>
      )
    ) : rows.length === 0 ? (
      <Text style={[styles.muted, styles.state]}>No open plans in this group yet.</Text>
    ) : household ? (
      <View>
        <FridgeKitty />
        <View style={styles.fridge}>
          {fridgeOrder(rows).map((r) => (
            <Magnet key={r.key} row={r} onPress={() => open(r)} />
          ))}
        </View>
      </View>
    ) : (
      <ListCard>
        {rows.map((r) => (
          <PlanLine key={r.key} row={r} onPress={() => open(r)} />
        ))}
      </ListCard>
    );

  // What the rows are from: the phone's copy without a connection, or the last good read when the ledger failed.
  const stale =
    rows !== null && feed.error ? <Text style={styles.muted}>{`Plans may be out of date. ${feed.error}`}</Text>
    : rows !== null && feed.savedAt !== null ? <Text style={styles.muted}>{`Plans saved at ${hhmm(feed.savedAt)}, while offline`}</Text>
    : null;

  // Activity and the settings read the ledger: offline, only what works from the phone's copy is offered.
  const links = (
    <ListCard>
      <Link href={{ pathname: "/plans", params: { start: group.id } }} asChild>
        <LinkRow title="Start a plan" under={`A pot, budget, bill or list in ${group.name}`} />
      </Link>
      {online && (
        <Link href={{ pathname: "/groups/[id]/activity", params: { id: group.id, show: "plans" } }} asChild>
          <LinkRow title="Plans history" under="Everything recorded on this group's plans" />
        </Link>
      )}
      {online && settings && (
        <Link href={`/groups/${group.id}/planning`} asChild>
          <LinkRow title="Plan settings" under="Group type, coordinator and reminders" />
        </Link>
      )}
      <Link href="/plans" asChild>
        <LinkRow title="All plans" under="Every group's plans" />
      </Link>
    </ListCard>
  );

  if (household) {
    return (
      <View testID="group-plans" style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>
          Our household
        </Text>
        {stale}
        {body}
        {links}
      </View>
    );
  }
  return (
    <View testID="group-plans" style={styles.section}>
      <SectionTitle>Plans</SectionTitle>
      {stale}
      {body}
      {links}
    </View>
  );
}

/** A plan's mark, with a budget's Kitty over its tin when it's at 90% or over. */
function Mark({ row }: { row: GroupPlanRow }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.mark}>
      <PlanMark kind={row.kind} size={20} color={row.needsYou ? c.brand700 : c.owed} />
      {row.mood && <BudgetPeek mood={row.mood} />}
    </View>
  );
}

/** One plan on the household fridge, held up by a magnet: its kind, title, the figure that matters, and a bar when it has a target. */
function Magnet({ row, onPress }: { row: GroupPlanRow; onPress: () => void }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint="Opens it on Plans"
      onPress={onPress}
      style={({ pressed }) => [styles.magnet, { backgroundColor: row.needsYou ? c.brand50 : c.inset }, pressed && styles.pressed]}
    >
      <FridgeMagnet kind={row.kind} />
      <View style={styles.kindRow}>
        <Mark row={row} />
        <Text style={[styles.kind, row.needsYou && { color: c.brand700 }]}>{row.needsYou ? `${KIND[row.kind] ?? "Plan"} · Needs you` : (KIND[row.kind] ?? "Plan")}</Text>
      </View>
      <Text style={styles.title} numberOfLines={2}>
        {row.title}
      </Text>
      {row.amount !== null && <Text style={styles.amount}>{row.amount}</Text>}
      {row.note !== null && <Text style={styles.small}>{row.note}</Text>}
      {row.bar !== null && <PotBar fraction={row.bar.fraction} pencil={null} timing={null} />}
    </Pressable>
  );
}

/** One plan in a casual group's list: what it is on the left, the figure on the right, a bar under both when it has one. */
function PlanLine({ row, onPress }: { row: GroupPlanRow; onPress: () => void }) {
  const styles = useStyles();
  const under = [KIND[row.kind] ?? "Plan", row.needsYou ? "Needs you" : null].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint="Opens it on Plans"
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <View style={styles.lineTop}>
        <Mark row={row} />
        <View style={styles.grow}>
          <Text style={styles.title}>{row.title}</Text>
          <Text style={styles.small}>{under}</Text>
        </View>
        <View style={styles.end}>
          {row.amount !== null && <Text style={styles.amount}>{row.amount}</Text>}
          {row.note !== null && <Text style={styles.small}>{row.note}</Text>}
        </View>
      </View>
      {row.bar !== null && <PotBar fraction={row.bar.fraction} pencil={null} timing={null} />}
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, padding: space.md, gap: space.md },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  state: { paddingVertical: space.sm, gap: space.sm },
  muted: { fontSize: font.sm, color: c.muted },
  // Two across where they fit; one each on a narrow screen or with large text.
  fridge: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  magnet: { flexGrow: 1, flexBasis: "45%", minWidth: 140, minHeight: 44, borderRadius: radius.field, padding: space.md, gap: 2 },
  kind: { flexShrink: 1, fontSize: 12, fontWeight: "600", color: c.muted, textTransform: "uppercase", letterSpacing: 0.4 },
  kindRow: { flexDirection: "row", alignItems: "center", gap: space.xs, marginTop: space.xs },
  mark: { width: 34, height: 34, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.card },
  line: { paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64, gap: space.sm, justifyContent: "center" },
  lineTop: { flexDirection: "row", alignItems: "center", gap: space.md },
  grow: { flex: 1, gap: 2 },
  end: { alignItems: "flex-end", gap: 2, flexShrink: 1, maxWidth: "45%" },
  pressed: { backgroundColor: c.brand50 },
  title: { fontSize: font.base, fontWeight: "600", color: c.text },
  amount: { fontSize: font.base, fontWeight: "700", color: c.text },
  small: { fontSize: 13, color: c.muted },
}));
