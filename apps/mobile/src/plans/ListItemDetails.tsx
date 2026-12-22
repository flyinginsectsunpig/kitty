import { Text, View } from "react-native";
import { Button } from "../components/Button";
import { TextField } from "../components/TextField";
import { font, makeStyles, space } from "../theme";
import { ITEM_MESSAGES, MAX_QUANTITY } from "./listItemModel";

export type ListItemDetailsProps = {
  /** Whether the quantity and price are open; closed, adding is just the item's words. */
  open: boolean;
  quantity: string;
  price: string;
  /** The list's currency, as the ledger gave it. */
  currency: string;
  disabled: boolean;
  onOpen: () => void;
  /** Closes them, clearing both: what's closed is never sent. */
  onClose: () => void;
  onQuantity: (text: string) => void;
  onPrice: (text: string) => void;
};

/**
 * An item's optional quantity and rough price, under the list's New item field. Closed by default, so an ordinary add is
 * still just its words; both are checked against the ledger's limits before anything is sent (listItemModel.ts).
 */
export function ListItemDetails({ open, quantity, price, currency, disabled, onOpen, onClose, onQuantity, onPrice }: ListItemDetailsProps) {
  const styles = useStyles();
  if (!open) {
    return <Button title="Quantity or price" accessibilityLabel="Add a quantity or rough price" variant="secondary" onPress={onOpen} disabled={disabled} />;
  }
  return (
    <View style={styles.wrap}>
      <TextField
        label="Quantity (optional)"
        value={quantity}
        onChangeText={onQuantity}
        keyboardType="number-pad"
        maxLength={String(MAX_QUANTITY).length}
        editable={!disabled}
      />
      <TextField
        label={`Rough price (optional, ${currency})`}
        value={price}
        onChangeText={onPrice}
        keyboardType="decimal-pad"
        editable={!disabled}
      />
      <Text style={styles.small}>{ITEM_MESSAGES.estimate}</Text>
      <Button title="No quantity or price" accessibilityLabel="Remove the quantity and rough price" variant="secondary" onPress={onClose} disabled={disabled} />
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: space.sm },
  small: { fontSize: font.sm, color: c.muted },
}));
