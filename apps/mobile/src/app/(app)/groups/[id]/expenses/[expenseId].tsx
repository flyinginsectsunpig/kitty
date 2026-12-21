import { Documents } from "../../../../../groups/Documents";
import type { ExpenseDto, ExpenseWriteDto } from "@kitty/api-client";
import { editExpenseForm, errorMessage, isUuid } from "@kitty/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, type ReactNode } from "react";
import { Alert, Text } from "react-native";
import { Button } from "../../../../../components/Button";
import { ErrorBanner } from "../../../../../components/ErrorBanner";
import { useBudgetSource } from "../../../../../components/ExpenseBudget";
import { ExpenseForm } from "../../../../../components/ExpenseForm";
import { FormPage } from "../../../../../components/FormPage";
import { Card, LoadState } from "../../../../../components/Screen";
import { useGroup } from "../../../../../group/GroupContext";
import { formPeople } from "../../../../../group/people";
import { useCloseForm } from "../../../../../group/useCloseForm";
import { useAction } from "../../../../../hooks/useAction";
import { useFetchRate } from "../../../../../hooks/useFetchRate";
import { useLoad } from "../../../../../hooks/useLoad";
import { useLedger } from "../../../../../ledger";
import { font, makeStyles } from "../../../../../theme";

const TITLE = "Edit expense";

export default function EditExpenseScreen() {
  const styles = useStyles();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  if (!isUuid(expenseId))
    return (
      <Plain>
        <Text style={styles.muted}>{errorMessage("not_found")}</Text>
      </Plain>
    );
  return <Loaded expenseId={expenseId} />;
}

/** The top on its own, for everything that isn't the form. */
function Plain({ children }: { children: ReactNode }) {
  const { group } = useGroup();
  return (
    <FormPage group={group} title={TITLE} onClose={useCloseForm()}>
      {children}
    </FormPage>
  );
}

function Loaded({ expenseId }: { expenseId: string }) {
  const ledger = useLedger();
  const { group } = useGroup();
  const path = { params: { path: { groupId: group.id, expenseId } } };
  const expense = useLoad(() => ledger.GET("/groups/{groupId}/expenses/{expenseId}", path), [ledger, group.id, expenseId]);
  if (expense.data !== null && !expense.notFound) return <Editor expense={expense.data} />;
  return (
    <Plain>
      <LoadState state={expense}>{() => null}</LoadState>
    </Plain>
  );
}

function Editor({ expense }: { expense: ExpenseDto }) {
  const styles = useStyles();
  const ledger = useLedger();
  const router = useRouter();
  const { group, me } = useGroup();
  const close = useCloseForm();
  const back = () => router.dismissTo(`/groups/${group.id}`);
  const fetchRate = useFetchRate(group.id);
  // Its budget as saved: kept unless it's changed or removed on purpose.
  const budget = useBudgetSource(group.id, expense.planId ?? null);
  const path ={ params: { path: { groupId: group.id, expenseId: expense.id } } };

  const save = useCallback(
    (body: ExpenseWriteDto, key: string) => ledger.PUT("/groups/{groupId}/expenses/{expenseId}", { ...path, body, headers: { "Idempotency-Key": key } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ledger, group.id, expense.id],
  );
  const remove = useAction(
    useCallback(
      (key: string) => ledger.DELETE("/groups/{groupId}/expenses/{expenseId}", { ...path, headers: { "Idempotency-Key": key } }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [ledger, group.id, expense.id],
    ),
  );

  const confirmDelete = () =>
    Alert.alert("Delete this expense?", `"${expense.description}" will be removed from everyone's balances.`, [
      { text: "Keep it", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void remove.run().then((r) => r.ok && back()) },
    ]);

  const deleteButton = (
    <>
      <Documents groupId={group.id} kind="expense" parentId={expense.id} />
      <ErrorBanner message={remove.error} />
      <Button title="Delete expense" variant="danger" busy={remove.busy} onPress={confirmDelete} />
    </>
  );

  if (expense.split.method === "itemized")
    return (
      <Plain>
        <Card>
          <Text style={styles.title}>{expense.description}</Text>
          <Text style={styles.muted}>
            This bill was split item by item at the table, so it can't be edited here. To change it, delete it and split the bill again.
          </Text>
        </Card>
        {deleteButton}
      </Plain>
    );

  return (
    <ExpenseForm
      group={group}
      title={TITLE}
      onClose={close}
      members={formPeople(group, me.id)}
      initial={editExpenseForm(expense, group.members.map((m) => m.id), me.id)}
      submitLabel="Save changes"
      groupCurrency={group.baseCurrency}
      fetchRate={fetchRate}
      saved={expense}
      save={save}
      onSaved={back}
      after={deleteButton}
      budget={budget}
    />
  );
}

const useStyles = makeStyles((c) => ({
  title: { fontSize: font.lg, fontWeight: "600", color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
}));
