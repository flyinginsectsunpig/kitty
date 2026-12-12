import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { font, makeStyles, space, useColors } from "../theme";

const SIZE = 50;

/** Room the page leaves under its last line, so the bar never hides it. */
export const BAR_HEIGHT = SIZE + space.md * 2;

/** Adding something, always in reach: a box that raises Tell Kitty, and a + that opens the form. */
export function BottomBar({ groupId, online, onTell }: { groupId: string; online: boolean; onTell: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom + space.md }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={online ? "Tell Kitty" : "Tell Kitty, needs a connection"}
        accessibilityHint="Type an expense or a question in a sentence"
        accessibilityState={{ disabled: !online }}
        disabled={!online}
        onPress={onTell}
        style={[styles.box, !online && styles.off]}
      >
        <Text style={styles.hint} numberOfLines={1}>
          {online ? "petrol R600 with Sam…" : "Needs a connection"}
        </Text>
      </Pressable>
      <Link href={`/groups/${groupId}/expenses/new`} asChild>
        <Plus />
      </Link>
    </View>
  );
}

/** Takes only `onPress` from the link around it, so it stays a button to a screen reader. */
function Plus({ onPress }: { onPress?: () => void }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Add an expense" onPress={onPress} style={({ pressed }) => [styles.plus, pressed && styles.pressed]}>
      <Icon name="plus" color={c.onBrand} size={26} />
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    backgroundColor: c.card,
    borderTopWidth: 1,
    borderColor: c.border,
  },
  box: { flex: 1, height: SIZE, borderRadius: 14, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.bg, justifyContent: "center", paddingHorizontal: 14 },
  off: { opacity: 0.5 },
  hint: { fontSize: font.base, color: c.muted },
  plus: { width: SIZE, height: SIZE, borderRadius: 14, backgroundColor: c.brand600, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.85 },
}));
