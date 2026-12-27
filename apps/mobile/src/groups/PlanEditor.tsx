import type { GroupDto, LedgerClient, Schemas } from "@kitty/api-client";
import { planActions, planForm, planHints, planLabels, type Plan, type PlanEditor as EditorState, type PlanEvent, type PlanInput, type PlanItem } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card } from "../components/Screen";
import { TextField } from "../components/TextField";
import { useLedger } from "../ledger";
import { EDITOR_REVERSES } from "../plans/planManagementModel";
import { font, makeStyles, space } from "../theme";

/**
 * The group's focused plan editor: one action at a time, for what the plan's own screens don't do. A draft Kitty made from
 * a sentence (PlainEntry), stopping a monthly bill, and reversing an entry only the planning command takes. Every field
 * shows and can be changed, then all of it is checked on one card before anything goes. One command goes to
 * POST /groups/{groupId}/planning, with its operation ID as the Idempotency-Key, against the version and month read; one
 * whose answer never came stays frozen and only ever goes again as it was. Nothing is queued: it needs a connection.
 */

export const COMMAND_MESSAGES = {
  offline: "Saving needs a connection.",
  stale: "The plan changed. Check it and confirm again.",
  uncertain: "Kitty didn't confirm it. It may already be saved: send the very same one again (never saved twice), or refresh to check.",
  busy: "Still saving that. Try again in a moment.",
  unconfirmed: "Kitty answered, but the plan doesn't show that change. Check it below.",
  gone: "This group or record is no longer available.",
  refused: "Kitty couldn't save that.",
  unavailable: "That can't be done on this plan any more. Go back and check it.",
  draft: "Draft from Kitty. Check every field before confirming.",
} as const;

export type PlanCommand = Schemas["PlanCommand"];

/** What the person confirms, and exactly the command it sends. */
export type CommandReview = { readonly body: Readonly<PlanCommand>; readonly heading: string; readonly lines: readonly string[]; readonly summary: string };

/** A review of `input` against the plan as read: a new operation ID, the version and month on screen, frozen as it'll go. */
export function commandReview(plan: Plan, input: PlanInput, heading: string, lines: string[]): CommandReview {
  const body = JSON.parse(JSON.stringify({ amountMinor: 0, monthly: false, estimated: false, pooled: false, ...input, id: randomUUID(), version: plan.version, month: plan.month })) as PlanCommand;
  return Object.freeze({ body: Object.freeze(body), heading, lines: Object.freeze([...lines]), summary: [`Check before saving: ${heading}.`, ...lines].join(" ") });
}

type Outcome =
  | { kind: "done"; plan: Plan }
  | { kind: "uncertain" | "busy" | "stale" | "refused" | "unconfirmed" | "gone"; message: string };

/** Sends one command and says what the ledger's answer means. Only a definite refusal or a newer plan lets go of it. */
export async function sendPlanCommand(ledger: LedgerClient, groupId: string, body: Readonly<PlanCommand>): Promise<Outcome> {
  let reply;
  try {
    reply = await ledger.POST("/groups/{groupId}/planning", { params: { path: { groupId } }, headers: { "Idempotency-Key": body.id }, body: { ...body } });
  } catch {
    return { kind: "uncertain", message: COMMAND_MESSAGES.uncertain };
  }
  const { data, error, response } = reply;
  if (response.ok && data) {
    return Number.isSafeInteger(data.version) && data.version > body.version ? { kind: "done", plan: data as Plan } : { kind: "unconfirmed", message: COMMAND_MESSAGES.unconfirmed };
  }
  const problem = (typeof error === "object" && error !== null ? error : {}) as { code?: unknown; detail?: unknown };
  const status = response.status;
  if (status === 409) return problem.code === "request_in_progress" ? { kind: "busy", message: COMMAND_MESSAGES.busy } : { kind: "stale", message: COMMAND_MESSAGES.stale };
  if (status === 403 || status === 404) return { kind: "gone", message: COMMAND_MESSAGES.gone };
  if (status === 400 || status === 422) {
    return { kind: "refused", message: typeof problem.detail === "string" && problem.detail.trim() ? problem.detail : COMMAND_MESSAGES.refused };
  }
  return { kind: "uncertain", message: COMMAND_MESSAGES.uncertain };
}

/**
 * One screen's planning commands: one at a time, the review on show, and the one waiting for an answer. `onDone` gets the
 * ledger's plan after it; `onRead` reads the plan again after a refusal or a change; `onGone` reads the group again.
 */
