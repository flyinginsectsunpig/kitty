import type { RecurringDto, RecurringWriteDto } from "@kitty/api-client";
import { errorMessage, isUuid, recurringForm } from "@kitty/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, type ReactNode } from "react";
import { Alert, Text } from "react-native";
import { Button } from "../../../../../components/Button";
import { ErrorBanner } from "../../../../../components/ErrorBanner";
import { ExpenseForm } from "../../../../../components/ExpenseForm";
import { FormPage } from "../../../../../components/FormPage";
import { LoadState } from "../../../../../components/Screen";
import { useGroup } from "../../../../../group/GroupContext";
import { formPeople } from "../../../../../group/people";
import { useCloseForm } from "../../../../../group/useCloseForm";
import { useAction } from "../../../../../hooks/useAction";
import { useFetchRate } from "../../../../../hooks/useFetchRate";
import { useLoad } from "../../../../../hooks/useLoad";
import { useLedger } from "../../../../../ledger";
import { font, makeStyles } from "../../../../../theme";

const TITLE = "Repeating expense";

/** A repeating expense: edit it (as the expense form), pause or resume it, or stop it. */
export default function RecurringScreen() {
  const styles = useStyles();
  const { scheduleId } = useLocalSearchParams<{ scheduleId: string }>();
  if (!isUuid(scheduleId))
    return (
      <Plain>
        <Text style={styles.muted}>{errorMessage("not_found")}</Text>
      </Plain>
    );
  return <Loaded scheduleId={scheduleId} />;
}

/** The top on its own, for everything that isn't the form. */
function Plain({ children }: { children: ReactNode }) {
  const { group } = useGroup();
  return (
    <FormPage groupId={group.id} title={TITLE} onClose={useCloseForm()}>
      {children}
    </FormPage>
  );
}

function Loaded({ scheduleId }: { scheduleId: string }) {
  const ledger = useLedger();
  const { group } = useGroup();
  const schedule = useLoad(
    () => ledger.GET("/groups/{groupId}/recurring/{scheduleId}", { params: { path: { groupId: group.id, scheduleId } } }),
    [ledger, group.id, scheduleId],
  );
  const s = schedule.data;
  if (s !== null && !schedule.notFound) return <Editor key={`${s.id}:${s.version}`} schedule={s} reload={schedule.reload} reloadError={schedule.error} />;
  return (
    <Plain>
      <LoadState state={schedule}>{() => null}</LoadState>
    </Plain>
  );
}

function Editor({ schedule: s, reload, reloadError }: { schedule: RecurringDto; reload: () => Promise<void> | void; reloadError: string | null }) {
  const ledger = useLedger();
  const router = useRouter();
  const { group, me } = useGroup();
  const fetchRate = useFetchRate(group.id);
  const path = { params: { path: { groupId: group.id, scheduleId: s.id } } };
  const { form, frequency, endsOn } = recurringForm(s, group.members.map((m) => m.id), me.id);

  const saveRecurring = useCallback(
    (body: RecurringWriteDto, key: string) => ledger.PUT("/groups/{groupId}/recurring/{scheduleId}", { ...path, body, headers: { "Idempotency-Key": key } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ledger, group.id, s.id],
  );
  const toggle = useAction(
    useCallback(
      (key: string) =>
        s.paused
          ? ledger.POST("/groups/{groupId}/recurring/{scheduleId}/resume", { ...path, headers: { "Idempotency-Key": key } })
          : ledger.POST("/groups/{groupId}/recurring/{scheduleId}/pause", { ...path, headers: { "Idempotency-Key": key } }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [ledger, group.id, s.id, s.paused],
    ),
  );
  const stop = useAction(
    useCallback(
      (key: string) => ledger.DELETE("/groups/{groupId}/recurring/{scheduleId}", { ...path, headers: { "Idempotency-Key": key } }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [ledger, group.id, s.id],
    ),
  );
  const close = useCloseForm();
  const back = () => router.dismissTo(`/groups/${group.id}`);

  const confirmStop = () =>
    Alert.alert("Stop repeating?", `"${s.description}" won't be added again. Expenses already added stay.`, [
      { text: "Keep it", style: "cancel" },
      { text: "Stop", style: "destructive", onPress: () => void stop.run().then((r) => r.ok && back()) },
    ]);

  return (
    <ExpenseForm
      groupId={group.id}
      title={TITLE}
      onClose={close}
      note={s.paused ? "Paused: nothing is added until you resume it." : "Changes apply to the next ones; expenses already added stay as they are."}
      members={formPeople(group, me.id)}
      initial={form}
      submitLabel="Save changes"
      saveRecurring={saveRecurring}
      onSaved={back}
      groupCurrency={group.baseCurrency}
      fetchRate={fetchRate}
      repeat={{ initial: frequency, endsOn, dateLocked: s.lastAddedOn !== null, required: true }}
      after={
        <>
          <ErrorBanner message={toggle.error ?? stop.error ?? reloadError} />
          <Button
            title={s.paused ? "Resume" : "Pause"}
            variant="secondary"
            busy={toggle.busy}
            onPress={() => void toggle.run().then((r) => r.ok && reload())}
          />
          <Button title="Stop repeating" variant="danger" busy={stop.busy} onPress={confirmStop} />
        </>
      }
    />
  );
}

const useStyles = makeStyles((c) => ({
  muted: { fontSize: font.sm, color: c.muted },
}));
