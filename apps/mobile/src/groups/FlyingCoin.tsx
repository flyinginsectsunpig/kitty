import { formatMoney } from "@kitty/money";
import { useEffect, useRef } from "react";
import { Animated, Easing, Text } from "react-native";
import { font, makeStyles } from "../theme";
import type { SavedExpense } from "./justSaved";

const FLY = 1050;
const HELD = 0.28; // of the flight: the coin is shown, still, long enough to read
const ARC = 70;
const SMALL = 0.65;
const STEPS = 20;

type Point = { x: number; y: number };

/** The saved expense's whole amount, flying over the page to the cat. Decoration: a screen reader hears "Saved." */
export function FlyingCoin({ saved, from, to, onCaught, onLanded }: {
  saved: SavedExpense;
  from: Point;
  to: Point;
  /** It's reached the cat. */
  onCaught: () => void;
  /** It's gone. */
  onLanded: () => void;
}) {
  const styles = useStyles();
  const flight = useRef(new Animated.Value(0)).current;
  const drop = useRef(new Animated.Value(0)).current;
  const path = useRef({ from, to }).current; // the page may lay itself out again mid-flight: keep to one path
  const tell = useRef({ onCaught, onLanded });
  tell.current = { onCaught, onLanded };
  useEffect(() => {
    const fly = Animated.timing(flight, { toValue: 1, duration: FLY, easing: Easing.bezier(0.45, 0.05, 0.6, 1), useNativeDriver: true });
    const sink = Animated.timing(drop, { toValue: 1, duration: 190, useNativeDriver: true });
    fly.start(({ finished }) => {
      if (!finished) return;
      tell.current.onCaught();
      sink.start((end) => end.finished && tell.current.onLanded());
    });
    return () => {
      fly.stop();
      sink.stop();
    };
  }, [flight, drop]);

  const amount = formatMoney(saved.amountMinor, saved.currency);
  const size = amount.length > 10 ? 116 : 84;
  const steps = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
  const along = (at: (p: number) => number) => flight.interpolate({ inputRange: [0, ...steps.map((p) => HELD + p * (1 - HELD))], outputRange: [at(0), ...steps.map(at)] });
  const sinking = (before: number, after: number) => drop.interpolate({ inputRange: [0, 1], outputRange: [before, after] });
  return (
    <Animated.View
      testID="flying-coin"
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[
        styles.coin,
        {
          width: size,
          height: size,
          margin: -size / 2,
          opacity: Animated.multiply(flight.interpolate({ inputRange: [0, 0.1], outputRange: [0, 1], extrapolate: "clamp" }), sinking(1, 0)),
          transform: [
            { translateX: along((p) => path.from.x + (path.to.x - path.from.x) * p) },
            { translateY: Animated.add(along((p) => path.from.y + (path.to.y - path.from.y) * p - Math.sin(p * Math.PI) * ARC), sinking(0, 46)) },
            { rotate: along((p) => p * 360).interpolate({ inputRange: [0, 360], outputRange: ["0deg", "360deg"] }) },
            { scale: Animated.multiply(along((p) => 1 - (1 - SMALL) * p), sinking(1, 0.5)) },
          ],
        },
      ]}
    >
      <Text style={styles.amount} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
        {amount}
      </Text>
    </Animated.View>
  );
}

const useStyles = makeStyles((c) => ({
  coin: {
    position: "absolute",
    left: 0,
    top: 0,
    borderRadius: 999,
    borderWidth: 6,
    borderColor: c.brand600,
    backgroundColor: c.card,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    elevation: 8,
  },
  amount: { fontSize: font.base + 1, fontWeight: "700", color: c.text },
}));
