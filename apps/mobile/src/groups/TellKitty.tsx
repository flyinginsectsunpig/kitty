import { usePathname } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { PlainEntry } from "../components/PlainEntry";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, space, useColors } from "../theme";

type Handlers = {
  /** A payment was recorded: the balances behind the panel have changed. */
  onChanged: () => void;
  /** An expense was saved into this group, and the panel has closed. */
  onSaved: () => void;
};

const TellKittyContext = createContext<{ open: () => void; handlers: { current: Handlers | null } } | null>(null);

/**
 * The "Tell Kitty" panel: today's typing box, raised over a group's page. It belongs to the group, not to one tab, so
 * the conversation, a card not saved yet and half-typed words are still there after closing it or changing tabs, until
 * the person leaves the group.
 */
export function TellKittyProvider({ groupId, children }: { groupId: string; children: ReactNode }) {
  const styles = useStyles();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { online } = useOffline();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false); // drawn from the first time it's opened, then kept
  const [height, setHeight] = useState(0);
  const keyboardTop = useKeyboardTop();
  const handlers = useRef<Handlers | null>(null);
  const value = useMemo(
    () => ({
      handlers,
      open: () => {
        setUsed(true);
        setOpen(true);
      },
    }),
    [],
  );

  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]); // it sent the person to another page: don't cover it

  useEffect(() => {
    if (!open) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setOpen(false);
      return true;
    });
    return () => back.remove();
  }, [open]);

  return (
    <TellKittyContext.Provider value={value}>
      <View style={styles.fill} importantForAccessibility={open ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={open}>
        {children}
      </View>
      {used && (
        // Not a Modal: that would throw away what's inside each time it closed.
        <View style={[StyleSheet.absoluteFill, !open && styles.gone]} accessibilityViewIsModal={open}>
          <Pressable testID="tell-kitty-backdrop" importantForAccessibility="no" accessible={false} style={[StyleSheet.absoluteFill, styles.backdrop]} onPress={() => setOpen(false)} />
          <View pointerEvents="box-none" testID="tell-kitty-panel" style={styles.bottom} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
            <View testID="tell-kitty-sheet" style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, height - keyboardTop) + space.md, marginTop: insets.top + space.xl }]}>
              <View style={styles.top}>
                <Text accessibilityRole="header" style={styles.title}>
                  Tell Kitty
                </Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setOpen(false)} style={styles.close}>
                  <Icon name="close" color={c.muted} />
                </Pressable>
              </View>
              <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
                <PlainEntry
                  key={groupId} // what was typed for one group never shows in another
                  groupId={groupId}
                  offline={!online}
                  active={open}
                  onChanged={() => handlers.current?.onChanged()}
                  onSaved={() => {
                    setOpen(false);
                    handlers.current?.onSaved();
                  }}
                />
              </ScrollView>
            </View>
          </View>
        </View>
      )}
    </TellKittyContext.Provider>
  );
}

/** Where the keyboard starts, from the top of the window; Infinity when it's down. The sheet runs on behind it. */
function useKeyboardTop(): number {
  const [top, setTop] = useState(Infinity);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (e) => setTop(e.endCoordinates.screenY));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setTop(Infinity));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return top;
}

/** For the page under the panel: hear about what's saved in it, and get the function that raises it. */
export function useTellKitty(page: Handlers): () => void {
  const context = useContext(TellKittyContext);
  if (!context) throw new Error("useTellKitty must be used inside a group's screens.");
  const latest = useRef(page);
  latest.current = page;
  const { handlers, open } = context;
  useEffect(() => {
    const mine: Handlers = { onChanged: () => latest.current.onChanged(), onSaved: () => latest.current.onSaved() };
    handlers.current = mine;
    return () => {
      if (handlers.current === mine) handlers.current = null;
    };
  }, [handlers]);
  return useCallback(() => open(), [open]);
}

const useStyles = makeStyles((c) => ({
  fill: { flex: 1 },
  gone: { display: "none" },
  backdrop: { backgroundColor: "rgba(0,0,0,0.45)" },
  bottom: { flex: 1, justifyContent: "flex-end" },
  sheet: { flexShrink: 1, backgroundColor: c.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  top: { flexDirection: "row", alignItems: "center", paddingLeft: space.xl, paddingRight: space.sm, paddingTop: space.sm },
  title: { flex: 1, fontSize: font.lg, fontWeight: "700", color: c.text },
  close: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  scroll: { flexGrow: 0 },
  content: { paddingHorizontal: space.lg, paddingBottom: space.xs },
}));
