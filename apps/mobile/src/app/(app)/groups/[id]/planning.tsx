import { isUuid, planHints, planLabels, planning, takePlanDraft, type Plan, type PlanEditor as EditorState } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Card, Screen } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { GroupPlans } from "../../../../groups/GroupPlans";
import { CREATE_ACTIONS, PlanEditor, type CreateAction, type EditorTarget } from "../../../../groups/PlanEditor";
import { PlanSettings } from "../../../../groups/PlanSettings";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { usePlanFeed } from "../../../../plans/PlansScreen";
import { font, makeStyles, space } from "../../../../theme";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(",") : v);

/**
 * `?action=stop|reverse&plan=<id>[&month=YYYY-MM]`: the one thing a plan's details hand over to the focused editor. Anything
 * else in the link is never guessed at: it's said, and the page shows as usual.
 */
function useEditorLink(): { action: "stop" | "reverse"; planId: string; month: string | undefined } | "invalid" | null {
  const params = useLocalSearchParams<{ action?: string | string[]; plan?: string | string[]; month?: string | string[] }>();
  const action = one(params.action);
  const planId = one(params.plan);
  const month = one(params.month);
  if (action === undefined && planId === undefined) return null;
  if ((action !== "stop" && action !== "reverse") || !isUuid(planId) || (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) return "invalid";
  return { action, planId, month };
}

/**
 * The group's plans, where a household lands: its plans first (GroupPlans), each opening its details on the Plans tab, a way
 * to start one and to their history on Activity, the plans Start a plan doesn't make, then the group's plan settings
 * (PlanSettings). One of those plans, a draft Kitty made from a sentence (PlainEntry), or an action a plan's details hand
 * over opens the focused editor (PlanEditor) instead, on its own, until it's saved or put away. Offline the plans show
 * from the phone's copy; the settings and the editor need a connection.
 */
export default function GroupPlansPage() {
  const styles = useStyles();
  const router = useRouter();
  const ledger = useLedger();
  const { group, reload } = useGroup();
  const { online } = useOffline();
  const link = useEditorLink();
  const feed = usePlanFeed();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<EditorState | null>(null);
  const [creating, setCreating] = useState<CreateAction | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const took = useRef(false); // Kitty's draft is taken once, from the first plan read here
  const latest = useRef(0);
  const month = link !== null && link !== "invalid" ? link.month : undefined;

  const read = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await planning(ledger, group.id, randomUUID).read(month);
      if (request !== latest.current) return;
      setFailed(false);
      setPlan(next);
      if (!took.current) {
        took.current = true;
        const staged = takePlanDraft(group.id, next);
        if (staged) setDraft(staged);
      }
    } catch {
      if (request === latest.current) setFailed(true);
    }
  }, [ledger, group.id, month]);

  useEffect(() => {
    if (online) void read();
  }, [online, read]);
  // Back from a plan's details, Activity or People: the plans and the settings as they are now.
  useReloadOnReturn(() => Promise.all([feed.reload(), online ? read() : Promise.resolve()]).then(() => {}));
  const pull = usePullToRefresh(() => Promise.all([feed.reload(), read()]).then(() => {}));

  /** Done with the editor a plan's details opened: back to them, or, opened from a link, this page without it. */
  const leave = (said: string | null) => {
    setMessage(said);
    if (link !== null && router.canGoBack()) return router.back();
    router.setParams({ action: undefined, plan: undefined, month: undefined });
  };

  const target: EditorTarget | null =
    draft ? { kind: "draft", draft }
    : creating ? { kind: "create", action: creating }
    : link !== null && link !== "invalid" ? { kind: link.action, itemId: link.planId }
    : null;

  // An action handed over waits for the plan it's checked against, rather than showing the page meanwhile.
  if (target && online && !plan) {
    return (
      <Screen>
        {failed ? (
          <Card>
            <Text style={styles.muted}>Couldn't load the plan.</Text>
            <Button title="Try again" variant="secondary" onPress={() => void read()} />
          </Card>
        ) : (
          <ActivityIndicator accessibilityLabel="Loading the plan" />
        )}
      </Screen>
    );
  }

  if (target && plan && online) {
    return (
      <Screen>
        <PlanEditor
          key={target.kind === "draft" ? "draft" : target.kind === "create" ? `create:${target.action}` : `${target.kind}:${target.itemId}`}
          group={group}
          plan={plan}
          target={target}
          online={online}
          onDone={(saved) => {
            setPlan(saved);
            void feed.reload();
            if (target.kind === "draft" || target.kind === "create") {
              setDraft(null);
              setCreating(null);
              setMessage("Saved to the group.");
            } else leave("Saved to the group.");
          }}
          onLeave={() => (target.kind === "draft" ? setDraft(null) : target.kind === "create" ? setCreating(null) : leave(null))}
          onRead={() => void read()}
          onGone={() => void reload()}
        />
      </Screen>
    );
  }

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      {!!message && <Text accessibilityLiveRegion="polite" style={styles.text}>{message}</Text>}
      {link === "invalid" && <ErrorBanner message="That link doesn't point to something Kitty can open here." />}
      {target !== null && !online && <ErrorBanner message="Checking and confirming that change needs a connection." />}
      <GroupPlans feed={feed} online={online} settings={false} />
      {online && plan && (
        <Card>
          <Text accessibilityRole="header" style={styles.heading}>More ways to plan</Text>
          {CREATE_ACTIONS.map((a) => (
            <View key={a} style={styles.option}>
              <Button title={planLabels[a] ?? a} variant="secondary" onPress={() => { setMessage(null); setCreating(a); }} />
              <Text style={styles.muted}>{planHints[a]}</Text>
            </View>
          ))}
        </Card>
      )}
      {!online ? (
        <Card>
          <Text style={styles.muted}>The group's plan settings need a connection.</Text>
        </Card>
      ) : plan ? (
        <PlanSettings group={group} plan={plan} online={online} onPlan={setPlan} onGroup={reload} onSaved={setMessage} />
      ) : failed ? (
        <Card>
          <Text style={styles.muted}>Couldn't load the group's plan settings.</Text>
          <Button title="Try again" variant="secondary" onPress={() => void read()} />
        </Card>
      ) : (
        <ActivityIndicator accessibilityLabel="Loading the group's plan settings" />
      )}
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  text: { fontSize: font.base, color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  option: { gap: space.xs },
}));
