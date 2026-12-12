import { Pressable, Text, View } from "react-native";
import { font, makeStyles, space } from "../theme";

/** Pick one of a few options (a native stand-in for a select). `bare`: the label is already written next to it. */
export function Chips<T extends string>({ label, options, value, onChange, render = (o) => o, bare = false }: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  render?: (option: T) => string;
  bare?: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={styles.wrap} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {!bare && <Text style={styles.label}>{label}</Text>}
      <View style={styles.row}>
        {options.map((o) => {
          const selected = o === value;
          return (
            <Pressable
              key={o}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => onChange(o)}
              style={[styles.chip, selected && styles.selected]}
            >
              <Text style={[styles.text, selected && styles.selectedText]}>{render(o)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: space.xs },
  label: { fontSize: font.sm, fontWeight: "500", color: c.muted },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { minHeight: 40, paddingHorizontal: space.md, justifyContent: "center", borderRadius: 999, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.card },
  selected: { backgroundColor: c.brand600, borderColor: c.brand600 },
  text: { fontSize: font.sm, color: c.text },
  selectedText: { color: c.onBrand, fontWeight: "600" },
}));
