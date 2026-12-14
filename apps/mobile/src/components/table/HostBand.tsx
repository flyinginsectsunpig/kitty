import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useGroup } from "../../group/GroupContext";
import type { HostBill } from "../../table/useHostBill";
import { font, makeStyles, SNUG, space, useColors } from "../../theme";
import { Icon } from "../Icon";

/** Nothing has been sent yet, so the name, the payer and the currency can still change. */
const unsent = (bill: HostBill) => !bill.fixed && !bill.busy && !bill.uploading;

/** The bill's name. A tap on it edits it in place, until the bill has been created. */
export function BillName({ bill }: { bill: HostBill }) {
  const styles = useStyles();
  const c = useColors();
  const [typed, setTyped] = useState<string | null>(null);
  const [before, setBefore] = useState(""); // what an emptied box goes back to
  const { title } = bill.session;
  const name = (
    <Text accessibilityRole="header" style={styles.title} numberOfLines={2} maxFontSizeMultiplier={SNUG}>
      {title}
    </Text>
  );
  if (!unsent(bill)) return name;
  if (typed === null)
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${title}, change the name`} onPress={() => {
          setBefore(title);
          setTyped(title);
        }} style={styles.naming}>
        {name}
        <Icon name="pen" color={c.muted} size={18} />
      </Pressable>
    );
  return (
    <TextInput
      accessibilityLabel="Name of the bill"
      value={typed}
      autoFocus
      selectTextOnFocus
      maxLength={80}
      returnKeyType="done"
      maxFontSizeMultiplier={SNUG}
      style={[styles.title, styles.box]}
      onChangeText={(text) => {
        setTyped(text);
        bill.change({ title: text.trim() || before }); // as it's typed: a tap on Scan doesn't always end the typing first
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

/** "You're paying", and the currency when it isn't the group's. Opens the panel that changes them, until they're fixed. */
export function Payer({ bill, onPress }: { bill: HostBill; onPress: () => void }) {
  const styles = useStyles();
  const c = useColors();
  const { group, me } = useGroup();
  const { payerMemberId, payerDisplayName, currency } = bill.session;
  const words = `${payerMemberId === me.id ? "You're paying" : `${payerDisplayName} is paying`}${currency === group.baseCurrency ? "" : ` · ${currency}`}`;
  const text = (
    <Text style={styles.payerText} numberOfLines={1} maxFontSizeMultiplier={SNUG}>
      {words}
    </Text>
  );
  if (!unsent(bill)) return <View style={styles.payer}>{text}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${words}, change`} hitSlop={space.sm} onPress={onPress} style={styles.payer}>
      {text}
      <Icon name="down" color={c.text} size={14} />
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  naming: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44 },
  title: { flexShrink: 1, fontSize: font.lg + 1, fontWeight: "700", color: c.text },
  box: { minHeight: 44, paddingHorizontal: space.sm, paddingVertical: space.xs, borderRadius: 10, backgroundColor: c.bandBox },
  payer: { flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: 32, maxWidth: "48%", paddingHorizontal: space.md, borderRadius: 16, backgroundColor: c.card },
  payerText: { flexShrink: 1, fontSize: 13, fontWeight: "600", color: c.text },
}));
