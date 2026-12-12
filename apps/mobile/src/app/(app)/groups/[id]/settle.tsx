import { useState } from "react";
import { Text } from "react-native";
import { Card, LoadState } from "../../../../components/Screen";
import { useGroup } from "../../../../group/GroupContext";
import { ConvertedTotal } from "../../../../groups/ConvertedTotal";
import { GroupPage } from "../../../../groups/GroupPage";
import { PaidList } from "../../../../groups/PaidList";
import { TransferCard } from "../../../../groups/TransferCard";
import { sortedTransfers, transferKey } from "../../../../groups/transfers";
import { useLoad } from "../../../../hooks/useLoad";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, radius, space } from "../../../../theme";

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
  const [paidBefore, setPaidBefore] = useState<Record<string, number>>({});
  const refresh = () => Promise.all([balances.reload(), payments.reload()]).then(() => setReloads((r) => r + 1));
  const changed = (message: string) => {
    setNotice(message);
    return refresh();
  };

  return (
    <GroupPage tab="/settle" onRefresh={() => void refresh()} refreshing={balances.loading && balances.data !== null}>
      {notice && <Text style={styles.success}>{notice}</Text>}
      <LoadState state={balances}>
        {(b) => {
          const transfers = sortedTransfers(b, me.id);
          const paid = payments.data ?? [];
          return (
            <>
              {transfers.length > 0 ? (
                <>
                  <Text style={styles.muted}>The fewest payments that settle everyone. Pay outside Kitty, then mark it as paid.</Text>
                  {transfers.map((t, i) => {
                    const first = transferKey(t, {});
                    return (
                      <TransferCard
                        key={transferKey(t, paidBefore)}
                        transfer={t}
                        reloads={reloads}
                        remind={t.toMemberId === me.id && transfers.findIndex((x) => x.toMemberId === me.id && x.fromMemberId === t.fromMemberId) === i}
                        onPaid={() => void changed("Payment recorded.").then(() => setPaidBefore((p) => ({ ...p, [first]: (p[first] ?? 0) + 1 })))}
                      />
                    );
                  })}
                </>
              ) : (
                <Card>
                  <Text style={styles.center}>{b.currencies.length === 0 && paid.length === 0 ? "Nothing to settle yet." : "Nobody owes anybody anything."}</Text>
                </Card>
              )}
              {b.converted && <ConvertedTotal converted={b.converted} />}
              {paid.length > 0 && <PaidList lines={paid} onDeleted={() => void changed("Payment deleted.")} />}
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
