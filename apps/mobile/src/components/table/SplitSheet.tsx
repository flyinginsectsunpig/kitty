import type { TableSession } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useGroup } from "../../group/GroupContext";
import type { HostBill } from "../../table/useHostBill";
import { font, makeStyles, space } from "../../theme";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { ErrorBanner } from "../ErrorBanner";
import { Sheet } from "../Sheet";
import { TextLink } from "../TextLink";

const SETTLE_MS = 600; // a second tap where "Split" was lands on Confirm, and so does one meant for a split that just changed

/**
 * Everyone who took something, with the server's amounts. It leaves out whoever only took free things, but still wants
 * a guest among them matched, so they're here too.
 */
function sharesOf(session: TableSession): TableSession["preview"] {
  const free = new Map(session.items.flatMap((i) => i.claimants).map((x) => [x.id, { ...x, amountMinor: 0 }]));
  for (const p of session.preview) free.delete(p.id);
  return [...session.preview, ...free.values()];
}

/**
 * Who owes what, as the server worked it out. It's up exactly while the bill is locked; closing it unlocks the bill.
 * Confirm saves only the split the host checked: when it changes, they say they've checked the new one first.
 */
export function SplitSheet({ bill, online }: { bill: HostBill; online: boolean }) {
  const styles = useStyles();
  const { session } = bill;
  const { version } = session;
  const open = session.status === "locked";
  const [opened, setOpened] = useState(0);
  const at = useRef(0);
  useEffect(() => setOpened((n) => n + 1), [open]);
  useEffect(() => {
    at.current = Date.now();
  }, [open, version]);
  const settled = () => Date.now() - at.current >= SETTLE_MS;
  const unmatched = sharesOf(session).filter((p) => p.kind === "guest");
  const ready = unmatched.length === 0 && session.preview.length > 0;
  const changed = open && ready && bill.reviewed !== version;
  return (
    <Sheet
      title="Here is the split"
      open={open}
      onClose={() => void (bill.busy || bill.unlock())}
      footer={
        <>
          <ErrorBanner message={bill.error} />
          {changed && !bill.error && (
            <Text style={styles.changed} accessibilityLiveRegion="polite">
              {bill.reviewed === null ? "This bill was locked on another device. Check the amounts." : "The split changed. Check the new amounts."}
            </Text>
          )}
          {/* A key for each version: a press that began on one split can't end on another. */}
          {changed ? (
            <Button
              key={`check-${version}`}
              title="I've checked the split"
              variant="secondary"
              disabled={!online || bill.busy}
              onPress={() => {
                if (!settled()) return;
                at.current = Date.now(); // Confirm takes this button's place
                bill.review(version);
              }}
            />
          ) : (
            <Button
              key={`confirm-${version}`}
              title="Confirm"
              disabled={!online || bill.busy || !ready}
              onPress={() => {
                if (settled()) void bill.confirm(version);
              }}
            />
          )}
        </>
      }
    >
      <Shares key={opened} bill={bill} />
    </Sheet>
  );
}

function Shares({ bill }: { bill: HostBill }) {
  const styles = useStyles();
  const { me } = useGroup();
  const { session } = bill;
  const [changing, setChanging] = useState<string | null>(null); // a guest matched to the wrong person
  const money = (minor: number) => formatMoney(minor, session.currency);
  return (
    <>
      <View style={styles.people}>
        {sharesOf(session).map((p, i) => {
          const matched = session.guests.filter((g) => g.mappedMemberId === p.id);
          const whose = p.id === me.id ? "you" : p.displayName;
          return (
            <View key={p.id} style={[styles.person, i > 0 && styles.line]}>
              <View style={styles.row}>
                <Avatar name={p.displayName} size={36} />
                <Text style={styles.name}>{p.id === me.id ? "You" : p.displayName}</Text>
                <Text style={styles.amount}>{money(p.amountMinor)}</Text>
              </View>
              {p.kind === "guest" && <Match bill={bill} id={p.id} name={p.displayName} current={null} onDone={() => {}} />}
              {matched.map((g) =>
                changing === g.id ? (
                  <Match key={g.id} bill={bill} id={g.id} name={g.displayName} current={p.id} onDone={() => setChanging(null)} />
                ) : (
                  <Pressable key={g.id} accessibilityRole="button" accessibilityLabel={`${g.displayName} is ${whose}, change`} hitSlop={space.sm} onPress={() => setChanging(g.id)} style={styles.matched}>
                    <Text style={styles.small}>
                      {g.displayName} is {whose}. <Text style={styles.change}>Change</Text>
                    </Text>
                  </Pressable>
                ),
              )}
            </View>
          );
        })}
      </View>
      {session.items.some((i) => i.claimants.length === 0) && <Text style={styles.small}>What nobody took is shared between everyone who tapped something.</Text>}
    </>
  );
}

/** Which member someone who joined without an account is, so their share lands on the right person. */
function Match({ bill, id, name, current, onDone }: { bill: HostBill; id: string; name: string; current: string | null; onDone: () => void }) {
  const styles = useStyles();
  const { group, me } = useGroup();
  const pick = (memberId: string | null) => void bill.matchGuest(id, name, memberId).then(onDone);
  return (
    <View style={styles.match}>
      <Text style={styles.question}>Who is {name} in the group?</Text>
      <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={`Who is ${name} in the group?`}>
        {group.members.map((m) => {
          const selected = m.id === current;
          return (
            <Pressable key={m.id} accessibilityRole="radio" accessibilityLabel={`${name} is ${m.id === me.id ? "you" : m.displayName}`} accessibilityState={{ selected, disabled: bill.busy }} disabled={bill.busy}
              onPress={() => pick(m.id)} style={[styles.chip, selected && styles.chipOn, bill.busy && styles.off]}>
              <Text style={[styles.chipText, selected && styles.chipTextOn]}>{m.id === me.id ? "You" : m.displayName}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.add}>
        <TextLink title={`Add ${name} to the group`} disabled={bill.busy} onPress={() => pick(null)} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  people: { paddingHorizontal: space.lg, borderRadius: 20, borderWidth: 1, borderColor: c.border, backgroundColor: c.card },
  person: { paddingVertical: space.md, gap: space.sm },
  line: { borderTopWidth: 1, borderColor: c.border },
  row: { flexDirection: "row", alignItems: "center", gap: space.md },
  name: { flex: 1, fontSize: font.base, fontWeight: "600", color: c.text },
  amount: { fontSize: font.base, fontWeight: "600", color: c.text, fontVariant: ["tabular-nums"] },
  small: { fontSize: font.sm, color: c.muted },
  changed: { fontSize: font.sm, color: c.text, textAlign: "center" },
  matched: { minHeight: 32, justifyContent: "center" },
  change: { fontWeight: "600", color: c.brand700 },
  match: { gap: space.sm, padding: space.md, borderRadius: 14, backgroundColor: c.brand50 },
  question: { fontSize: font.sm, fontWeight: "600", color: c.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { minHeight: 44, paddingHorizontal: space.md, justifyContent: "center", borderRadius: 22, borderWidth: 1, borderColor: c.fieldBorder, backgroundColor: c.card },
  chipOn: { backgroundColor: c.brand600, borderColor: c.brand600 },
  chipText: { fontSize: font.sm, fontWeight: "600", color: c.text },
  chipTextOn: { color: c.onBrand },
  off: { opacity: 0.5 },
  add: { alignItems: "flex-start" },
}));
