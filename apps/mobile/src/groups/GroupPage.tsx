import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, Text, useColorScheme, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "../components/Avatar";
import { Icon } from "../components/Icon";
import { useGroup } from "../group/GroupContext";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, space } from "../theme";
import { useBand } from "./colour";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/settle", label: "Settle up" },
  { path: "/members", label: "People" },
  { path: "/activity", label: "Activity" },
] as const;

export type GroupTab = (typeof TABS)[number]["path"];

const FACES = 4;
const FACE = 28;

/** One of a group's four tabs: the top in the group's colour, pinned, over a scrolling page. */
export function GroupPage({ tab, children, onRefresh, refreshing = false }: { tab: GroupTab; children: ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  const styles = useStyles();
  const band = useBand(useGroup().group.id);
  return (
    <View style={styles.page}>
      <View testID="group-band" style={{ backgroundColor: band.band }}>
        <TitleBar />
        <Tabs active={tab} />
      </View>
      <ScrollView
        testID="screen"
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}
      >
        {children}
      </ScrollView>
    </View>
  );
}

function TitleBar() {
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { group } = useGroup();
  const band = useBand(group.id);
  // Opened from a link there's nothing behind this page: go to the groups instead.
  const back = () => (router.canGoBack() ? router.back() : router.replace("/groups"));
  return (
    <View style={[styles.title, { paddingTop: insets.top + space.xs }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={styles.back}>
        <Icon name="back" color={band.text} size={24} />
      </Pressable>
      <Text accessibilityRole="header" style={styles.name} numberOfLines={1}>
        {group.name}
      </Text>
      <Faces names={group.members.map((m) => m.displayName)} edge={band.band} />
    </View>
  );
}

/** The members' faces, small and overlapping. Decoration: People has the list, so a screen reader skips them. */
function Faces({ names, edge }: { names: string[]; edge: string }) {
  const styles = useStyles();
  const more = names.length - FACES;
  return (
    <View testID="group-faces" style={styles.faces} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {names.slice(0, FACES).map((name, i) => (
        <View key={i} style={[styles.face, i > 0 && styles.overlap, { borderColor: edge, backgroundColor: edge }]}>
          <Avatar name={name} size={FACE} />
        </View>
      ))}
      {more > 0 && <Text style={styles.more}>{`+${more}`}</Text>}
    </View>
  );
}

/** The group's sections, as on web: switching replaces the screen rather than stacking it. */
function Tabs({ active }: { active: GroupTab }) {
  const styles = useStyles();
  const router = useRouter();
  const { group } = useGroup();
  const { online } = useOffline(); // only the overview opens offline (from its saved copy)
  const dark = useColorScheme() === "dark";
  return (
    <View style={[styles.tabs, { backgroundColor: dark ? "rgba(0,0,0,0.28)" : "rgba(255,255,255,0.55)" }]} accessibilityRole="tablist">
      {TABS.map((t) => {
        const selected = t.path === active;
        const off = !online && !selected && t.path !== "";
        return (
          <Pressable
            key={t.path}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled: off }}
            disabled={off}
            onPress={() => !selected && router.replace(`/groups/${group.id}${t.path}`)}
            style={[styles.tab, selected && styles.selected, off && styles.off]}
          >
            <Text style={[styles.tabText, selected && styles.selectedText]} numberOfLines={1}>
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flex: 1, backgroundColor: c.bg },
  content: { padding: space.lg, gap: space.md },
  title: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.xs, paddingRight: space.lg, paddingBottom: space.xs },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  name: { flex: 1, fontSize: font.lg + 1, fontWeight: "700", color: c.text },
  faces: { flexDirection: "row", alignItems: "center" },
  face: { borderWidth: 2, borderRadius: FACE },
  overlap: { marginLeft: -10 },
  more: { marginLeft: space.xs, fontSize: font.sm, fontWeight: "600", color: c.muted },
  tabs: { flexDirection: "row", gap: space.xs, padding: space.xs, borderRadius: 12, marginHorizontal: space.lg, marginTop: space.xs, marginBottom: space.md },
  tab: { flex: 1, minHeight: 40, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xs },
  selected: { backgroundColor: c.card },
  off: { opacity: 0.4 },
  tabText: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  selectedText: { color: c.text },
}));
