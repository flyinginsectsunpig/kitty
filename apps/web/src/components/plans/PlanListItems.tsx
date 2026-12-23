"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useReducer, useRef, useState, type FormEvent, type Ref } from "react";
import { addListItem, readListItems, tickListItem } from "@/app/plans/list-actions";
import {
  LIST_MESSAGES as M, MAX_ITEM_TEXT, addReducer, idleAdd, itemAdd, listReducer, listState, newTicket, shopBlocked, tickedNow, type AddState, type ItemDraft,
  type ListContext, type ListOutcome, type ListSnapshot, type ListState,
} from "@/lib/list-actions";
import type { ListThing } from "@/lib/plan-feed";
import { ListCheckout } from "./ListCheckout";
import s from "./plans.module.css";

/** How often an open list is read again while it's in view, to show everyone else's ticks and adds. */
export const SYNC_MS = 15_000;
/** Saves close together read the page's figures and Latest again once, this long after the last. */
const SETTLE_MS = 1_200;

const uuid = () => crypto.randomUUID();

/**
 * A list's items with real checkboxes to tick and untick them, a form to add one, and Done shopping. A tick or an add is
 * sent with a ticket made here before it goes, so one whose answer never came is only ever sent again as itself, or left;
 * a second press while it's on its way does nothing. What's shown is the ledger's: each answer brings the list as it is,
 * and the list is read again every little while in view and on coming back to the page, so everyone's changes show.
 */
