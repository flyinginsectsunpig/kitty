import { Link } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { Button } from "../components/Button";
import { FUR, LINE } from "../plans/PlannerKitty";
import { PlanMark } from "../plans/PlanMark";
import { BudgetPeek, Picture } from "../plans/PlanMoments";
import { makeStyles, space } from "../theme";
import type { GroupPlanRow } from "./GroupPlans";

/** A plan's kind as its row names it. */
export const KIND: Record<string, string> = { bill: "Bill", budget: "Budget", list: "List", pot: "Pot" };

/**
 * The fridge's own colours, the same in light and dark mode: mint enamel, paper notes and dark ink on them. The page around
 * it keeps the theme's neutral card.
 */
const INK = "#1f2a28";
const INK_SOFT = "#47524f";
const INK_NEEDS = "#a3360c";
const PILL = "#0f4f48";
const PAPER: Record<string, string> = { bill: "#fff0a6", budget: "#ffd4b8", list: "#fffdf6", pot: "#d3e6c8" };
const MAGNET: Record<string, { base: string; light: string; dark: string }> = {
  bill: { base: "#e2483d", light: "#ff9a8f", dark: "#8f1f17" },
  budget: { base: "#1f9383", light: "#7fe0d0", dark: "#0c4f46" },
  list: { base: "#3f74d6", light: "#9fc1ff", dark: "#1b3f86" },
  pot: { base: FUR, light: "#ffc08a", dark: "#a8430a" },
};
/** Each note's tilt by its place on the door: the paper only, never the words or figures on it. */
const TILT = [-2, 1.6, 1.2, -1.7, -0.9, 2, 1.4, -1.3];

/** The handle's gutter on the right, the feet under the cabinet, the gap the freezer seam runs through. */
const GUTTER = 38;
const SIDE = 14;
const FEET = 12;
const SEAM_GAP = 40; // clear of the seam's curve, the magnets that stick up over the next notes' tops
const NOTE_GAP = space.sm + 2;
const NOTE_MIN = 112;
const NOTE_PAD = 12;
/** What's written on a note, at the phone's usual text size. */
const TYPE = { title: 15, amount: 16, small: 13 } as const;

type Box = { w: number; h: number; seam: number };

/**
 * About how wide `text` sets on one line at `size` points before the phone's text scale, on the generous side: capitals
 * 0.68em, digits 0.58em, spaces (a figure's no-break ones too) and thin marks 0.28em, anything else 0.54em. For choosing a
 * layout only: nothing is ever cut to it.
 */
export function setWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += /[\s.,:;'·|!ilj]/.test(ch) ? 0.28 : /[0-9]/.test(ch) ? 0.58 : /[A-Z]/.test(ch) ? 0.68 : 0.54;
  return em * size;
}

/** The widest stretch of `text` that can't wrap onto another line: a word, or a figure its no-break spaces hold together. */
export const unbroken = (text: string, size: number) => Math.max(0, ...text.split(/[ \n-]+/).map((w) => setWidth(w, size)));

/**
 * A figure kept on one line, shrinking rather than splitting its digits, for when even the widest place for it is too
 * narrow at the phone's text size (`fits` false). Otherwise it's left to set at full size.
 */
export const keepWhole = (fits: boolean) => (fits ? {} : { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.5 });

/** Whether a note's title, figure and note sit in `inner` points without splitting a word or a figure's digits. */
const noteFits = (row: GroupPlanRow, inner: number, scale: number) =>
  Math.max(unbroken(row.title, TYPE.title), row.amount === null ? 0 : setWidth(row.amount, TYPE.amount), row.note === null ? 0 : unbroken(row.note, TYPE.small)) * scale <= inner;

/**
 * A household's plans on its fridge, as in the approved art: a mint enamel fridge with Kitty curled up asleep on top, each
 * open plan a paper note held up by a magnet, two across where they fit (one each when narrow, with large text, or when a
 * figure or word would have to split), the
 * freezer's row first. Loading, failing and having none show on the freezer door, so the fridge is always the fridge;
 * Start a plan is the pill at its foot. Every note opens its plan on Plans. The art is pictures only, never read out.
 */
