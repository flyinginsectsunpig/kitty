"use client";

import type { BalancesDto, Schemas } from "@kitty/api-client";
import { dayMonth, finish, payCards, transferKey, type OpenItem, type Paid, type PayCard } from "@kitty/core";
import { formatMoney } from "@kitty/money";
import { useEffect, useRef, useState } from "react";
import { deleteSettlement, fetchRate, recordSettlement, remindMember } from "@/app/groups/[id]/actions";
import { CoversPicker } from "@/components/CoversPicker";
import { ForeignSettleFields } from "@/components/ForeignSettleFields";
import { Documents } from "./Documents";
import { ConfirmInline } from "@/components/ui/ConfirmInline";
import { Icon } from "@/components/ui/Icon";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useSave } from "@/hooks/useSave";
import { useWide } from "@/hooks/useWide";
import { convertedLine } from "@/lib/converted";
import { notes } from "@/lib/moments";
import { useScene } from "./scene-context";

/** What an old tab's address says happened; the page still shows it. */
export function SettleNotice({ settled, reminded, deleted }: { settled?: string; reminded?: string; deleted?: string }) {
  const note = (text: string) => <p role="status" className="panel p-3 text-sm text-(--owed)">{text}</p>;
  return <>{settled && note("Payment recorded.")}{reminded && note("Reminder sent.")}{deleted && note("Payment deleted.")}</>;
}

type Props = {
  groupId: string;
  meId: string;
  baseCurrency: string;
  balances: BalancesDto;
  /** The latest payments, newest first. */
  recent: Schemas["SettlementLineDto"][];
  /** What each payer still owes each receiver item by item, by `${currency}-${from}-${to}`. */
  open: Record<string, OpenItem[]>;
  /** Payment details by member; null or missing: none added. */
  details: Record<string, string | null>;
  names: Record<string, string>;
  /** Who has an account, so a reminder can reach them. */
  canRemind: Record<string, boolean>;
};

/** How long a stamped card stays before it's gone: the cat's moment on a wide screen, the paw on a phone. */
const STAMPED_MS = { cat: 3300, paw: 1700, still: 700 };

