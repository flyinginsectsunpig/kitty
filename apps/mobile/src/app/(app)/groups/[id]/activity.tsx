import { activityLine, isUuid, loadActivity, type ActivityIcon, type ActivityLine, byDay, clockTime, localToday } from "@kitty/core";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Avatar } from "../../../../components/Avatar";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Icon, type IconName } from "../../../../components/Icon";
import { Card, LoadState } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { Documents } from "../../../../groups/Documents";
import { GroupPage } from "../../../../groups/GroupPage";
import { ListCard } from "../../../../groups/ListCard";
import { HISTORY_MESSAGES, usePlanHistory } from "../../../../groups/PlanHistory";
import { useLoad } from "../../../../hooks/useLoad";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useReloadOnReturn } from "../../../../hooks/useReloadOnReturn";
import { useLedger } from "../../../../ledger";
import { useOffline } from "../../../../offline/OfflineProvider";
import { font, makeStyles, SNUG, space, useColors } from "../../../../theme";

const ICONS: Record<ActivityIcon, IconName> = {
  added: "plus",
  changed: "pen",
  deleted: "close",
  payment: "paw",
  person: "person",
  repeat: "repeat",
  group: "house",
  spin: "dice",
  link: "link",
  bill: "table",
};

type Show = "all" | "plans";
const SHOWS: { key: Show; label: string }[] = [
  { key: "all", label: "Group activity" },
  { key: "plans", label: "Plans" },
];

/** `?show=plans` opens the Plans filter; `?plan=<id>` narrows it to that plan's own history. A plan that isn't an ID is never guessed at. */
function useHistoryTarget() {
  const params = useLocalSearchParams<{ show?: string | string[]; plan?: string | string[] }>();
  const asked = params.plan === undefined ? null : Array.isArray(params.plan) ? params.plan.join(",") : params.plan;
  const plans = asked !== null || params.show === "plans";
  const link = `${plans ? "plans" : "all"}|${asked ?? ""}`;
  const [seen, setSeen] = useState(link);
  const [show, setShow] = useState<Show>(plans ? "plans" : "all");
  const [target, setTarget] = useState<string | null>(asked);
  // A new link (another plan, say) replaces what was chosen here before anything is read for it.
  if (seen !== link) {
    setSeen(link);
    setShow(plans ? "plans" : "all");
    setTarget(asked);
  }
  return { show, target, choose: (next: Show) => { setShow(next); setTarget(null); } };
}

