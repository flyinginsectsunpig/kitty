import type { SpinDto } from "@kitty/api-client";
import { activitySentence, spinActivity } from "@kitty/core";
import { StyleSheet, Text, View } from "react-native";
import { GroupNav } from "../../../../components/GroupNav";
import { Card, LoadState, Screen } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { useLoad } from "../../../../hooks/useLoad";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, space } from "../../../../theme";

const when = (iso: string) => new Date(iso).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });

export default function ActivityScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const feed = useLoad(() => ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: group.id }, query: { limit: 100 } } }), [ledger, group.id]);

  return (
    <Screen onRefresh={() => void feed.reload()} refreshing={feed.loading && feed.data !== null}>
      <GroupNav groupId={group.id} active="/activity" />
      <LoadState state={feed}>
        {(entries) => (
          <Card>
            {entries.length === 0 && <Text style={styles.muted}>Nothing has happened in this group yet.</Text>}
            {entries.map((a) => (
              <View key={a.id} style={styles.entry}>
                {a.entityType === "spin" && a.after ? (
                  <SpinLine line={spinActivity(a.after as unknown as SpinDto)} />
                ) : (
                  <Text testID="activity-line" style={styles.body}>
                    {activitySentence(a, me.userId)}
                  </Text>
                )}
                <Text style={styles.small}>{when(a.at)}</Text>
              </View>
            ))}
          </Card>
        )}
      </LoadState>
    </Screen>
  );
}

function SpinLine({ line }: { line: { text: string; detail: string } }) {
  const styles = useStyles();
  return (
    <>
      <Text testID="activity-line" style={styles.body}>{line.text}</Text>
      <Text style={styles.small}>{line.detail}</Text>
    </>
  );
}

const useStyles = makeStyles((c) => ({
  entry: { paddingVertical: space.sm, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border },
  body: { fontSize: font.sm, color: c.text },
  small: { fontSize: 12, color: c.muted },
  muted: { fontSize: font.sm, color: c.muted },
}));
