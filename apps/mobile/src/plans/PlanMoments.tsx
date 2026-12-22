import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";
import { lightTap } from "../../modules/kitty-moment";
import { readJson, userPrefix, writeJson } from "../offline/storage";
import { makeStyles, space, useColors } from "../theme";
import { BOWL_PATH } from "./PlanMark";
import { FUR, LINE, PlannerKitty, type Timing } from "./PlannerKitty";
import { createGoalMarks, createTickMoments, type BudgetMood, type MomentTiming } from "./planMomentsModel";

/**
 * Phase 6: Kitty's Plans moments, each after a save the ledger confirmed and drawn beside the figures, never over them: no
 * amount is covered, moved or animated. A coin drops into a pot's bowl as its fill rises (with fish confetti the first time
 * a pot reaches its goal), a part-paid bill's bell rings once and leaves a torn stub, a paid one gets its PAID stamp, a list
 * tick gets a paw strike, a recorded shop's slip is crumpled into the pencil cat's paws. With animations removed each shows
 * its end state at once, or nothing where the figures already say it. A budget's Kitty peeking over its tin (90% spent) or
 * covering its eyes (over) is a still picture of the ledger's figures, not a moment. Pictures only: screen readers hear what
 * happened from the announcement, and the rows say the rest.
 */

/** Which pots already had their goal confetti, kept per account on the phone (no money): see planMomentsModel. */
export const goalMarks = createGoalMarks({ storage: { userPrefix, readJson, writeJson } });

/** The app's one channel for ticks the ledger settled: OfflineProvider reports them, the open list strikes them. */
export const tickMoments = createTickMoments();

/** The one light haptic a confirmed moment gets. No sound. */
export function momentTap(): void {
  lightTap();
}

/** A drawing that's never read out or touched. */
function Picture({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <View testID={testID} style={style} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
      {children}
    </View>
  );
}

/** A clock from 0 to the moment's total, in milliseconds, for interpolating. Native unless something drawn needs layout (a height). */
const useClock = (timing: { animate: boolean; total: number }, native = true) => {
  const clock = useRef(new Animated.Value(timing.animate ? 0 : timing.total)).current;
  useEffect(() => {
    if (!timing.animate) return clock.setValue(timing.total);
    clock.setValue(0);
    const run = Animated.timing(clock, { toValue: timing.total, duration: timing.total, easing: Easing.linear, useNativeDriver: native });
    run.start();
    return () => run.stop();
  }, [timing, clock, native]);
  return (input: number[], output: number[]) => clock.interpolate({ inputRange: input, outputRange: output, extrapolate: "clamp" });
};

// Pots ----------------------------------------------------------------------------------------------------------------

const BOWL_DEEP = 7;

/**
 * In a pot's tile, in place of its mark: a coin drops into the bowl while the pencil waits, then the bowl's fill rises from
 * what was in to what is in now as the bar is drawn. Only while animating; the bar and figures already show the end.
 */
export function CoinDrop({ from, to, timing, color }: { from: number; to: number; timing: Timing; color: string }) {
  const styles = useStyles();
  const c = useColors();
  const at = useClock(timing, false); // the fill's height
  if (!timing.animate) return null;
  const { delay, draw } = timing;
  const land = Math.max(delay, 1);
  const level = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * BOWL_DEEP * 10) / 10;
  return (
    <Picture testID="coin-drop" style={StyleSheet.absoluteFill}>
      <Animated.View testID="bowl-fill" style={[styles.bowlFill, { backgroundColor: c.brand500, height: at([land, land + draw], [level(from), level(to)]) }]} />
      <View style={styles.bowl}>
        <Svg width={23} height={23} viewBox="0 0 24 24" accessible={false}>
          <Path d={BOWL_PATH} fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      </View>
      <Animated.View style={[styles.coin, { opacity: at([0, land, land + 120], [1, 1, 0]), transform: [{ translateY: at([0, land], [-16, 10]) }] }]} />
    </Picture>
  );
}

