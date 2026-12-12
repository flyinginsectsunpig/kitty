import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { font, makeStyles, space } from "../theme";
import type { DebtRow, Standing } from "./standing";

const SHOWN = 4;

/** The card under the answer: the one thing to do about it, and who owes whom. */
export function DebtCard({ standing, rows, groupId, online }: { standing: Standing; rows: DebtRow[]; groupId: string; online: boolean }) {
  const styles = useStyles();
  const [all, setAll] = useState(false);
  const { kind } = standing;
  if (kind === "nothing")
    return (
      <View style={styles.card}>
        <Link href={`/groups/${groupId}/expenses/new`} asChild>
          <Button title="Add the first expense" onPress={() => {}} />
        </Link>
        <Link href={`/groups/${groupId}/members`} replace asChild>
          <Button title="Invite people" variant="secondary" disabled={!online} onPress={() => {}} />
        </Link>
      </View>
    );
  const mine = kind === "owe" || kind === "owed" || kind === "mixed";
  const shown = all ? rows : rows.slice(0, SHOWN);
  const more = rows.length - shown.length;
  return (
    <View style={styles.card}>
      {mine && (
        <Link href={`/groups/${groupId}/settle`} replace asChild>
          <Button title="Settle up" disabled={!online} onPress={() => {}} />
        </Link>
      )}
      {kind === "allSquare" && <Text style={styles.quiet}>Nobody owes anybody anything.</Text>}
      {shown.map((r) => (
        <View key={r.key} style={styles.row} accessible accessibilityLabel={`${r.text} ${r.amount}`}>
          <Avatar name={r.name} size={30} />
          <Text style={styles.who} numberOfLines={1}>
            {r.text}
          </Text>
          <Text style={styles.amount}>{r.amount}</Text>
        </View>
      ))}
      {more > 0 && (
        <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={styles.more}>
          <Text style={styles.moreText}>{`and ${more} more`}</Text>
        </Pressable>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.card, borderRadius: 24, borderWidth: 1, borderColor: c.border, padding: space.lg, gap: space.md },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 34 },
  who: { flex: 1, fontSize: font.sm + 1, color: c.muted },
  amount: { fontSize: font.sm + 1, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
  more: { minHeight: 40, justifyContent: "center" },
  moreText: { fontSize: font.sm + 1, fontWeight: "600", color: c.brand700 },
  quiet: { fontSize: font.sm + 1, color: c.muted },
}));
