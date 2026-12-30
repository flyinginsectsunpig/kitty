import { hostStage, scanNote, type TableSession, tipBehind } from "@kitty/core";
import { useNavigation, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Text, View } from "react-native";
import { useGroup } from "../../group/GroupContext";
import { useBand } from "../../groups/colour";
import { useGoBack } from "../../hooks/useGoBack";
import { useOffline } from "../../offline/OfflineProvider";
import { useHostBill, type HostBill } from "../../table/useHostBill";
import { font, makeStyles, space, useColors } from "../../theme";
import { BandPage } from "../BandPage";
import { Button } from "../Button";
import { ErrorBanner } from "../ErrorBanner";
import { RoundButton } from "../RoundButton";
import { TextLink } from "../TextLink";
import { BowlDone } from "./BowlDone";
import { CodeSheet } from "./CodeSheet";
import { EmptySlip } from "./EmptySlip";
import { BillName, Payer } from "./HostBand";
import { ItemSheet } from "./ItemSheet";
import { OptionsSheet } from "./OptionsSheet";
import { Slip } from "./Slip";
import { SplitSheet } from "./SplitSheet";
import { TableConnection } from "./TableConnection";
import { tipName, TipRow, TipSheet } from "./TipRow";

type Item = TableSession["items"][number];

/** The host's slip: photo, check, code, split. One orange button is always the next thing to do. */
export function HostTable({ initial, groupId }: { initial: TableSession; groupId: string }) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const { me, group } = useGroup();
  const { online } = useOffline();
  const bill = useHostBill(initial, groupId);
  const { session } = bill;
  const [panel, setPanel] = useState<"code" | "tip" | "options" | null>(null);
  const [item, setItem] = useState<Item | "new" | null>(null);
  const [codeShown, setCodeShown] = useState(false);
  const [fixing, setFixing] = useState(false);

  // However the slip is left (Back, the phone's own back, Split it evenly), an empty bill doesn't stay behind.
  const leave = useRef(bill.leave);
  leave.current = bill.leave;
  const navigation = useNavigation();
  useEffect(() => {
    const stop = navigation.addListener("removed", () => leave.current());
    return () => queueMicrotask(stop); // the event comes just after this screen has gone
  }, [navigation]);

  const stage = hostStage(session, { uploading: bill.uploading, waitedMs: bill.waitedMs, codeShown });
  const meId = session.viewer.id;
  const empty = session.items.length === 0;
  const reading = bill.uploading || session.scan?.status === "parsing";
  const behind = tipBehind(session);
  const open = session.status === "open";
  const edits = stage.editing || fixing;
  const toGroup = () => router.dismissTo(`/groups/${groupId}`);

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
  const onLine = (line: Item) => (edits ? openItem(line) : void bill.claim(line.id, !line.claimants.some((x) => x.id === meId)));

  const askToCancel = () =>
    Alert.alert("Cancel this bill?", "Nothing will be recorded.", [
      { text: "Keep it", style: "cancel" },
      { text: "Cancel the bill", style: "destructive", onPress: () => void bill.cancel().then((done) => done && toGroup()) },
    ]);

  const band = useBand(group).band;
  const onBack = useGoBack(`/groups/${groupId}`);
  const top = { band, onBack, title: <BillName bill={bill} />, right: <Payer bill={bill} onPress={() => setPanel("options")} /> };
  if (session.status === "confirmed")
    return (
      <BowlDone title="Split!" action="Back to the group" onAction={toGroup}>
        {`Everyone can see what they owe ${session.payerMemberId === me.id ? "you" : session.payerDisplayName}. Nobody has to remember it.`}
      </BowlDone>
    );
  if (session.status === "cancelled")
    return (
      <BandPage {...top} footer={<Button title="Back to the group" onPress={toGroup} />}>
        <Slip session={session} meId={meId} head={<Text style={styles.over}>This bill was cancelled. Nothing was recorded.</Text>} />
      </BandPage>
    );

  return (
    <>
      <BandPage
        {...top}
        big={
          <>
            <TableConnection status={bill.connection} quiet={!online} />
            <View style={styles.rounds}>
              <RoundButton icon="camera" label="Scan slip" lit={stage.lit === "scan" && !reading} disabled={!online || reading} onPress={actions.scan} />
              <RoundButton icon="plus" label="Add item" lit={stage.lit === "add"} disabled={!online} onPress={actions.type} />
              <RoundButton icon="qr" label="Show code" lit={stage.lit === "code"} disabled={!online || empty} onPress={actions.code} />
            </View>
          </>
        }
        footer={
          <>
            <ErrorBanner message={item || !open ? null : bill.error} />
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
          edits={edits}
          onLine={online ? onLine : undefined}
          appear
          head={<SecondPhoto bill={bill} off={!online} />}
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
        {bill.created && (
          <View style={styles.links}>
            {!empty && !stage.editing && <TextLink title={fixing ? "Done" : "Fix an item"} disabled={!online} onPress={() => setFixing(!fixing)} />}
            <TextLink title="Cancel this bill" grey disabled={!online} onPress={askToCancel} />
          </View>
        )}
      </BandPage>
      <ItemSheet item={open ? item : null} bill={bill} onClose={() => openItem(null)} />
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
      <CodeSheet session={session} groupId={groupId} open={open && panel === "code"} onClose={() => setPanel(null)} />
      <SplitSheet bill={bill} online={online} />
    </>
  );
}

/** What's happening to a photo taken when the slip already had items on it (they may have been taken off since). */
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
            <Button title={bill.session.items.length > 0 ? "Keep mine" : "No thanks"} variant="secondary" onPress={bill.keepMine} />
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
  links: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: space.xl },
  over: { padding: space.lg, fontSize: font.base, color: c.text },
  photo: { gap: space.md, padding: space.lg, borderBottomWidth: 1, borderStyle: "dashed", borderColor: c.border },
  photoText: { fontSize: font.sm, color: c.text },
  answers: { flexDirection: "row", gap: space.sm },
}));
