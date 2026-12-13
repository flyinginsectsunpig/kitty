import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Icon } from "../components/Icon";
import { art } from "../mascot/art.generated";
import { ArtPaths } from "../mascot/CatArt";
import { font, makeStyles, space, useColors } from "../theme";

// The paw comes in, presses, goes, and the stamp is left on its own for a moment. Milliseconds from the start.
const DOWN = 350;
const UP = 470;
const GONE = 820;
const END = 1170;
const STILL = 600; // with animations removed: how long the stamp just sits there
const FOLD = 300;

// The drawn paw, in its own units: the middle of its pad, and where its arm ends (it goes on to the edge of the card).
const PAW = { px: 55, left: 0.15, top: 0.2, height: 1.9, middle: { x: 1.14, y: 1.207 }, arm: { x: 5.69, y: 0.793, width: 0.991, outline: 1.121 } };
const MIDDLE = { x: (PAW.middle.x - PAW.left) * PAW.px, y: (PAW.middle.y - PAW.top) * PAW.px };
const STAMP = { left: space.xl, width: 124 };

/**
 * Lies over the lower part of a payment's card (its parent): a paw reaches in, presses, and leaves "Paid" behind. The
 * names and the amount are above it, so it never covers them.
 */
export function PaidStamp({ onDone, reduceMotion }: { onDone: () => void; reduceMotion: boolean }) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const clock = useRef(new Animated.Value(0)).current;
  const tell = useRef(onDone);
  tell.current = onDone;
  useEffect(() => {
    if (reduceMotion) {
      clock.setValue(END);
      const timer = setTimeout(() => tell.current(), STILL);
      return () => clearTimeout(timer);
    }
    const run = Animated.timing(clock, { toValue: END, duration: END, easing: Easing.linear, useNativeDriver: true });
    run.start(({ finished }) => finished && tell.current());
    return () => run.stop();
  }, [clock, reduceMotion]);
  const at = (inputRange: number[], outputRange: number[]) => clock.interpolate({ inputRange, outputRange, extrapolate: "clamp" });
  return (
    <View testID="paid-stamp" pointerEvents="none" style={styles.over}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.veil, { opacity: at([100, DOWN], [0, 0.85]) }]} />
      <Animated.View style={[styles.spot, { opacity: at([DOWN + 20, DOWN + 21], [0, 1]) }]}>
        <View style={styles.ink}>
          <InkPaw size={22} />
          <Text style={styles.paid}>Paid</Text>
        </View>
      </Animated.View>
      {!reduceMotion && (
        <Animated.View
          testID="stamping-paw"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[
            styles.paw,
            {
              transform: [
                { translateX: at([0, 110, 230, DOWN, UP, 590, 710, GONE], [1, 0.45, 0.12, 0, 0, 0.12, 0.45, 1].map((x) => x * width)) },
                { scale: at([DOWN - 60, DOWN, UP - 40, UP + 60], [1.12, 0.97, 0.97, 1.1]) },
              ],
            },
          ]}
        >
          <ReachingPaw width={width} />
        </Animated.View>
      )}
    </View>
  );
}

/** The stamping paw, its arm carried on past the right-hand edge. */
function ReachingPaw({ width }: { width: number }) {
  const { arm } = PAW;
  const rest = `M${arm.x} ${arm.y}H${PAW.left + width / PAW.px + 1}`;
  return (
    <Svg width={width} height={PAW.height * PAW.px} viewBox={`${PAW.left} ${PAW.top} ${width / PAW.px} ${PAW.height}`} accessible={false}>
      <Path d={rest} stroke="#c2410c" strokeWidth={arm.outline} />
      <ArtPaths layer={art.stampPaw} />
      <Path d={rest} stroke="#f97316" strokeWidth={arm.width} />
    </Svg>
  );
}

function InkPaw({ size }: { size: number }) {
  return <Icon name="paw" color={useColors().owed} size={size} />;
}

/** A card that can fold away: `folding` closes it up, then says so. */
export function Folding({ folding, onFolded, children }: { folding: boolean; onFolded: () => void; children: ReactNode }) {
  const [height, setHeight] = useState(0);
  const open = useRef(new Animated.Value(1)).current;
  const tell = useRef(onFolded);
  tell.current = onFolded;
  useEffect(() => {
    if (!folding) return;
    // Its height changes, and everything under it moves up: that can't run on the native driver.
    const fold = Animated.timing(open, { toValue: 0, duration: FOLD, easing: Easing.inOut(Easing.quad), useNativeDriver: false });
    fold.start(({ finished }) => finished && tell.current());
    return () => fold.stop();
  }, [folding, open]);
  return (
    <Animated.View
      onLayout={({ nativeEvent: { layout } }) => !folding && setHeight(layout.height)}
      style={
        folding && {
          overflow: "hidden",
          opacity: open,
          height: open.interpolate({ inputRange: [0, 1], outputRange: [0, height] }),
          marginBottom: open.interpolate({ inputRange: [0, 1], outputRange: [-space.lg, 0] }), // the page's gap goes with it
        }
      }
    >
      {children}
    </Animated.View>
  );
}

/** Everyone's settled. `land`: the last payment was just stamped, so this comes down too; otherwise it's just there. */
export function AllSquare({ land }: { land: boolean }) {
  const styles = useStyles();
  const down = useRef(new Animated.Value(land ? 0 : 1)).current;
  useEffect(() => {
    const drop = Animated.timing(down, { toValue: 1, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: true });
    drop.start();
    return () => drop.stop();
  }, [down]);
  return (
    <View style={styles.square} testID={land ? "all-square-landing" : undefined}>
      <Animated.View style={{ opacity: down, transform: [{ scale: down.interpolate({ inputRange: [0, 1], outputRange: [1.7, 1] }) }] }}>
        <View style={[styles.ink, styles.big]}>
          <InkPaw size={32} />
          <Text style={[styles.paid, styles.bigText]}>All square</Text>
        </View>
      </Animated.View>
      <Text style={styles.nobody}>Nobody owes anybody anything.</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  over: { ...StyleSheet.absoluteFill, left: -space.lg, right: -space.lg, bottom: -space.lg, overflow: "hidden", borderBottomLeftRadius: 21, borderBottomRightRadius: 21 },
  veil: { backgroundColor: c.card },
  spot: { position: "absolute", left: STAMP.left, top: 0, bottom: 0, width: STAMP.width, alignItems: "center", justifyContent: "center" },
  ink: { flexDirection: "row", alignItems: "center", gap: space.sm, borderWidth: 3, borderColor: c.owed, borderRadius: 11, paddingVertical: 5, paddingLeft: 10, paddingRight: 14, backgroundColor: c.card, transform: [{ rotate: "-6deg" }] },
  paid: { fontSize: font.xl, fontWeight: "700", color: c.owed },
  // Its pad is over the middle of the stamp.
  paw: { position: "absolute", left: STAMP.left + STAMP.width / 2 - MIDDLE.x, top: "50%", marginTop: -MIDDLE.y },
  square: { alignItems: "center", gap: space.lg, paddingVertical: space.xl },
  big: { borderWidth: 4, borderRadius: 14, paddingVertical: space.sm, paddingLeft: 14, paddingRight: 18, backgroundColor: "transparent" },
  bigText: { fontSize: font.title, fontWeight: "700" },
  nobody: { fontSize: font.base, color: c.muted, textAlign: "center" },
}));
