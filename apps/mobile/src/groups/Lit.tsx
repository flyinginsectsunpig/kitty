import { useEffect, useRef, type ReactNode } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { useBand } from "./colour";

type BandGroup = Parameters<typeof useBand>[0];

/** A row that can light up in its group's colour and fade: the expense that was just saved. */
export function Lit({ on, group, children }: { on: boolean; group: BandGroup; children: ReactNode }) {
  return (
    <View>
      {on && <Glow group={group} />}
      {children}
    </View>
  );
}

function Glow({ group }: { group: BandGroup }) {
  const { band } = useBand(group);
  const reduce = useReduceMotion(); // then it's lit, and after a moment it isn't
  const glow = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce) return glow.setValue(1);
    const fade = Animated.timing(glow, { toValue: 0, duration: 1900, useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [glow, reduce]);
  return <Animated.View testID="lit" pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: band, opacity: glow }]} />;
}
