import { Text, View } from "react-native";
import { font, makeStyles, radius, space } from "../theme";

/** One line saying what went wrong. Renders nothing without a message. */
export function ErrorBanner({ message }: { message: string | null }) {
  const styles = useStyles();
  if (!message) return null;
  return (
    <View accessible accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.box}>
      <Text style={styles.text}>{message}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  box: { backgroundColor: c.errorBg, borderRadius: radius.field, padding: space.md, borderWidth: 1, borderColor: c.errorBorder },
  text: { color: c.owes, fontSize: font.sm },
}));
