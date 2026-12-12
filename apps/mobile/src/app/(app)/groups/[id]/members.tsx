import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Share, Text, View } from "react-native";
import { Avatar } from "../../../../components/Avatar";
import { Button } from "../../../../components/Button";
import { CopyButton } from "../../../../components/CopyButton";
import { ErrorBanner } from "../../../../components/ErrorBanner";
import { Icon } from "../../../../components/Icon";
import { Card } from "../../../../components/Screen";
import { TextField } from "../../../../components/TextField";
import { config } from "../../../../config";
import { useGroup } from "../../../../group/GroupContext";
import { GroupPage } from "../../../../groups/GroupPage";
import { ListCard, SectionTitle } from "../../../../groups/ListCard";
import { useAction } from "../../../../hooks/useAction";
import { usePullToRefresh } from "../../../../hooks/usePullToRefresh";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, radius, space, useColors } from "../../../../theme";

export default function MembersScreen() {
  const styles = useStyles();
  const { group, me, reload } = useGroup();
  const pull = usePullToRefresh(reload);
  const [invite, setInvite] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  return (
    <GroupPage tab="/members" {...pull}>
      {invite && <InviteReady url={invite} />}

      <ListCard>
        {group.members.map((m) => (
          <View key={m.id} style={styles.member}>
            <Avatar name={m.displayName} size={40} />
            <View style={styles.grow}>
              <Text style={styles.name}>{m.displayName}</Text>
              <Text style={styles.small}>{m.id === me.id ? "You" : m.isPlaceholder ? "Not on Kitty yet" : "On Kitty"}</Text>
            </View>
            {m.isPlaceholder && <InviteButton label={`Invite ${m.displayName}`} title="Invite" variant="secondary" memberId={m.id} onCreated={setInvite} groupId={group.id} />}
          </View>
        ))}
      </ListCard>

      <View style={styles.part}>
        <View style={styles.two}>
          <View style={styles.grow}>
            <InviteButton label="Invite someone" title="Invite someone" variant="primary" memberId={null} onCreated={setInvite} groupId={group.id} />
          </View>
          {!adding && (
            <View style={styles.grow}>
              <Button title="Add by name" variant="secondary" onPress={() => setAdding(true)} />
            </View>
          )}
        </View>
        {adding && <AddPerson onDone={() => setAdding(false)} />}
        <Text style={styles.small}>Add people who aren't on Kitty by name. They can join later and take over everything recorded for them.</Text>
      </View>

      <MyDetails />
    </GroupPage>
  );
}

/** One invite request, for a placeholder or for someone new. Shares the link as soon as it exists. */
function InviteButton({ label, title, variant, memberId, onCreated, groupId }: { label: string; title: string; variant: "primary" | "secondary"; memberId: string | null; onCreated: (url: string) => void; groupId: string }) {
  const styles = useStyles();
  const ledger = useLedger();
  const create = useAction(
    useCallback(
      (key: string) => ledger.POST("/groups/{groupId}/invites", { params: { path: { groupId } }, body: { memberId }, headers: { "Idempotency-Key": key } }),
      [ledger, groupId, memberId],
    ),
  );
  async function onPress() {
    const r = await create.run();
    if (!r.ok || !r.data) return;
    const url = `${config.webUrl}/invite/${encodeURIComponent(r.data.token)}`;
    onCreated(url);
    await Share.share({ message: `Join me on Kitty to split costs: ${url}` }).catch(() => {});
  }
  return (
    <View style={styles.inviteButton}>
      <ErrorBanner message={create.error} />
      <Button title={title} accessibilityLabel={label} variant={variant} busy={create.busy} onPress={() => void onPress()} />
    </View>
  );
}

function InviteReady({ url }: { url: string }) {
  const styles = useStyles();
  return (
    <Card>
      <Text style={styles.name}>Invite link ready</Text>
      <Text style={styles.small}>Send it to one person. It works once and expires in 7 days.</Text>
      <View style={styles.row}>
        <View style={styles.code}>
          <Text style={styles.codeText} numberOfLines={1} ellipsizeMode="middle">
            {url}
          </Text>
        </View>
        <CopyButton text={url} />
      </View>
      <Button title="Share link" variant="secondary" onPress={() => void Share.share({ message: `Join me on Kitty to split costs: ${url}` }).catch(() => {})} />
    </Card>
  );
}

/** Opens in place, and stays open: a new group usually has a few people to add. */
function AddPerson({ onDone }: { onDone: () => void }) {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, reload } = useGroup();
  const [name, setName] = useState("");
  const add = useAction(
    useCallback(
      (key: string) => ledger.POST("/groups/{groupId}/members", { params: { path: { groupId: group.id } }, body: { displayName: name.trim() }, headers: { "Idempotency-Key": key } }),
      [ledger, group.id, name],
    ),
  );
  async function onAdd() {
    if (!name.trim()) return add.setError("Type their name first.");
    if ((await add.run()).ok) {
      setName("");
      await reload();
    }
  }
  return (
    <Card>
      <ErrorBanner message={add.error} />
      <TextField label="Their name" value={name} onChangeText={setName} maxLength={40} placeholder="Gran, Sam…" autoFocus submitBehavior="submit" onSubmitEditing={() => void onAdd()} />
      <View style={styles.two}>
        <View style={styles.grow}>
          <Button title="Add" busy={add.busy} onPress={() => void onAdd()} />
        </View>
        <View style={styles.grow}>
          <Button title="Done" variant="secondary" onPress={onDone} />
        </View>
      </View>
    </Card>
  );
}