export function PlanListItems({ ctx, today }: { ctx: ListContext; today: string }) {
  const [state, dispatch] = useReducer(listReducer, ctx.list, listState);
  const [add, addDispatch] = useReducer(addReducer, undefined, idleAdd);
  const router = useRouter();
  const id = useId();
  // A second press while a tick or an add is on its way does nothing: the state's flags only arrive with the next render.
  const ticking = useRef(new Set<string>());
  const adding = useRef(false);
  // Done shopping sending a shop, or one without an answer: the list waits for it.
  const [held, setHeld] = useState(false);
  const shown = useRef(state.list.version);
  shown.current = state.list.version;
  const textRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  const settle = useRef<number | undefined>(undefined);
  const refreshSoon = useCallback(() => {
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => router.refresh(), SETTLE_MS);
  }, [router]);
  useEffect(() => () => window.clearTimeout(settle.current), []);

  // The page read again, after a save here or anywhere: a newer list replaces what's on screen, never an older one.
  useEffect(() => dispatch({ type: "synced", list: ctx.list }), [ctx.list]);

  // Everyone else's ticks and adds: read again every little while in view, and on coming back to the page.
  const gone = state.gone !== null;
  useEffect(() => {
    if (gone) return;
    let out = false;
    const sync = async () => {
      if (out || document.visibilityState !== "visible") return;
      out = true;
      try {
        const read = await readListItems({ groupId: ctx.groupId, planId: ctx.planId });
        if (read.ok && read.list.version > shown.current) {
          dispatch({ type: "synced", list: read.list });
          refreshSoon(); // its figures and Latest too
        } else if (!read.ok && read.gone) {
          dispatch({ type: "changed", list: null, gone: read.message });
        }
      } catch {
        // No answer: the next read tries again.
      } finally {
        out = false;
      }
    };
    const again = () => void sync();
    const timer = window.setInterval(again, SYNC_MS);
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [gone, ctx.groupId, ctx.planId, refreshSoon]);

  // What's wrong with the add goes to its field, which says why.
  useEffect(() => {
    (add.errors.text ? textRef : add.errors.quantity ? quantityRef : add.errors.price ? priceRef : null)?.current?.focus();
  }, [add.errors]);

  /** Sends a tick, or sends an unanswered one again with its own ticket. */
  async function tick(itemId: string, ticked: boolean) {
    if (ticking.current.has(itemId) || held) return;
    const wait = state.ticks[itemId];
    const ticket = wait?.ticket ?? newTicket(state.list.version, uuid);
    ticking.current.add(itemId);
    dispatch(wait ? { type: "retry", itemId } : { type: "tick", itemId, ticked, ticket });
    let result: ListOutcome;
    try {
      result = await tickListItem({ groupId: ctx.groupId, planId: ctx.planId, itemId, ticked: wait?.ticked ?? ticked, ticket });
    } catch {
      // No answer from the server at all: it may have gone through. Kept, to be sent again as it was.
      result = { kind: "uncertain", message: M.uncertain };
    } finally {
      ticking.current.delete(itemId);
    }
    dispatch({ type: "ticked", itemId, result });
    if (result.kind === "done" || result.kind === "conflict") refreshSoon();
  }

  async function submitAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (adding.current || held) return;
    if (!add.pending) {
      const local = itemAdd(add.draft, ctx.currency);
      if (!local.ok) return addDispatch({ type: "invalid", error: local.error, field: local.field });
    }
    const ticket = add.pending && add.ticket ? add.ticket : newTicket(state.list.version, uuid);
    adding.current = true;
    addDispatch({ type: "send", ticket });
    let result: ListOutcome;
    try {
      result = await addListItem({ groupId: ctx.groupId, planId: ctx.planId, draft: add.draft, ticket });
    } catch {
      result = { kind: "uncertain", message: M.uncertain };
    } finally {
      adding.current = false;
    }
    addDispatch({ type: "sent", result });
    if (result.kind === "gone") dispatch({ type: "changed", list: null, gone: result.message });
    else if ("list" in result) dispatch({ type: "changed", list: result.list ?? null });
    if (result.kind === "done") {
      textRef.current?.focus(); // ready for the next item
      refreshSoon();
    }
  }

  const onShop = useCallback((list: ListSnapshot | null, goneMessage?: string | null) => dispatch({ type: "changed", list, gone: goneMessage ?? null }), []);

  const headingId = `${id}-items`;
  if (state.gone !== null) {
    return (
      <section aria-labelledby={headingId} className="space-y-2" data-list-items={ctx.planId}>
        <h3 id={headingId} className="font-bold">On the list</h3>
        <p role="alert" className="panel p-4 font-semibold">{state.gone}</p>
      </section>
    );
  }

  const sending = Object.values(state.ticks).some((w) => w.sending) || add.busy;
  return (
    <section aria-labelledby={headingId} className="space-y-3" data-list-items={ctx.planId}>
      <h3 id={headingId} className="font-bold">On the list</h3>
      <p role="status" className="sr-only">{sending ? "Saving…" : add.saved ?? ""}</p>
      {state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
      {held && <p role="note" className="text-sm font-semibold">{M.held}</p>}
      <ItemList state={state} id={id} held={held} onTick={(t, ticked) => void tick(t.id, ticked)} onLeave={(itemId) => dispatch({ type: "leave", itemId })} />
      <AddItem
        state={add}
        id={id}
        currency={ctx.currency}
        held={held}
        refs={{ text: textRef, quantity: quantityRef, price: priceRef }}
        onSubmit={submitAdd}
        onChange={(patch) => addDispatch({ type: "change", patch })}
        onLeave={() => addDispatch({ type: "leave" })}
      />
      <ListCheckout ctx={ctx} list={state.list} blocked={shopBlocked(state)} today={today} onHold={setHeld} onChanged={onShop} />
    </section>
  );
}