const FISH = [
  { x: -22, y: -26, turn: -30, colour: FUR },
  { x: -8, y: -34, turn: -10, colour: "#339278" },
  { x: 8, y: -32, turn: 12, colour: FUR },
  { x: 22, y: -24, turn: 30, colour: "#339278" },
  { x: 0, y: -40, turn: 0, colour: "#ffd447" },
];

/** A short burst of fish from a pot's tile, the first time it reaches its goal (goalMarks), only while animating. */
export function FishConfetti({ timing }: { timing: MomentTiming }) {
  const styles = useStyles();
  const at = useClock(timing);
  if (!timing.animate) return null;
  const end = timing.draw;
  return (
    <Picture testID="fish-confetti" style={styles.confetti}>
      {FISH.map((f, i) => (
        <Animated.View
          key={i}
          style={[styles.fish, {
            opacity: at([0, end * 0.6, end], [1, 1, 0]),
            transform: [{ translateX: at([0, end], [0, f.x]) }, { translateY: at([0, end], [0, f.y]) }, { rotate: `${f.turn}deg` }],
          }]}
        >
          <Svg width={12} height={9} viewBox="0 0 14 10" accessible={false}>
            <Path d="M1 5q4-5 8 0q-4 5-8 0zM9 5l4-3v6z" fill={f.colour} />
          </Svg>
        </Animated.View>
      ))}
    </Picture>
  );
}

// Bills ---------------------------------------------------------------------------------------------------------------

/** A bill's bell, ringing once while animating (a part payment); still otherwise. */
export function BellRing({ timing, children }: { timing: Timing; children: ReactNode }) {
  const at = useClock(timing);
  if (!timing.animate) return <View testID="bell-still">{children}</View>;
  const d = timing.draw;
  const swing = at([0, d * 0.2, d * 0.45, d * 0.7, d * 0.85, d], [0, 16, -12, 8, -4, 0]).interpolate({ inputRange: [-16, 16], outputRange: ["-16deg", "16deg"] });
  return <Animated.View testID="bell-ringing" style={{ transform: [{ rotate: swing }] }}>{children}</Animated.View>;
}

/** The stub torn off a part-paid bill, tucked at its tile's corner: dropped in while animating, just there otherwise. */
export function TornStub({ timing }: { timing: Timing }) {
  const styles = useStyles();
  const c = useColors();
  const at = useClock(timing);
  const drop = timing.animate ? at([0, timing.draw], [-8, 0]) : 0;
  return (
    <Picture testID="torn-stub" style={styles.stubAt}>
      <Animated.View style={{ transform: [{ translateY: drop }, { rotate: "8deg" }] }}>
        <Svg width={15} height={18} viewBox="0 0 15 18" accessible={false}>
          <Path d="M1 1h13v13l-2 3-2-3-2.5 3-2.5-3-2 3-2-3z" fill={c.card} stroke={c.muted} strokeWidth={1} strokeLinejoin="round" />
          <Path d="M4 5h7M4 8h5" stroke={c.faint} strokeWidth={1} strokeLinecap="round" />
        </Svg>
      </Animated.View>
    </Picture>
  );
}

