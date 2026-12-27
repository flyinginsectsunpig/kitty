import { GROUP_KINDS, groupDefaults, groupEntry, type GroupDefaults, type GroupKind } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { Stack, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Button } from "../components/Button";
import { CurrencyPicker } from "../components/CurrencyPicker";
import { ErrorBanner } from "../components/ErrorBanner";
import { BigInput, FormPage } from "../components/FormPage";
import { Card } from "../components/Screen";
import { useAction } from "../hooks/useAction";
import { useLedger } from "../ledger";
import { font, makeStyles, radius, space } from "../theme";

export default function NewGroupScreen() {
  const ledger = useLedger();
  const router = useRouter();
  const id = useRef(randomUUID()).current; // the group's id, fixed for this form: a retry can't make two, and it already has its colour
  const [name, setName] = useState("");
  const [kind, setKind] = useState<GroupKind>("casual");
  const [currency, setCurrency] = useState("ZAR");
  const create = useAction(
    useCallback(
      (key: string) => ledger.POST("/groups", { body: { id, name: name.trim(), baseCurrency: currency, kind }, headers: { "Idempotency-Key": key } }),
      [ledger, id, name, currency, kind],
    ),
  );

  async function onCreate() {
    if (!name.trim()) return create.setError("Give the group a name.");
    // Opens where the kind it was made as lands: a household on its plans.
    if ((await create.run()).ok) router.replace({ pathname: groupEntry({ id, kind }).pathname, params: { id } });
  }

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <FormPage
        group={{ id }}
        title="New group"
        onClose={() => (router.canGoBack() ? router.back() : router.replace("/groups"))}
        big={<BigInput group={{ id }} label="Name" value={name} onChangeText={setName} maxLength={60} placeholder="Name" autoFocus />}
        footer={
          <>
            <ErrorBanner message={create.error} />
            <Button title="Create group" busy={create.busy} onPress={() => void onCreate()} />
          </>
        }
      >
        <Card>
          <KindPicker value={kind} onChange={setKind} />
        </Card>
        <Card>
          <CurrencyPicker label="Main currency" value={currency} onChange={setCurrency} />
        </Card>
      </FormPage>
    </>
  );
}

/** What the picked kind changes, worded from the shared defaults so it can't drift from them. */
function blurb(d: GroupDefaults): string {
  const first = d.wording.sections[d.sections[0]!];
  return d.split.method === "equal"
    ? `${first} come first, and costs split equally.`
    : `${first} come first, and costs split by shares, with everyone's share shown before anything is confirmed.`;
}

/** Table or Fridge: two tiles side by side, one picked, and a line under them about the picked one. */
function KindPicker({ value, onChange }: { value: GroupKind; onChange: (kind: GroupKind) => void }) {
  const styles = useStyles();
  return (
    <View style={styles.picker}>
      <Text style={styles.label}>Kind of group</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Kind of group" style={styles.tiles}>
        {GROUP_KINDS.map((kind) => {
          const d = groupDefaults(kind);
          const checked = kind === value;
          return (
            <Pressable
              key={kind}
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              accessibilityLabel={`${d.wording.home}, ${d.wording.name}`}
              onPress={() => onChange(kind)}
              style={({ pressed }) => [styles.tile, checked && styles.checked, pressed && styles.pressed]}
            >
              {kind === "casual" ? <TableScene /> : <FridgeScene />}
              <Text style={styles.tileName}>{d.wording.home}</Text>
              <Text style={styles.tileKind}>{d.wording.name}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.blurb}>{blurb(groupDefaults(value))}</Text>
    </View>
  );
}

const FAN = [
  { x: -9, deg: -18 },
  { x: 0, deg: 0 },
  { x: 9, deg: 18 },
];

/** Green felt in a wood rim, with a hand of cards fanned on it. A drawing only, hidden from screen readers. */
function TableScene() {
  const styles = useStyles();
  return (
    <View style={styles.scene} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.rim}>
        <View style={styles.felt}>
          {FAN.map(({ x, deg }) => (
            <View key={deg} style={[styles.card, { transform: [{ translateX: x }, { rotate: `${deg}deg` }] }]} />
          ))}
        </View>
      </View>
    </View>
  );
}

/** A rounded retro fridge in mint: a door seam, handles, and notes held up by magnets. A drawing only. */
function FridgeScene() {
  const styles = useStyles();
  return (
    <View style={styles.scene} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.fridge}>
        <View style={styles.seam} />
        <View style={styles.handleTop} />
        <View style={styles.handleBottom} />
        <View style={styles.noteTop} />
        <View style={[styles.magnet, styles.magnetTop]} />
        <View style={styles.noteBottom} />
        <View style={[styles.magnet, styles.magnetBottom]} />
      </View>
    </View>
  );
}

// The scenes keep their own colours in light and dark mode; the tiles around them follow the theme.
const useStyles = makeStyles((c) => ({
  picker: { gap: space.sm },
  label: { fontSize: font.sm, fontWeight: "600", color: c.muted },
  tiles: { flexDirection: "row", gap: space.md },
  tile: { flex: 1, minWidth: 0, alignItems: "center", gap: space.xs, padding: space.md, borderRadius: radius.field, borderWidth: 2, borderColor: c.border, backgroundColor: c.inset },
  checked: { borderColor: c.brand600, backgroundColor: c.brand50 },
  pressed: { opacity: 0.7 },
  tileName: { fontSize: font.base, fontWeight: "700", color: c.text, textAlign: "center" },
  tileKind: { fontSize: font.sm, color: c.muted, textAlign: "center" },
  blurb: { fontSize: font.sm, color: c.muted },
  scene: { height: 60, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  rim: { width: 96, maxWidth: "100%", height: 56, borderRadius: 28, padding: 5, backgroundColor: "#8a5a32" },
  felt: { flex: 1, alignSelf: "stretch", borderRadius: 23, alignItems: "center", justifyContent: "center", backgroundColor: "#1f7a4c" },
  card: { position: "absolute", width: 16, height: 24, borderRadius: 3, borderWidth: 1, borderColor: "#d6d3d1", backgroundColor: "#ffffff" },
  fridge: { width: 44, height: 58, borderRadius: 10, borderWidth: 1, borderColor: "#5fb898", backgroundColor: "#a8e6cf", overflow: "hidden" },
  seam: { position: "absolute", left: 0, right: 0, top: 20, height: 2, backgroundColor: "#5fb898" },
  handleTop: { position: "absolute", right: 5, top: 5, width: 3, height: 11, borderRadius: 2, backgroundColor: "#3f8f73" },
  handleBottom: { position: "absolute", right: 5, top: 27, width: 3, height: 18, borderRadius: 2, backgroundColor: "#3f8f73" },
  noteTop: { position: "absolute", left: 6, top: 5, width: 14, height: 11, backgroundColor: "#fffbeb", transform: [{ rotate: "6deg" }] },
  noteBottom: { position: "absolute", left: 6, top: 28, width: 16, height: 14, backgroundColor: "#fef08a", transform: [{ rotate: "-5deg" }] },
  magnet: { position: "absolute", width: 7, height: 7, borderRadius: 4 },
  magnetTop: { left: 10, top: 2, backgroundColor: "#ef4444" },
  magnetBottom: { left: 11, top: 25, backgroundColor: "#f59e0b" },
}));
