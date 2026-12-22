import type { MyPlan } from "@kitty/core";
import { Link, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Button } from "../components/Button";
import { useGroup } from "../group/GroupContext";
import { PotBar } from "../plans/PlannerKitty";
import { cleanPlans, feedRow, localDay, percentOf, type FeedRow } from "../plans/planFeed";
import { PlanMark } from "../plans/PlanMark";
import { BudgetPeek, Picture } from "../plans/PlanMoments";
import { budgetMood, type BudgetMood } from "../plans/planMomentsModel";
import { feedMoney, type PlanFeed } from "../plans/PlansScreen";
import { keepWhole, setWidth, unbroken } from "../plans/planTextFit";
import { font, makeStyles, space, useColors } from "../theme";
import { HouseholdFridge, KIND } from "./HouseholdFridge";
import { LinkRow, ListCard, SectionTitle } from "./ListCard";

/** On the fridge, a household's plans go by kind in this order; each kind keeps the ledger's order. */
const FRIDGE = ["bill", "budget", "list", "pot"] as const;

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
      // Read out as shown: the title, then its kind, then the feed's own label after its title.
      const rest = row.label === row.title ? "" : row.label.slice(row.title.length + 2);
      const label = [row.title, KIND[row.kind] ?? "Plan", rest, spent && `${spent.percent}% spent`, row.needsYou && "needs you"].filter(Boolean).join(", ");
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
 * The group's own plans, from the Plans tab's feed: on the Overview, a household's on its fridge at the top (HouseholdFridge),
 * a casual group's as rows below the balances; on the group's plans page, first. Each has its kind's mark, as on Plans and
 * Home. Pressing one opens its details on the Plans tab, and Start a plan (the fridge's pill, or a row) deals Kitty's cards
 * there with this group chosen. Read only: the plans' history is Activity's Plans filter, and the group's type, coordinator
 * and reminders are its plan settings (`settings` false: already on that page).
 */
export function GroupPlans({ feed, online, settings = true }: { feed: PlanFeed; online: boolean; settings?: boolean }) {
  const styles = useStyles();
  const router = useRouter();
  const { group } = useGroup();
  const household = group.kind === "household";
  const today = localDay(new Date());
  const rows = useMemo(() => (feed.plans === null ? null : groupPlanRows(feed.plans, group.id, today)), [feed.plans, group.id, today]);
  const open = (r: GroupPlanRow) => router.navigate({ pathname: "/plans", params: { groupId: r.groupId, planId: r.planId } });

  const body = household ? (
    <HouseholdFridge
      rows={rows && fridgeOrder(rows)}
      failed={Boolean(feed.error) && !feed.loading}
      onReload={() => void feed.reload()}
      onOpen={open}
      groupId={group.id}
      groupName={group.name}
    />
  ) :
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
    ) : (
      <ListCard>
        {rows.map((r) => (
          <PlanLine key={r.key} row={r} onPress={() => open(r)} />
        ))}
      </ListCard>
    );

  // What the rows are from: the phone's copy without a connection, or the last good read when the ledger failed. Said
  // when it changes too, as a refresh fails or the phone goes offline under the rows.
  const staleText =
    rows !== null && feed.error ? `Plans may be out of date. ${feed.error}`
    : rows !== null && feed.savedAt !== null ? `Plans saved at ${hhmm(feed.savedAt)}, while offline`
    : null;
  const stale = staleText !== null && (
    <Text testID="group-plans-stale" accessibilityLiveRegion="polite" style={styles.muted}>
      {staleText}
    </Text>
  );

  // Activity and the settings read the ledger: offline, only what works from the phone's copy is offered. A household
  // starts a plan from its fridge's pill.
  const links = (
    <ListCard>
      {!household && (
        <Link href={{ pathname: "/plans", params: { start: group.id } }} asChild>
          <LinkRow title="Start a plan" under={`A pot, budget, bill or list in ${group.name}`} />
        </Link>
      )}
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

/** A plan's mark, with a budget's Kitty over its tin when it's at 90% or over. A picture: the row's label says it. */
function Mark({ row }: { row: GroupPlanRow }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Picture testID="plan-line-mark" style={styles.mark}>
      <PlanMark kind={row.kind} size={20} color={row.needsYou ? c.brand700 : c.owed} />
      {row.mood && <BudgetPeek mood={row.mood} />}
    </Picture>
  );
}

const LINE_PAD = 14;
const MARK = 34;
const SMALL = 13;

/**
 * One plan in a casual group's list: what it is on the left, the figure on the right, a bar under both when it has one.
 * When the figure won't fit on the right whole (a long amount, a narrow phone, large text), it goes under the title instead,
 * so no digits split and the title keeps its room. Measured, so it follows the phone turning or its text size changing.
 */
function PlanLine({ row, onPress }: { row: GroupPlanRow; onPress: () => void }) {
  const styles = useStyles();
  const screenSize = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const under = [KIND[row.kind] ?? "Plan", row.needsYou ? "Needs you" : null].filter(Boolean).join(" · ");
  const scale = Math.max(1, screenSize.fontScale);
  // Right of the mark. Until the row is measured, the page's width less its padding and the card's border.
  const words = (measured || Math.max(0, screenSize.width - 2 * space.lg - 2)) - 2 * LINE_PAD - MARK - space.md;
  const amount = row.amount === null ? 0 : setWidth(row.amount, font.base) * scale;
  const figureWidth = Math.max(amount, row.note === null ? 0 : unbroken(row.note, SMALL) * scale);
  const beside = figureWidth + space.md <= words * 0.45 && unbroken(row.title, font.base) * scale <= words - figureWidth - space.md;
  const figure = (row.amount !== null || row.note !== null) && (
    <View testID="plan-figure" style={beside ? styles.end : styles.below}>
      {row.amount !== null && (
        <Text style={styles.amount} {...keepWhole(amount <= words)}>
          {row.amount}
        </Text>
      )}
      {row.note !== null && <Text style={styles.small}>{row.note}</Text>}
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint="Opens it on Plans"
      onPress={onPress}
      onLayout={(e: LayoutChangeEvent) => setMeasured(Math.round(e.nativeEvent.layout.width))}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <View style={[styles.lineTop, !beside && styles.stacked]}>
        <Mark row={row} />
        <View testID="plan-words" style={styles.grow}>
          <Text style={styles.title}>{row.title}</Text>
          <Text style={styles.small}>{under}</Text>
          {!beside && figure}
        </View>
        {beside && figure}
      </View>
      {row.bar !== null && (
        <Picture>
          <PotBar fraction={row.bar.fraction} pencil={null} timing={null} />
        </Picture>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, padding: space.md, gap: space.md },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  state: { paddingVertical: space.sm, gap: space.sm },
  muted: { fontSize: font.sm, color: c.muted },
  mark: { width: MARK, height: MARK, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.card },
  line: { paddingVertical: space.md, paddingHorizontal: LINE_PAD, minHeight: 64, gap: space.sm, justifyContent: "center" },
  lineTop: { flexDirection: "row", alignItems: "center", gap: space.md },
  stacked: { alignItems: "flex-start" },
  grow: { flex: 1, gap: 2 },
  end: { alignItems: "flex-end", gap: 2, flexShrink: 1, maxWidth: "45%" },
  below: { alignItems: "flex-start", gap: 2, marginTop: space.xs },
  pressed: { backgroundColor: c.brand50 },
  title: { fontSize: font.base, fontWeight: "600", color: c.text },
  amount: { fontSize: font.base, fontWeight: "700", color: c.text },
  small: { fontSize: SMALL, color: c.muted },
}));
