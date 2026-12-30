import { CONNECTION_LABEL, type ConnectionStatus } from "@kitty/core";
import { Text, View } from "react-native";
import { makeStyles, SNUG, space } from "../../theme";

/**
 * Whether the bill on screen keeps up with the table. Only losing the connection is read out (the rest comes and goes by
 * itself), and not with `quiet`, when the screen already says so. Without a status it only keeps its place.
 */
export function TableConnection({ status, quiet = false }: { status: ConnectionStatus | null; quiet?: boolean }) {
  const styles = useStyles();
  if (!status) return <View style={styles.row} />;
  return (
    <View testID="connection" style={[styles.row, styles.pill]}>
      <View testID={`connection-${status}`} style={[styles.dot, styles[status]]} />
      <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={SNUG} accessibilityLiveRegion={status === "interrupted" && !quiet ? "polite" : "none"}>
        {CONNECTION_LABEL[status]}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  row: { alignSelf: "flex-start", maxWidth: "100%", height: 26 },
  pill: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.sm, borderRadius: 13, backgroundColor: c.card },
  dot: { width: 8, height: 8, borderRadius: 4 },
  live: { backgroundColor: c.owed },
  updating: { backgroundColor: "#d97706" }, // amber-600: seen on the light card and the dark one
  polling: { backgroundColor: "#d97706" },
  interrupted: { backgroundColor: c.owes },
  text: { flexShrink: 1, fontSize: 13, color: c.muted },
}));
