import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { art } from "./art.generated";
import { artHeight, CatArt } from "./CatArt";

export const RING_MS = 700;
const WIDTH = 168;
const SHOWN = 188; // its feet are cut off, as if it sat behind whatever is below it
const BELL_TOP = -2.18; // where the bell hangs from, in the drawing's own units

/** The cat with a bell on its collar. The bell rings once each time `rings` goes up, and never with animations removed. */
export function BellCat({ rings }: { rings: number }) {
  const reduce = useReduceMotion();
  const swing = useRef(new Animated.Value(0)).current;
  const heard = useRef(rings);
  useEffect(() => {
    if (rings <= heard.current) return;
    heard.current = rings;
    if (reduce) return;
    swing.setValue(0);
    Animated.timing(swing, { toValue: 1, duration: RING_MS, easing: Easing.linear, useNativeDriver: true }).start();
  }, [rings, reduce, swing]);
  const [, top, width] = art.bell.viewBox.split(" ").map(Number) as [number, number, number];
  const hang = ((BELL_TOP - top) * WIDTH) / width;
  return (
    <View style={styles.cat} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <CatArt layer="collarCat" width={WIDTH} />
      <Animated.View
        style={[
          styles.bell,
          {
            transformOrigin: [WIDTH / 2, hang, 0],
            transform: [{ rotate: swing.interpolate({ inputRange: [0, 0.2, 0.4, 0.6, 0.8, 1], outputRange: ["0deg", "26deg", "-22deg", "14deg", "-8deg", "0deg"] }) }],
          },
        ]}
      >
        <CatArt layer="bell" width={WIDTH} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  cat: { width: WIDTH, height: SHOWN, overflow: "hidden" },
  bell: { position: "absolute", left: 0, top: 0, width: WIDTH, height: artHeight(art.bell, WIDTH) },
});
