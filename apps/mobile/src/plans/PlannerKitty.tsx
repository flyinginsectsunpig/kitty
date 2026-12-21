import { formatMoney } from "@kitty/money";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";
import { makeStyles, space, useColors } from "../theme";
import { createPlanReactions, reactionTiming, type PlanReactions, type Reaction } from "./planFeed";

/**
 * Phase 5's planner: orange Kitty with no collar, round glasses and a pencil, as drawn in
 * docs/design/plan-together/plans-pencil.html, and what it does after a save the ledger confirmed.
 */

/** The app's one queue of confirmed saves. A screen that saved a plan reports it here once the ledger's reply is in. */
export const planReactions: PlanReactions = createPlanReactions({ money: { format: formatMoney } });

const FUR = "#ff771b";
const LINE = "#b6430c";

/** The planner, `size` points wide. `glasses` "off" is the goal celebration: held down by its paw, eyes smiling. */
export function KittyArt({ size, glasses = "on" }: { size: number; glasses?: "on" | "off" }) {
  const off = glasses === "off";
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" accessible={false}>
      <G fill={FUR} stroke={LINE} strokeWidth={1.8}>
        <Ellipse cx={49} cy={73} rx={26} ry={24} />
        <Ellipse cx={49} cy={79} rx={15} ry={16} fill="#ffbc70" stroke="none" />
        <Path d="M15 31Q12 -12 33 13Q50 9 66 13Q86 -12 83 32C105 79 -6 79 15 31Z" />
        <Path fill="#ffb474" stroke="none" d="M20 23L20 9L29 16Z M70 16L79 9L79 23Z" />
        {off ? (
          <G fill="none" stroke="#30251f" strokeWidth={2.6}>
            <Path d="M29 38Q34 32 39 38M60 38Q65 32 70 38" />
          </G>
        ) : (
          <G fill="#30251f" stroke="none">
            <Ellipse cx={34} cy={37} rx={4} ry={5.7} />
            <Ellipse cx={65} cy={37} rx={4} ry={5.7} />
            <Circle cx={35} cy={35} r={1.4} fill="white" />
            <Circle cx={66} cy={35} r={1.4} fill="white" />
          </G>
        )}
        <Path d="M46 44Q49 42 53 44L49.5 48Z" fill="#30251f" stroke="none" />
        <Path d="M42 49Q46 54 49.5 48Q53 54 57 49" fill="none" stroke="#61290f" />
        <G stroke="#233631" fill="none" strokeWidth={3} {...(off ? { x: -10, y: 36, scale: 0.7, rotation: -24, origin: "49, 37" } : {})}>
          <Circle cx={33} cy={37} r={13} />
          <Circle cx={66} cy={37} r={13} />
          <Path d="M46 36Q50 33 53 36M13 33L20 36M79 36L86 33" />
        </G>
        <G rotation={28} origin="71, 69">
          <Path d="M66 36H76V83L71 96L66 83Z" fill="#ffd447" stroke="#713715" />
          <Path d="M66 44V36H76V44" fill="#ff8b86" />
          <Path d="M66 83H76L71 96Z" fill="#ffe2a8" />
          <Path d="M69 92L71 96L73 92" stroke="#22332c" />
        </G>
        <Ellipse cx={32} cy={73} rx={10} ry={8} />
        <Ellipse cx={70} cy={72} rx={10} ry={8} />
      </G>
    </Svg>
  );
}

/** Kitty as a picture only: screen readers hear what happened, not the drawing. */
export function PlannerKitty({ size, glasses = "on", testID }: { size: number; glasses?: "on" | "off"; testID?: string }) {
  return (
    <View testID={testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
      <KittyArt size={size} glasses={glasses} />
    </View>
  );
}

export type Timing = ReturnType<typeof reactionTiming>;
export type PencilReaction = Extract<Reaction, { kind: "pencil" }>;
export type Playing = { reaction: Reaction; timing: Timing };

/**
 * Plays confirmed saves for `user`, one at a time: each is announced, `onStart` gets it (to show the ledger's figures
 * straight away), and it ends after its timing. Nothing plays while `paused` (a list is open over the feed); it waits.
 * Only what's confirmed from now on plays: a reaction is taken once, so a refresh or coming back never replays it.
 */
export function usePlanReaction(opts: { user: string | null; paused: boolean; reduceMotion: boolean; onStart(reaction: Reaction): void; reactions?: PlanReactions }) {
  const { user, paused, reactions = planReactions } = opts;
  const [playing, setPlaying] = useState<Playing | null>(null);
  const settings = useRef(opts);
  settings.current = opts;

  useEffect(() => {
    if (paused || playing) return;
    let taken = false;
    const pull = () => {
      if (taken) return;
      const reaction = reactions.take(user);
      if (!reaction) return;
      taken = true;
      settings.current.onStart(reaction);
      AccessibilityInfo.announceForAccessibility(reaction.announcement);
      setPlaying({ reaction, timing: reactionTiming(reaction, settings.current.reduceMotion) });
    };
    pull();
    return reactions.subscribe(pull);
  }, [user, paused, playing, reactions]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setPlaying(null), playing.timing.total);
    return () => clearTimeout(timer);
  }, [playing]);

  // Animations removed or not is read as each reaction starts (through `settings`), so one never changes halfway.
  return playing && playing.reaction.user === user ? playing : null;
}

