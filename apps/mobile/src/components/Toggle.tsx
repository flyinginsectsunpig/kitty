import { Switch } from "react-native";
import { useColors } from "../theme";

/** An on/off switch in the app's colours. `label` is what a screen reader says: the words beside it are drawn separately. */
export function Toggle({ label, on, onChange, disabled = false }: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const c = useColors();
  return (
    <Switch
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      value={on}
      onValueChange={onChange}
      disabled={disabled}
      trackColor={{ true: c.brand600, false: c.faint }}
      thumbColor={c.onBrand}
      ios_backgroundColor={c.faint}
      style={disabled && { opacity: 0.45 }}
    />
  );
}
