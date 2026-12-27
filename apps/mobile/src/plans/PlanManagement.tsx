import type { PlanResourceDetail, PlanUpdate, PlanWrite } from "@kitty/core";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card } from "../components/Screen";
import { TextField } from "../components/TextField";
import { font, makeStyles, space } from "../theme";
import {
  closeReview,
  createManageSubmitter,
  MANAGE_MESSAGES,
  manageFor,
  manageStale,
  manageWithheld,
  MAX_TITLE,
  nounOf,
  renameReview,
  type ManageContext,
  type ManageKind,
  type ManageMoney,
  type ManageOutcome,
  type ManageReview,
} from "./planManagementModel";

/**
 * Renaming and closing a plan from its own screen (phase 5), for the details screen and a list's: the state, the one
 * submitter per screen, and what it shows. The screen says what else it has out or waiting (`held`), so nothing here starts
 * or goes meanwhile, and asks `isBusy()` before starting anything of its own, so nothing there does while this is out or
 * waiting. Saved only by the ledger's word, then the screen reads the plan again.
 */
export function usePlanManagement({ plans, planId, ctx, online, held, money, onBegin, onDone, onGone, onReload }: {
  plans: { update(planId: string, draft: PlanUpdate): PlanWrite };
  planId: string;
  /** The plan as the screen last read it from the ledger, or null while there's none to check against. */
  ctx: ManageContext | null;
  online: boolean;
  /** Why nothing here can start or go now (another write on the screen is out or waiting), or null. */
  held: string | null;
  money: ManageMoney;
  /** Something here opened: the screen's other forms close. */
  onBegin(): void;
  /** The ledger confirmed it: its answer, to show straight away. */
  onDone(detail: PlanResourceDetail, review: ManageReview): void;
  onGone(): void;
  onReload(): void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [review, setReview] = useState<ManageReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const alive = useRef(true);
  const reachable = useRef(online);
  // One per screen, so a change sent without an answer stays the one to send again, however often the review closes.
  const [submitter] = useState(() => createManageSubmitter({ update: (id, draft) => plans.update(id, draft), planId, online: () => reachable.current }));

  useEffect(() => {
    reachable.current = online;
  }, [online]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      submitter.close();
    };
  }, [submitter]);

  const isBusy = () => submitter.sending || submitter.pending !== null;

  /** Another action on the screen is starting: whatever is open here closes, unless it's out or waiting. */
  const reset = () => {
    if (isBusy()) return;
    setText(null);
    setReview(null);
    setError(null);
    setSaved(null);
  };

  const begin = (kind: ManageKind) => {
    if (!ctx || held !== null || isBusy()) return;
    onBegin();
    setSaved(null);
    setError(null);
    setReview(null);
    if (kind === "rename") return setText(ctx.title);
    setText(null);
    const checked = closeReview(ctx, money);
    if ("error" in checked) return setError(checked.error);
    setReview(checked);
  };

  const change = (next: string) => {
    setError(null);
    setReview(null);
    setText(next);
  };

  const toReview = () => {
    if (!ctx || text === null || held !== null || isBusy()) return;
    const checked = renameReview(ctx, text);
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setReview(checked);
  };

  const settle = (result: ManageOutcome) => {
    setPending(submitter.pending !== null);
    switch (result.kind) {
      case "done":
        setText(null);
        setReview(null);
        setSaved(result.review.kind === "rename" ? `Renamed: ${result.review.newTitle}.` : `Closed: ${result.review.title.trim() || "Untitled"}.`);
        onDone(result.detail, result.review);
        return;
      case "gone":
        return onGone();
      case "uncertain":
        // Only the very one sent can go again, shown exactly as it was kept, with no name left to change.
        setText(null);
        if (submitter.pending) setReview(submitter.pending);
        return setError(result.message);
      case "offline":
        return setError(result.message);
      case "stale":
      case "refused":
        // Back to the name as typed, if any, against the plan read again.
        setReview(null);
        setError(result.message);
        return onReload();
      case "unconfirmed":
        setText(null);
        setReview(null);
        setError(result.message);
        return onReload();
      case "closed":
        return;
    }
  };

  const confirm = async () => {
    if (!ctx || !review || sending || submitter.sending || held !== null) return;
    setError(null);
    if (!submitter.pending) {
      // A new change: only against the plan as it's on screen, with a connection.
      if (!online) return setError(MANAGE_MESSAGES.offline);
      if (manageStale(review, ctx)) return settle({ kind: "stale", message: MANAGE_MESSAGES.stale });
    }
    setSending(true);
    try {
      const result = await (submitter.pending ? submitter.retry() : submitter.submit(review));
      if (alive.current) settle(result);
    } finally {
      if (alive.current) setSending(false);
    }
  };

  const cancel = () => {
    setText(null);
    setReview(null);
    setError(null);
  };

  return {
    ctx, online, held, money, text, review, error, sending, pending, saved,
    waiting: submitter.pending,
    /** Out or waiting for an answer, as of this render: the screen's other writes wait. */
    busy: sending || pending,
    isBusy, reset, begin, change, toReview, confirm, cancel,
    back: () => setReview(null),
    check: () => {
      if (submitter.pending) setReview(submitter.pending);
    },
  };
}