export function HouseholdFridge(props: {
  rows: readonly GroupPlanRow[] | null;
  failed: boolean;
  onReload: () => void;
  onOpen: (row: GroupPlanRow) => void;
  groupId: string;
  groupName: string;
}) {
  const { rows, failed, onReload, onOpen, groupId, groupName } = props;
  const styles = useStyles();
  const screenSize = useWindowDimensions();
  const [box, setBox] = useState<Box>({ w: 0, h: 0, seam: 0 });
  const measure = (next: Partial<Box>) =>
    setBox((b) => {
      const merged = { ...b, ...next };
      return merged.w === b.w && merged.h === b.h && merged.seam === b.seam ? b : merged;
    });

  // Until the fridge is measured, the page's width less its own padding and the card's.
  const width = box.w || Math.max(0, screenSize.width - 56);
  const scale = Math.max(1, screenSize.fontScale);
  const door = width - SIDE - GUTTER;
  const notes = rows ?? [];
  // Two across while every note's longest word and whole figure fit its half of the door; one across otherwise.
  const half = (door - NOTE_GAP) / 2 - NOTE_PAD * 2;
  const across = scale <= 1.3 && door >= 2 * NOTE_MIN * scale + NOTE_GAP && notes.every((r) => noteFits(r, half, scale)) ? 2 : 1;
  const fit = { inner: across === 2 ? half : door - NOTE_PAD * 2, scale, across };
  const freezer = notes.slice(0, across);
  const below = notes.slice(across);
  const kitty = Math.round(Math.min(150, Math.max(104, width * 0.38)));
  const kittyHigh = Math.round((kitty * 62) / 120);

  const state =
    rows === null ? (
      failed ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>Couldn't load this group's plans.</Text>
          <Button title="Reload plans" variant="secondary" onPress={onReload} />
        </View>
      ) : (
        <View style={styles.state}>
          <ActivityIndicator color={PILL} accessibilityLabel="Loading this group's plans" />
        </View>
      )
    ) : rows.length === 0 ? (
      <Text style={[styles.stateText, styles.state]}>No open plans in this group yet.</Text>
    ) : null;

  return (
    <View testID="household-fridge" style={[styles.stage, { paddingTop: kittyHigh - Math.round(kitty / 60) - 1 }]}>
      <View
        testID="fridge-cabinet"
        style={[styles.cabinet, { minHeight: Math.round(width * 1.05) }]}
        onLayout={(e: LayoutChangeEvent) => measure({ w: Math.round(e.nativeEvent.layout.width), h: Math.round(e.nativeEvent.layout.height) })}
      >
        <Picture style={StyleSheet.absoluteFill}>{box.w > 0 && box.h > 0 && <Cabinet {...box} />}</Picture>
        <View
          testID="fridge-freezer"
          style={styles.freezer}
          onLayout={(e: LayoutChangeEvent) => measure({ seam: Math.round(e.nativeEvent.layout.y + e.nativeEvent.layout.height + SEAM_GAP / 2) })}
        >
          {state ?? <Rows rows={freezer} fit={fit} from={0} onOpen={onOpen} />}
        </View>
        <View style={styles.main}>
          <Rows rows={below} fit={fit} from={freezer.length} onOpen={onOpen} />
          <View style={styles.foot}>
            <Picture style={styles.badge}>
              <Text style={styles.badgeText} maxFontSizeMultiplier={1.3}>
                Kitty
              </Text>
            </Picture>
            <Link href={{ pathname: "/plans", params: { start: groupId } }} asChild>
              <StartPill hint={`A pot, budget, bill or list in ${groupName}`} />
            </Link>
          </View>
        </View>
      </View>
      <FridgeKitty size={kitty} />
    </View>
  );
}

type Fit = { inner: number; scale: number; across: number };