export function usePlanCommand({ groupId, online, onDone, onRead, onGone }: {
  groupId: string;
  online: boolean;
  onDone(plan: Plan, review: CommandReview): void;
  onRead(): void;
  onGone(): void;
}) {
  const ledger = useLedger();
  const [review, setReview] = useState<CommandReview | null>(null);
  const [waiting, setWaiting] = useState<CommandReview | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const out = useRef(false); // a second press while one is on its way does nothing
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const confirm = async (plan: Plan) => {
    const r = review;
    if (!r || out.current) return;
    if (!online) return setError(COMMAND_MESSAGES.offline);
    // A new one goes only against the plan as it's on screen; one waiting goes again exactly as it was.
    if (waiting !== r && (r.body.version !== plan.version || r.body.month !== plan.month)) {
      setReview(null);
      return setError(COMMAND_MESSAGES.stale);
    }
    out.current = true;
    setSending(true);
    setError(null);
    try {
      const result = await sendPlanCommand(ledger, groupId, r.body);
      if (!alive.current) return;
      if (result.kind === "uncertain" || result.kind === "busy") {
        setWaiting(r);
        return setError(result.message);
      }
      setWaiting(null);
      setReview(null);
      if (result.kind === "done") return onDone(result.plan, r);
      setError(result.message);
      if (result.kind === "gone") onGone();
      else onRead();
    } finally {
      out.current = false;
      if (alive.current) setSending(false);
    }
  };

  return {
    review, waiting, sending, error,
    /** Out or waiting for an answer: nothing else here starts. */
    busy: sending || waiting !== null,
    open(next: CommandReview) {
      if (out.current || waiting !== null) return;
      setError(null);
      setReview(next);
    },
    close() {
      if (out.current) return;
      setReview(null);
      if (waiting === null) setError(null);
    },
    check() {
      if (waiting) setReview(waiting);
    },
    fail: setError,
    confirm,
  };
}

export type PlanCommandState = ReturnType<typeof usePlanCommand>;

/** The review on show: what it does, then Confirm and Back, or, for one waiting for an answer, Send it again and Close. */
export function CommandCheck({ command, plan, confirmTitle = "Confirm" }: { command: PlanCommandState; plan: Plan; confirmTitle?: string }) {
  const styles = useStyles();
  const { review, waiting, sending, error } = command;
  if (!review) return null;
  return (
    <>
      <Text accessibilityRole="header" style={styles.heading}>Check before saving</Text>
      <View accessible accessibilityLabel={review.summary} style={styles.field}>
        <Text style={styles.title}>{review.heading}</Text>
        {review.lines.map((line, i) => <Text key={i} style={styles.body}>{line}</Text>)}
      </View>
      <ErrorBanner message={error} />
      {waiting === review ? (
        <>
          <Button title="Send it again" accessibilityLabel="Send the same again" onPress={() => void command.confirm(plan)} busy={sending} />
          <Button title="Close" variant="secondary" onPress={command.close} disabled={sending} />
        </>
      ) : (
        <>
          <Button title={confirmTitle} accessibilityLabel={`Confirm: ${review.heading}`} onPress={() => void command.confirm(plan)} busy={sending} />
          <Button title="Back" variant="secondary" onPress={command.close} disabled={sending} />
        </>
      )}
    </>
  );
}

/**
 * What the editor is for: a draft from Kitty; a plan Start a plan doesn't make (a savings goal each person keeps, or
 * collecting in advance with someone else holding it); or one action on one of the group's plans.
 */
export type EditorTarget =
  | { kind: "draft"; draft: EditorState }
  | { kind: "create"; action: CreateAction }
  | { kind: "stop" | "reverse"; itemId: string };

/** The planning board's plans Start a plan doesn't make. */
export const CREATE_ACTIONS = ["goal", "collection"] as const;
export type CreateAction = (typeof CREATE_ACTIONS)[number];

/** The planning board's kinds as the plan screens name them. */
const KINDS: Record<PlanItem["kind"], keyof typeof EDITOR_REVERSES> = { bill: "bill", goal: "pot", collection: "pot", budget: "budget" };

/** The caller's own standing entries on `item` that only the editor reverses (EDITOR_REVERSES). */
export function editorEntriesOf(plan: Plan, item: PlanItem): PlanEvent[] {
  const kinds = EDITOR_REVERSES[KINDS[item.kind]] ?? [];
  if (item.closed) return [];
  return plan.activity.filter((e) => e.itemId === item.id && e.actorId === plan.meId && e.reversed === false && kinds.includes(e.action));
}

const show = (minor: number, currency: string) => {
  try {
    return formatMoney(minor, currency);
  } catch {
    return `${minor} ${currency} minor units`;
  }
};

/**
 * The focused editor: the target's fields (a draft's as Kitty filled them in), checked on one card, then confirmed.
 * `onDone` gets the ledger's plan once it's saved; `onLeave` puts it away unsaved.
 */
