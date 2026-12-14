import type { TableSession } from "@kitty/core";
import { exponent, parseMoney } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { type RefObject, useEffect, useRef, useState } from "react";
import { type TextInputInstance, View } from "react-native";
import { inBox } from "../../lib/amount";
import type { HostBill, ItemWrite } from "../../table/useHostBill";
import { makeStyles, space } from "../../theme";
import { Button } from "../Button";
import { ErrorBanner } from "../ErrorBanner";
import { Sheet } from "../Sheet";
import { TextField } from "../TextField";

type Item = TableSession["items"][number];

/** One line of the slip: typed in, fixed or taken off. It stays open, with what was typed, until that has saved. */
export function ItemSheet({ item, bill, onClose }: { item: Item | "new" | null; bill: HostBill; onClose: () => void }) {
  const [added, setAdded] = useState(0); // a fresh, empty form after each "Add another"
  const name = useRef<TextInputInstance>(null);
  const close = () => {
    setAdded(0);
    onClose();
  };
  const fixing = item !== null && item !== "new" ? item : null;
  return (
    <Sheet title={fixing ? "Fix an item" : "Add an item"} open={item !== null} onClose={close} typeIn={fixing ? undefined : name}>
      <ItemForm key={fixing?.id ?? added} item={fixing} bill={bill} nameBox={name} again={added > 0} onDone={close} onAnother={() => setAdded((n) => n + 1)} />
    </Sheet>
  );
}

type FormProps = { item: Item | null; bill: HostBill; nameBox: RefObject<TextInputInstance | null>; again: boolean; onDone: () => void; onAnother: () => void };
function ItemForm({ item, bill, nameBox, again, onDone, onAnother }: FormProps) {
  const styles = useStyles();
  const { currency } = bill.session;
  const [id] = useState(() => item?.id ?? randomUUID()); // kept between tries, so a retry can't add it twice
  const [name, setName] = useState(item?.description ?? "");
  const [quantity, setQuantity] = useState(String(item?.quantity ?? 1));
  const [price, setPrice] = useState(item ? inBox(item.lineTotalMinor, currency) : "");
  const [wrong, setWrong] = useState<string | null>(null);
  const [doing, setDoing] = useState<"save" | "another" | "remove" | null>(null);

  // Closed while it was saving: the panel may be open again by then, on something else.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  async function run(what: "save" | "another" | "remove", next: (items: ItemWrite[]) => ItemWrite[]) {
    setWrong(null);
    setDoing(what);
    const saved = await bill.saveItems(next);
    if (!here.current) return;
    setDoing(null);
    if (saved) (what === "another" ? onAnother : onDone)();
  }

  function save(what: "save" | "another") {
    const description = name.trim();
    const lineTotalMinor = parseMoney(price, currency);
    const many = /^\d{1,2}$/.test(quantity.trim()) ? Number(quantity) : 0;
    if (!description || many < 1 || lineTotalMinor === null || lineTotalMinor < 0) return setWrong("Each item needs a name, a quantity from 1 to 99 and a valid price.");
    const line = { id, description, quantity: many, lineTotalMinor };
    void run(what, (items) => (items.some((i) => i.id === id) ? items.map((i) => (i.id === id ? line : i)) : [...items, line]));
  }

  const many = Number(quantity);
  return (
    <>
      <TextField ref={nameBox} label="Name" value={name} onChangeText={setName} maxLength={80} placeholder="Burger" autoFocus={!item && again} />
      <View style={styles.row}>
        <View style={styles.many}>
          <TextField label="How many" value={quantity} onChangeText={setQuantity} keyboardType="number-pad" selectTextOnFocus />
        </View>
        <View style={styles.price}>
          {/* A slip prints one price for the whole line, so say so. */}
          <TextField label={many > 1 ? `Price for all ${many}` : "Price"} value={price} onChangeText={setPrice} keyboardType="decimal-pad" placeholder={exponent(currency) === 0 ? "90" : "90,00"} />
        </View>
      </View>
      <ErrorBanner message={wrong ?? bill.error} />
      <Button title="Save" busy={doing === "save"} disabled={doing !== null} onPress={() => save("save")} />
      {item ? (
        <Button title="Remove" variant="danger" busy={doing === "remove"} disabled={doing !== null} onPress={() => void run("remove", (items) => items.filter((i) => i.id !== id))} />
      ) : (
        <Button title="Add another" variant="secondary" busy={doing === "another"} disabled={doing !== null} onPress={() => save("another")} />
      )}
    </>
  );
}

const useStyles = makeStyles(() => ({
  row: { flexDirection: "row", alignItems: "flex-end", gap: space.md },
  many: { flex: 1 },
  price: { flex: 2 },
}));
