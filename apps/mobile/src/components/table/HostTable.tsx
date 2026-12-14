import type { TableSession } from "@kitty/core";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { useBand } from "../../groups/colour";
import { useGoBack } from "../../hooks/useGoBack";
import { useOffline } from "../../offline/OfflineProvider";
import { scanNote } from "../../table/scan";
import { hostStage } from "../../table/stage";
import { tipBehind } from "../../table/tip";
import { useHostBill, type HostBill } from "../../table/useHostBill";
import { font, makeStyles, space, useColors } from "../../theme";
import { BandPage } from "../BandPage";
import { Button } from "../Button";
import { ErrorBanner } from "../ErrorBanner";
import { RoundButton } from "../RoundButton";
import { Sheet } from "../Sheet";
import { TextLink } from "../TextLink";
import { EmptySlip } from "./EmptySlip";
import { BillName, Payer } from "./HostBand";
import { ItemSheet } from "./ItemSheet";
import { JoinQr } from "./JoinQr";
import { OptionsSheet } from "./OptionsSheet";
import { Slip } from "./Slip";
import { tipName, TipRow, TipSheet } from "./TipRow";

type Item = TableSession["items"][number];

/** The host's slip: photo, check, code, split. One orange button is always the next thing to do. */
export function HostTable({ initial, groupId }: { initial: TableSession; groupId: string }) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const { online } = useOffline();
  const bill = useHostBill(initial, groupId);
  const { session } = bill;
  const [panel, setPanel] = useState<"code" | "tip" | "options" | null>(null);
  const [item, setItem] = useState<Item | "new" | null>(null);
  const [codeShown, setCodeShown] = useState(false);

  const stage = hostStage(session, { uploading: bill.uploading, waitedMs: bill.waitedMs, codeShown });
  const meId = session.viewer.id;
  const empty = session.items.length === 0;
  const reading = bill.uploading || session.scan?.status === "parsing";
  const behind = tipBehind(session);

  // The panel shows its own errors, so it starts and ends without one.
  const openItem = (next: Item | "new" | null) => {
    bill.setError(null);
    setItem(next);
  };
  const actions = {
    scan: () => void bill.scan("camera"),
    type: () => openItem("new"),
    code: () => {
      setPanel("code");
      setCodeShown(true);
    },
    split: () => void bill.lock(),
  };
  // In place of the slip, so Back from the form goes to the group.
  const splitEvenly = () =>
    router.replace({ pathname: "/groups/[id]/expenses/new", params: { id: groupId, title: session.title, payer: session.payerMemberId, currency: session.currency } });
  const onLine = (line: Item) => (stage.editing ? openItem(line) : void bill.claim(line.id, !line.claimants.some((x) => x.id === meId)));

  return (
    <>
      <BandPage
        band={useBand(groupId).band}
        title={<BillName bill={bill} />}
        right={<Payer bill={bill} onPress={() => setPanel("options")} />}
        onBack={useGoBack(`/groups/${groupId}`)}
        big={
          <View style={styles.rounds}>
            <RoundButton icon="camera" label="Scan slip" lit={stage.lit === "scan"} disabled={!online || reading} onPress={actions.scan} />
            <RoundButton icon="plus" label="Add item" lit={stage.lit === "add"} disabled={!online} onPress={actions.type} />
            <RoundButton icon="qr" label="Show code" lit={stage.lit === "code"} disabled={!online || empty} onPress={actions.code} />
          </View>
        }
        footer={
          <>
            <ErrorBanner message={item ? null : bill.error} />
            {(!online || stage.line) && (
              <View style={styles.status}>
                {online && reading && empty && <ActivityIndicator size="small" color={c.muted} />}
                <Text style={styles.line} accessibilityLiveRegion="polite">
                  {online ? stage.line : "Needs a connection"}
                </Text>
              </View>
            )}
            <Button title={stage.button.label} disabled={!online || stage.button.off} onPress={actions[stage.button.action]} />
            {stage.scanAgain && <Button title="Scan again" icon="camera" variant="secondary" disabled={!online} onPress={actions.scan} />}
          </>
        }
      >
        <Slip
          session={session}
          meId={meId}
          edits={stage.editing}
          onLine={online ? onLine : undefined}
          appear
          head={!empty && <SecondPhoto bill={bill} off={!online} />}
          tipRow={<TipRow tip={bill.tip} off={!online} onPick={(tip) => void bill.setTip(tip)} onOther={() => setPanel("tip")} />}
          tipName={behind ? undefined : tipName(bill.tip)}
        >
          {empty && (
            <EmptySlip reading={reading} off={!online} typing={stage.button.action === "type"} onType={actions.type} onChoose={() => void bill.scan("library")} onEvenly={splitEvenly} />
          )}
          {behind && !bill.busy && (
            <View style={styles.behind} accessibilityRole="alert">
              <Text style={styles.behindText}>The tip didn't update.</Text>
              <TextLink title="Try again" disabled={!online} onPress={() => void bill.retryTip()} />
            </View>
          )}
        </Slip>
      </BandPage>
      <ItemSheet item={item} bill={bill} onClose={() => openItem(null)} />
      <OptionsSheet bill={bill} open={panel === "options"} onClose={() => setPanel(null)} />
      <TipSheet
        open={panel === "tip"}
        currency={session.currency}
        onClose={() => setPanel(null)}
        onSet={(tip) => {
          setPanel(null);
          void bill.setTip(tip);
        }}
      />
      <Sheet title="The code" open={panel === "code"} onClose={() => setPanel(null)}>
        <JoinQr sessionId={session.id} groupId={groupId} />
      </Sheet>
    </>
  );
}

/** What's happening to a photo taken when the slip already had items on it. */
function SecondPhoto({ bill, off }: { bill: HostBill; off: boolean }) {
  const styles = useStyles();
  const note = bill.question ?? scanNote(bill.session, bill.uploading);
  if (!note) return null;
  return (
    <View style={styles.photo}>
      <Text style={styles.photoText} accessibilityLiveRegion="polite">
        {note}
      </Text>
      {bill.question && (
        <View style={styles.answers}>
          <View style={styles.grow}>
            <Button title="Use them" variant="secondary" disabled={off || bill.busy} onPress={() => void bill.takeScan()} />
          </View>
          <View style={styles.grow}>
            <Button title="Keep mine" variant="secondary" onPress={bill.keepMine} />
          </View>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  grow: { flex: 1 },
  rounds: { flexDirection: "row", justifyContent: "space-around", paddingTop: space.sm },
  status: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm },
  line: { flexShrink: 1, fontSize: font.sm, color: c.muted, textAlign: "center" },
  behind: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space.md, paddingHorizontal: space.lg },
  behindText: { fontSize: font.sm, color: c.owes },
  photo: { gap: space.md, padding: space.lg, borderBottomWidth: 1, borderStyle: "dashed", borderColor: c.border },
  photoText: { fontSize: font.sm, color: c.text },
  answers: { flexDirection: "row", gap: space.sm },
}));
