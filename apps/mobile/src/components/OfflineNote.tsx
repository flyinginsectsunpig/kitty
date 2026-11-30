import { StyleSheet, Text, View } from "react-native";
import { colors, font, radius, space } from "../theme";

const hhmm = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Shown above a screen showing its last saved copy because there's no connection (phase 6a). */
export function OfflineNote({ since }: { since: number }) {
  return (
    <View style={styles.note} accessibilityRole="alert">
      <Text style={styles.text}>{`Offline · last updated ${hhmm(since)}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.field, backgroundColor: colors.border },
  text: { fontSize: font.sm, color: colors.muted },
});
