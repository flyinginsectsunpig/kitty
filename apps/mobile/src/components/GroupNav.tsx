import { useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space } from "../theme";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/settle", label: "Settle up" },
  { path: "/members", label: "People" },
  { path: "/activity", label: "Activity" },
] as const;

export type GroupTab = (typeof TABS)[number]["path"];

/** The group's sections, as on web: switching replaces the screen rather than stacking it. */
export function GroupNav({ groupId, active }: { groupId: string; active: GroupTab }) {
  const styles = useStyles();
  const router = useRouter();
  const { online } = useOffline(); // only the overview opens offline (from its saved copy)
  return (
    <View style={styles.bar} accessibilityRole="tablist">
      {TABS.map((t) => {
        const selected = t.path === active;
        const off = !online && !selected && t.path !== "";
        return (
          <Pressable
            key={t.path}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled: off }}
            disabled={off}
            onPress={() => !selected && router.replace(`/groups/${groupId}${t.path}`)}
            style={[styles.tab, selected && styles.selected, off && styles.off]}
          >
            <Text style={[styles.text, selected && styles.selectedText]} numberOfLines={1}>
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  off: { opacity: 0.4 },
  bar: { flexDirection: "row", gap: space.xs, padding: space.xs, borderRadius: radius.field, backgroundColor: c.track },
  tab: { flex: 1, minHeight: 40, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xs },
  selected: { backgroundColor: c.card },
  text: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  selectedText: { color: c.text },
}));
