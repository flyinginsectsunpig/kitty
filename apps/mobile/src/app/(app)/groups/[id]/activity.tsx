import { activityLine, loadActivity, type ActivityIcon, type ActivityLine } from "@kitty/core";
import { Text, View } from "react-native";
import { Avatar } from "../../../../components/Avatar";
import { Icon, type IconName } from "../../../../components/Icon";
import { Card, LoadState } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { byDay } from "../../../../groups/days";
import { GroupPage } from "../../../../groups/GroupPage";
import { ListCard } from "../../../../groups/ListCard";
import { useLoad } from "../../../../hooks/useLoad";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useLedger } from "../../../../ledger";
import { clockTime, localToday } from "../../../../lib/day-month";
import { font, makeStyles, space, useColors } from "../../../../theme";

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

export default function ActivityScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const people = { meUserId: me.userId, members: group.members };
  const feed = useLoad(
    () => loadActivity((before) => ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: group.id }, query: { limit: 100, before } } }), people),
    [ledger, group.id],
  );
  const pull = usePullToRefresh(feed.reload);
  const lines = (feed.data ?? []).flatMap((a) => {
    const line = activityLine(a, people);
    return line ? [{ id: a.id, at: new Date(a.at), line }] : [];
  });

  return (
    <GroupPage
      tab="/activity"
      {...pull}
      days={byDay(lines, (l) => localToday(l.at), localToday()).map((d) => ({
        key: d.day,
        title: d.title,
        node: (
          <ListCard>
            {d.items.map((l) => (
              <Row key={l.id} line={l.line} time={clockTime(l.at)} />
            ))}
          </ListCard>
        ),
      }))}
    >
      <LoadState state={feed}>
        {() =>
          lines.length === 0 && (
            <Card>
              <Text style={styles.nothing}>Nothing has happened in this group yet.</Text>
            </Card>
          )
        }
      </LoadState>
    </GroupPage>
  );
}

/** What happened, with the face of who did it and a small icon for what. */
function Row({ line, time }: { line: ActivityLine; time: string }) {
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
        <Text style={styles.small}>{time}</Text>
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64 },
  nobody: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: c.subtle },
  // The card's own colour around it cuts it out of the face.
  badge: { position: "absolute", right: -5, bottom: -5, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.card, backgroundColor: c.subtle, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, gap: 2 },
  text: { fontSize: font.sm + 1, lineHeight: 21, color: c.text },
  strong: { fontWeight: "600" },
  small: { fontSize: 13, color: c.muted },
  nothing: { fontSize: font.base, color: c.muted, textAlign: "center" },
}));
