import { Pressable, Text } from "react-native";
import { font, makeStyles } from "../theme";

/** A quiet button that's only words, for the less likely thing to do. */
export function TextLink({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.link, (pressed || disabled) && styles.faded]}>
      <Text style={styles.text}>{title}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  link: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  faded: { opacity: 0.5 },
  text: { fontSize: font.base, fontWeight: "600", color: c.brand700, textAlign: "center" },
}));
