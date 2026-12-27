import { Documents } from "./Documents";
import type { Schemas } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { useCallback, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { dayMonth } from "@kitty/core";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { useGroup } from "../group/GroupContext";
import { useAction } from "../hooks/useAction";
import { useLedger } from "../ledger";
import { font, makeStyles, space, useColors } from "../theme";
import { ListCard, SectionTitle } from "./ListCard";

export type PaidLine = Schemas["SettlementLineDto"];

/** The latest payments. A row opens to what it was for, and Delete. */
export function PaidList({ lines, onDeleted }: { lines: PaidLine[]; onDeleted: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <SectionTitle>Paid</SectionTitle>
      <ListCard>
        {lines.map((line) => (
          <PaidRow key={line.payment.id} line={line} onDeleted={onDeleted} />
        ))}
      </ListCard>
    </View>
  );
}

function PaidRow({ line: r, onDeleted }: { line: PaidLine; onDeleted: () => void }) {
  const styles = useStyles();
  const c = useColors();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const [open, setOpen] = useState(false);
  const p = r.payment;
  const remove = useAction(
    useCallback(
      (key: string) =>
        ledger.DELETE("/groups/{groupId}/settlements/{settlementId}", {
          params: { path: { groupId: group.id, settlementId: p.id } },
          headers: { "Idempotency-Key": key },
        }),
      [ledger, group.id, p.id],
    ),
  );
  const who = `${p.fromMemberId === me.id ? "You" : r.from} paid ${p.toMemberId === me.id ? "you" : r.to}`;
  const what = r.covers.map((x) => x.description).join(", ");
  const money = formatMoney(p.amountMinor, p.currency);
  // Deleting puts the items it covered back on the list.
  const confirmDelete = () =>
    Alert.alert("Delete this payment?", "Its items go back on the list.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void remove.run().then((done) => done.ok && onDeleted()) },
    ]);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${who} ${money}, ${dayMonth(r.date)}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.mark}>
          <Icon name="paw" color={c.owed} size={20} />
        </View>
        <View style={styles.grow}>
          <Text style={styles.who}>{who}</Text>
          <Text style={styles.small}>{dayMonth(r.date)}</Text>
        </View>
        <Text style={styles.amount}>{money}</Text>
      </Pressable>
      {open && (
        <View style={styles.more}>
          {what !== "" && <Text style={styles.small}>{`for: ${what}`}</Text>}
          {(p.fromMemberId === me.id || p.toMemberId === me.id) && <Documents groupId={group.id} kind="payment" parentId={p.id} />}
          <ErrorBanner message={remove.error} />
          <Button title="Delete" variant="danger" busy={remove.busy} accessibilityLabel={`Delete payment: ${who} ${money}`} onPress={confirmDelete} />
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  section: { gap: space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64 },
  pressed: { backgroundColor: c.brand50 },
  mark: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: c.subtle },
  grow: { flex: 1, gap: 2 },
  who: { fontSize: font.base, fontWeight: "600", color: c.text },
  small: { fontSize: 13, color: c.muted },
  amount: { fontSize: font.sm + 1, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
  more: { gap: space.md, paddingHorizontal: 14, paddingBottom: 14 },
}));