/** Notes in rows of `fit.across`, an odd one out keeping its column's width. */
function Rows({ rows, fit, from, onOpen }: { rows: readonly GroupPlanRow[]; fit: Fit; from: number; onOpen: (row: GroupPlanRow) => void }) {
  const styles = useStyles();
  if (rows.length === 0) return null;
  const { across } = fit;
  const lines: GroupPlanRow[][] = [];
  for (let i = 0; i < rows.length; i += across) lines.push(rows.slice(i, i + across));
  // A note the door's width leans half as far, so its corners stay clear of the handle and the next note's magnet.
  const lean = across === 2 ? 1 : 0.5;
  return (
    <View style={styles.rows}>
      {lines.map((line, n) => (
        <View key={line[0]!.key} testID="fridge-row" style={styles.row}>
          {line.map((r, i) => (
            <Note key={r.key} row={r} fit={fit} tilt={TILT[(from + n * across + i) % TILT.length]! * lean} onPress={() => onOpen(r)} />
          ))}
          {line.length < across && <View style={styles.spacer} />}
        </View>
      ))}
    </View>
  );
}

/**
 * One plan as a paper note: its kind, title, the figure that matters, and a bar when it has a target. Only the paper tilts.
 * Read out as one, from the row's label; the paper, magnet, mark, Kitty and bar are pictures, never touched or read.
 */
function Note({ row, fit, tilt, onPress }: { row: GroupPlanRow; fit: Fit; tilt: number; onPress: () => void }) {
  const styles = useStyles();
  const kind = KIND[row.kind] ?? "Plan";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={row.label} accessibilityHint="Opens it on Plans" onPress={onPress} style={styles.note}>
      {({ pressed }) => (
        <>
          <Picture testID="fridge-paper" style={[styles.paper, { backgroundColor: PAPER[row.kind] ?? PAPER.list, transform: [{ rotate: `${tilt}deg` }] }, pressed && styles.lifted]}>
            {row.kind === "list" && <Ruled />}
            <View style={styles.paperFoot} />
          </Picture>
          <FridgeMagnet kind={row.kind} />
          <View style={styles.kindRow}>
            <Picture testID="fridge-mark" style={styles.mark}>
              <PlanMark kind={row.kind} size={20} color={row.needsYou ? INK_NEEDS : "#1f6b4f"} />
              {row.mood && <BudgetPeek mood={row.mood} />}
            </Picture>
            <Text style={[styles.kind, row.needsYou && styles.needs]}>{row.needsYou ? `${kind} · Needs you` : kind}</Text>
          </View>
          <Text style={styles.title}>{row.title}</Text>
          {row.amount !== null && (
            <Text style={styles.amount} {...keepWhole(setWidth(row.amount, TYPE.amount) * fit.scale <= fit.inner)}>
              {row.amount}
            </Text>
          )}
          {row.note !== null && <Text style={styles.small}>{row.note}</Text>}
          {row.bar !== null && (
            <Picture style={styles.track} testID="pot-bar">
              <View style={[styles.fill, { width: `${Math.round(Math.min(1, Math.max(0, row.bar.fraction)) * 1000) / 10}%` }]} />
            </Picture>
          )}
        </>
      )}
    </Pressable>
  );
}

/** A list's ruled paper: faint lines and a margin, enough lines for the tallest note (the paper cuts off the rest). */
function Ruled() {
  const styles = useStyles();
  return (
    <>
      {Array.from({ length: 40 }, (_, i) => (
        <View key={i} style={[styles.rule, { top: 30 + i * 17 }]} />
      ))}
      <View style={styles.margin} />
    </>
  );
}

/** Start a plan, the dark teal pill at the fridge's foot: deals Kitty's cards on Plans with this group chosen. */
function StartPill({ hint, onPress }: { hint: string; onPress?: () => void }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="link" accessibilityHint={hint} onPress={onPress} style={({ pressed }) => [styles.pill, pressed && styles.pillPressed]}>
      <Text style={styles.pillText}>Start a plan</Text>
    </Pressable>
  );
}

