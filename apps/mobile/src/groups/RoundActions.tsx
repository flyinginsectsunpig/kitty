import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Icon, type IconName } from "../components/Icon";
import { makeStyles, SNUG, space, useColors } from "../theme";

/** The group's other things to do, as round buttons. They all need a connection. */
export function RoundActions({ groupId, online }: { groupId: string; online: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.all}>
      <View style={styles.row}>
        <Link href={`/groups/${groupId}/table/new`} asChild>
          <Round icon="table" label="At the table" spoken="Split a bill at the table" disabled={!online} />
        </Link>
        <Link href={`/groups/${groupId}/roulette`} asChild>
          <Round icon="dice" label="Who pays?" spoken="Who pays?" disabled={!online} />
        </Link>
        <Link href={`/groups/${groupId}/wrapped`} asChild>
          <Round icon="gift" label="Wrapped" spoken="Kitty Wrapped" disabled={!online} />
        </Link>
      </View>
      {!online && <Text style={styles.note}>Needs a connection</Text>}
    </View>
  );
}

/** Takes only `onPress` from the link around it, so it stays a button to a screen reader. */
function Round({ icon, label, spoken, disabled, onPress }: { icon: IconName; label: string; spoken: string; disabled: boolean; onPress?: () => void }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.off]}
    >
      <View style={styles.circle}>
        <Icon name={icon} color={c.brand700} size={24} />
      </View>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={SNUG}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  all: { gap: space.sm, paddingVertical: space.xs },
  row: { flexDirection: "row", justifyContent: "space-around" },
  button: { flex: 1, alignItems: "center", gap: space.sm },
  pressed: { opacity: 0.7 },
  off: { opacity: 0.5 },
  circle: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center", backgroundColor: c.card, borderWidth: 1, borderColor: c.border },
  label: { fontSize: 13, fontWeight: "600", color: c.text },
  note: { fontSize: 13, color: c.muted, textAlign: "center" },
}));
