import { Link } from "expo-router";
import { useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { font, makeStyles, space, useColors } from "../theme";

const SIZE = 50;

/** Room the page leaves under its last line, so the bar never hides it. */
export const BAR_HEIGHT = SIZE + space.md * 2;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Adding something, always in reach: a box that raises Tell Kitty, and a + that opens the form. `folded`: only the +. */
export function BottomBar({ groupId, online, onTell, folded }: { groupId: string; online: boolean; onTell: () => void; folded: boolean }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const fold = useRef(new Animated.Value(folded ? 1 : 0)).current;
  const shown = useRef(folded);
  useEffect(() => {
    if (shown.current === folded) return; // already there: nothing to play when the page opens
    shown.current = folded;
    // Not the native driver: the + changes its corners, which that can't do.
    const turn = Animated.timing(fold, { toValue: folded ? 1 : 0, duration: 200, useNativeDriver: false });
    turn.start();
    return () => turn.stop();
  }, [fold, folded]);
  const to = (open: number, shut: number) => fold.interpolate({ inputRange: [0, 1], outputRange: [open, shut] });
  return (
    <View pointerEvents="box-none" style={[styles.bar, { paddingBottom: insets.bottom + space.md }]}>
      <Animated.View pointerEvents={folded ? "none" : "auto"} style={[StyleSheet.absoluteFill, styles.back, { opacity: to(1, 0) }]} />
      <AnimatedPressable
        pointerEvents={folded ? "none" : "auto"}
        importantForAccessibility={folded ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={folded}
        accessibilityRole="button"
        accessibilityLabel={online ? "Tell Kitty" : "Tell Kitty, needs a connection"}
        accessibilityHint="Type an expense or a question in a sentence"
        accessibilityState={{ disabled: !online }}
        disabled={!online}
        onPress={onTell}
        style={[styles.box, { opacity: to(online ? 1 : 0.5, 0), transform: [{ translateX: to(0, 60) }] }]}
      >
        <Text style={styles.hint} numberOfLines={1}>
          {online ? "petrol R600 with Sam…" : "Needs a connection"}
        </Text>
      </AnimatedPressable>
      <Link href={`/groups/${groupId}/expenses/new`} asChild>
        <Plus radius={to(14, SIZE / 2)} scale={to(1, 1.12)} lift={to(0, 6)} />
      </Link>
    </View>
  );
}

/** Takes only `onPress` from the link around it, so it stays a button to a screen reader. */
type Look = Animated.AnimatedInterpolation<number>;
function Plus({ onPress, radius, scale, lift }: { onPress?: () => void; radius: Look; scale: Look; lift: Look }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Animated.View style={[styles.plus, { borderRadius: radius, elevation: lift, transform: [{ scale }] }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Add an expense" onPress={onPress} style={({ pressed }) => [styles.press, pressed && styles.pressed]}>
        <Icon name="plus" color={c.onBrand} size={26} />
      </Pressable>
    </Animated.View>
  );
}

const useStyles = makeStyles((c) => ({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  back: { backgroundColor: c.card, borderTopWidth: 1, borderColor: c.border },
  box: { flex: 1, height: SIZE, borderRadius: 14, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.bg, justifyContent: "center", paddingHorizontal: 14 },
  hint: { fontSize: font.base, color: c.muted },
  plus: { width: SIZE, height: SIZE, backgroundColor: c.brand600 },
  press: { flex: 1, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.85 },
}));
