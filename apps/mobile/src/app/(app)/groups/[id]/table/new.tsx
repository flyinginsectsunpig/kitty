import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { HostTable } from "../../../../../components/table/HostTable";
import { useGroup } from "../../../../../group/GroupContext";
import { mealName } from "../../../../../table/name";
import { draftBill } from "../../../../../table/useHostBill";

/** An empty slip, ready for a photo. It stays on this address once the bill exists, so nothing in progress is lost. */
export default function NewTableScreen() {
  const { group, me } = useGroup();
  const [draft] = useState(() => draftBill({ id: randomUUID(), title: mealName(new Date()), currency: group.baseCurrency, payer: me, meId: me.id }));
  return <HostTable initial={draft} groupId={group.id} />;
}
