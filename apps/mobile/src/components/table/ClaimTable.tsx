import { myShare, type TableSession } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { useGroup } from "../../group/GroupContext";
import { useBand } from "../../groups/colour";
import { useGoBack } from "../../hooks/useGoBack";
import { useTableSession } from "../../hooks/useTableSession";
import { useClaims } from "../../table/useClaims";
import { font, makeStyles, space } from "../../theme";
import { BandPage } from "../BandPage";
import { Button } from "../Button";
import { ErrorBanner } from "../ErrorBanner";
import { BowlDone } from "./BowlDone";
import { Slip } from "./Slip";
import { TableConnection } from "./TableConnection";

type Phase = "open" | "locked" | "settled" | "cancelled" | "closed";

/** The screen everyone else at the table uses: tap what you had, watch the others' taps arrive live. */
export function ClaimTable({ initial, groupId }: { initial: TableSession; groupId: string }) {
  const styles = useStyles();
  const router = useRouter();
  const { me, group } = useGroup();
  const live = useTableSession(initial, groupId);
  const { closed } = live;
  const [error, setError] = useState<string | null>(null);
  const { session, claim } = useClaims({ groupId, session: live.session, myName: me.displayName, apply: live.apply, refresh: live.refresh, onError: setError });
  const band = useBand(group).band;
  const onBack = useGoBack(`/groups/${groupId}`);

  const meId = session.viewer.id;
  const payer = session.payerDisplayName;
  const iPaid = session.payerMemberId === meId;
  const money = (minor: number) => formatMoney(minor, session.currency);
  const phase: Phase = closed
    ? closed.how === "confirmed" ? "settled" : closed.how === "cancelled" ? "cancelled" : "closed"
    : session.status === "confirmed" ? "settled"
      : session.status === "cancelled" ? "cancelled"
        : session.status === "locked" ? "locked" : "open";

  const toGroup = () => router.dismissTo(`/groups/${groupId}`);
  if (phase === "settled") {
    const owed = closed === null || closed.finalKnown ? (session.preview.find((p) => p.id === meId)?.amountMinor ?? 0) : null;
    const mine = owed !== null && owed > 0 && !iPaid;
    return (
      <BowlDone title={mine ? `Your share is ${money(owed)}` : "Done. The bill has been split."} action="See it in the group" onAction={toGroup}>
        {mine
          ? `Pay ${payer}. It's already in the group, so nobody has to remember it.`
          : owed === null
            ? `Ask ${payer} for your final amount.`
            : iPaid
              ? "You paid the bill. Everyone else now owes you their share."
              : "You don't owe anything for this bill."}
      </BowlDone>
    );
  }

  const over = phase === "cancelled" ? "The host cancelled this bill. Nothing was recorded." : phase === "closed" ? `This bill is closed. Ask ${payer} if you still owe anything.` : null;
  const share = myShare(session);
  const nobodys = session.items.some((i) => i.claimants.length === 0);
  return (
    <BandPage
      band={band}
      title="Splitting the bill"
      onBack={onBack}
      big={
        <View style={styles.big}>
          <Text style={styles.name}>{session.title}</Text>
          {!over && (
            <Text style={styles.paying}>
              {iPaid ? "You're paying." : `${payer} is paying.`}
              {phase === "open" && " Tap everything you had."}
            </Text>
          )}
          {!over && <TableConnection status={live.connection} />}
        </View>
      }
      footer={
        over ? (
          <Button title="Back to the group" onPress={toGroup} />
        ) : (
          <>
            <ErrorBanner message={error} />
            {phase === "locked" && (
              <Text style={styles.hang} accessibilityLiveRegion="polite">
                The host is checking the split. Hang on.
              </Text>
            )}
            <View style={styles.share} accessible>
              <Text style={styles.shareName}>{phase === "locked" ? "Your share if this is confirmed" : "Your share so far"}</Text>
              <Text style={styles.amount}>{money(share.minor)}</Text>
            </View>
            {phase === "open" && session.items.length > 0 && <Text style={styles.small}>{share.unclaimedMinor > 0 ? `${money(share.unclaimedMinor)} hasn't been taken yet` : "Everything has been taken"}</Text>}
            {phase === "locked" && nobodys && share.minor > 0 && <Text style={styles.small}>Includes your part of what nobody took.</Text>}
          </>
        )
      }
    >
      <Slip
        session={session}
        meId={meId}
        onLine={phase === "open" ? (line) => void claim(line.id, !line.claimants.some((c) => c.id === meId)) : undefined}
        head={over && <Text style={styles.note}>{over}</Text>}
      >
        {session.items.length === 0 && !over && <Text style={styles.note}>No items yet. The host is adding them.</Text>}
      </Slip>
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  big: { gap: 2 },
  name: { fontSize: 26, fontWeight: "700", color: c.text },
  paying: { fontSize: 15, color: c.muted },
  note: { padding: space.lg, fontSize: font.base, color: c.text },
  hang: { fontSize: font.sm, fontWeight: "600", color: c.text },
  share: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", columnGap: space.md },
  shareName: { flexShrink: 1, fontSize: 15, color: c.muted },
  amount: { fontSize: 26, fontWeight: "700", color: c.text, fontVariant: ["tabular-nums"] },
  small: { fontSize: 13, color: c.muted },
}));
