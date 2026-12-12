import { useRef } from "react";
import { Text, View, type Animated, type LayoutChangeEvent } from "react-native";
import { font, makeStyles, space } from "../theme";
import type { BandColours } from "./colour";
import { catFor, catRoom, GroupCat } from "./GroupCat";
import type { Standing } from "./standing";

const BIG = 44;
const SMALLEST = 24; // a long amount shrinks to this, and no further
const LONG = 14; // characters: from "R 1 234 567,89" on, even the smallest size wouldn't fit beside the cat

/** How far the card below reaches up over the band, hiding the cat's lower end. */
export const CARD_LIFT = 26;

/** The Overview's one answer: what I owe or am owed, on the group's colour, with the cat that goes with it. */
export function Hero({ standing, band, scrollY, onAmount }: {
  standing: Standing;
  band: BandColours;
  /** How far the page has scrolled; null when animations are off. */
  scrollY: Animated.Value | null;
  /** Where the big answer is, from the top of this: the title bar takes it over once that has scrolled past. */
  onAmount: (y: number) => void;
}) {
  const styles = useStyles();
  const place = useRef({ line: 0, amount: 0 });
  const at = (part: "line" | "amount") => (e: LayoutChangeEvent) => {
    place.current[part] = e.nativeEvent.layout.y;
    onAmount(place.current.line + place.current.amount);
  };
  const kind = catFor[standing.kind];
  const withCat = standing.lines.every((l) => l.amount.length < LONG);
  const size = standing.lines.length > 1 ? 28 : BIG;
  return (
    <View style={styles.hero}>
      <View accessible accessibilityLabel={standing.spoken} style={[styles.words, { paddingRight: withCat ? catRoom(kind) + space.md : space.lg }]}>
        {standing.title && <Text onLayout={at("line")} style={[styles.heading, { color: band.text }]}>{standing.title}</Text>}
        {standing.lines.map((l, i) => (
          <View key={`${l.label}${l.amount}`} onLayout={i === 0 ? at("line") : undefined}>
            <Text style={[styles.label, { color: band.muted }]} numberOfLines={1}>
              {l.label}
            </Text>
            <Text onLayout={i === 0 ? at("amount") : undefined} style={[styles.amount, { color: band[l.tone], fontSize: size, lineHeight: size * 1.2 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={SMALLEST / size}>
              {l.amount}
            </Text>
          </View>
        ))}
        {standing.under && <Text style={[styles.label, { color: band.muted }]}>{standing.under}</Text>}
      </View>
      {withCat && <GroupCat kind={kind} lift={CARD_LIFT} scrollY={scrollY} />}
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
