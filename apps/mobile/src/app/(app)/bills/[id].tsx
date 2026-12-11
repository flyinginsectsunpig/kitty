import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { Alert, Text } from "react-native";
import { LoadState, Screen } from "../../../components/Screen";
import { useAction } from "../../../hooks/useAction";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { localToday } from "../../../lib/day-month";
import { BillForm, type BillFields } from "../../../personal/BillForm";
import { usePersonal } from "../../../personal/usePersonal";

/** Editing or deleting a bill. Changes apply from this period on; earlier paid amounts stay as they were. */
export default function EditBillScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const ledger = useLedger();
  const { personal, ready } = usePersonal();
  const { online } = useOffline();
  // The bill keeps its own currency: re-labelling an old one in the main currency would change its value unconverted.
  const fields = useRef<(BillFields & { currency: string }) | null>(null);
  const path = { params: { path: { billId: id } } };
  const save = useAction(
    useCallback(
      (key: string) => ledger.PUT("/me/bills/{billId}", { ...path, body: { ...fields.current!, today: localToday() }, headers: { "Idempotency-Key": key } }),
      [ledger, id],
    ),
  );
  const remove = useAction(useCallback((key: string) => ledger.DELETE("/me/bills/{billId}", { ...path, headers: { "Idempotency-Key": key } }), [ledger, id]));

  return (
    <Screen>
      <Stack.Screen options={{ title: "Edit bill" }} />
      <LoadState state={personal}>
        {(p) => {
          const b = [...p.bills, ...p.later].find((x) => x.id === id);
          if (!b) return <Text>That bill isn't here any more.</Text>;
          return (
            <BillForm
              currency={b.currency}
              ready={ready}
              offline={!online}
              busy={save.busy || remove.busy}
              error={save.error ?? remove.error}
              initial={{ name: b.name, expectedMinor: b.expectedMinor, varies: b.varies, repeat: b.repeat === "once" ? "once" : "monthly", dayOfMonth: b.dayOfMonth, onDate: b.onDate }}
              onSave={(f) => {
                fields.current = { ...f, currency: b.currency };
                void save.run().then((r) => r.ok && router.back());
              }}
              onDelete={() =>
                Alert.alert("Delete this bill?", `"${b.name}" won't come back in future periods. Anything already paid this period still counts.`, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Delete", style: "destructive", onPress: () => void remove.run().then((r) => r.ok && router.back()) },
                ])
              }
            />
          );
        }}
      </LoadState>
    </Screen>
  );
}
