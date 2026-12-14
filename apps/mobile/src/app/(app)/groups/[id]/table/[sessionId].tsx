import { errorMessage, isUuid } from "@kitty/core";
import { useLocalSearchParams } from "expo-router";
import type { ReactNode } from "react";
import { Text } from "react-native";
import { BandPage } from "../../../../../components/BandPage";
import { LoadState } from "../../../../../components/Screen";
import { ClaimTable } from "../../../../../components/table/ClaimTable";
import { HostTable } from "../../../../../components/table/HostTable";
import { useGroup } from "../../../../../group/GroupContext";
import { useBand } from "../../../../../groups/colour";
import { useGoBack } from "../../../../../hooks/useGoBack";
import { useLoad } from "../../../../../hooks/useLoad";
import { useLedger } from "../../../../../ledger";
import { font, makeStyles } from "../../../../../theme";

/** One bill at the table. The host runs it; everyone else in the group claims what they had. */
export default function TableScreen() {
  const styles = useStyles();
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  if (!isUuid(sessionId))
    return (
      <Plain>
        <Text style={styles.muted}>{errorMessage("not_found")}</Text>
      </Plain>
    );
  return <Loaded key={sessionId} sessionId={sessionId} />;
}

/** The top on its own, for everything that isn't the bill. */
function Plain({ children }: { children: ReactNode }) {
  const { group } = useGroup();
  return (
    <BandPage band={useBand(group.id).band} title="Splitting the bill" onBack={useGoBack(`/groups/${group.id}`)}>
      {children}
    </BandPage>
  );
}

function Loaded({ sessionId }: { sessionId: string }) {
  const ledger = useLedger();
  const { group } = useGroup();
  const state = useLoad(async () => {
    // The bill itself, and the group's open bills, which say whether this viewer is hosting it.
    const [bill, active] = await Promise.all([
      ledger.GET("/groups/{groupId}/table-sessions/{sessionId}", { params: { path: { groupId: group.id, sessionId } } }),
      ledger.GET("/groups/{groupId}/table-sessions", { params: { path: { groupId: group.id } } }),
    ]);
    if (bill.data === undefined) return bill;
    if (active.data === undefined) return { ...active, data: undefined };
    return { ...bill, data: { bill: bill.data, hosting: active.data.some((t) => t.id === sessionId && t.hostedByMe) } };
  }, [ledger, group.id, sessionId]);

  if (state.data !== null && !state.notFound) {
    const { bill, hosting } = state.data;
    return hosting ? <HostTable initial={bill} groupId={group.id} /> : <ClaimTable initial={bill} groupId={group.id} />;
  }
  return (
    <Plain>
      <LoadState state={state}>{() => null}</LoadState>
    </Plain>
  );
}

const useStyles = makeStyles((c) => ({ muted: { fontSize: font.base, color: c.muted, textAlign: "center" } }));
