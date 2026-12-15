import { randomUUID } from "expo-crypto";
import { Stack, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CurrencyPicker } from "../../../components/CurrencyPicker";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { BigInput, FormPage } from "../../../components/FormPage";
import { Card } from "../../../components/Screen";
import { useAction } from "../../../hooks/useAction";
import { useLedger } from "../../../ledger";

export default function NewGroupScreen() {
  const ledger = useLedger();
  const router = useRouter();
  const id = useRef(randomUUID()).current; // the group's id, fixed for this form: a retry can't make two, and it already has its colour
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("ZAR");
  const create = useAction(
    useCallback(
      (key: string) => ledger.POST("/groups", { body: { id, name: name.trim(), baseCurrency: currency }, headers: { "Idempotency-Key": key } }),
      [ledger, id, name, currency],
    ),
  );

  async function onCreate() {
    if (!name.trim()) return create.setError("Give the group a name.");
    if ((await create.run()).ok) router.replace({ pathname: "/groups/[id]", params: { id } });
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
          <CurrencyPicker label="Main currency" value={currency} onChange={setCurrency} />
        </Card>
      </FormPage>
    </>
  );
}