export default function ActivityScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const { userKey } = useOffline();
  const { show, target, choose } = useHistoryTarget();
  const valid = target !== null && isUuid(target);
  const invalid = target !== null && !valid;
  const people = { meUserId: me.userId, members: group.members };
  const feed = useLoad(
    () => loadActivity((before) => ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: group.id }, query: { limit: 100, before } } }), people),
    [ledger, group.id],
  );
  // Plans keep their own history, read only when it's asked for: each time the filter opens, and on coming back to it.
  const plansWanted = show === "plans" && !invalid;
  const history = usePlanHistory(group.id, group, plansWanted, valid ? target : null);
  useReloadOnReturn(() => (plansWanted ? history.reload() : Promise.resolve()));
  const pull = usePullToRefresh(() => (show === "plans" ? (plansWanted ? history.reload() : Promise.resolve()) : feed.reload()));
  const lines = (feed.data ?? []).flatMap((a) => {
    const line = activityLine(a, people);
    return line ? [{ id: a.id, at: new Date(a.at), line }] : [];
  });

  const days =
    show === "plans"
      ? byDay(history.data?.entries ?? [], (e) => e.date, localToday()).map((d) => ({
          key: d.day,
          title: d.title,
          node: (
            <ListCard>
              {d.items.map((e) => (
                <View key={e.id}>
                  <Row line={e.line} />
                  {/* Proof only for this group's history as read for whoever is signed in now. */}
                  {e.proof && history.data?.groupId === group.id && history.data.user === userKey && (
                    <View style={styles.proof}>
                      <Documents groupId={group.id} kind="entry" parentId={e.id} about={`${words(e.line)}, ${d.title}`} />
                    </View>
                  )}
                </View>
              ))}
            </ListCard>
          ),
        }))
      : byDay(lines, (l) => localToday(l.at), localToday()).map((d) => ({
          key: d.day,
          title: d.title,
          node: (
            <ListCard>
              {d.items.map((l) => (
                <Row key={l.id} line={l.line} time={clockTime(l.at)} />
              ))}
            </ListCard>
          ),
        }));

  return (
    <GroupPage tab="/activity" {...pull} days={days}>
      <View style={styles.filters} accessibilityRole="radiogroup" accessibilityLabel="Show">
        {SHOWS.map((s) => {
          const checked = s.key === show;
          return (
            <Pressable
              key={s.key}
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              onPress={() => choose(s.key)}
              style={[styles.filter, checked && styles.chosen]}
            >
              <Text maxFontSizeMultiplier={SNUG} style={[styles.filterText, checked && styles.chosenText]} numberOfLines={1}>
                {s.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {show === "plans" && target !== null && (
        <Card>
          <Text accessibilityRole="header" style={styles.scopeTitle}>
            {history.data?.scope ? `History of ${history.data.scope.title}` : "One plan's history"}
          </Text>
          {history.data?.scope && <Text testID="plan-scope-detail" style={styles.small}>{history.data.scope.detail}</Text>}
          <Button title="Show all plans" variant="secondary" onPress={() => choose("plans")} />
        </Card>
      )}
      {invalid && show === "plans" ? (
        <Card>
          <Text accessibilityRole="alert" style={styles.nothing}>{HISTORY_MESSAGES.invalid}</Text>
        </Card>
      ) : show === "plans" ? (
        <LoadState state={history}>
          {({ entries, missing, absent }) => (
            <>
              <ErrorBanner message={missing > 0 ? HISTORY_MESSAGES.partial(missing) : null} />
              {absent && (
                <Card>
                  <Text accessibilityRole="alert" style={styles.nothing}>{HISTORY_MESSAGES.absent}</Text>
                </Card>
              )}
              {!absent && entries.length === 0 && (
                <Card>
                  <Text style={styles.nothing}>{target !== null ? HISTORY_MESSAGES.none : "No plan history in this group yet."}</Text>
                </Card>
              )}
            </>
          )}
        </LoadState>
      ) : (
        <LoadState state={feed}>
          {() =>
            lines.length === 0 && (
              <Card>
                <Text style={styles.nothing}>Nothing has happened in this group yet.</Text>
              </Card>
            )
          }
        </LoadState>
      )}
    </GroupPage>
  );
}

const words = (line: ActivityLine) => line.parts.map((p) => p.text).join("");

/** What happened, with the face of who did it and a small icon for what. A plan's entries have a day, not a time. */
function Row({ line, time }: { line: ActivityLine; time?: string }) {
  const styles = useStyles();
  const c = useColors();
  const color = line.icon === "payment" ? c.owed : c.muted;
  return (
    <View style={styles.row}>
      {line.who === null ? (
        <View style={styles.nobody}>
          <Icon name={ICONS[line.icon]} color={color} size={20} />
        </View>
      ) : (
        <View>
          <Avatar name={line.who} size={40} />
          <View style={styles.badge}>
            <Icon name={ICONS[line.icon]} color={color} size={13} />
          </View>
        </View>
      )}
      <View style={styles.grow}>
        <Text testID="activity-line" style={styles.text}>
          {line.parts.map((p, i) => (
            <Text key={i} style={p.strong && styles.strong}>
              {p.text}
            </Text>
          ))}
        </Text>
        {line.detail && <Text style={styles.small}>{line.detail}</Text>}
        {time && <Text style={styles.small}>{time}</Text>}
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  filters: { flexDirection: "row", gap: space.xs, padding: space.xs, borderRadius: 12, backgroundColor: c.track },
  filter: { flex: 1, minHeight: 40, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xs },
  chosen: { backgroundColor: c.card },
  filterText: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  chosenText: { color: c.text },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64 },
  nobody: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: c.subtle },
  // The card's own colour around it cuts it out of the face.
  badge: { position: "absolute", right: -5, bottom: -5, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.card, backgroundColor: c.subtle, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, gap: 2 },
  proof: { paddingHorizontal: 14, paddingBottom: space.md },
  text: { fontSize: font.sm + 1, lineHeight: 21, color: c.text },
  strong: { fontWeight: "600" },
  small: { fontSize: 13, color: c.muted },
  nothing: { fontSize: font.base, color: c.muted, textAlign: "center" },
  scopeTitle: { fontSize: font.base, fontWeight: "700", color: c.text },
}));
