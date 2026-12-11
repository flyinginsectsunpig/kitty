import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { art } from "../mascot/art.generated";
import { ArtPaths } from "../mascot/CatArt";
import { font, makeStyles, space, useColors } from "../theme";
import { coinFaces, type Face } from "./faces";
import type { PersonalTotals } from "../personal/totals";
import type { Amount, CoinTotals } from "./totals";

const RIM = 6; // the coin's edge and ring, in px

/**
 * The home coin: what I owe on one side, what I'm owed on the other, with the cat peeking over the top. Tapping it
 * flips it: the paws let go, the head ducks behind the coin, the coin turns, and the cat hops back up. With nothing
 * either way the cat sleeps on an "All square" coin that doesn't flip. With "remove animations" on, the cat stays still
 * and the sides cross-fade. The number is always on show: nothing has to be tapped to see it.
 */
export function Coin({
  totals,
  limit,
  personal = null,
  countBills = true,
  width = 240,
}: {
  totals: CoinTotals;
  limit: Amount | null;
  personal?: PersonalTotals | null;
  countBills?: boolean;
  width?: number;
}) {
  const c = useColors();
  const styles = useStyles();
  const { front, back } = coinFaces(totals, limit, personal, countBills);
  const [flipped, setFlipped] = useState(false);
  const face = flipped && back ? back : front;
  const other = flipped && back ? front : back;
  const asleep = back === null;
  const layer = asleep ? art.asleep : art.peekHead;
  const [vx, vy, vw, vh] = layer.viewBox.split(" ").map(Number) as [number, number, number, number];
  const k = width / vw;
  const height = vh * k;
  const coin = { left: (layer.coin.cx - layer.coin.r - vx) * k, top: (layer.coin.cy - layer.coin.r - vy) * k, size: 2 * layer.coin.r * k };
  const clip = coin.top + 0.2 * k; // the head disappears below this line: just under the coin's top edge

  const head = useRef(new Animated.Value(0)).current;
  const paws = useRef(new Animated.Value(1)).current;
  const turn = useRef(new Animated.Value(1)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const busy = useRef(false);
  useEffect(() => setFlipped(false), [front.label]); // new totals can change which side it opens on: start there again

  async function flip() {
    if (!back || busy.current || !other) return;
    busy.current = true;
    const next = other;
    const run = (a: Animated.CompositeAnimation) => new Promise<void>((done) => a.start(() => done()));
    const to = (v: Animated.Value, toValue: number, duration: number, easing = Easing.inOut(Easing.quad)) =>
      Animated.timing(v, { toValue, duration, easing, useNativeDriver: true });
    try {
      if (await AccessibilityInfo.isReduceMotionEnabled()) {
        await run(to(fade, 0, 90));
        setFlipped((f) => !f);
        AccessibilityInfo.announceForAccessibility(spoken(next));
        await run(to(fade, 1, 90));
        return;
      }
      await run(Animated.sequence([to(paws, 0, 120), to(head, clip, 250, Easing.in(Easing.quad)), to(turn, 0, 200, Easing.in(Easing.quad))]));
      setFlipped((f) => !f);
      AccessibilityInfo.announceForAccessibility(spoken(next));
      await run(Animated.sequence([to(turn, 1, 200, Easing.out(Easing.quad)), to(head, 0, 380, Easing.out(Easing.back(1.6))), to(paws, 1, 150)]));
    } finally {
      busy.current = false;
    }
  }

  const label = spoken(face);
  const hint = other ? ` Double-tap to see ${other.label === "You're owed" ? "what you're owed" : "what you owe"}.` : "";
  const svg = (children: React.ReactNode) => (
    <Svg width={width} height={height} viewBox={layer.viewBox} accessible={false}>
      {children}
    </Svg>
  );

  return (
    <View style={{ width, height }}>
      {!asleep && (
        <View pointerEvents="none" style={[styles.layer, { height: clip, overflow: "hidden" }]}>
          <Animated.View style={{ transform: [{ translateY: head }] }}>{svg(<ArtPaths layer={art.peekHead} />)}</Animated.View>
        </View>
      )}
      <Pressable
        onPress={() => void flip()}
        disabled={!back}
        accessibilityRole={back ? "button" : "text"}
        accessibilityLabel={label + hint}
        style={[styles.layer, { left: coin.left, top: coin.top, width: coin.size, height: coin.size }]}
      >
        <Animated.View style={[styles.fill, { opacity: fade, transform: [{ scaleX: turn }] }]}>
          <CoinFace face={face} size={coin.size} card={c.card} rim={c.border} ring={face.ring?.tone === "owes" ? c.owes : c.owed} />
          <View style={styles.words}>
            <Text style={styles.label}>{face.label}</Text>
            <Text style={styles.amount} adjustsFontSizeToFit numberOfLines={1}>
              {face.amount}
            </Text>
            {face.line && (
              <Text style={[styles.line, face.lineTone === "owes" && styles.lineOwes]} numberOfLines={2}>
                {face.line}
              </Text>
            )}
          </View>
        </Animated.View>
      </Pressable>
      <Animated.View pointerEvents="none" style={[styles.layer, { opacity: asleep ? 1 : paws }]}>
        {svg(<ArtPaths layer={asleep ? art.asleep : art.peekPaws} />)}
      </Animated.View>
    </View>
  );
}

/** What a screen reader says for a side: "You owe R 367,00, and €20,00." */
const spoken = (f: Face) => `${[`${f.label} ${f.amount}`, f.line].filter(Boolean).join(", ")}.`;

/** The coin itself: a card-coloured disc with a rim, and the ring filled to `face.ring.fraction`. */
function CoinFace({ face, size, card, rim, ring }: { face: Face; size: number; card: string; rim: string; ring: string }) {
  const r = size / 2 - RIM / 2;
  const around = 2 * Math.PI * r;
  const fraction = face.ring ? Math.min(1, Math.max(0, face.ring.fraction)) : 0;
  return (
    <Svg width={size} height={size} style={{ position: "absolute" }} accessible={false}>
      <Circle cx={size / 2} cy={size / 2} r={r} fill={card} stroke={rim} strokeWidth={RIM} />
      {fraction > 0 && (
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={ring}
          strokeWidth={RIM}
          strokeLinecap="round"
          strokeDasharray={`${around * fraction} ${around}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
    </Svg>
  );
}

const useStyles = makeStyles((c) => ({
  layer: { position: "absolute", left: 0, top: 0 },
  fill: { flex: 1, alignItems: "center", justifyContent: "center" },
  words: { alignItems: "center", gap: space.xs, paddingHorizontal: space.xl, paddingTop: space.lg },
  label: { fontSize: font.sm, color: c.muted },
  amount: { fontSize: font.title, fontWeight: "700", color: c.text }, // one number on its own: no tabular figures, which leave a gap before the comma
  line: { fontSize: 12, color: c.muted, textAlign: "center" },
  lineOwes: { color: c.owes, fontWeight: "600" },
}));