export function SettleCards(props: Props) {
  const { groupId, meId, baseCurrency, balances, recent, names, canRemind } = props;
  const { data } = useScene();
  const wide = useWide();
  const still = useReducedMotion();
  const [paid, setPaid] = useState<Paid[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = timers.current;
    return () => live.forEach(clearTimeout);
  }, []);

  const cards = payCards(balances, meId, paid);
  const nameOf = (id: string) => names[id] ?? "Someone";
  // One Remind per person: the first payment in the list that they owe me, when they have an account.
  // A stamped card keeps its Remind (unseen) and doesn't use up the person's, so nothing changes height while it's stamped.
  const reminded = { shown: new Set<string>(), stamped: new Set<string>() };
  const remindOn = (c: PayCard) => {
    const t = c.transfer;
    const seen = c.stamped ? reminded.stamped : reminded.shown;
    if (t.toMemberId !== meId || !canRemind[t.fromMemberId] || seen.has(t.fromMemberId)) return false;
    seen.add(t.fromMemberId);
    return true;
  };

  /** A payment was recorded: its card stays in its place, stamped, until its moment is done. */
  function stamped(card: PayCard, at: number, settlementId: string) {
    setPaid((p) => [...p, { transfer: card.transfer, key: card.key, settlementId, at, seen: balances, done: false }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setPaid((p) => finish(p, card.key));
    }, still ? STAMPED_MS.still : wide ? STAMPED_MS.cat : STAMPED_MS.paw);
    timers.current.add(timer);
  }

  // On a wide screen the same line is under the table.
  const convertedText = wide ? null : convertedLine(balances, baseCurrency, meId);

  return (
    <div className="space-y-6">
      {cards.length === 0 ? (
        <div className="py-8 text-center">
          {data.hasExpenses ? (
            <>
              <span className="inline-flex rotate-[-6deg] items-center gap-2 rounded-[11px] border-[3px] border-(--owed) px-3.5 py-1 text-[32px] font-bold text-(--owed)"><Icon name="paw" size={32} />All square</span>
              <p className="mt-3 text-(--muted)">Nobody owes anybody anything.</p>
            </>
          ) : (
            <p className="text-(--muted)">Nothing to settle yet.</p>
          )}
        </div>
      ) : (
        <>
          <p className="text-(--muted)">The fewest payments that settle everyone. Pay outside Kitty, then mark it as paid.</p>
          <ul className="grid gap-3.5 wide:grid-cols-2">
            {cards.map((c, at) => (
              <PayCardView key={c.key} card={c} at={at} {...props} nameOf={nameOf} remind={remindOn(c)} onPaid={stamped} />
            ))}
          </ul>
        </>
      )}

      {convertedText && <p className="text-sm text-(--muted)">{convertedText}</p>}

      {recent.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">Paid</h3>
          <ul className="space-y-2">
            {recent.slice(0, 20).map((r) => (
              <PaidRow key={r.payment.id} line={r} groupId={groupId} meId={meId} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function PayCardView({ card, at, groupId, meId, baseCurrency, open, details, nameOf, remind, onPaid }: Props & {
  card: PayCard;
  at: number;
  nameOf: (id: string) => string;
  remind: boolean;
  onPaid: (card: PayCard, at: number, settlementId: string) => void;
}) {
  const t = card.transfer;
  const mine = t.fromMemberId === meId;
  const payer = useSave();
  const reminder = useSave();
  const settlementId = useRef<string>(null);
  settlementId.current ??= crypto.randomUUID();
  const items = open[`${t.currency}-${t.fromMemberId}-${t.toMemberId}`] ?? [];
  const from = mine ? "You" : nameOf(t.fromMemberId);
  const to = t.toMemberId === meId ? "you" : nameOf(t.toMemberId);
  const text = details[t.toMemberId];

  async function pay(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    form.set("settlementId", settlementId.current!);
    await payer.save(async (key, signal) => {
      form.set("idempotencyKey", key);
      const result = await recordSettlement(form);
      if (!result.ok) return result;
      if (!signal.aborted) {
        notes.leave(groupId, { moment: { kind: "payment", fromId: t.fromMemberId, toId: t.toMemberId, minor: t.amountMinor, currency: t.currency }, message: "Payment recorded." });
        onPaid(card, at, settlementId.current!);
      }
      return { ok: true as const, data: true };
    });
  }

  async function remindThem() {
    await reminder.save(async (key, signal) => {
      const form = new FormData();
      form.set("groupId", groupId);
      form.set("memberId", t.fromMemberId);
      form.set("idempotencyKey", key);
      const result = await remindMember(form);
      if (result.ok && !signal.aborted) notes.leave(groupId, { moment: { kind: "reminder", memberId: t.fromMemberId }, message: "Reminder sent." });
      return result.ok ? { ok: true as const, data: true } : result;
    });
  }

  return (
    <li id={`pay-${transferKey(t, 0)}`} className={`panel relative flex flex-col gap-3 overflow-hidden p-[18px] ${mine ? "wide:col-span-2" : ""}`}>
      <h4 className="text-base font-semibold">{from} {mine ? "pay" : "pays"} {to}</h4>
      <p className="text-[28px] leading-none font-bold tabular-nums">{formatMoney(t.amountMinor, t.currency)}</p>
      {/* Once stamped the rest is still there but unseen, so the card keeps its height and its neighbours stay put. */}
      <div className="relative flex-1">
      <div inert={card.stamped} className={`space-y-3 ${card.stamped ? "invisible" : ""}`}>
        {t.toMemberId !== meId &&
          (text ? (
            <div className="flex items-start gap-3 rounded-xl bg-(--subtle) px-3 py-2.5">
              <p className="flex-1 whitespace-pre-wrap">{text}</p>
              <Copy text={text} />
            </div>
          ) : (
            <p className="text-sm text-(--muted)">{nameOf(t.toMemberId)} hasn&apos;t added payment details yet.</p>
          ))}
        <form onSubmit={pay} className="space-y-3">
          <input type="hidden" name="groupId" value={groupId} />
          <input type="hidden" name="fromMemberId" value={t.fromMemberId} />
          <input type="hidden" name="toMemberId" value={t.toMemberId} />
          <input type="hidden" name="currency" value={t.currency} />
          <input type="hidden" name="amountMinor" value={t.amountMinor} />
          {t.currency !== baseCurrency && <ForeignSettleFields groupId={groupId} currency={t.currency} groupCurrency={baseCurrency} amountMinor={t.amountMinor} fetchRate={fetchRate} />}
          {items.length > 0 && <CoversPicker items={items} amountMinor={t.amountMinor} currency={t.currency} />}
          {payer.error && <p role="alert" className="text-sm text-(--owes)">{payer.error}</p>}
          <button className={`${mine ? "go" : "quiet"} w-full`} disabled={payer.busy}>Mark as paid</button>
        </form>
        {remind && (
          <>
            {reminder.error && <p role="alert" className="text-sm text-(--owes)">{reminder.error}</p>}
            <button type="button" className="quiet w-full" disabled={reminder.busy} onClick={() => void remindThem()}>Remind {nameOf(t.fromMemberId)}</button>
          </>
        )}
      </div>
      {card.stamped && (
        <div className="absolute inset-0 flex items-center justify-center" role="status">
          <span aria-hidden="true" className="paw-stamp text-(--muted)"><Icon name="paw" size={56} /></span>
          <span className="ink-stamp inline-flex rotate-[-6deg] items-center gap-2 rounded-[11px] border-[3px] border-(--owed) bg-(--card) py-1 pr-3.5 pl-2.5 text-[22px] font-bold text-(--owed)">
            <Icon name="paw" size={20} />Paid
          </span>
        </div>
      )}
      </div>
    </li>
  );
}

function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="font-semibold text-(--link)"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function PaidRow({ line, groupId, meId }: { line: Schemas["SettlementLineDto"]; groupId: string; meId: string }) {
  const { save, error } = useSave();
  const p = line.payment;
  const from = p.fromMemberId === meId ? "You" : line.from;
  const to = p.toMemberId === meId ? "you" : line.to;
  const what = line.covers.map((c) => c.description).join(", ");
  const money = formatMoney(p.amountMinor, p.currency);

  async function remove() {
    await save(async (key, signal) => {
      const form = new FormData();
      form.set("groupId", groupId);
      form.set("settlementId", p.id);
      form.set("idempotencyKey", key);
      const result = await deleteSettlement(form);
      if (result.ok && !signal.aborted) notes.leave(groupId, { moment: null, message: "Payment deleted." });
      return result.ok ? { ok: true as const, data: true } : result;
    });
  }

  return (
    <li className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p className="min-w-0 flex-1 text-sm">
        {from} paid {to} <span className="tabular-nums">{money}</span> · {dayMonth(line.date)}
        {what && ` · for: ${what}`}
      </p>
      {(meId === p.fromMemberId || meId === p.toMemberId) && <Documents groupId={groupId} kind="payment" parentId={p.id} />}
      <ConfirmInline ask="Delete this payment? Its items go back on the list." yes="Delete payment" onYes={() => void remove()}>
        <button type="button" className="quiet min-h-[36px] px-3 text-sm" aria-label={`Delete payment: ${from} paid ${to} ${money}`}>Delete</button>
      </ConfirmInline>
      {error && <p role="alert" className="w-full text-sm text-(--owes)">{error}</p>}
    </li>
  );
}
