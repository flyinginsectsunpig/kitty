import type { GroupDto } from "@kitty/api-client";
import { groupDefaults, groupKindSwitch, groupKindSwitchError, planForm, planHints, planLabels, planning, type GroupKind, type Plan } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card } from "../components/Screen";
import { useLedger } from "../ledger";
import { font, makeStyles, space } from "../theme";
import { CommandCheck, commandReview, COMMAND_MESSAGES, usePlanCommand } from "./PlanEditor";

type Setting = "reminders" | "transfer" | "remove";

/**
 * The group's plan settings, on their own: reminders, who coordinates a household (handing it over, removing someone), and
 * the group's type. Each change is confirmed first. Reminders, handing over and removing are one planning command each
 * (usePlanCommand); the type is a PATCH of the group, sent once per confirmation. After any of them the plan is the
 * ledger's, read again, so nothing after it is based on what was on screen before. Online only, as the ledger decides.
 */
export function PlanSettings({ group, plan, online, onPlan, onGroup, onSaved }: {
  group: GroupDto;
  plan: Plan;
  online: boolean;
  /** The plan as the ledger now has it. */
  onPlan(plan: Plan): void;
  /** Reads the group again (its type, coordinator or members changed, or it's gone). */
  onGroup(): Promise<void>;
  onSaved(message: string): void;
}) {
  const styles = useStyles();
  const ledger = useLedger();
  const [editing, setEditing] = useState<Setting | null>(null);
  const [member, setMember] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const sending = useRef(false); // a second press while a switch is on its way does nothing
  const name = (id: string) => group.members.find((m) => m.id === id)?.displayName ?? "Former member";

  const reread = async (month = plan.month) => onPlan(await planning(ledger, group.id, randomUUID).read(month));
  const command = usePlanCommand({
    groupId: group.id,
    online,
    onDone: (next, review) => {
      onPlan(next);
      setEditing(null);
      setMember("");
      onSaved("Saved to the group.");
      if (review.body.action === "remove" || review.body.action === "transfer") void onGroup();
    },
    onRead: () => void reread().catch(() => {}),
    onGone: () => void onGroup(),
  });
  const busy = command.busy || switching;
  const coordinates = plan.coordinatorId !== null && plan.coordinatorId === plan.meId;

  // While a change waits for an answer its card stays open (only Check it), so nothing else can start meanwhile.
  const begin = (setting: Setting) => {
    if (busy) return;
    setSaid(null);
    setConfirming(false);
    setMember("");
    command.close();
    setEditing(setting);
  };

  const form = editing && planForm({ action: editing, values: { member } }, plan, group.members, []);
  const choices = form?.fields.find((f) => f.key === "member")?.choices?.filter(([k]) => k !== "") ?? [];

  const toReview = () => {
    if (!editing || !form || busy) return;
    if (form.error) return command.fail(form.error);
    const heading =
      editing === "reminders" ? (plan.reminders ? "Turn reminders off" : "Turn reminders on")
      : editing === "transfer" ? `Hand over coordinating to ${name(member)}`
      : `Remove ${name(member)} from ${group.name}`;
    const lines =
      editing === "reminders" ? ["Everyone in the group gets the change. Nothing is paid or recorded."]
      : [planHints[editing]!, ...(editing === "remove" ? ["Their payments and history stay as they are. This can't be undone here: invite them again to bring them back."] : [])];
    command.open(commandReview(plan, form.input, heading, lines));
  };

  // The group's type ------------------------------------------------------------------------------------------------------
  const kindNow: GroupKind = plan.household ? "household" : "casual";
  const change = groupKindSwitch(plan.household ? "casual" : "household");
  // The way back is offered only to the coordinator. Anyone may ask for a household; the ledger refuses all but the creator.
  const canSwitch = !plan.household || coordinates;
  async function switchKind() {
    if (sending.current || command.busy) return;
    sending.current = true;
    setSwitching(true);
    try {
      let message = groupKindSwitchError(0, change.to);
      let switched = false;
      try {
        const { data, response } = await ledger.PATCH("/groups/{groupId}", { params: { path: { groupId: group.id } }, body: { kind: change.to },
          headers: { "Idempotency-Key": randomUUID() } });
        switched = !!data;
        message = data ? change.done : groupKindSwitchError(response.status, change.to);
      } catch { /* no answer from the ledger: keep the connection message */ }
      // Read the plan and the group again either way, so nothing after this is based on the settings from before.
      try { await reread(); }
      catch { if (switched) message += " Refresh before making changes."; }
      try { await onGroup(); } catch { /* the group's screens say when it can't load */ }
      setSaid(message);
      setConfirming(false);
    } finally {
      sending.current = false;
      setSwitching(false);
    }
  }

  return (
    <View testID="plan-settings" style={styles.stack}>
      <Text accessibilityRole="header" style={styles.section}>Plan settings</Text>
      {!!said && <Text accessibilityLiveRegion="polite" style={styles.body}>{said}</Text>}
      {editing && form ? (
        <Card>
          {command.review ? (
            <CommandCheck command={command} plan={plan} />
          ) : (
            <>
              <Text accessibilityRole="header" style={styles.heading}>{planLabels[editing]}</Text>
              {!!planHints[editing] && <Text style={styles.small}>{planHints[editing]}</Text>}
              {editing === "reminders" && <Text style={styles.body}>{plan.reminders ? "Reminders are on." : "Reminders are off."}</Text>}
              {editing !== "reminders" && (
                choices.length === 0 ? <Text style={styles.body}>There's nobody else here to choose.</Text>
                : <Chips label={editing === "transfer" ? "Who takes over?" : "Who is removed?"} options={choices.map(([k]) => k)} value={member}
                    onChange={(k) => { command.fail(null); setMember(k); }} render={(k) => choices.find(([c]) => c === k)?.[1] ?? k} />
              )}
              <ErrorBanner message={command.error} />
              {command.waiting !== null ? (
                <>
                  <Text style={styles.small}>Your change is waiting for an answer.</Text>
                  <Button title="Check it" accessibilityLabel="Check the change waiting for an answer" variant="secondary" onPress={command.check} />
                </>
              ) : (
                <>
                  <Button title="Review" accessibilityLabel="Review before saving" onPress={toReview} disabled={!online} />
                  <Button title="Back" variant="secondary" onPress={() => { command.close(); setEditing(null); }} />
                </>
              )}
            </>
          )}
        </Card>
      ) : (
        <Card>
          <Text style={styles.body}>{plan.reminders ? "Reminders on" : "Reminders off"}</Text>
          <Button title={planLabels.reminders!} variant="secondary" onPress={() => begin("reminders")} disabled={!online || busy} />
          <Text style={styles.small}>Members can see the full shared history, including earlier purchases and contributions. Personal bills and income stay private.</Text>
          {plan.coordinatorId ? (
            <>
              <Text style={styles.body}>{`Coordinator · ${name(plan.coordinatorId)}`}</Text>
              {coordinates && (
                <>
                  <Button title={planLabels.transfer!} variant="secondary" onPress={() => begin("transfer")} disabled={!online || busy} />
                  <Button title={planLabels.remove!} variant="danger" onPress={() => begin("remove")} disabled={!online || busy} />
                </>
              )}
            </>
          ) : null}
          <Text style={styles.body}>{`Group type · ${groupDefaults(kindNow).wording.name}`}</Text>
          {confirming ? (
            <View style={styles.stack}>
              <Text accessibilityRole="header" style={styles.heading}>{change.title}</Text>
              {change.consequences.map((c) => <Text key={c} style={styles.body}>{c}</Text>)}
              <Button title={change.confirm} onPress={() => void switchKind()} busy={switching} disabled={!online || command.busy} />
              <Button title={change.keep} variant="secondary" onPress={() => setConfirming(false)} disabled={switching} />
            </View>
          ) : (
            canSwitch && <Button title={change.offer} variant="secondary" onPress={() => { setSaid(null); setConfirming(true); }} disabled={!online || busy} />
          )}
          {!online && <Text style={styles.small}>{COMMAND_MESSAGES.offline}</Text>}
        </Card>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  stack: { gap: space.sm },
  section: { fontSize: font.lg, fontWeight: "700", color: c.text },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
}));