export type PlanManagementState = ReturnType<typeof usePlanManagement>;

/** What usePlanManagement shows: the way in, the new name, the review and what's waiting. Nothing at all to anyone else. */
export function PlanManagement({ manage }: { manage: PlanManagementState }) {
  const styles = useStyles();
  const { ctx, online, held, review, text, error, sending, pending, saved, waiting } = manage;
  if (!ctx) return null;
  const can = manageFor(ctx);
  const withheld = manageWithheld(ctx, manage.money);
  if (can.length === 0 && withheld === null && waiting === null && review === null && saved === null && error === null) return null;
  const noun = nounOf(ctx);
  const off = !online || held !== null || manage.busy;

  return (
    <Card>
      {review ? (
        <>
          <Text accessibilityRole="header" style={styles.heading}>Check before saving</Text>
          <View accessible accessibilityLabel={review.summary} style={styles.field}>
            <Text style={styles.body}>{review.heading}</Text>
            {review.consequences.map((c, i) => <Text key={i} style={styles.body}>{c}</Text>)}
          </View>
          <ErrorBanner message={error} />
          {pending ? (
            <>
              <Button title="Send it again" accessibilityLabel="Send the same change again" onPress={() => void manage.confirm()} busy={sending} />
              <Button title="Close" accessibilityLabel="Close the review" variant="secondary" onPress={manage.back} disabled={sending} />
            </>
          ) : (
            <>
              <Button
                title={review.kind === "rename" ? "Confirm the new name" : `Close ${noun} for good`}
                variant={review.kind === "close" ? "danger" : "primary"}
                accessibilityLabel={`Confirm: ${review.heading}`}
                onPress={() => void manage.confirm()}
                busy={sending}
              />
              <Button title="Back" variant="secondary" onPress={review.kind === "rename" ? manage.back : manage.cancel} disabled={sending} />
            </>
          )}
        </>
      ) : text !== null ? (
        <>
          <Text accessibilityRole="header" style={styles.heading}>{`Rename ${noun}`}</Text>
          <TextField label="New name" value={text} onChangeText={manage.change} returnKeyType="done" onSubmitEditing={manage.toReview} />
          <Text style={styles.small}>{`Up to ${MAX_TITLE} characters.`}</Text>
          <ErrorBanner message={error} />
          <Button title="Review" accessibilityLabel="Review the new name" onPress={manage.toReview} />
          <Button title="Cancel" variant="secondary" onPress={manage.cancel} />
        </>
      ) : (
        <>
          {saved && <Text style={styles.body} accessibilityLiveRegion="polite">{saved}</Text>}
          <ErrorBanner message={error} />
          {can.includes("rename") && <Button title={`Rename ${noun}`} variant="secondary" onPress={() => manage.begin("rename")} disabled={off} />}
          {can.includes("close") && <Button title={`Close ${noun}`} variant="danger" onPress={() => manage.begin("close")} disabled={off} />}
          {withheld && <Text style={styles.small}>{withheld}</Text>}
          {waiting !== null && (
            <>
              <Text style={styles.small}>Your change is waiting for an answer.</Text>
              <Button title="Check it" accessibilityLabel="Check the change waiting for an answer" variant="secondary" onPress={manage.check} />
            </>
          )}
          {can.length > 0 && held !== null && waiting === null && <Text style={styles.small}>{held}</Text>}
          {!online && (can.length > 0 || waiting !== null) && <Text style={styles.small}>{MANAGE_MESSAGES.offline}</Text>}
        </>
      )}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  field: { gap: space.xs },
}));