type Details = { displayName: string; paymentDetails: string };

const FIELDS = [
  { field: "displayName", label: "Your name", change: "Change your name", maxLength: 40 },
  { field: "paymentDetails", label: "How people pay you back", change: "Change how people pay you back", maxLength: 500 },
] as const;

/** My name in this group and how people pay me, each with a pen that opens it in place. */
function MyDetails() {
  const styles = useStyles();
  const c = useColors();
  const { me, reload } = useGroup();
  // What's saved. Kept here too, as the two are sent together: the group may still be loading when the other is changed.
  const [mine, setMine] = useState<Details>({ displayName: me.displayName, paymentDetails: me.paymentDetails ?? "" });
  useEffect(() => setMine({ displayName: me.displayName, paymentDetails: me.paymentDetails ?? "" }), [me.displayName, me.paymentDetails]);
  const [editing, setEditing] = useState<keyof Details | null>(null);
  const [saved, setSaved] = useState(false);
  const edit = (field: keyof Details) => {
    setSaved(false);
    setEditing(field);
  };
  const onSaved = (details: Details) => {
    setMine(details);
    setEditing(null);
    setSaved(true);
    void reload();
  };
  return (
    <View style={styles.part}>
      <SectionTitle>How people see you here</SectionTitle>
      <ListCard>
        {FIELDS.map((f) =>
          editing === f.field ? (
            <EditDetail key={f.field} {...f} mine={mine} onSaved={onSaved} onCancel={() => setEditing(null)} />
          ) : (
            <View key={f.field} style={styles.detail}>
              <View style={styles.grow}>
                <Text style={styles.small}>{f.label}</Text>
                {mine[f.field] ? <Text style={styles.name}>{mine[f.field]}</Text> : <Text style={styles.none}>Not added yet</Text>}
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={f.change} onPress={() => edit(f.field)} style={styles.pen}>
                <Icon name="pen" color={c.brand700} size={20} />
              </Pressable>
            </View>
          ),
        )}
      </ListCard>
      {saved && (
        <Text style={styles.saved} accessibilityLiveRegion="polite">
          Saved.
        </Text>
      )}
      <Text style={styles.small}>Only people in this group can see this. Kitty never moves money.</Text>
    </View>
  );
}

function EditDetail({ field, label, maxLength, mine, onSaved, onCancel }: {
  field: keyof Details;
  label: string;
  maxLength: number;
  mine: Details;
  onSaved: (details: Details) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const ledger = useLedger();
  const { group, me } = useGroup();
  const [text, setText] = useState(mine[field]);
  const details = useMemo<Details>(() => ({ ...mine, [field]: text.trim() }), [mine, field, text]);
  const save = useAction(
    useCallback(
      (key: string) =>
        ledger.PATCH("/groups/{groupId}/members/{memberId}", {
          params: { path: { groupId: group.id, memberId: me.id } },
          body: details,
          headers: { "Idempotency-Key": key },
        }),
      [ledger, group.id, me.id, details],
    ),
  );
  async function onSave() {
    if (!details.displayName) return save.setError("Your name can't be empty.");
    if ((await save.run()).ok) onSaved(details);
  }
  const pay = field === "paymentDetails";
  return (
    <View style={styles.edit}>
      <ErrorBanner message={save.error} />
      <TextField
        label={label}
        value={text}
        onChangeText={setText}
        maxLength={maxLength}
        multiline={pay}
        placeholder={pay ? "PayShap ID, bank name and account number, or a payment link" : undefined}
        autoFocus
      />
      <View style={styles.two}>
        <View style={styles.grow}>
          <Button title="Save" busy={save.busy} onPress={() => void onSave()} />
        </View>
        <View style={styles.grow}>
          <Button title="Cancel" variant="secondary" disabled={save.busy} onPress={onCancel} />
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  member: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, paddingHorizontal: 14, minHeight: 64 },
  grow: { flex: 1, gap: 2 },
  part: { gap: space.sm },
  two: { flexDirection: "row", gap: space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  detail: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: space.sm, paddingLeft: 14, paddingRight: space.xs, minHeight: 64 },
  pen: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  edit: { gap: space.md, padding: 14 },
  inviteButton: { gap: space.xs },
  name: { fontSize: font.base, fontWeight: "600", color: c.text },
  none: { fontSize: font.base, color: c.muted },
  small: { fontSize: 13, color: c.muted },
  saved: { fontSize: font.sm, color: c.owed },
  // One line, cut in the middle (Copy has the full link). Not `selectable`: on Android that ignores numberOfLines.
  code: { flex: 1, backgroundColor: c.subtle, borderRadius: radius.field, padding: space.sm },
  codeText: { fontSize: 12, color: c.text },
}));