/** A glossy round magnet, shaded like a sphere, with its shadow on the paper. */
export function FridgeMagnet({ kind }: { kind: string }) {
  const styles = useStyles();
  const m = MAGNET[kind] ?? MAGNET.list!;
  return (
    <Picture testID="fridge-magnet" style={styles.magnetAt}>
      <Svg width={28} height={30} viewBox="0 0 28 30" accessible={false}>
        <Defs>
          <RadialGradient id="sphere" cx="40%" cy="34%" r="66%" fx="34%" fy="26%">
            <Stop offset="0" stopColor="#ffffff" stopOpacity={0.95} />
            <Stop offset="0.2" stopColor={m.light} />
            <Stop offset="0.62" stopColor={m.base} />
            <Stop offset="1" stopColor={m.dark} />
          </RadialGradient>
        </Defs>
        <Ellipse cx={16} cy={25} rx={10} ry={3.6} fill="#000000" opacity={0.26} />
        <Circle cx={14} cy={13} r={11.5} fill="url(#sphere)" stroke={m.dark} strokeWidth={0.8} />
        <Ellipse cx={10} cy={8.2} rx={3.6} ry={2.2} fill="#ffffff" opacity={0.8} rotation={-32} origin="10, 8.2" />
      </Svg>
    </Picture>
  );
}

/** Kitty curled up asleep on the fridge's roof: ears up, eyes shut, tail wrapped round. */
export function FridgeKitty({ size }: { size: number }) {
  const styles = useStyles();
  return (
    <Picture testID="fridge-kitty" style={styles.kittyAt}>
      <Svg width={size} height={Math.round((size * 62) / 120)} viewBox="0 0 120 62" accessible={false}>
        <Defs>
          <LinearGradient id="fur" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#ffa457" />
            <Stop offset="0.55" stopColor={FUR} />
            <Stop offset="1" stopColor="#df5c0b" />
          </LinearGradient>
        </Defs>
        <Ellipse cx={64} cy={60.5} rx={48} ry={2.4} fill="#000000" opacity={0.22} />
        <Path d="M30 60C18 60 16 44 26 36C38 24 62 18 84 22C102 25 112 38 110 50C109 57 104 60 96 60Z" fill="url(#fur)" stroke={LINE} strokeWidth={1.8} />
        <G fill="none" stroke={LINE} strokeLinecap="round">
          <Path d="M84 30C98 32 104 44 100 58" strokeWidth={1.4} opacity={0.7} />
          <Path d="M58 22C60 27 60 31 58 35M70 21C72 26 72 30 70 34M82 23C84 27 84 31 82 35" strokeWidth={1.6} />
        </G>
        <Path d="M42 29C56 22 76 20 92 25" fill="none" stroke="#ffd7b0" strokeWidth={2.4} strokeLinecap="round" opacity={0.75} />
        <Path d="M104 55C98 63 70 62 48 59C41 58 37 56 35 54" fill="none" stroke={LINE} strokeWidth={9} strokeLinecap="round" />
        <Path d="M104 55C98 63 70 62 48 59C41 58 37 56 35 54" fill="none" stroke={FUR} strokeWidth={6.2} strokeLinecap="round" />
        <Path d="M42 58C39 57.5 37 56 35 54" fill="none" stroke="#c4520e" strokeWidth={6.2} strokeLinecap="round" />
        <G stroke={LINE} strokeWidth={1.6} strokeLinejoin="round">
          <Path d="M20 37L17 21L30 31Z" fill={FUR} />
          <Path d="M39 30L51 21L50 37Z" fill={FUR} />
          <Path d="M21 33L20 25.5L26 30.5Z" fill="#ffb474" stroke="none" />
          <Path d="M42 31L48 26L48 34Z" fill="#ffb474" stroke="none" />
        </G>
        <Ellipse cx={34.5} cy={44} rx={19} ry={15} fill="url(#fur)" stroke={LINE} strokeWidth={1.8} />
        <Ellipse cx={34.5} cy={51} rx={7.5} ry={4.6} fill="#ffc787" />
        <G fill="none" stroke="#30251f" strokeWidth={1.8} strokeLinecap="round">
          <Path d="M24 43.5Q27.5 47 31 43.5M38 43.5Q41.5 47 45 43.5" />
        </G>
        <Path d="M32.6 48.6H36.4L34.5 50.8Z" fill="#30251f" />
        <Path d="M22 50.5L12 49.5M22 53L13 55.5M47 50.5L57 49.5M47 53L56 55.5" stroke={LINE} strokeWidth={0.8} strokeLinecap="round" opacity={0.6} />
        <Ellipse cx={53} cy={57} rx={8} ry={3.6} fill="#ffc787" stroke={LINE} strokeWidth={1.2} />
      </Svg>
    </Picture>
  );
}