/**
 * A pot's bar. While `drawing` (and animations are on), Kitty's pencil draws only the new part, from what was in to what
 * is in now, walking along above the bar, and takes its glasses off when the goal was reached. The figures beside the bar
 * are already the new ones: the drawing never stands in for them.
 */
export function PotBar({ fraction, pencil, timing }: { fraction: number; pencil: PencilReaction | null; timing: Timing | null }) {
  const styles = useStyles();
  const c = useColors();
  const pen = useRef(new Animated.Value(0)).current;
  const [cheering, setCheering] = useState(false);

  useEffect(() => {
    if (pencil === null || timing === null || !timing.animate) return;
    pen.setValue(0);
    const run = Animated.timing(pen, { toValue: 1, delay: timing.delay, duration: timing.draw, easing: Easing.inOut(Easing.ease), useNativeDriver: false });
    run.start();
    const cheer = pencil.celebrate ? setTimeout(() => setCheering(true), timing.delay + timing.draw) : undefined;
    return () => {
      run.stop();
      clearTimeout(cheer);
      setCheering(false);
    };
  }, [pencil, timing, pen]);

  const pct = (n: number): `${number}%` => `${Math.round(Math.min(1, Math.max(0, n)) * 1000) / 10}%`;
  if (pencil === null || timing === null || !timing.animate) {
    return (
      <View style={styles.track} testID="pot-bar">
        <View style={[styles.fill, { width: pct(fraction) }]} />
      </View>
    );
  }
  const { from, to } = pencil;
  const width = pen.interpolate({ inputRange: [0, 1], outputRange: ["0%", pct(to - from)] });
  const left = pen.interpolate({ inputRange: [0, 1], outputRange: [pct(from), pct(to)] });
  return (
    <View style={styles.drawing}>
      <Animated.View style={[styles.walker, { left }]} testID={cheering ? "pencil-kitty-cheering" : "pencil-kitty"}>
        <PlannerKitty size={WALKER} glasses={cheering ? "off" : "on"} />
      </Animated.View>
      <View style={styles.track} testID="pot-bar-drawing">
        <View style={[styles.fill, { width: pct(from) }]} />
        <Animated.View testID="pot-bar-new" style={[styles.fill, styles.segment, { left: pct(from), width, backgroundColor: c.brand500 }]} />
      </View>
    </View>
  );
}

/** A paid bill's check, popping in where its icon was (or just there, with animations removed). */
export function PaidCheck({ animate }: { animate: boolean }) {
  const styles = useStyles();
  const c = useColors();
  const pop = useRef(new Animated.Value(animate ? 0 : 1)).current;
  useEffect(() => {
    if (!animate) return;
    const run = Animated.timing(pop, { toValue: 1, duration: 450, easing: Easing.out(Easing.back(2)), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [animate, pop]);
  return (
    <Animated.View testID="paid-check" style={[styles.check, { backgroundColor: c.owed, transform: [{ scale: pop }] }]}>
      <Svg width={22} height={22} viewBox="0 0 24 24" accessible={false}>
        <Path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#ffffff" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    </Animated.View>
  );
}

/**
 * Kitty scribbles under a list's row (never over it), then heads back up to the header. With animations removed there's
 * nothing to draw: the screen reader hears what was added, and the list's count already shows it.
 */
export function Scribble({ timing }: { timing: Timing }) {
  const styles = useStyles();
  const c = useColors();
  const clock = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!timing.animate) return;
    const run = Animated.timing(clock, { toValue: timing.total, duration: timing.total, easing: Easing.linear, useNativeDriver: false });
    run.start();
    return () => run.stop();
  }, [timing, clock]);
  if (!timing.animate) return null;
  const at = (input: number[], output: number[]) => clock.interpolate({ inputRange: input, outputRange: output, extrapolate: "clamp" });
  const { draw, total } = timing;
  const wobble = at([0, draw / 4, draw / 2, (3 * draw) / 4, draw], [0, -8, 6, -6, 0]).interpolate({ inputRange: [-8, 8], outputRange: ["-8deg", "8deg"] });
  return (
    <View style={styles.scribble} testID="list-scribble" pointerEvents="none">
      <Animated.View style={[styles.line, { width: at([0, draw], [0, 120]) }]}>
        <Svg width={120} height={20} viewBox="0 0 120 20" accessible={false}>
          <Path d="M2 12q8-10 16 0t16 0 16 0 16 0 16 0 16 0 16 0" fill="none" stroke={c.brand500} strokeWidth={2.4} strokeLinecap="round" />
        </Svg>
      </Animated.View>
      <Animated.View
        style={[
          styles.scribbler,
          { opacity: at([draw, total], [1, 0]), transform: [{ translateX: at([0, draw], [0, 104]) }, { translateY: at([draw, total], [0, -60]) }, { rotate: wobble }] },
        ]}
      >
        <PlannerKitty size={36} />
      </Animated.View>
    </View>
  );
}

const WALKER = 52;

const useStyles = makeStyles((c) => ({
  track: { height: 8, borderRadius: 6, backgroundColor: c.track, marginTop: space.md, overflow: "hidden" },
  fill: { position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 6, backgroundColor: c.owed },
  segment: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
  drawing: { paddingTop: WALKER - space.md },
  walker: { position: "absolute", top: 0, marginLeft: -WALKER * 0.59 },
  check: { ...StyleSheet.absoluteFill, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  scribble: { height: 36, justifyContent: "center", marginLeft: 53 },
  line: { height: 20, overflow: "hidden" },
  scribbler: { position: "absolute", left: 0, top: 0 },
}));
