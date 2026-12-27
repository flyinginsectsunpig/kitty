import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBand } from "../groups/colour";
import { useKeyboardCover } from "../hooks/useKeyboardCover";
import { font, makeStyles, space, useColors } from "../theme";
import { Icon } from "./Icon";

const LIFT = 28; // how far the first card sits over the colour's lower edge

/**
 * A form that fills the screen: a top in the group's colour with × and a title, the one big thing to fill in, the rest
 * scrolling below it, and the main button fixed at the bottom, above the keyboard.
 */
export function FormPage({ group, title, onClose, big, children, footer, opened = null }: {
  /** Its colour is the page's. A group that's only just being made has no colour yet: just its id. */
  group: { id: string; colour?: string | null };
  title: string;
  onClose: () => void;
  /** On the colour. With it, the first child overlaps the colour's edge, so that child should be a card. */
  big?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Which part near the end is open, if any: the page scrolls down to show it when that changes. */
  opened?: string | null;
}) {
  const styles = useStyles();
  const band = useBand(group);
  const insets = useSafeAreaInsets();
  const { covered, onLayout } = useKeyboardCover();
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const show = useRef(false);
  useEffect(() => {
    show.current = opened !== null; // scrolled to once it has its size, below
  }, [opened]);
  const bottom = Math.max(insets.bottom, covered);
  return (
    <View testID="form-page" style={styles.page} onLayout={onLayout}>
      <View testID="form-band" style={[styles.title, { backgroundColor: band.band, paddingTop: insets.top + space.xs }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}>
          <Icon name="close" color={band.text} size={24} />
        </Pressable>
        <Text accessibilityRole="header" style={styles.titleText} numberOfLines={1}>
          {title}
        </Text>
      </View>
      <ScrollView
        testID="form-fields"
        ref={scroller}
        onContentSizeChange={() => {
          if (show.current) scroller.current?.scrollToEnd({ animated: true });
          show.current = false;
        }}
        style={styles.page}
        contentContainerStyle={{ paddingBottom: space.lg + (footer ? 0 : bottom) }}
        keyboardShouldPersistTaps="handled"
      >
        {big && <View style={[styles.big, { backgroundColor: band.band }]}>{big}</View>}
        <View style={[styles.content, big != null && styles.lifted]}>{children}</View>
      </ScrollView>
      {footer && <View testID="form-button" style={[styles.footer, { paddingBottom: space.md + bottom }]}>{footer}</View>}
    </View>
  );
}

const BIG = { most: 50, least: 22, digit: 0.62 }; // a digit's width, as a share of the font size

/** The font size at which `text` fits in `width`; past the smallest, the box scrolls sideways. */
export function sizeToFit(text: string, width: number): number {
  return Math.max(BIG.least, Math.min(BIG.most, Math.floor(width / (text.length * BIG.digit))));
}

/** The form's one big box, written straight on the colour. `beside`: the width of whatever is to its right. */
export function BigInput({ group, label, prefix = "", beside = 0, value, placeholder = "", ...input }: {
  group: { id: string; colour?: string | null };
  label: string;
  prefix?: string;
  beside?: number;
  value: string;
} & TextInputProps) {
  const styles = useStyles();
  const band = useBand(group);
  const c = useColors();
  const { width } = useWindowDimensions();
  const fontSize = sizeToFit(prefix + (value || placeholder), width - space.lg * 2 - beside);
  return (
    <View style={styles.bigRow}>
      {prefix !== "" && (
        <Text style={[styles.prefix, { color: band.muted, fontSize: fontSize * 0.6 }]} allowFontScaling={false} importantForAccessibility="no">
          {prefix}
        </Text>
      )}
      <TextInput
        accessibilityLabel={label}
        allowFontScaling={false}
        placeholder={placeholder}
        placeholderTextColor={c.faint}
        value={value}
        style={[styles.bigInput, { color: band.text, fontSize }]}
        {...input}
      />
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  page: { flex: 1, backgroundColor: c.bg },
  title: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.xs, paddingRight: space.lg, paddingBottom: space.xs },
  close: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  titleText: { flex: 1, fontSize: font.lg + 1, fontWeight: "700", color: c.text },
  big: { paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: LIFT + space.lg, gap: space.sm },
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.lg },
  lifted: { paddingTop: 0, marginTop: -LIFT },
  footer: { gap: space.sm, paddingTop: space.md, paddingHorizontal: space.lg, backgroundColor: c.card, borderTopWidth: 1, borderTopColor: c.border },
  bigRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.xs },
  prefix: { fontWeight: "700" },
  bigInput: { flex: 1, height: 68, padding: 0, fontWeight: "700", includeFontPadding: false },
}));