/** The items in the list's order, each a checkbox labelled by its words; one unanswered says so, to send again or leave. */
export function ItemList({ state, id, held, onTick, onLeave }: {
  state: ListState;
  id: string;
  held: boolean;
  onTick: (item: ListThing, ticked: boolean) => void;
  onLeave: (itemId: string) => void;
}) {
  if (state.list.items.length === 0) return <p className="text-sm text-(--muted)">Nothing on the list yet.</p>;
  return (
    <ul className="panel divide-y divide-(--line) overflow-hidden" aria-label="Items to tick when you've got them">
      {state.list.items.map((t) => {
        const wait = state.ticks[t.id];
        const got = tickedNow(state, t);
        const box = `${id}-tick-${t.id}`;
        const said = [t.detail ? `${box}-detail` : null, wait?.message ? `${box}-note` : null].filter(Boolean).join(" ") || undefined;
        return (
          <li key={t.id} className={`${s.thing} flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2`} aria-busy={wait?.sending || undefined} data-item={t.id}>
            <input
              type="checkbox"
              id={box}
              checked={got}
              // One tick at a time per item; unanswered, it's sent again or left with the buttons under it.
              onChange={() => !wait && !held && onTick(t, !got)}
              aria-describedby={said}
              className={s.tick}
            />
            <label htmlFor={box} className={`min-w-[min(100%,8em)] flex-1 py-2 wrap-anywhere ${got ? "text-(--muted) line-through" : "font-semibold"}`}>{t.text}</label>
            {t.detail && <span id={`${box}-detail`} className="text-sm text-(--muted) tabular-nums">{t.detail}</span>}
            <span aria-hidden={!wait || undefined} className="text-sm font-semibold">{wait?.sending ? "Saving…" : wait ? "Not confirmed" : got ? "Got" : "To get"}</span>
            {wait && !wait.sending && (
              <div className="flex w-full flex-wrap gap-2 pb-2" data-unanswered={t.id}>
                <p id={`${box}-note`} role="alert" className="w-full text-sm font-semibold text-(--owes)">{wait.message}</p>
                <button type="button" aria-disabled={held || undefined} onClick={() => !held && onTick(t, wait.ticked)} className="go grow wide:grow-0">
                  {wait.ticked ? `Tick ${t.text} again` : `Untick ${t.text} again`}
                </button>
                <button type="button" onClick={() => onLeave(t.id)} className="quiet grow wide:grow-0">Leave it: I&apos;ll check the list</button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type AddProps = {
  state: AddState;
  id: string;
  currency: string;
  held: boolean;
  refs: { text: Ref<HTMLInputElement>; quantity: Ref<HTMLInputElement>; price: Ref<HTMLInputElement> };
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onChange: (patch: Partial<ItemDraft>) => void;
  onLeave: () => void;
};

/** Adding an item: its words, and how many and a rough price if wanted. Unanswered, it's only sent again as it was, or left. */
export function AddItem({ state, id, currency, held, refs, onSubmit, onChange, onLeave }: AddProps) {
  const frozen = state.busy || state.pending;
  const field = (name: "text" | "quantity" | "price") => ({
    id: `${id}-add-${name}`,
    readOnly: frozen,
    autoComplete: "off",
    "aria-invalid": state.errors[name] ? true : undefined,
    "aria-describedby": [name === "price" ? `${id}-add-guess` : null, state.errors[name] ? `${id}-add-${name}-error` : null].filter(Boolean).join(" ") || undefined,
    className: "field",
  });
  const error = (name: "text" | "quantity" | "price") =>
    state.errors[name] && <p id={`${id}-add-${name}-error`} className="mt-1 text-sm font-semibold text-(--owes)">{state.errors[name]}</p>;

  return (
    <form noValidate onSubmit={onSubmit} aria-labelledby={`${id}-add`} className="panel space-y-3 p-4" data-add-item="">
      <h4 id={`${id}-add`} className="font-bold">Add to the list</h4>
      <div className="grid gap-3 wide:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <label htmlFor={`${id}-add-text`} className="label">Item</label>
          <input ref={refs.text} {...field("text")} maxLength={MAX_ITEM_TEXT} value={state.draft.text} onChange={(e) => onChange({ text: e.target.value })} />
          {error("text")}
        </div>
        <div>
          <label htmlFor={`${id}-add-quantity`} className="label">How many (optional)</label>
          <input ref={refs.quantity} {...field("quantity")} inputMode="numeric" value={state.draft.quantity} onChange={(e) => onChange({ quantity: e.target.value })} className="field tabular-nums" />
          {error("quantity")}
        </div>
        <div>
          <label htmlFor={`${id}-add-price`} className="label">{`Rough price · ${currency} (optional)`}</label>
          <input ref={refs.price} {...field("price")} inputMode="decimal" value={state.draft.price} onChange={(e) => onChange({ price: e.target.value })} className="field tabular-nums" />
          {error("price")}
        </div>
      </div>
      <p id={`${id}-add-guess`} className="text-sm text-(--muted)">A rough price is only a guess to plan with: nothing is paid or owed for it.</p>
      {state.message && <p role="alert" className="text-sm font-semibold text-(--owes)">{state.message}</p>}
      {state.saved && <p className="text-sm font-semibold text-(--owed)" data-saved="">{state.saved}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" aria-disabled={state.busy || held || undefined} className="go w-full wide:w-auto">
          {state.busy ? "Adding…" : state.pending ? "Send it again" : "Add"}
        </button>
        {state.pending && (
          <button type="button" aria-disabled={state.busy || undefined} onClick={() => !state.busy && onLeave()} className="quiet w-full wide:w-auto">Leave it: I&apos;ll check the list</button>
        )}
      </div>
    </form>
  );
}
