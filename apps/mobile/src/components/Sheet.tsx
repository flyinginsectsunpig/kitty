import type { ReactNode, RefObject } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardCover } from "../hooks/useKeyboardCover";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { font, makeStyles, space, useColors } from "../theme";
import { Icon } from "./Icon";

const SETTLE_MS = 300; // Android says the panel is showing a moment before it will raise the keyboard for it

type Props = { title: string; open: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode; typeIn?: RefObject<TextInputInstance | null> };

/**
 * A panel raised from the bottom, over the page: × or the space around it or the phone's back button closes it. What's
 * inside is thrown away each time it closes. `typeIn` is the box to start typing in: not autoFocus, as Android leaves the
 * keyboard down for a box that gets the cursor while the panel is still opening.
 */
export function Sheet({ title, open, onClose, children, footer, typeIn }: Props) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const { covered, onLayout } = useKeyboardCover(); // the sheet runs on behind the keyboard
  if (!open) return null;
  return (
    <Modal testID="sheet" visible transparent statusBarTranslucent navigationBarTranslucent animationType={reduce ? "none" : "fade"} onRequestClose={onClose} onShow={() => void setTimeout(() => typeIn?.current?.focus(), SETTLE_MS)}>
      <Pressable testID="sheet-backdrop" importantForAccessibility="no" accessible={false} style={[StyleSheet.absoluteFill, styles.backdrop]} onPress={onClose} />
      <View pointerEvents="box-none" style={styles.bottom} onLayout={onLayout}>
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, covered) + space.md, marginTop: insets.top + space.xl }]}>
          <View style={styles.top}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}>
              <Icon name="close" color={c.muted} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
            {children}
          </ScrollView>
          {footer && <View style={styles.footer}>{footer}</View>}
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  backdrop: { backgroundColor: "rgba(0,0,0,0.45)" },
  bottom: { flex: 1, justifyContent: "flex-end" },
  sheet: { flexShrink: 1, backgroundColor: c.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderBottomWidth: 0, borderColor: c.border },
  top: { flexDirection: "row", alignItems: "center", paddingLeft: space.xl, paddingRight: space.sm, paddingTop: space.sm },
  title: { flex: 1, fontSize: font.lg, fontWeight: "700", color: c.text },
  close: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  scroll: { flexGrow: 0 },
  content: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  footer: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm },
}));
