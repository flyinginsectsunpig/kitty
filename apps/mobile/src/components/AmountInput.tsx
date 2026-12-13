import { formatMoney, parseMoney } from "@kitty/money";
import { useState } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { inBox } from "../lib/amount";
import { useColors } from "../theme";

/** An amount shown as money ("R 1 500,00") until it's tapped, then as what's being typed ("1500,00"). */
export function AmountInput({ label, currency, value, onChange, ...input }: { label: string; currency: string; value: string; onChange: (text: string) => void } & Pick<TextInputProps, "style" | "autoFocus">) {
  const c = useColors();
  const [typing, setTyping] = useState(false);
  const minor = parseMoney(value, currency);
  return (
    <TextInput
      accessibilityLabel={label}
      value={typing || !minor ? value : formatMoney(minor, currency)}
      onChangeText={onChange}
      onFocus={() => setTyping(true)}
      onBlur={() => setTyping(false)}
      keyboardType="decimal-pad"
      placeholder={inBox(0, currency)}
      placeholderTextColor={c.faint}
      maxFontSizeMultiplier={1.3}
      {...input}
    />
  );
}
