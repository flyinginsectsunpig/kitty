import { useLayoutEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import Svg, { Ellipse } from "react-native-svg";
import { art } from "../mascot/art.generated";
import { ArtPaths, CatArt } from "../mascot/CatArt";
import { fonts } from "../theme";
import { inColour, NamedFish } from "./NamedFish";
import type { FishColour } from "./fish";
import { drawTimeline } from "./timeline";

/** Someone's fish, with its middle at `x`, `y` on the stage. `hidden`: it's scrolled out of sight, so it isn't there until it's thrown. */
export type FishInfo = { id: string; name: string; chance?: string; colour: FishColour; out: boolean; x: number; y: number; hidden: boolean };
type Phase = "rest" | "drawing" | "over";
/** A value that follows the draw's clock: at each of these moments, this much. */
type At = (moments: number[], values: number[] | string[]) => Animated.AnimatedInterpolation<number | string>;

// The scene's frame, in the drawing's own units, and how big a unit is on the screen.
const [LEFT, TOP, WIDE, TALL] = art.bagBack.viewBox.split(" ").map(Number) as [number, number, number, number];
const UNIT = 34;
const W = WIDE * UNIT;
const H = TALL * UNIT;
const px = (x: number) => (x - LEFT) * UNIT;
const py = (y: number) => (y - TOP) * UNIT;
const FLOOR = 10; // under the bag
const RIM = py(-1.7);
const PREY = { x: -0.1, y: -2.4, width: 2.9, size: 0.82 }; // where the name goes on the fish in its mouth
const EARS = 3.1 * UNIT; // how far down the cat is with only its ears showing
const HIDDEN = 4.7 * UNIT;
// Its head is nearly as wide as the bag: to look out on one side without showing through the bag, it makes itself smaller.
const CROUCH = 0.82;
const SWAY = 0.4 * UNIT;
const PEEK = 2.4 * UNIT;
const OVER = 24; // how far past the frame the cat can go before it's cut off

/** The least room the scene needs, and how much of it the bag and the ears take at rest. */
export const SCENE_HEIGHT = H + FLOOR + 12;
export const BAG_HEIGHT = H - py(-6) + FLOOR - EARS;

/**
 * The paper bag with the cat in it. At "rest" only its ears show. "drawing" throws the fish in, shakes the bag and brings
 * the cat up with the winner's, then calls `onDone`; "over" is how that ends, without the rest of it. Decorative: the
 * screen says in words who pays.
 */
export function Draw({ fish, winnerId, phase, small, size, width, height, onDone }: {
  fish: FishInfo[];
  winnerId: string | null;
  phase: Phase;
  small: boolean;
  /** How big the thrown fish are. */
  size: { width: number; height: number };
  width: number;
  height: number;
  onDone: () => void;
}) {
  const clock = useRef(new Animated.Value(0)).current;
  const tell = useRef(onDone);
  tell.current = onDone;
  const thrown = fish.filter((f) => !f.out);
  const t = useMemo(() => drawTimeline(thrown.length), [thrown.length]);

  useLayoutEffect(() => {
    if (phase !== "drawing") return clock.setValue(phase === "over" ? t.doneAt : 0);
    clock.setValue(0);
    const run = Animated.timing(clock, { toValue: t.doneAt, duration: t.doneAt, easing: Easing.linear, useNativeDriver: true });
    run.start(({ finished }) => finished && tell.current());
    return () => run.stop();
  }, [clock, phase, t]);

  const at: At = (inputRange, outputRange) => clock.interpolate({ inputRange, outputRange: outputRange as number[], extrapolate: "clamp" });
  const [left, right] = t.earsAt;
  const up = t.flapAt - t.upAt;
  const high = t.upAt + up * 0.65;
  const peeks = [t.shakeAt, left, (left + right) / 2, right, t.upAt];
  const flaps = [0, 0.25, 0.5, 0.75, 1].map((p) => t.flapAt + p * (t.doneAt - t.flapAt));
  const shakes = [0, -5, 5, -4, 6, -5, 4, 0];
  const jolts = shakes.map((_, i) => t.shakeAt + (i / (shakes.length - 1)) * t.shake);
  const frame = { left: (width - W) / 2, top: height - FLOOR - H };
  const winner = phase === "rest" ? undefined : fish.find((f) => f.id === winnerId);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Svg width={W} height={FLOOR * 2} style={{ position: "absolute", left: frame.left, top: height - FLOOR * 2 }} accessible={false}>
        <Ellipse cx={W / 2} cy={FLOOR} rx={W * 0.44} ry={FLOOR * 0.7} fill="#000000" opacity={0.13} />
      </Svg>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { transformOrigin: [width / 2, height - FLOOR, 0], transform: [{ translateX: at(jolts, shakes) }, { rotate: at(jolts, shakes.map((s) => `${s / 2.6}deg`)) }] },
        ]}
      >
        <View style={[styles.frame, frame]}>
          <CatArt layer="bagBack" width={W} />
        </View>

        {phase === "drawing" &&
          fish.map((f) => (
            <Thrown key={f.id} fish={f} small={small} size={size} at={at} from={t.tossAt[thrown.indexOf(f)]} toss={t.toss} turn={thrown.indexOf(f) % 2 ? 1 : -1}
              to={{ x: width / 2, y: frame.top + RIM + 45 }} />
          ))}

        <View style={[styles.den, { left: frame.left - OVER * 2, width: W + OVER * 4, top: frame.top - OVER, height: H + OVER - 5 }]}>
          <Animated.View
            style={[
              styles.frame,
              {
                left: OVER * 2,
                top: OVER,
                transform: [
                  { translateX: at(peeks, [0, -SWAY, 0, SWAY, 0]) },
                  { translateY: at([0, t.duck, ...peeks, high, t.flapAt], [EARS, HIDDEN, HIDDEN, PEEK, HIDDEN, PEEK, HIDDEN, -0.35 * UNIT, 0]) },
                  { rotate: at(peeks, ["0deg", "-6deg", "0deg", "6deg", "0deg"]) },
                  { scale: at(peeks, [1, CROUCH, CROUCH, CROUCH, 1]) },
                ],
              },
            ]}
          >
            <CatArt layer="catchHead" width={W} />
            {winner && (
              <Animated.View
                testID="caught"
                style={[
                  styles.layer,
                  {
                    opacity: at([t.upAt, t.upAt + 1], [0, 1]),
                    transformOrigin: [px(PREY.x), py(PREY.y), 0],
                    transform: [{ scale: at([t.upAt, high], [0.5, 1]) }, { rotate: at(flaps, ["0deg", "-6deg", "5deg", "-3deg", "0deg"]) }],
                  },
                ]}
              >
                <Animated.View style={[styles.layer, { transformOrigin: [px(1.5), py(-2.42), 0], transform: [{ scaleX: at(flaps, [1, 0.5, 1, 0.55, 1]) }] }]}>
                  <FishLayer layer="fishTail" colour={winner.colour} />
                </Animated.View>
                <View style={styles.layer}>
                  <FishLayer layer="fishBody" colour={winner.colour} />
                </View>
                <View style={styles.label}>
                  <Text allowFontScaling={false} numberOfLines={1} style={[styles.name, { fontSize: nameSize(winner.name) }]}>
                    {winner.name}
                  </Text>
                </View>
              </Animated.View>
            )}
            <View style={styles.layer}>
              <CatArt layer="catchMouth" width={W} />
            </View>
          </Animated.View>
        </View>

        <View style={[styles.frame, frame]}>
          <CatArt layer="bagFront" width={W} />
        </View>
      </Animated.View>
    </View>
  );
}

