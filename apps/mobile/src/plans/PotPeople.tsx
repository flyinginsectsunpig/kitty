import { Text, View } from "react-native";
import { Card } from "../components/Screen";
import { font, makeStyles, space } from "../theme";
import { POT_PEOPLE_MESSAGES, type PotPeopleView } from "./potPeopleModel";

/**
 * Who put what into a pot, on its details (phase 5): the sums down to what's held now and by whom, then each person, from
 * the plan the screen already read (potPeopleModel). Nothing is read or sent from here. Withheld, and said so, when the
 * plan's history doesn't account for its figures.
 */
export function PotPeople({ view }: { view: PotPeopleView }) {
  const styles = useStyles();
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>{POT_PEOPLE_MESSAGES.heading}</Text>
      {view.kind === "withheld" ? (
        <Text style={styles.small}>{view.message}</Text>
      ) : (
        <>
          {view.note && <Text style={styles.small}>{view.note}</Text>}
          {view.summary.map((f, i) => (
            <View key={f.label} style={[styles.fact, i > 0 && styles.line]} accessible accessibilityLabel={`${f.label}: ${f.value}`}>
              <Text style={[styles.small, styles.grow]}>{f.label}</Text>
              <Text style={styles.body}>{f.value}</Text>
            </View>
          ))}
          {view.people.map((person) => (
            <View key={person.id} testID="pot-person" style={[styles.person, styles.line]} accessible accessibilityLabel={person.label}>
              <Text style={styles.name}>{person.name}</Text>
              {person.lines.map((l) => (
                <Text key={l} style={styles.small}>{l}</Text>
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
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  grow: { flexShrink: 1 },
  fact: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md, minHeight: 40, flexWrap: "wrap" },
  person: { gap: 2, paddingVertical: space.sm },
  line: { borderTopWidth: 1, borderColor: c.border },
}));
