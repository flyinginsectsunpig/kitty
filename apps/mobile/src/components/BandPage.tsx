import type { ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardCover } from "../hooks/useKeyboardCover";
import { font, makeStyles, space, useColors } from "../theme";
import { Icon } from "./Icon";

const LIFT = 28; // how far the first card sits over the band's lower edge

/**
 * A page with a coloured top: a back arrow and the title pinned on it, the rest scrolling below, and whatever goes in
 * `footer` fixed at the bottom, above the keyboard.
 */
export function BandPage({ band, title, onBack, right, big, children, footer, onRefresh, refreshing = false, scroll = true, filled = false }: {
  band: string;
  title: ReactNode;
  /** Without it there's no arrow: a tab, or a page there's no way back from. */
  onBack?: () => void;
  /** At the end of the title's row. */
  right?: ReactNode;
  /** On the colour, under the title. With it, the first child overlaps the colour's edge, so that child should be a card. */
  big?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Off for a page that lays itself out in the space there is. */
  scroll?: boolean;
  /** The whole page in the band's colour, not only its top. */
  filled?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { covered, onLayout } = useKeyboardCover();
  const bottom = Math.max(insets.bottom, covered);
  const under = footer ? 0 : bottom;
  return (
    <View testID="band-page" style={[styles.page, { backgroundColor: filled ? band : c.bg }]} onLayout={onLayout}>
      <View testID="band" style={[styles.top, !onBack && styles.noArrow, { backgroundColor: band, paddingTop: insets.top + space.xs }]}>
        {onBack && (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={styles.back}>
            <Icon name="back" color={c.text} size={24} />
          </Pressable>
        )}
        {typeof title === "string" ? (
          <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
            {title}
          </Text>
        ) : (
          <View style={styles.grow}>{title}</View>
        )}
        {right}
      </View>
      {scroll ? (
        <ScrollView
          testID="screen"
          style={styles.grow}
          contentContainerStyle={{ paddingBottom: space.lg + under }}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}
        >
          {big && <View style={[styles.big, { backgroundColor: band }]}>{big}</View>}
          <View style={[styles.content, big ? styles.lifted : null]}>{children}</View>
        </ScrollView>
      ) : (
        <View testID="screen" style={[styles.grow, { paddingBottom: under }]}>
          {big && <View style={{ backgroundColor: band }}>{big}</View>}
          {children}
        </View>
      )}
      {footer && (
        <View testID="band-footer" style={[styles.footer, { paddingBottom: space.md + bottom }]}>
          {footer}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flex: 1 },
  grow: { flex: 1 },
  top: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.xs, paddingRight: space.lg, paddingBottom: space.xs },
  noArrow: { paddingLeft: space.lg, minHeight: 56 },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: font.lg + 1, fontWeight: "700", color: c.text },
  big: { paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: LIFT + space.lg },
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.lg },
  lifted: { paddingTop: 0, marginTop: -LIFT },
  footer: { gap: space.sm, paddingTop: space.md, paddingHorizontal: space.lg, backgroundColor: c.card, borderTopWidth: 1, borderTopColor: c.border },
}));