/** A long name is written smaller, down to a size that can still be read; after that it's cut short. */
const nameSize = (name: string) => UNIT * Math.max(0.42, Math.min(PREY.size, PREY.width / (name.length * 0.6)));

function FishLayer({ layer, colour }: { layer: "fishTail" | "fishBody"; colour: FishColour }) {
  return (
    <Svg width={W} height={H} viewBox={art[layer].viewBox} accessible={false}>
      <ArtPaths layer={art[layer]} tint={inColour(colour)} />
    </Svg>
  );
}

const ARC = 48;
const STEPS = [0, 0.15, 0.3, 0.45, 0.6, 0.8, 1]; // points along the throw; the native driver draws straight lines between them

/** One fish on its way into the bag, or, left out of the draw (`from` undefined), fading where it is. */
function Thrown({ fish: f, small, size, at, from, toss, turn, to }: {
  fish: FishInfo;
  small: boolean;
  size: { width: number; height: number };
  at: At;
  from: number | undefined;
  toss: number;
  turn: 1 | -1;
  to: { x: number; y: number };
}) {
  const place = { left: f.x - size.width / 2, top: f.y - size.height / 2 };
  const body = <NamedFish name={f.name} chance={f.chance} colour={f.colour} out={f.out} small={small} width={size.width} height={size.height} />;
  if (from === undefined) return f.hidden ? null : <Animated.View style={[styles.thrown, place, { opacity: at([0, 200], [1, 0]) }]}>{body}</Animated.View>;
  const times = STEPS.map((p) => from + p * toss);
  const there = { x: to.x - f.x, y: to.y - f.y };
  return (
    <Animated.View
      style={[
        styles.thrown,
        place,
        {
          opacity: at([from, from + 1, from + toss - 1, from + toss], [f.hidden ? 0 : 1, 1, 1, 0]),
          transform: [
            { translateX: at(times, STEPS.map((p) => there.x * p)) },
            { translateY: at(times, STEPS.map((p) => there.y * p - ARC * 4 * p * (1 - p))) },
            { rotate: at(times, STEPS.map((p) => `${turn * 90 * p}deg`)) },
            { scale: at(times, STEPS.map((p) => 1 - 0.55 * p)) },
          ],
        },
      ]}
    >
      {body}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { position: "absolute", width: W, height: H },
  layer: { position: "absolute", left: 0, top: 0, width: W, height: H },
  den: { position: "absolute", overflow: "hidden" },
  label: { position: "absolute", left: px(PREY.x - PREY.width / 2), width: PREY.width * UNIT, top: py(PREY.y) - 24, height: 48, alignItems: "center", justifyContent: "center" },
  name: { fontFamily: fonts.bold, color: "#1c1917", includeFontPadding: false },
  thrown: { position: "absolute" },
});
