import {
  PLAN_DRAFT_MESSAGES as M,
  confirmPlanDraft,
  planCardLines,
  planDraftOf,
  planDraftReducer,
  planDraftStart,
  reviewPlanDraft,
  type PlainDraft,
  type PlanDraftCheck,
  type PlanDraftOutcome,
} from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { useRouter } from "expo-router";
import { useReducer, useRef } from "react";
import { Text, View } from "react-native";
import { useLedger } from "../ledger";
import { font, makeStyles, space } from "../theme";
import { Button } from "./Button";

/**
 * A planning card (a bill, a pot contribution or a list item) from a sentence or an assistant's link. Opening it reads and
 * writes nothing. Check reads the group as it is now, as the signed-in person; Confirm then sends exactly what was checked,
 * once, and Try again after no answer sends that very request again. onDone: it saved (an assistant's link stops working).
 */
export function PlanDraftCard({ draft, groupName, onDone, onCancel }: { draft: PlainDraft; groupName?: string; onDone: () => void; onCancel: () => void }) {
  const styles = useStyles();
  const ledger = useLedger();
  const router = useRouter();
  const [state, dispatch] = useReducer(planDraftReducer, planDraftStart);
  // One request at a time, whatever the taps: set before anything is sent, cleared when its answer is in.
  const out = useRef(false);
  const target = planDraftOf(draft);

  const check = async () => {
    if (out.current || !target || !(state.step === "draft" || (state.step === "problem" && !state.final))) return;
    out.current = true;
    dispatch({ type: "check" });
    let result: PlanDraftCheck;
    try {
      result = await reviewPlanDraft(ledger, draft, randomUUID);
    } catch {
      result = { ok: false, reason: "offline", message: M.offline };
    }
    out.current = false;
    dispatch({ type: "checked", result });
  };

  const confirm = async () => {
    if (out.current || (state.step !== "review" && state.step !== "uncertain")) return;
    const { review } = state;
    const retry = state.step === "uncertain";
    out.current = true;
    dispatch({ type: "confirm" });
    let outcome: PlanDraftOutcome;
    try {
      outcome = await confirmPlanDraft(ledger, review.ticket, retry);
    } catch {
      outcome = { kind: "uncertain", message: M.uncertain }; // it may have gone: only ever the same request again
    }
    out.current = false;
    dispatch({ type: "sent", outcome });
    if (outcome.kind === "done") onDone();
  };

  if (!target) {
    return (
      <View style={styles.card} accessibilityLabel="Plan draft">
        <Text style={styles.problem} accessibilityRole="alert">{M.invalid}</Text>
        <Button title="Cancel" variant="secondary" onPress={onCancel} />
      </View>
    );
  }

  const where = "review" in state ? state.review.groupName || groupName : groupName;
  const lines = "review" in state ? state.review.lines : planCardLines(target.card);
  const sending = state.step === "sending" || state.step === "checking";

  return (
    <View style={styles.card} accessibilityLabel="Check before confirming">
      {where ? <Text style={styles.note}>In {where}</Text> : null}
      <Text style={styles.title}>{lines[0]}</Text>
      {lines.slice(1).map((line) => (
        <Text key={line} style={styles.muted}>{line}</Text>
      ))}

      {state.step === "draft" && <Text style={styles.text}>Nothing is saved yet. Check it against the group first.</Text>}
      {(state.step === "review" || state.step === "sending") && <Text style={styles.text}>Checked just now. Confirm saves exactly this.</Text>}
      {(state.step === "uncertain" || state.step === "problem") && <Text style={styles.problem} accessibilityRole="alert">{state.message}</Text>}
      {state.step === "done" && <Text style={styles.success}>{state.message}</Text>}

      <View style={styles.buttons}>
        {(state.step === "draft" || state.step === "checking") && (
          <Button title="Check and confirm" busy={state.step === "checking"} onPress={() => void check()} />
        )}
        {state.step === "problem" && !state.final && <Button title="Check again" onPress={() => void check()} />}
        {(state.step === "review" || state.step === "sending") && (
          <Button title="Confirm" accessibilityLabel={`Confirm: ${lines[0]}`} busy={state.step === "sending"} onPress={() => void confirm()} />
        )}
        {state.step === "uncertain" && <Button title="Try again" onPress={() => void confirm()} />}
        {state.step === "done" ? (
          <>
            <Button
              title={`Open ${target.card.title.trim()}`}
              onPress={() => router.navigate({ pathname: "/plans", params: { groupId: state.groupId, planId: state.planId } })}
            />
            <Button title="Close" variant="secondary" onPress={onCancel} />
          </>
        ) : (
          <Button title="Cancel" variant="secondary" disabled={sending} onPress={onCancel} />
        )}
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { gap: space.md, paddingTop: space.sm },
  title: { fontSize: font.base, fontWeight: "600", color: c.text },
  text: { fontSize: font.base, color: c.text },
  note: { fontSize: font.sm, color: c.muted },
  muted: { fontSize: font.sm, color: c.muted },
  problem: { fontSize: font.sm, color: c.owes },
  success: { fontSize: font.sm, color: c.owed },
  buttons: { gap: space.sm },
}));
