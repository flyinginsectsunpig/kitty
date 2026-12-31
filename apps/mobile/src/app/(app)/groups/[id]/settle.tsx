import type { BalancesDto } from "@kitty/api-client";
import { useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Text } from "react-native";
import { finish, payCards, type Paid, type PayCard, type Refused } from "@kitty/core";
import { Button } from "../../../../components/Button";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Card, LoadState } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { ConvertedTotal } from "../../../../groups/ConvertedTotal";
import { GroupPage } from "../../../../groups/GroupPage";
import { PaidList } from "../../../../groups/PaidList";
import { AllSquare } from "../../../../groups/Stamp";
import { TransferCard, type OutdatedCode } from "../../../../groups/TransferCard";
import { useLoad } from "../../../../hooks/useLoad";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useReduceMotion } from "../../../../hooks/useReduceMotion";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, radius, space } from "../../../../theme";

const OUTDATED_TEXT: Record<OutdatedCode, string> = {
  suggestion_changed: "Nothing was recorded. The balances changed, so someone may have marked this as paid already. Check what's owed now.",
  already_exists: "This payment was already recorded, so it wasn't added again. Check what's owed now.",
};

export default function SettleScreen() {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const balances = useLoad(() => ledger.GET("/groups/{groupId}/balances", { params: { path: { groupId: group.id } } }), [ledger, group.id]);
  // Past payments are extra: if they can't be loaded, the section is left out and the transfers still show.
  const payments = useLoad(
    () => ledger.GET("/groups/{groupId}/settlements", { params: { path: { groupId: group.id }, query: { limit: 20 } } }),
    [ledger, group.id],
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [justPaid, setJustPaid] = useState<Paid[]>([]);
  const [refused, setRefused] = useState<Refused[]>([]);
  const [outdated, setOutdated] = useState<OutdatedCode | null>(null); // why the last payment wasn't recorded
  const reduceMotion = useReduceMotion();
  const refresh = () => Promise.all([balances.reload(), payments.reload()]).then(() => setReloads((r) => r + 1));
  const pull = usePullToRefresh(refresh);
  const paid = (card: PayCard, at: number, seen: BalancesDto, settlementId: string) => {
    setJustPaid((all) => [...all, { transfer: card.transfer, key: card.key, settlementId, at, seen, done: false }]);
    setNotice(null); // the stamp says it
    setOutdated(null);
    AccessibilityInfo.announceForAccessibility("Payment recorded.");
    void refresh();
  };
  const notRecorded = (card: PayCard, seen: BalancesDto, code: OutdatedCode) => {
    setRefused((all) => [...all, { transfer: card.transfer, seen }]);
    setNotice(null);
    setOutdated(code);
    void refresh();
  };
  const deleted = () => {
    setNotice("Payment deleted.");
    setOutdated(null);
    void refresh();
  };

  return (
    <GroupPage tab="/settle" {...pull}>
      {notice && <Text style={styles.success}>{notice}</Text>}
      <ErrorBanner message={outdated && OUTDATED_TEXT[outdated]} />
      <LoadState state={balances}>
        {(b) => {
          const cards = payCards(b, me.id, justPaid, refused);
          const stamping = justPaid.filter((p) => !p.done).map((p) => p.settlementId);
          const lines = (payments.data ?? []).filter((l) => !stamping.includes(l.payment.id)); // in Paid once its card has gone
          const behind = [...justPaid, ...refused].some((p) => p.seen === b); // these balances are from before the last payment
          return (
            <>
              {cards.length > 0 ? (
                <>
                  <Text style={styles.muted}>The fewest payments that settle everyone. Pay outside Kitty, then mark it as paid.</Text>
                  {cards.map((card, i) => (
                    <TransferCard
                      key={card.key}
                      transfer={card.transfer}
                      reloads={reloads}
                      remind={card.transfer.toMemberId === me.id && cards.findIndex(({ transfer: t }) => t.toMemberId === me.id && t.fromMemberId === card.transfer.fromMemberId) === i}
                      onPaid={(settlementId) => paid(card, i, b, settlementId)}
                      onOutdated={(code) => notRecorded(card, b, code)}
                      stamped={card.stamped}
                      onGone={() => setJustPaid((all) => finish(all, card.key))}
                      reduceMotion={reduceMotion}
                    />
                  ))}
                </>
              ) : behind ? (
                balances.loading ? <ActivityIndicator accessibilityLabel="Loading" /> : <Button title="Try again" variant="secondary" onPress={() => void refresh()} />
              ) : b.currencies.length === 0 && lines.length === 0 ? (
                <Card>
                  <Text style={styles.center}>Nothing to settle yet.</Text>
                </Card>
              ) : (
                <AllSquare land={justPaid.length > 0 && !outdated && !reduceMotion} />
              )}
              {b.converted && <ConvertedTotal converted={b.converted} />}
              {lines.length > 0 && <PaidList lines={lines} onDeleted={deleted} />}
            </>
          );
        }}
      </LoadState>
    </GroupPage>
  );
}

const useStyles = makeStyles((c) => ({
  muted: { fontSize: font.sm, color: c.muted },
  center: { fontSize: font.base, color: c.muted, textAlign: "center" },
  success: { fontSize: font.sm, color: c.owed, backgroundColor: c.successBg, borderRadius: radius.field, padding: space.md },
}));
