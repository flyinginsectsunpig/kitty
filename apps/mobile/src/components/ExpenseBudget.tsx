import type { LedgerProblem } from "@kitty/api-client";
import { planResources, type PlanResource, type PlanResourceDetail, type PlanResourceList } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text } from "react-native";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import {
  BUDGET_MESSAGES,
  budgetFields,
  budgetLabel,
  budgetMonth,
  budgetOf,
  budgetProblem,
  budgetsFor,
  isTagRefusal,
  KEEP,
  resultingTag,
  type BudgetChoice,
  type BudgetOption,
  type CurrentTag,
} from "../plans/expenseBudget";
import { font, makeStyles, space } from "../theme";
import { Chips } from "./Chips";
import { OptionRow } from "./OptionRow";
import { TextLink } from "./TextLink";

/** Where the expense form reads budgets from: this group's plans, and the saved expense's tag (null: none, or a new expense). */
export type BudgetSource = {
  groupId: string;
  planId: string | null;
  online: boolean;
  list(month: string): Promise<PlanResourceList>;
  get(planId: string): Promise<PlanResourceDetail>;
};

/** This group's budgets through the typed plan routes; reads only, nothing is written here. */
export function useBudgetSource(groupId: string, planId: string | null): BudgetSource {
  const ledger = useLedger();
  const { online } = useOffline();
  return useMemo(() => {
    const plans = planResources(ledger, groupId, randomUUID);
    return { groupId, planId, online, list: (month) => plans.list(month), get: (id) => plans.get(id) };
  }, [ledger, groupId, planId, online]);
}

type Budgets = { month: string; state: "loading" | "offline" | "failed" } | { month: string; state: "ready"; plans: PlanResource[] };

/**
 * The budget a one-off expense counts against, while the form is open. `active` is false for a repeating schedule, which
 * never takes one: nothing is read and the body keeps the ledger's default.
 */
