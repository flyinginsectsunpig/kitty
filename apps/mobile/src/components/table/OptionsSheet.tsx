import { useGroup } from "../../group/GroupContext";
import type { HostBill } from "../../table/useHostBill";
import { Chips } from "../Chips";
import { CurrencyPicker } from "../CurrencyPicker";
import { Sheet } from "../Sheet";

/** Who's paying, and the currency. Only until the bill has been created. */
export function OptionsSheet({ bill, open, onClose }: { bill: HostBill; open: boolean; onClose: () => void }) {
  const { group, me, nameOf } = useGroup();
  return (
    <Sheet title="Who's paying?" open={open} onClose={onClose}>
      <Chips
        label="Who's paying the bill?"
        bare
        options={group.members.map((m) => m.id)}
        value={bill.session.payerMemberId}
        onChange={(payerMemberId) => bill.change({ payerMemberId })}
        render={(m) => (m === me.id ? "You" : nameOf(m))}
      />
      <CurrencyPicker label="Currency" value={bill.session.currency} onChange={(currency) => bill.change({ currency })} />
    </Sheet>
  );
}
