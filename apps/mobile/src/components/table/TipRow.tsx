import { parsePercentToBasisPoints } from "@kitty/core";
import { exponent, parseMoney } from "@kitty/money";
import { type RefObject, useRef, useState } from "react";
import { Pressable, Text, type TextInputInstance, View } from "react-native";
import type { TipChoice } from "../../table/tip";
import { font, makeStyles, SNUG, space } from "../../theme";
import { Button } from "../Button";
import { Chips } from "../Chips";
import { ErrorBanner } from "../ErrorBanner";
import { Sheet } from "../Sheet";
import { TextField } from "../TextField";

const NONE: TipChoice = { kind: "amount", minor: 0 };
const USUAL = [1000, 1200, 1500];

/** "Tip 12,5%", or "Tip" when it's an amount. */
export const tipName = (tip: TipChoice | null): string => (tip?.kind === "percent" ? `Tip ${String(tip.basisPoints / 100).replace(".", ",")}%` : "Tip");

/** None, the usual percentages, and Other for anything else. One tap sets it. */
export function TipRow({ tip, off, onPick, onOther }: { tip: TipChoice | null; off: boolean; onPick: (tip: TipChoice) => void; onOther: () => void }) {
  const styles = useStyles();
  const none = tip === null || (tip.kind === "amount" && tip.minor === 0);
  const usual = tip?.kind === "percent" && USUAL.includes(tip.basisPoints) ? tip.basisPoints : null;
  const choices = [
    { text: "None", spoken: "No tip", on: none, pick: () => onPick(NONE) },
    ...USUAL.map((basisPoints) => ({ text: `${basisPoints / 100}%`, spoken: `${basisPoints / 100}%`, on: usual === basisPoints, pick: () => onPick({ kind: "percent", basisPoints }) })),
    { text: "Other", spoken: "Other tip", on: !none && usual === null, pick: onOther },
  ];
  return (
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Tip">
      <Text style={styles.label} maxFontSizeMultiplier={SNUG} importantForAccessibility="no">
        Tip
      </Text>
      {choices.map((x) => (
        <Pressable
          key={x.text}
          accessibilityRole="radio"
          accessibilityLabel={x.spoken}
          accessibilityState={{ selected: x.on, disabled: off }}
          disabled={off}
          hitSlop={{ top: 4, bottom: 4 }}
          onPress={x.pick}
          style={[styles.chip, x.on && styles.on, off && styles.off]}
        >
          <Text style={[styles.text, x.on && styles.onText]} maxFontSizeMultiplier={SNUG}>
            {x.text}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Any other percentage or amount. */
export function TipSheet({ open, currency, onClose, onSet }: { open: boolean; currency: string; onClose: () => void; onSet: (tip: TipChoice) => void }) {
  const box = useRef<TextInputInstance>(null);
  return (
    <Sheet title="Tip" open={open} onClose={onClose} typeIn={box}>
      <TipForm box={box} currency={currency} onSet={onSet} />
    </Sheet>
  );
}

function TipForm({ box, currency, onSet }: { box: RefObject<TextInputInstance | null>; currency: string; onSet: (tip: TipChoice) => void }) {
  const [mode, setMode] = useState<"percent" | "amount">("percent");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  function set() {
    const basisPoints = mode === "percent" ? parsePercentToBasisPoints(typed) : null;
    const minor = mode === "amount" ? parseMoney(typed, currency) : null;
    if (basisPoints !== null) return onSet({ kind: "percent", basisPoints });
    if (minor !== null && minor >= 0) return onSet({ kind: "amount", minor });
    setError("Enter the tip as an amount or a percentage (0–100).");
  }

  return (
    <>
      <Chips label="Tip as" bare options={["percent", "amount"] as const} value={mode} onChange={setMode} render={(m) => (m === "percent" ? "%" : currency)} />
      <TextField ref={box} label="Your tip" value={typed} onChangeText={setTyped} keyboardType="decimal-pad" placeholder={mode === "percent" ? "10" : exponent(currency) === 0 ? "50" : "50,00"} onSubmitEditing={set} />
      <ErrorBanner message={error} />
      <Button title="Set the tip" onPress={set} />
    </>
  );
}

const useStyles = makeStyles((c) => ({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs },
  label: { flexGrow: 1, fontSize: 15, color: c.muted },
  chip: { minHeight: 40, minWidth: 44, paddingHorizontal: space.sm, alignItems: "center", justifyContent: "center", borderRadius: 20, borderWidth: 1, borderColor: c.fieldBorder },
  on: { backgroundColor: c.text, borderColor: c.text },
  off: { opacity: 0.5 },
  text: { fontSize: font.sm, fontWeight: "600", color: c.text },
  onText: { color: c.card },
}));
