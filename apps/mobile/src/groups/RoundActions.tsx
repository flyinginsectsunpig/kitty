import { Link } from "expo-router";
import { Text, View } from "react-native";
import { RoundButton } from "../components/RoundButton";
import type { IconName } from "../components/Icon";
import { makeStyles, space } from "../theme";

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
  return <RoundButton icon={icon} label={label} spoken={spoken} disabled={disabled} onPress={onPress} />;
}

const useStyles = makeStyles((c) => ({
  all: { gap: space.sm, paddingVertical: space.xs },
  row: { flexDirection: "row", justifyContent: "space-around" },
  note: { fontSize: 13, color: c.muted, textAlign: "center" },
}));
