import { Children, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { font, makeStyles, space } from "../theme";

/** Rows in one card, with a hairline between them. */
export function ListCard({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.card}>
      {Children.toArray(children).map((row, i) => (
        <View key={i} style={i > 0 && styles.line}>
          {row}
        </View>
      ))}
    </View>
  );
}

/** A tappable row: words on the left, and whatever goes on the right. An expo-router `<Link asChild>` passes `onPress`. */
export function LinkRow({ title, under, icon, right, onPress }: { title: string; under: string; icon?: ReactNode; right?: ReactNode; onPress?: () => void }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="link" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      {icon}
      <View style={styles.grow}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.under}>{under}</Text>
      </View>
      {right}
    </Pressable>
  );
}

export function SectionTitle({ children }: { children: string }) {
  const styles = useStyles();
  return (
    <Text accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, overflow: "hidden" },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.fieldBorder },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64 },
  pressed: { backgroundColor: c.brand50 },
  grow: { flex: 1, gap: 2 },
  title: { fontSize: font.base, fontWeight: "600", color: c.text },
  under: { fontSize: 13, color: c.muted },
  section: { fontSize: font.sm, fontWeight: "600", color: c.muted, paddingHorizontal: 2 },
}));