export function useBudgetTag(source: BudgetSource | undefined, date: string, active: boolean) {
  const groupId = source?.groupId ?? "";
  const planId = source?.planId ?? null;
  const online = source?.online ?? false;
  const list = source?.list;
  const get = source?.get;
  const [choice, setChoice] = useState<BudgetChoice>(KEEP);
  const [current, setCurrent] = useState<CurrentTag | null>(planId ? { id: planId, read: "loading" } : null);
  const [budgets, setBudgets] = useState<Budgets | null>(null);
  const [refusedId, setRefusedId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const month = source && active ? budgetMonth(date) : null;

  // The saved tag, read from this group only: another group's, a deleted one or no answer all stay "unavailable" and kept.
  useEffect(() => {
    if (!planId || !get) return setCurrent(null);
    if (!online) return setCurrent({ id: planId, read: "unavailable" });
    let live = true;
    get(planId).then(
      (detail) => {
        if (!live) return;
        const budget = detail.plan.id === planId ? budgetOf(detail.plan, groupId) : null;
        setCurrent(budget ? { id: planId, read: detail.plan.closed ? "closed" : "open", budget } : { id: planId, read: "unavailable" });
      },
      () => live && setCurrent({ id: planId, read: "unavailable" }),
    );
    return () => {
      live = false;
    };
  }, [planId, groupId, online, get, attempt]);

  // The budgets shown in the expense's month; a later answer for another month never lands on this one.
  useEffect(() => {
    if (!list || month === null) return setBudgets(null);
    if (!online) return setBudgets({ month, state: "offline" });
    let live = true;
    setBudgets({ month, state: "loading" });
    list(month).then(
      (reply) => live && setBudgets({ month, state: "ready", plans: reply.plans }),
      () => live && setBudgets({ month, state: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [list, month, online, attempt]);

  // Only this month's answer counts: until it comes, the month is still loading.
  const shownBudgets: Budgets | null = month === null ? null : budgets?.month === month ? budgets : { month, state: "loading" };
  const options = useMemo(
    () => (shownBudgets?.state === "ready" ? budgetsFor(shownBudgets.plans, groupId, date) : []),
    [shownBudgets, groupId, date],
  );

  /** After a save the ledger refused: whether it was the tag, and then what to tell the person. Budgets are read again. */
  const refuse = useCallback(
    (error: unknown): string | null => {
      if (!isTagRefusal((error as LedgerProblem | undefined)?.code)) return null;
      setRefusedId(resultingTag(choice, current));
      setAttempt((n) => n + 1);
      return choice.kind === "set" ? BUDGET_MESSAGES.refused : BUDGET_MESSAGES.keptRefused;
    },
    [choice, current],
  );

  return {
    active: !!source && active,
    choice,
    choose: setChoice,
    current,
    budgets: shownBudgets,
    options,
    retry: () => setAttempt((n) => n + 1),
    refuse,
    fields: budgetFields(choice, current),
    problem: source && active ? budgetProblem({ choice, current, date, groupId, refusedId }) : null,
  };
}

export type BudgetTag = ReturnType<typeof useBudgetTag>;

const KEEP_KEY = "keep";
const CLEAR_KEY = "clear";

/** Whether the form has a Budget row: not with nothing to offer, keep or change, nor for a schedule unless one was picked. */
export function hasBudgetRow(tag: BudgetTag): boolean {
  if (!tag.active) return tag.choice.kind === "set";
  return !(tag.current === null && tag.choice.kind === "keep" && tag.budgets?.state === "ready" && tag.options.length === 0);
}

/** The Budget row of the form: what the expense will count against, and the choices in place below it. */
export function BudgetRow({ tag, open, onToggle }: { tag: BudgetTag; open: boolean; onToggle: () => void }) {
  const styles = useStyles();
  const { choice, current, budgets, options } = tag;
  if (!tag.active) {
    // A schedule never takes a tag: say so if one was picked before Repeat was set, rather than drop it unseen.
    return choice.kind === "set" ? (
      <Text style={[styles.note, styles.alone]}>{`Repeating expenses aren't counted against a budget, so ${choice.budget.title} won't be used.`}</Text>
    ) : null;
  }

  // The current tag is its own "keep" choice; a picked budget that no longer fits stays listed, so it's changed, not lost.
  const offered: BudgetOption[] = options.filter((b) => b.id !== current?.id);
  if (choice.kind === "set" && choice.budget.id !== current?.id && !offered.some((b) => b.id === choice.budget.id)) offered.push(choice.budget);
  const saved = current !== null && (current.read === "open" || current.read === "closed") ? current.budget : null;
  const keepName = current === null ? "No budget" : saved ? `Keep ${saved.title}` : "Keep its budget";
  const keys = [KEEP_KEY, ...offered.map((b) => b.id), ...(current === null ? [] : [CLEAR_KEY])];
  const value = choice.kind === "set" ? (choice.budget.id === current?.id ? KEEP_KEY : choice.budget.id) : choice.kind === "clear" ? CLEAR_KEY : KEEP_KEY;
  const render = (key: string) =>
    key === KEEP_KEY ? keepName : key === CLEAR_KEY ? "Remove from budget" : budgetLabel(offered.find((b) => b.id === key)!);

  const shown =
    choice.kind === "set" ? choice.budget.title
      : choice.kind === "clear" || current === null ? "None"
      : saved ? saved.title
      : current.read === "loading" ? "Checking…"
      : "Unchanged";
  const keeps = current === null ? "" : " Its budget stays as it is.";
  const status =
    current?.read === "unavailable" && choice.kind === "keep" ? "Couldn't check its budget, so it stays as it is."
      : saved && current?.read === "closed" ? `${saved.title} was closed.`
      : null;

  return (
    <OptionRow icon="limit" label="Budget" value={shown} open={open} onPress={onToggle}>
      {status && <Text style={styles.note}>{status}</Text>}
      {open && (
        <>
          {budgets?.state === "loading" && <Text style={styles.note}>Getting this month's budgets…</Text>}
          {budgets?.state === "offline" && <Text style={styles.note}>{`Choosing a budget needs a connection.${keeps}`}</Text>}
          {budgets?.state === "failed" && (
            <>
              <Text style={styles.note}>{`Couldn't get the budgets.${keeps}`}</Text>
              <TextLink title="Try again" onPress={tag.retry} />
            </>
          )}
          {budgets?.state === "ready" && options.length === 0 && <Text style={styles.note}>No open budgets cover this date.</Text>}
          <Chips bare label="Budget" options={keys} value={value} render={render}
            onChange={(key) => {
              const picked = offered.find((b) => b.id === key);
              tag.choose(key === CLEAR_KEY ? { kind: "clear" } : picked ? { kind: "set", budget: picked } : KEEP);
              onToggle();
            }} />
        </>
      )}
    </OptionRow>
  );
}

const useStyles = makeStyles((c) => ({
  note: { fontSize: font.sm, color: c.muted },
  alone: { paddingHorizontal: 14, paddingVertical: space.md },
}));
