import { randomUUID } from "expo-crypto";
import type { LedgerResult } from "../../../hooks/useAction";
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
  const sent = useRef(false); // a create was sent: it may have landed even if its reply was lost
  const create = useAction(
    useCallback(
      async (key: string): Promise<LedgerResult<unknown>> => {
        const body = { ...fields.current!, currency: main, today: localToday() };
        if (sent.current) {
          // Retrying after an earlier attempt: if that one reached the ledger, the bill exists, so update it to what the
          // form says now. Only a 404 means it never landed. (A new key: an update is a different request.)
          const put = await ledger.PUT("/me/bills/{billId}", { params: { path: { billId: id } }, body, headers: { "Idempotency-Key": randomUUID() } });
          if (put.response.status !== 404) return put;
        }
        sent.current = true;
        return ledger.POST("/me/bills", { body: { id, ...body }, headers: { "Idempotency-Key": key } });
      },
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
