import type { ExpenseDto } from "@kitty/api-client";
import { expenseAmounts } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { Link } from "expo-router";
import { Text, View } from "react-native";
import { categoryIcon, Icon } from "../components/Icon";
import { useGroup } from "../group/GroupContext";
import { font, makeStyles, useColors } from "../theme";
import { LinkRow } from "./ListCard";
import { Lit } from "./Lit";

/** One expense in a day's card: what it was, who paid, and my share of it. */
export function ExpenseRow({ expense: e, lit }: { expense: ExpenseDto; lit: boolean }) {
  const styles = useStyles();
  const c = useColors();
  const { group, me, nameOf } = useGroup();
  const share = e.shares.find((s) => s.memberId === me.id)?.amountMinor ?? 0;
  const only = e.payers.length === 1 ? e.payers[0]!.memberId : null;
  const payer = only === null ? `${e.payers.length} people` : only === me.id ? "You" : nameOf(only);
  return (
    <Lit on={lit} groupId={group.id}>
      <Link href={`/groups/${group.id}/expenses/${e.id}`} asChild>
        <LinkRow
          title={e.description}
          under={`${payer} paid ${expenseAmounts(e, group.baseCurrency)}`}
          icon={
            <View style={styles.tile}>
              <Icon name={categoryIcon(e.category)} color={c.brand700} />
            </View>
          }
          right={
            share > 0 ? (
              <View style={styles.right}>
                <Text style={styles.small}>Your share</Text>
                <Text style={styles.share}>{formatMoney(share, e.currency)}</Text>
              </View>
            ) : (
              <Text style={styles.small}>Not involved</Text>
            )
          }
        />
      </Link>
    </Lit>
  );
}

const useStyles = makeStyles((c) => ({
  tile: { width: 40, height: 40, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: c.subtle },
  right: { alignItems: "flex-end", gap: 2 },
  small: { fontSize: 13, color: c.muted },
  share: { fontSize: font.sm + 1, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
}));
