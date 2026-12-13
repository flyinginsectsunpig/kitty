import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Animated, Pressable, RefreshControl, Text, useWindowDimensions, View, type ScrollView, type NativeScrollEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "../components/Avatar";
import { Icon } from "../components/Icon";
import { useGroup } from "../group/GroupContext";
import { useKeyboardCover } from "../hooks/useKeyboardCover";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, SNUG, space } from "../theme";
import { BAR_HEIGHT } from "./BottomBar";
import { useBand } from "./colour";
import { FlyingCoin } from "./FlyingCoin";
import { CARD_LIFT, type HeroStage } from "./Hero";
import type { SavedExpense } from "./justSaved";
import { SectionTitle } from "./ListCard";
import { nextFold, OPEN } from "./scroll";
import type { Standing } from "./standing";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/settle", label: "Settle up" },
  { path: "/members", label: "People" },
  { path: "/activity", label: "Activity" },
] as const;

export type GroupTab = (typeof TABS)[number]["path"];

const FACES = 4;
const FACE = 28;
const HANDOVER = 40; // px of scrolling while the title bar takes the amount over

type Props = {
  tab: GroupTab;
  children: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** The Overview's big answer. With it, the tabs and the answer scroll away under the title; without it, the tabs stay. */
  hero?: ((stage: HeroStage) => ReactNode) | null;
  /** An expense that was just saved: the page goes to its top and the coin drops to the cat. Dragging the page ends it. */
  coin?: SavedExpense | null;
  onLanded?: () => void;
  /** What the title bar shows once the hero's answer has scrolled under it. */
  small?: Standing["small"];
  /** A list by day, after the children: each day's title sticks under the top while its day is on screen. */
  days?: { key: string; title: string; node: ReactNode }[];
  after?: ReactNode;
  /** The bar over the bottom of the page, folded while the page is being scrolled down. */
  footer?: (folded: boolean) => ReactNode;
};

/** One of a group's four tabs: the top in the group's colour, pinned, over a scrolling page. */
export function GroupPage({ tab, children, onRefresh, refreshing = false, hero, coin = null, onLanded, small, days = [], after, footer }: Props) {
  const styles = useStyles();
  const band = useBand(useGroup().group.id);
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  // Ending at the keyboard makes the page scroll to the box being typed in. The Overview has none of its own: there the
  // keyboard is the Tell Kitty panel's, and the page behind it stays put.
  const { covered, onLayout } = useKeyboardCover();
  const scrollY = useRef(new Animated.Value(0)).current;
  const fold = useRef(OPEN);
  const [folded, setFolded] = useState(false);
  const onScroll = useMemo(
    () =>
      Animated.event<NativeScrollEvent>([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: true,
        listener: ({ nativeEvent: e }) => {
          fold.current = nextFold(fold.current, e.contentOffset.y, e.contentSize.height, e.layoutMeasurement.height);
          setFolded(fold.current.folded);
        },
      }),
    [scrollY],
  );
  // How far down the big answer starts. A guess until it's been laid out, so nothing jumps.
  const [place, setPlace] = useState({ hero: 64, amount: 34 });
  const [barHeight, setBarHeight] = useState(insets.top + 60);
  const { width } = useWindowDimensions();
  const [mouth, setMouth] = useState({ x: width - 90, y: 60 }); // with no cat on the page, where it would have been
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const [caught, setCaught] = useState(false);
  useEffect(() => {
    if (coin) scroller.current?.scrollTo({ y: 0, animated: false });
    if (coin) setCaught(false);
  }, [coin]);
  const heroTop = barHeight + place.hero;
  const scrollingTop = tab === "";
  // Only the scroll view's own children can stick, so the page is a flat list: the top, the content, then title, day, title, day…
  const before = scrollingTop ? 2 : 1;
  return (
    <View testID="group-page" onLayout={onLayout} style={[styles.page, { paddingBottom: footer ? 0 : covered }]}>
      <View testID="group-band" style={{ backgroundColor: band.band }} onLayout={(e) => setBarHeight(e.nativeEvent.layout.height)}>
        <TitleBar small={small && { ...small, color: small.tone === "square" ? band.text : band[small.tone], scrollY, at: place.hero + place.amount, slides: !reduce }} />
        {!scrollingTop && <Tabs active={tab} />}
      </View>
      <Animated.ScrollView
        testID="screen"
        ref={scroller}
        onScroll={onScroll}
        onScrollBeginDrag={coin ? onLanded : undefined}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: space.lg + insets.bottom + (footer ? BAR_HEIGHT : 0) }}
        keyboardShouldPersistTaps="handled"
        stickyHeaderIndices={days.map((_, i) => before + i * 2)}
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}
      >
        {scrollingTop && (
          <View key="top" style={{ backgroundColor: band.band }}>
            <Tabs active={tab} />
            {hero && (
              <View onLayout={({ nativeEvent: { layout } }) => setPlace((p) => ({ ...p, hero: layout.y }))}>
                {hero({ scrollY: reduce ? null : scrollY, caught, onAmount: (amount) => setPlace((p) => ({ ...p, amount })), onMouth: setMouth })}
              </View>
            )}
          </View>
        )}
        <View key="content" style={[styles.content, hero != null && styles.lifted]}>
          {children}
        </View>
        {days.flatMap((d) => [
          <View key={`${d.key}:title`} style={styles.dayTitle}>
            <SectionTitle>{d.title}</SectionTitle>
          </View>,
          <View key={d.key} testID={`day-${d.key}`} style={styles.day}>
            {d.node}
          </View>,
        ])}
        {after && (
          <View key="after" style={styles.content}>
            {after}
          </View>
        )}
      </Animated.ScrollView>
      {footer?.(folded && !reduce)}
      {coin && (
        <FlyingCoin
          key={coin.expenseId}
          saved={coin}
          from={{ x: 130, y: heroTop + 24 }}
          to={{ x: mouth.x, y: heroTop + mouth.y }}
          onCaught={() => setCaught(true)}
          onLanded={() => onLanded?.()}
        />
      )}
    </View>
  );
}