/** The fridge itself, drawn to its measured size: shadow and feet, shaded enamel, the freezer seam and the two handles. */
function Cabinet({ w, h, seam }: Box) {
  const body = h - FEET;
  const x0 = 2;
  const x1 = w - 2;
  const r = Math.min(30, w * 0.09); // the round shoulders
  const rb = 12;
  const shape = `M${x0} ${r}Q${x0} 0 ${x0 + r} 0H${x1 - r}Q${x1} 0 ${x1} ${r}V${body - rb}Q${x1} ${body} ${x1 - rb} ${body}H${x0 + rb}Q${x0} ${body} ${x0} ${body - rb}Z`;
  const at = seam > r && seam < body - 40 ? seam : Math.round(body * 0.34);
  const hx = x1 - GUTTER / 2 + 1;
  const upper = Math.min(56, Math.max(28, (at - r) * 0.5));
  const lower = Math.min(120, Math.max(44, (body - at) * 0.42));
  return (
    <Svg width={w} height={h} accessible={false} testID="fridge-art">
      <Defs>
        <LinearGradient id="enamel" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#dff7ec" />
          <Stop offset="0.08" stopColor="#c4efdf" />
          <Stop offset="0.5" stopColor="#a9e4d0" />
          <Stop offset="0.82" stopColor="#8fd5c0" />
          <Stop offset="0.93" stopColor="#4fa898" />
          <Stop offset="1" stopColor="#226f66" />
        </LinearGradient>
        <LinearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#ffffff" stopOpacity={0.35} />
          <Stop offset="0.25" stopColor="#ffffff" stopOpacity={0} />
          <Stop offset="0.85" stopColor="#000000" stopOpacity={0} />
          <Stop offset="1" stopColor="#000000" stopOpacity={0.14} />
        </LinearGradient>
        <LinearGradient id="chrome" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#9aa3a8" />
          <Stop offset="0.3" stopColor="#f7f9fa" />
          <Stop offset="0.55" stopColor="#c3cacd" />
          <Stop offset="0.85" stopColor="#7f898e" />
          <Stop offset="1" stopColor="#b9c1c5" />
        </LinearGradient>
      </Defs>
      <Ellipse cx={w / 2} cy={h - 4} rx={w * 0.47} ry={4.5} fill="#000000" opacity={0.3} />
      <Rect x={w * 0.1} y={body - 4} width={w * 0.09} height={FEET + 1} rx={3} fill="#26332f" />
      <Rect x={w * 0.81} y={body - 4} width={w * 0.09} height={FEET + 1} rx={3} fill="#26332f" />
      <Path d={shape} fill="url(#enamel)" stroke="#1e5d55" strokeWidth={1.6} />
      <Path d={shape} fill="url(#shade)" />
      <Rect x={w * 0.045} y={r + 4} width={Math.max(5, w * 0.03)} height={Math.max(0, body - r - 28)} rx={3} fill="#fffbea" opacity={0.55} />
      <Path d={`M${x0 + r * 0.45} ${r * 0.5}Q${x0 + r} 4 ${x0 + r * 1.8} 4.5H${w * 0.62}`} fill="none" stroke="#fffdf0" strokeWidth={3} strokeLinecap="round" opacity={0.7} />
      <Path d={`M${x0 + 1} ${at - 1}Q${w / 2} ${at + 6} ${x1 - 1} ${at - 1}`} fill="none" stroke="#173e39" strokeWidth={3} />
      <Path d={`M${x0 + 6} ${at + 3}Q${w / 2} ${at + 10} ${x1 - 6} ${at + 3}`} fill="none" stroke="#e8fff6" strokeWidth={1.2} opacity={0.6} />
      <Handle x={hx} top={at - 14 - upper} length={upper} />
      <Handle x={hx} top={at + 16} length={lower} />
    </Svg>
  );
}

