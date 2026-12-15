import type { GroupSummaryDto } from "@kitty/api-client";
import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { coinTotals } from "@kitty/core";
import { Button } from "../components/Button";
import { GroupRow } from "../components/GroupRow";
import { PlainEntry } from "../components/PlainEntry";
import { font, makeStyles, space } from "../theme";
import { Coin } from "./Coin";
import type { PersonalTotals } from "../personal/totals";

/** The AI box, introduced: without a title and an example, a new user sees an unexplained text field. */
export function TellKitty({ offline, onChanged }: { offline: boolean; onChanged: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>Tell Kitty</Text>
      <Text style={styles.body}>Add an expense or ask a question in plain words, like ‘petrol R600 with Sam’ or ‘how much do I owe?’</Text>
      <PlainEntry offline={offline} onChanged={onChanged} />
    </View>
  );
}

const biggest = (g: GroupSummaryDto) => Math.max(0, ...g.myNet.map((n) => Math.abs(n.netMinor)));

/** Up to three groups, the biggest balances first, and the way to the rest. */
export function TopGroups({ groups }: { groups: readonly GroupSummaryDto[] }) {
  const styles = useStyles();
  const top = [...groups].sort((a, b) => biggest(b) - biggest(a)).slice(0, 3);
  return (
    <View style={styles.section}>
      <View style={styles.between}>
        <Text style={styles.heading}>Your groups</Text>
        <Link href="/groups" asChild>
          <Pressable accessibilityRole="link" accessibilityLabel="See all" hitSlop={12}>
            <Text style={styles.link}>See all</Text>
          </Pressable>
        </Link>
      </View>
      {top.map((g) => (
        <GroupRow key={g.id} group={g} />
      ))}
    </View>
  );
}

/** No groups yet: the two ways in, under the coin (all square with the sleeping cat, unless there are bills or pay). */
export function Welcome({ online, personal = null, countBills = true }: { online: boolean; personal?: PersonalTotals | null; countBills?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.welcome}>
      <View style={styles.center}>
        <Coin totals={coinTotals([])} limit={null} personal={personal} countBills={countBills} />
      </View>
      <Text style={styles.title}>Start your first group</Text>
      <Text style={styles.lead}>For your flat, a trip or a dinner. Kitty keeps track of who owes what.</Text>
      <Link href="/groups/new" asChild>
        <Button title="Start a group" disabled={!online} onPress={() => {}} />
      </Link>
      {!online && <Text style={styles.note}>Needs a connection</Text>}
      <Link href="/join" asChild>
        <Button title="Join with an invite link" variant="secondary" onPress={() => {}} />
      </Link>
      <Text style={styles.note}>Once you&apos;re in a group, you can tell Kitty about expenses in plain words.</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  between: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  body: { fontSize: font.sm, color: c.muted },
  link: { fontSize: font.sm, fontWeight: "600", color: c.brand600 },
  welcome: { gap: space.md },
  center: { alignItems: "center", marginBottom: space.sm },
  title: { fontSize: font.xl, fontWeight: "700", color: c.text, textAlign: "center" },
  lead: { fontSize: font.base, color: c.muted, textAlign: "center", marginBottom: space.sm },
  note: { fontSize: font.sm, color: c.muted, textAlign: "center" },
}));
