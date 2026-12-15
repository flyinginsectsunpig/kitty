import { useEffect, useRef } from "react";
import { Animated, type LayoutRectangle } from "react-native";
import type { StandingKind } from "@kitty/core";
import { artHeight, CatArt, drawnViewBox, type CatLayer } from "../mascot/CatArt";
import { art } from "../mascot/art.generated";

export type CatKind = "tail" | "palm" | "box" | "asleep";

/** What the cat does about it: hides when I owe, holds out a paw when I'm owed, sits in an empty box, or sleeps. */
export const catFor: Record<StandingKind, CatKind> = { owe: "tail", mixed: "tail", owed: "palm", square: "asleep", allSquare: "asleep", nothing: "box" };

/**
 * Each pose's layers, back to front; its scale (px per art unit); how much of its lower end the card hides; and how it
 * takes a coin: which layer moves, for how long, and where the coin goes (px below the pose's top).
 */
const POSES: Record<CatKind, { layers: CatLayer[]; scale: number; hidden: number; right: number; moves: CatLayer; takes: number; mouth: number }> = {
  tail: { layers: ["tail"], scale: 56, hidden: 74, right: 30, moves: "tail", takes: 500, mouth: 18 },
  palm: { layers: ["palm"], scale: 56, hidden: 78, right: 40, moves: "palm", takes: 550, mouth: 34 },
  box: { layers: ["boxBack", "boxHead", "boxFront"], scale: 52, hidden: 42, right: 22, moves: "boxHead", takes: 900, mouth: 34 },
  asleep: { layers: ["asleepBack", "asleepEar", "asleepFront"], scale: 33, hidden: 6, right: 24, moves: "asleepEar", takes: 600, mouth: 34 },
};

const DUCK = 110; // px of scrolling until it's gone

const unitsWide = (layer: CatLayer) => Number(art[layer].viewBox.split(" ")[2]);

/** How much of the band's width the cat takes, so the words can keep clear of it. */
export function catRoom(kind: CatKind): number {
  const p = POSES[kind];
  return unitsWide(p.layers[0]!) * p.scale + p.right;
}

/** Where a coin goes into this cat, from where the cat was laid out. */
export function catMouth(kind: CatKind, at: LayoutRectangle): { x: number; y: number } {
  return { x: at.x + at.width / 2, y: at.y + POSES[kind].mouth };
}

/** The ear turns where it meets the head: the middle of its lower edge, in px from the pose's top left. */
function earPivot(scale: number): [number, number, number] {
  const [vx, vy] = art.asleepEar.viewBox.split(" ").map(Number) as [number, number];
  const [x, y, w, h] = drawnViewBox(art.asleepEar).split(" ").map(Number) as [number, number, number, number];
  return [(x + w / 2 - vx) * scale, (y + h - vy) * scale, 0];
}

function taking(kind: CatKind, t: Animated.Value) {
  const key = (inputRange: number[], outputRange: number[]) => t.interpolate({ inputRange, outputRange });
  const turn = (inputRange: number[], degrees: number[]) => t.interpolate({ inputRange, outputRange: degrees.map((d) => `${d}deg`) });
  switch (kind) {
    case "tail":
      return { transformOrigin: "50% 100%", transform: [{ rotate: turn([0, 0.3, 0.7, 1], [0, -4, 4, 0]) }] };
    case "palm":
      return { transformOrigin: "50% 100%", transform: [{ translateY: key([0, 0.3, 0.62, 1], [0, 20, -9, 0]) }, { rotate: turn([0, 0.3, 0.62, 1], [0, 3, -3, 0]) }] };
    case "asleep":
      return { transformOrigin: earPivot(POSES.asleep.scale), transform: [{ rotate: turn([0, 0.25, 0.7, 1], [0, 12, 12, 0]) }] };
    case "box":
      return { transform: [{ translateY: key([0, 0.3, 0.75, 1], [0, -34, -34, 0]) }] };
  }
}

/**
 * The cat for a situation, standing behind the card at the band's lower edge. Decoration: the words say it all.
 * `lift` is how far the card reaches up over the band. `scrollY`: it ducks behind the card as the page moves; null when
 * animations are off, and it just scrolls away. `away`: 0 in place, 1 behind the card, for one cat giving way to the
 * next. `caught`: a coin has just reached it.
 */
export function GroupCat({ kind, lift, scrollY, away, caught = false, onPlace }: {
  kind: CatKind;
  lift: number;
  scrollY: Animated.Value | null;
  away?: Animated.AnimatedInterpolation<number>;
  caught?: boolean;
  onPlace?: (at: LayoutRectangle) => void;
}) {
  const p = POSES[kind];
  const width = unitsWide(p.layers[0]!) * p.scale;
  const height = artHeight(art[p.layers[0]!], width);
  const take = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!caught) return;
    take.setValue(0);
    const react = Animated.timing(take, { toValue: 1, duration: p.takes, useNativeDriver: true });
    react.start();
    return () => {
      react.stop();
      take.setValue(0);
    };
  }, [caught, take, p.takes]);

  const duck = scrollY && { transform: [{ translateY: scrollY.interpolate({ inputRange: [0, DUCK], outputRange: [0, height], extrapolate: "clamp" }) }] };
  return (
    <Animated.View testID={`cat-${kind}`} onLayout={(e) => onPlace?.(e.nativeEvent.layout)} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[{ position: "absolute", right: p.right, bottom: lift - p.hidden, width, height }, duck]}>
      <Animated.View style={away && { transform: [{ translateY: Animated.multiply(away, height) }] }}>
        {p.layers.map((layer) => (
          <Animated.View key={layer} style={[{ position: "absolute", width, height }, layer === p.moves && taking(kind, take)]}>
            <CatArt layer={layer} width={width} />
          </Animated.View>
        ))}
      </Animated.View>
    </Animated.View>
  );
}
