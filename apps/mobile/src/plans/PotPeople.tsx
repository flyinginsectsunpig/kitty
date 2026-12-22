import { useState } from "react";
import { Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Card } from "../components/Screen";
import { keepWhole, setWidth, unbroken } from "../groups/HouseholdFridge";
import { font, makeStyles, space } from "../theme";
import { POT_PEOPLE_MESSAGES, type PotPeopleView } from "./potPeopleModel";

/** The width inside a details card, and the phone's text scale (never under 1): where its words and figures have to fit. */
export type Room = { width: number; scale: number };

/** A card's border and padding, each side. */
const CARD_INSET = space.lg + 1;

/**
 * The room inside the details' cards, all one width down the screen: measured from one of them (`onLayout`), until then the
 * window less the screen's padding and the card's. It follows the phone turning or its text size changing.
 */
export function useRoom(): { room: Room; onLayout: (e: LayoutChangeEvent) => void } {
  const screenSize = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const room = {
    width: measured || Math.max(0, screenSize.width - 2 * (space.lg + CARD_INSET)),
    scale: Math.max(1, screenSize.fontScale),
  };
  return { room, onLayout: (e) => setMeasured(Math.max(0, Math.round(e.nativeEvent.layout.width) - 2 * CARD_INSET)) };
}

/**
 * How `text`, set at `size` points, keeps every figure's digits (held together by their no-break spaces) and every word whole
 * in `width` at the phone's text size: as it is while its widest stretch fits. Past that, a figure on its own is kept on one
 * line, smaller (keepWhole); words with figures among them grow only as far as that stretch still fits, wrapping between
 * words. Nothing is cut, and what's read out is the text as it is.
 */
export function fit(text: string, size: number, room: Room, width = room.width) {
  const widest = unbroken(text, size);
  if (widest * room.scale <= width) return {};
  if (text.split(/[ \n-]+/).filter(Boolean).length <= 1) return keepWhole(false);
  return { maxFontSizeMultiplier: Math.max(1, width / widest) };
}

/**
 * A label and its value on a details card, read out as one: side by side, the value on the right, while both fit there
 * whole at the phone's text size; otherwise the label over its value, which then has the card's whole width (fit).
 */
export function FactRow({ label, value, room, line }: { label: string; value: string; room: Room; line: boolean }) {
  const styles = useStyles();
  const beside = (setWidth(label, font.sm) + setWidth(value, font.base)) * room.scale + space.md <= room.width;
  return (
    <View testID="fact" style={[beside ? styles.fact : styles.stacked, line && styles.line]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.small, beside && styles.grow]} {...fit(label, font.sm, room)}>{label}</Text>
      <Text style={[styles.value, beside && styles.end]} {...fit(value, font.base, room)}>{value}</Text>
    </View>
  );
}

/**
 * Who put what into a pot, on its details (phase 5): the sums down to what's held now and by whom, then each person, from
 * the plan the screen already read (potPeopleModel). Nothing is read or sent from here. Withheld, and said so, when the
 * plan's history doesn't account for its figures.
 */
export function PotPeople({ view, room }: { view: PotPeopleView; room: Room }) {
  const styles = useStyles();
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>{POT_PEOPLE_MESSAGES.heading}</Text>
      {view.kind === "withheld" ? (
        <Text style={styles.small}>{view.message}</Text>
      ) : (
        <>
          {view.note && <Text style={styles.small} {...fit(view.note, font.sm, room)}>{view.note}</Text>}
          {view.summary.map((f, i) => (
            <FactRow key={f.label} label={f.label} value={f.value} room={room} line={i > 0} />
          ))}
          {view.people.map((person) => (
            <View key={person.id} testID="pot-person" style={[styles.person, styles.line]} accessible accessibilityLabel={person.label}>
              <Text style={styles.name}>{person.name}</Text>
              {person.lines.map((l) => (
                <Text key={l} style={styles.small} {...fit(l, font.sm, room)}>{l}</Text>
              ))}
            </View>
          ))}
        </>
      )}
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  // Even digits, so a figure that changes doesn't shift.
  value: { fontSize: font.base, color: c.text, fontVariant: ["tabular-nums"] },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  grow: { flexShrink: 1 },
  end: { textAlign: "right" },
  fact: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md, minHeight: 40 },
  stacked: { gap: 2, minHeight: 40, justifyContent: "center", paddingVertical: space.xs },
  person: { gap: 2, paddingVertical: space.sm },
  line: { borderTopWidth: 1, borderColor: c.border },
}));