export function PlanEditor({ group, plan, target, online, onDone, onLeave, onRead, onGone }: {
  group: GroupDto;
  plan: Plan;
  target: EditorTarget;
  online: boolean;
  onDone(plan: Plan): void;
  onLeave(): void;
  onRead(): void;
  onGone(): void;
}) {
  const styles = useStyles();
  const [values, setValues] = useState<Record<string, string>>(target.kind === "draft" ? target.draft.values : {});
  const name = (id: string) => group.members.find((m) => m.id === id)?.displayName ?? "Former member";
  const [entryId, setEntryId] = useState<string | null>(null);
  const command = usePlanCommand({ groupId: group.id, online, onDone: (p) => onDone(p), onRead, onGone });

  const action = target.kind === "draft" ? target.draft.action : target.kind === "create" ? target.action : target.kind;
  // Always the item as read now: one gone or closed since can't be acted on.
  const itemId = target.kind === "draft" ? target.draft.item?.id : target.kind === "create" ? undefined : target.itemId;
  const item = itemId === undefined ? undefined : plan.items.find((i) => i.id === itemId);
  const entries = target.kind === "reverse" && item ? editorEntriesOf(plan, item) : [];
  const entry = entries.find((e) => e.id === entryId);
  // A draft's or a new plan's fields are typed here; the others have only what's picked.
  const typed = target.kind === "draft" || target.kind === "create";
  const allowed =
    target.kind === "draft" ? itemId === undefined || (item !== undefined && planActions(plan, item).includes(action))
    : target.kind === "create" ? true
    : target.kind === "stop" ? item !== undefined && planActions(plan, item).includes("stop")
    : entries.length > 0;
  const editor: EditorState = target.kind === "draft" ? { ...target.draft, item, values } : { action, item, event: entry, values: typed ? values : {} };
  const form = planForm(editor, plan, group.members, []);
  const title = item?.title ?? (values.title?.trim() || group.name);
  const heading = `${planLabels[action] ?? action} · ${title}`;
  const entryLine = (e: PlanEvent) => [e.date, planLabels[e.action] ?? e.action, e.amountMinor ? show(e.amountMinor, plan.currency) : null, e.note || null].filter(Boolean).join(" · ");

  const change = (key: string, value: string) => {
    command.fail(null);
    setValues((v) => ({ ...v, [key]: value }));
  };

  const toReview = () => {
    if (command.busy || !allowed) return;
    if (target.kind === "reverse" && !entry) return command.fail("Choose the entry to reverse.");
    if (form.error) return command.fail(form.error);
    const lines =
      typed
        ? form.fields.map((f) => {
            const value = (values[f.key] ?? f.fallback ?? "").trim();
            const said = f.choices ? f.choices.find(([k]) => k === value)?.[1] : value;
            return `${f.label}: ${said || "Not set"}`;
          })
        : target.kind === "reverse" && entry
          ? [`${entryLine(entry)}, recorded by ${name(entry.actorId)}.`]
          : [];
    command.open(commandReview(plan, form.input, heading, [...lines, ...(form.preview.trim() ? [form.preview.trim()] : []), ...(planHints[action] ? [planHints[action]!] : [])]));
  };

  if (!allowed && !command.busy) {
    return (
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>{heading}</Text>
        <Text accessibilityRole="alert" style={styles.body}>{COMMAND_MESSAGES.unavailable}</Text>
        <Button title="Back" variant="secondary" onPress={onLeave} />
      </Card>
    );
  }

  return (
    <Card>
      {command.review ? (
        <CommandCheck command={command} plan={plan} confirmTitle={target.kind === "reverse" ? "Confirm the reversal" : "Confirm"} />
      ) : (
        <>
          <Text accessibilityRole="header" style={styles.heading}>{heading}</Text>
          {target.kind === "draft" && <Text style={styles.small}>{COMMAND_MESSAGES.draft}</Text>}
          {!!planHints[action] && <Text style={styles.small}>{planHints[action]}</Text>}
          {target.kind === "reverse" && (
            <Chips label="Which entry?" options={entries.map((e) => e.id)} value={entryId ?? ""} onChange={(id) => { command.fail(null); setEntryId(id); }}
              render={(id) => entryLine(entries.find((e) => e.id === id)!)} />
          )}
          {typed && form.fields.map((f) => {
            const value = values[f.key] ?? f.fallback ?? "";
            const choices = (f.choices ?? []).filter(([k]) => k !== "");
            return f.choices ? (
              <Chips key={f.key} label={f.label} options={choices.map(([k]) => k)} value={value} onChange={(k) => change(f.key, k)}
                render={(k) => choices.find(([c]) => c === k)?.[1] ?? k} />
            ) : (
              <TextField key={f.key} label={f.label} value={value} onChangeText={(t) => change(f.key, t)} keyboardType={f.numeric ? "decimal-pad" : "default"} />
            );
          })}
          <ErrorBanner message={command.error} />
          {!online && <Text style={styles.small}>{COMMAND_MESSAGES.offline}</Text>}
          {command.waiting !== null ? (
            <>
              <Text style={styles.small}>Your change is waiting for an answer.</Text>
              <Button title="Check it" accessibilityLabel="Check the change waiting for an answer" variant="secondary" onPress={command.check} />
            </>
          ) : (
            <>
              <Button title="Review" accessibilityLabel="Review before saving" onPress={toReview} />
              <Button title="Cancel" variant="secondary" onPress={onLeave} />
            </>
          )}
        </>
      )}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  title: { fontSize: font.base, fontWeight: "600", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  field: { gap: space.xs },
}));