type Small = { text: string; color: string; scrollY: Animated.Value; at: number; slides: boolean };

function TitleBar({ small }: { small?: Small | null }) {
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
      <View>
        <Animated.View style={small && { opacity: handOver(small, 1, 0) }}>
          <Faces names={group.members.map((m) => m.displayName)} edge={band.band} />
        </Animated.View>
        {small && (
          // The hero's answer again, for the eyes: a screen reader has already heard it.
          <Animated.View
            testID="small-amount"
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            style={[styles.small, { opacity: handOver(small, 0, 1) }, small.slides && { transform: [{ translateY: handOver(small, 10, 0) }] }]}
          >
            <Text style={[styles.smallText, { color: small.color }]} numberOfLines={1}>
              {small.text}
            </Text>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

/** From one value to the other as the big answer goes under the bar; all at once when animations are off. */
const handOver = ({ scrollY, at, slides }: Small, before: number, after: number) =>
  scrollY.interpolate({ inputRange: slides ? [at, at + HANDOVER] : [at + HANDOVER / 2, at + HANDOVER / 2 + 1], outputRange: [before, after], extrapolate: "clamp" });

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
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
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
            <Text maxFontSizeMultiplier={SNUG} style={[styles.tabText, selected && styles.selectedText]} numberOfLines={1}>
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
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.lg },
  lifted: { paddingTop: 0, marginTop: -CARD_LIFT }, // the card sits over the band's lower edge, in front of the cat
  dayTitle: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm, backgroundColor: c.bg },
  day: { paddingHorizontal: space.lg },
  title: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.xs, paddingRight: space.lg, paddingBottom: space.xs },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  name: { flex: 1, fontSize: font.lg + 1, fontWeight: "700", color: c.text },
  faces: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", height: FACE + 4 },
  small: { height: FACE + 4, marginTop: -(FACE + 4), alignItems: "flex-end", justifyContent: "center" }, // over the faces; the wider one sets the width
  smallText: { fontSize: font.base, fontWeight: "700" },
  face: { borderWidth: 2, borderRadius: FACE },
  overlap: { marginLeft: -10 },
  more: { marginLeft: space.xs, fontSize: font.sm, fontWeight: "600", color: c.muted },
  tabs: { flexDirection: "row", gap: space.xs, padding: space.xs, borderRadius: 12, marginHorizontal: space.lg, marginTop: space.xs, marginBottom: space.md, backgroundColor: c.bandBox },
  tab: { flex: 1, minHeight: 40, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xs },
  selected: { backgroundColor: c.card },
  off: { opacity: 0.4 },
  tabText: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  selectedText: { color: c.text },
}));