/** A rounded silver handle, `length` tall, centred on `x`. */
function Handle({ x, top, length }: { x: number; top: number; length: number }) {
  return (
    <G>
      <Rect x={x - 4.5 + 2.5} y={top + 2} width={9} height={length} rx={4.5} fill="#000000" opacity={0.2} />
      <Rect x={x - 6.5} y={top - 3} width={13} height={8} rx={3} fill="#7d878c" />
      <Rect x={x - 6.5} y={top + length - 5} width={13} height={8} rx={3} fill="#7d878c" />
      <Rect x={x - 4.5} y={top} width={9} height={length} rx={4.5} fill="url(#chrome)" stroke="#6b7479" strokeWidth={0.6} />
      <Rect x={x - 2.4} y={top + 4} width={1.8} height={Math.max(0, length - 8)} rx={0.9} fill="#ffffff" opacity={0.75} />
    </G>
  );
}

const useStyles = makeStyles(() => ({
  stage: { paddingHorizontal: 2 },
  cabinet: { paddingTop: 24, paddingLeft: SIDE, paddingRight: GUTTER, paddingBottom: FEET + 16 },
  freezer: { minHeight: 64, justifyContent: "center" },
  main: { flexGrow: 1, marginTop: SEAM_GAP, justifyContent: "space-between", gap: space.lg },
  foot: { alignItems: "center", gap: space.md },
  state: { paddingVertical: space.sm, gap: space.sm },
  stateText: { fontSize: 15, fontWeight: "600", color: INK, textAlign: "center" },
  rows: { gap: NOTE_GAP + 6 },
  row: { flexDirection: "row", gap: NOTE_GAP },
  spacer: { flex: 1 },
  note: { flex: 1, minHeight: 44, paddingTop: 20, paddingHorizontal: NOTE_PAD, paddingBottom: 14, gap: 2 },
  paper: {
    ...StyleSheet.absoluteFill,
    borderRadius: 3,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOpacity: 0.22,
    shadowRadius: 3,
    shadowOffset: { width: 1, height: 2 },
    elevation: 3,
  },
  lifted: { opacity: 0.85 },
  paperFoot: { position: "absolute", left: 0, right: 0, bottom: 0, height: 6, backgroundColor: "rgba(0,0,0,0.05)" },
  rule: { position: "absolute", left: 0, right: 0, height: StyleSheet.hairlineWidth * 2, backgroundColor: "#c9dbe8" },
  margin: { position: "absolute", top: 0, bottom: 0, left: 7, width: 1, backgroundColor: "#f2b8b5" },
  magnetAt: { position: "absolute", top: -13, left: 0, right: 0, alignItems: "center" },
  kindRow: { flexDirection: "row", alignItems: "center", gap: space.xs, marginBottom: 2 },
  mark: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.65)" },
  kind: { flexShrink: 1, fontSize: 11, fontWeight: "700", color: INK_SOFT, textTransform: "uppercase", letterSpacing: 0.4 },
  needs: { color: INK_NEEDS },
  title: { fontSize: TYPE.title, fontWeight: "600", color: INK },
  amount: { fontSize: TYPE.amount, fontWeight: "700", color: INK },
  small: { fontSize: TYPE.small, color: INK_SOFT },
  track: { height: 7, borderRadius: 4, backgroundColor: "rgba(31,42,40,0.15)", marginTop: space.sm, overflow: "hidden" },
  fill: { position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 4, backgroundColor: "#2d7a4f" },
  badge: { paddingHorizontal: 12, paddingVertical: 2, borderRadius: 8, borderWidth: 1, borderColor: "#7fa29c", backgroundColor: "rgba(255,255,255,0.3)" },
  badgeText: { fontSize: 15, fontStyle: "italic", color: "#1b4d47", fontFamily: Platform.select({ ios: "Georgia", default: "serif" }) },
  pill: { minHeight: 44, minWidth: 160, maxWidth: "100%", borderRadius: 22, paddingHorizontal: space.xl, paddingVertical: space.sm, alignItems: "center", justifyContent: "center", backgroundColor: PILL },
  pillPressed: { backgroundColor: "#0a3a35" },
  pillText: { fontSize: 15, fontWeight: "600", color: "#ffffff", textAlign: "center" },
  kittyAt: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center" },
}));
