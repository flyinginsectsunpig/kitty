import { randomUUID } from "expo-crypto";
import { Stack, useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { Screen } from "../../../components/Screen";
import { useAction } from "../../../hooks/useAction";
import { useLedger } from "../../../ledger";
import { useOffline } from "../../../offline/OfflineProvider";
import { localToday } from "../../../lib/day-month";
import { BillForm, type BillFields } from "../../../personal/BillForm";
import { usePersonal } from "../../../personal/usePersonal";

/** Adding a bill, in the main currency. */
export default function NewBillScreen() {
  const router = useRouter();
  const ledger = useLedger();
  const { main, ready } = usePersonal();
  const { online } = useOffline();
  const id = useRef(randomUUID()).current;
  const fields = useRef<BillFields | null>(null);
  const create = useAction(
    useCallback(
      (key: string) =>
        ledger.POST("/me/bills", { body: { id, ...fields.current!, currency: main, today: localToday() }, headers: { "Idempotency-Key": key } }),
      [ledger, id, main],
    ),
  );

  return (
    <Screen>
      <Stack.Screen options={{ title: "Add a bill" }} />
      <BillForm
        currency={main}
        ready={ready}
        offline={!online}
        busy={create.busy}
        error={create.error}
        onSave={(f) => {
          fields.current = f;
          void create.run().then((r) => r.ok && router.back());
        }}
      />
    </Screen>
  );
}