/** A paid bill's PAID stamp over its bell (never over its amount): pressed on while animating, just there otherwise. */
export function PaidStamp({ animate }: { animate: boolean }) {
  const styles = useStyles();
  const c = useColors();
  const press = useRef(new Animated.Value(animate ? 0 : 1)).current;
  useEffect(() => {
    if (!animate) return press.setValue(1);
    const run = Animated.timing(press, { toValue: 1, duration: 450, easing: Easing.out(Easing.back(1.6)), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [animate, press]);
  const scale = press.interpolate({ inputRange: [0, 1], outputRange: [1.6, 1] });
  return (
    <Picture testID="paid-stamp" style={styles.stampAt}>
      <Animated.View style={[styles.stamp, { borderColor: c.owed, backgroundColor: c.card, opacity: press, transform: [{ scale }, { rotate: "-14deg" }] }]}>
        <Text style={[styles.stampText, { color: c.owed }]} maxFontSizeMultiplier={1}>PAID</Text>
      </Animated.View>
    </Picture>
  );
}

// Budgets -------------------------------------------------------------------------------------------------------------

/**
 * Kitty over a budget's tin: peeking with its glasses on at 90% spent, covering its eyes with its paws once it's over.
 * Calm: no colour change, no shake, nothing that moves. The row's own figures say how much.
 */
export function BudgetPeek({ mood }: { mood: BudgetMood }) {
  const styles = useStyles();
  const cover = mood === "cover";
  return (
    <Picture testID={`budget-${mood}`} style={styles.peekAt}>
      <Svg width={34} height={18} viewBox="0 0 100 52" accessible={false}>
        <G fill={FUR} stroke={LINE} strokeWidth={2.4}>
          <Path d="M15 31Q12 -12 33 13Q50 9 66 13Q86 -12 83 32C90 48 88 52 86 52H13C11 52 9 48 15 31Z" />
          <Path fill="#ffb474" stroke="none" d="M20 23L20 9L29 16Z M70 16L79 9L79 23Z" />
          {cover ? (
            <>
              <Ellipse cx={34} cy={40} rx={14} ry={10} />
              <Ellipse cx={65} cy={40} rx={14} ry={10} />
              <Path d="M28 36v6M34 35v7M40 36v6M59 36v6M65 35v7M71 36v6" stroke={LINE} strokeWidth={1.6} fill="none" />
            </>
          ) : (
            <>
              <G fill="#30251f" stroke="none">
                <Ellipse cx={34} cy={37} rx={4} ry={5.7} />
                <Ellipse cx={65} cy={37} rx={4} ry={5.7} />
                <Circle cx={35} cy={35} r={1.4} fill="white" />
                <Circle cx={66} cy={35} r={1.4} fill="white" />
              </G>
              <G stroke="#233631" fill="none" strokeWidth={3}>
                <Circle cx={33} cy={37} r={13} />
                <Circle cx={66} cy={37} r={13} />
                <Path d="M46 36Q50 33 53 36" />
              </G>
            </>
          )}
        </G>
      </Svg>
    </Picture>
  );
}

// Lists ---------------------------------------------------------------------------------------------------------------

/** Kitty's paw swiping across a ticked item, once the ledger applied the tick; nothing with animations removed. */
export function PawStrike({ timing }: { timing: MomentTiming }) {
  const styles = useStyles();
  const c = useColors();
  const at = useClock(timing);
  if (!timing.animate) return null;
  const { draw, total } = timing;
  return (
    <Picture testID="paw-strike" style={styles.strike}>
      <Animated.View style={[styles.strikeLine, { backgroundColor: c.brand500, opacity: at([draw, total], [0.9, 0]), transform: [{ scaleX: at([0, draw], [0, 1]) }] }]} />
      <Animated.View style={[styles.paw, { opacity: at([draw, total], [1, 0]), transform: [{ translateX: at([0, draw], [0, 120]) }] }]}>
        <Svg width={22} height={20} viewBox="0 0 22 20" accessible={false}>
          <G fill={FUR} stroke={LINE} strokeWidth={1.2}>
            <Ellipse cx={11} cy={13} rx={7} ry={6} />
            <Circle cx={4} cy={6} r={2.6} />
            <Circle cx={9} cy={3.2} r={2.6} />
            <Circle cx={14} cy={3.2} r={2.6} />
            <Circle cx={19} cy={6} r={2.6} />
          </G>
        </Svg>
      </Animated.View>
    </Picture>
  );
}

const TOSS = 112;

/**
 * Once the ledger recorded a shop: its slip, crumpled, tossed into the pencil cat's paws, beside the note that says what
 * was recorded (never over it). With animations removed the slip is already in its paws, a moment.
 */
export function CrumpledSlip({ timing }: { timing: MomentTiming }) {
  const styles = useStyles();
  const c = useColors();
  const at = useClock(timing);
  const { draw, total } = timing;
  const x = timing.animate ? at([0, draw], [0, TOSS]) : TOSS;
  const y = timing.animate ? at([0, draw / 2, draw], [0, -20, 10]) : 10;
  const turn = timing.animate ? at([0, draw], [0, 540]).interpolate({ inputRange: [0, 540], outputRange: ["0deg", "540deg"] }) : "0deg";
  const fade = timing.animate ? at([draw, total], [1, 0]) : 1;
  return (
    <Picture testID={timing.animate ? "slip-crumple" : "slip-caught"} style={styles.toss}>
      <View style={styles.catcher}>
        <PlannerKitty size={48} />
      </View>
      <Animated.View style={[styles.ball, { opacity: fade, transform: [{ translateX: x }, { translateY: y }, { rotate: turn }] }]}>
        <Svg width={20} height={20} viewBox="0 0 20 20" accessible={false}>
          <Path d="M4 6l4-3 5 2 4 4-1 5-4 3-6-1-3-4z" fill={c.card} stroke={c.muted} strokeWidth={1.2} strokeLinejoin="round" />
          <Path d="M7 7l3 3 4-2M6 12l4-2 2 5" fill="none" stroke={c.faint} strokeWidth={1} strokeLinecap="round" />
        </Svg>
      </Animated.View>
    </Picture>
  );
}

// The household fridge --------------------------------------------------------------------------------------------------

/** A round magnet holding up one plan on the household fridge. */
export function FridgeMagnet({ kind }: { kind: string }) {
  const styles = useStyles();
  const c = useColors();
  const colour = kind === "bill" ? c.brand500 : kind === "budget" ? "#339278" : kind === "list" ? "#ffd447" : FUR;
  return (
    <Picture testID="fridge-magnet" style={styles.magnetAt}>
      <View style={[styles.magnet, { backgroundColor: colour, borderColor: c.card }]} />
    </Picture>
  );
}

/** The planner sitting on top of the household fridge. */
export function FridgeKitty() {
  const styles = useStyles();
  return (
    <Picture testID="fridge-kitty" style={styles.fridgeTop}>
      <PlannerKitty size={46} />
    </Picture>
  );
}

const TILE = 40;

const useStyles = makeStyles((c) => ({
  bowl: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  bowlFill: { position: "absolute", left: 13, width: 14, bottom: 12, borderBottomLeftRadius: 7, borderBottomRightRadius: 7, opacity: 0.45 },
  coin: { position: "absolute", left: (TILE - 9) / 2, top: 8, width: 9, height: 9, borderRadius: 5, backgroundColor: "#ffd447", borderWidth: 1, borderColor: LINE },
  confetti: { position: "absolute", left: TILE / 2 - 6, top: TILE / 2 - 5, width: 12, height: 9, overflow: "visible" },
  fish: { position: "absolute", left: 0, top: 0 },
  stubAt: { position: "absolute", right: -7, bottom: -7 },
  stampAt: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  stamp: { borderWidth: 2, borderRadius: 6, paddingHorizontal: 3, paddingVertical: 1 },
  stampText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  peekAt: { position: "absolute", top: -13, left: 0, right: 0, alignItems: "center" },
  // The checkbox's own line only: an item's rough price, under it, is never crossed.
  strike: { position: "absolute", left: space.md, top: space.xs, height: 40, width: 150, justifyContent: "center" },
  strikeLine: { position: "absolute", left: 36, width: 110, height: 2, borderRadius: 1, transformOrigin: "left" },
  paw: { position: "absolute", left: 24 },
  toss: { height: 52, justifyContent: "center", marginBottom: space.xs },
  catcher: { position: "absolute", left: TOSS + 4, top: 0 },
  ball: { position: "absolute", left: 0, top: 16 },
  magnetAt: { position: "absolute", top: -5, left: 0, right: 0, alignItems: "center" },
  magnet: { width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  fridgeTop: { alignSelf: "flex-end", marginRight: space.md, marginBottom: -space.md - 4, zIndex: 1 },
}));
