import type { GroupSummaryDto } from "@kitty/api-client";
import { groupDefaults, groupEntry, isGroupKind } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useBand } from "../groups/colour";
import { font, makeStyles, radius, space } from "../theme";
import { Card } from "./Screen";

/** One group in a list (the Groups tab, Home's top groups): its name, kind, size and my balance, opening the group where its kind lands. */
export function GroupRow({ group: g }: { group: GroupSummaryDto }) {
  const styles = useStyles();
  const band = useBand(g);
  // A kind this app doesn't know (a list cached before kinds, or a newer ledger) shows as Casual.
  const kind = groupDefaults(isGroupKind(g.kind) ? g.kind : "casual").wording.name;
  const people = `${g.memberCount} ${g.memberCount === 1 ? "person" : "people"}`;
  const balances =
    g.myNet.length === 0
      ? ["Settled up"]
      : g.myNet.map((n) => `${n.netMinor > 0 ? "You're owed" : "You owe"} ${formatMoney(Math.abs(n.netMinor), n.currency)}`);
  return (
    <Link href={{ pathname: groupEntry(g).pathname, params: { id: g.id } }} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={[g.name, people, ...balances].join(", ")} accessibilityHint={`${kind} group`}>
        {({ pressed }) => (
          <Card>
            <View style={[styles.row, pressed && styles.pressed]}>
              <View testID="group-tile" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[styles.tile, { backgroundColor: band.band }]}>
                <Text style={[styles.letter, { color: band.accent }]}>{Array.from(g.name.trim())[0]?.toUpperCase() ?? "?"}</Text>
              </View>
              <View style={styles.grow}>
                <Text style={styles.name} numberOfLines={1}>
                  {g.name}
                </Text>
                <View style={styles.meta}>
                  <Text style={styles.kind}>{kind}</Text>
                  <Text style={styles.muted}>{people}</Text>
                </View>
              </View>
              <View style={styles.right}>
                {g.myNet.length === 0 ? (
                  <Text style={styles.muted}>Settled up</Text>
                ) : (
                  g.myNet.map((n, i) => (
                    <Text key={n.currency} style={n.netMinor > 0 ? styles.owed : styles.owes}>
                      {balances[i]}
                    </Text>
                  ))
                )}
              </View>
            </View>
          </Card>
        )}
      </Pressable>
    </Link>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: space.md },
  tile: { width: 44, height: 44, borderRadius: radius.field, alignItems: "center", justifyContent: "center" },
  letter: { fontSize: font.lg, fontWeight: "700" },
  grow: { flex: 1, gap: space.xs },
  meta: { flexDirection: "row", flexWrap: "wrap", columnGap: space.sm },
  kind: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  right: { alignItems: "flex-end", gap: space.xs },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  muted: { fontSize: font.sm, color: c.muted },
  owed: { fontSize: font.sm, fontWeight: "600", color: c.owed, fontVariant: ["tabular-nums"] },
  owes: { fontSize: font.sm, fontWeight: "600", color: c.owes, fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.7 },
}));
