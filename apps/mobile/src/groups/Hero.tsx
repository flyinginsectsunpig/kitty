import { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import type { Standing } from "@kitty/core";
import { font, makeStyles, space } from "../theme";
import type { BandColours } from "./colour";
import { catFor, catMouth, catRoom, GroupCat } from "./GroupCat";

const BIG = 44;
const SMALLEST = 24; // a long amount shrinks to this, and no further
const LONG = 14; // characters: from "R 1 234 567,89" on, even the smallest size wouldn't fit beside the cat

/** How far the card below reaches up over the band, hiding the cat's lower end. */
export const CARD_LIFT = 26;

const hasCat = (s: Standing) => s.lines.every((l) => l.amount.length < LONG);
const sayingOf = (s: Standing) => `${s.kind}|${s.spoken}|${s.under}`;

/** What the page under it tells the hero, and hears back. */
export type HeroStage = {
  /** How far the page has scrolled; null when animations are off. */
  scrollY: Animated.Value | null;
  /** A coin has just reached the cat. */
  caught: boolean;
  /** Where the big answer is, from the top of this: the title bar takes it over once that has scrolled past. */
  onAmount: (y: number) => void;
  /** Where a coin should go, from the top left of this. */
  onMouth: (at: { x: number; y: number }) => void;
};

/**
 * The Overview's one answer: what I owe or am owed, on the group's colour, with the cat that goes with it. `fade`: a
 * changed answer fades out and the new one in (never two amounts at once), and a different cat ducks as the next comes up, rather than both just switching.
 */
export function Hero({ standing, band, fade, scrollY, caught, onAmount, onMouth }: { standing: Standing; band: BandColours; fade: boolean } & HeroStage) {
  const styles = useStyles();
  const saying = sayingOf(standing);
  const [was, setWas] = useState<{ saying: string; standing: Standing; old: Standing | null }>({ saying, standing, old: null });
  if (was.saying !== saying) setWas({ saying, standing, old: fade ? was.standing : null });
  const { old } = was;

  const change = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!old) return;
    change.setValue(0);
    const turn = Animated.timing(change, { toValue: 1, duration: 650, useNativeDriver: true });
    turn.start(({ finished }) => finished && setWas((w) => ({ ...w, old: null })));
    return () => turn.stop();
  }, [old, change]);
  const during = (from: number, until: number, before: number, after: number) => change.interpolate({ inputRange: [from, until], outputRange: [before, after], extrapolate: "clamp" });

  const kind = hasCat(standing) ? catFor[standing.kind] : null;
  const oldKind = old && hasCat(old) ? catFor[old.kind] : null;
  const changing = old !== null && oldKind !== kind;
  return (
    <View style={styles.hero}>
      <Animated.View style={old && { opacity: during(0.35, 0.7, 0, 1) }}>
        <Words standing={standing} band={band} onAmount={onAmount} />
      </Animated.View>
      {old && (
        <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[StyleSheet.absoluteFill, { opacity: during(0, 0.35, 1, 0) }]}>
          <Words standing={old} band={band} />
        </Animated.View>
      )}
      {changing && oldKind && <GroupCat key={oldKind} kind={oldKind} lift={CARD_LIFT} scrollY={scrollY} away={during(0, 0.5, 0, 1)} />}
      {kind && (
        <GroupCat key={kind} kind={kind} lift={CARD_LIFT} scrollY={scrollY} away={changing ? during(0.4, 1, 1, 0) : undefined} caught={caught} onPlace={(at) => onMouth(catMouth(kind, at))} />
      )}
    </View>
  );
}

function Words({ standing, band, onAmount }: { standing: Standing; band: BandColours; onAmount?: (y: number) => void }) {
  const styles = useStyles();
  const size = standing.lines.length > 1 ? 28 : BIG;
  const place = useRef({ line: 0, amount: 0 });
  const at = (part: "line" | "amount") => (e: LayoutChangeEvent) => {
    place.current[part] = e.nativeEvent.layout.y;
    onAmount?.(place.current.line + place.current.amount);
  };
  return (
    <View accessible accessibilityLabel={standing.spoken} style={[styles.words, { paddingRight: hasCat(standing) ? catRoom(catFor[standing.kind]) + space.md : space.lg }]}>
      {standing.title && (
        <Text onLayout={at("line")} style={[styles.heading, { color: band.text }]}>
          {standing.title}
        </Text>
      )}
      {standing.lines.map((l, i) => (
        <View key={`${l.label}${l.amount}`} onLayout={i === 0 ? at("line") : undefined}>
          <Text style={[styles.label, { color: band.muted }]} numberOfLines={1}>
            {l.label}
          </Text>
          <Text
            onLayout={i === 0 ? at("amount") : undefined}
            style={[styles.amount, { color: band[l.tone], fontSize: size, lineHeight: size * 1.2 }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={SMALLEST / size}
          >
            {l.amount}
          </Text>
        </View>
      ))}
      {standing.under && <Text style={[styles.label, { color: band.muted }]}>{standing.under}</Text>}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  hero: { minHeight: 162 + CARD_LIFT, paddingBottom: CARD_LIFT + space.md, overflow: "hidden" },
  words: { paddingLeft: 20, paddingTop: space.md, gap: 2 },
  label: { fontSize: font.sm + 1, fontWeight: "600" },
  amount: { fontSize: BIG, fontWeight: "700" },
  heading: { fontSize: 28, lineHeight: 34, fontWeight: "700" },
}));
