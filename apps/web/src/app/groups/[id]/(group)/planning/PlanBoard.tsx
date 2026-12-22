"use client";

import type { ExpenseDto, GroupDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { hasPlanEvidence, planActions, planForm, planHints, planLabels, planSummary, planTabs, takePlanDraft, rememberPlanSplit,
  type Plan, type PlanEditor, type PlanEvent, type PlanInput, type PlanItem, type PlanTab } from "@kitty/core";
import { useEffect, useRef, useState } from "react";
import { groupDefaults, groupKindSwitch, groupKindSwitchError, type GroupKind } from "@kitty/core";
import { useRouter } from "next/navigation";
import { Documents } from "@/components/group/Documents";
import { switchGroupKind, updatePlan } from "./actions";

/** A draft from Kitty taken on the Plans tab, on its way to the board. Only the board for that group takes it. */
let handedOver: {groupId:string;editor:PlanEditor} | undefined;

/**
 * Kitty sends a plan draft to the group's Plans tab, which is the overview now: when one is waiting, this takes it and
 * opens the board with it, as Kitty sending it there used to. Nothing shows otherwise.
 */
export function PlanDraftHandoff({groupId}:{groupId:string}) {
  const router = useRouter();
  useEffect(() => {
    let current = true;
    void updatePlan(groupId,"",0).then(result => {
      if (!current || !result.plan) return;
      const editor = takePlanDraft(groupId,result.plan);
      if (!editor) return;
      handedOver = {groupId,editor};
      router.push(`/groups/${groupId}/planning?view=board`);
    }).catch(() => undefined);
    return () => { current = false; };
  },[groupId,router]);
  return null;
}

export function PlanBoard({group, initial, expenses, initialTab = "bill"}:{group:GroupDto;initial:Plan;expenses:ExpenseDto[];initialTab?:PlanTab}) {
  const [plan,setPlan] = useState(initial);
  const [tab,select] = useState<PlanTab>(initialTab);
  const [editor,edit] = useState<PlanEditor>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [confirming,setConfirming] = useState(false);
  const sending = useRef(false); // a second press while a switch is on its way does nothing
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (confirming) confirmHeading.current?.focus(); },[confirming]);
  useEffect(() => {
    const handed = handedOver?.groupId === group.id ? handedOver.editor : undefined;
    handedOver = undefined;
    const draft = handed ?? takePlanDraft(group.id, initial);
    if (draft) {
      select(draft.item?.kind ?? (draft.action === "goal" ? "goal" : "bill"));
      edit(draft);
      setMessage("Draft from Kitty. Check every field before confirming.");
    }
  },[initial,group.id]);
  const fmt = (n:number) => formatMoney(n,plan.currency);
  const name = (id:string) => group.members.find(m=>m.id===id)?.displayName ?? "Former member";
  const title = (id:string|null) => plan.items.find(i=>i.id===id)?.title;
  const form = editor && planForm(editor,plan,group.members,expenses);
  const start = (action:string,item?:PlanItem,event?:PlanEvent) => {
    setMessage("");
    setConfirming(false);
    edit({action,item,event,values:{}});
  };
  const changeTab = (key: PlanTab) => { select(key); setMessage(""); edit(undefined); setConfirming(false); };
  const items = plan.items.filter(i=>i.kind===tab);
  const monthAt = (n:number) => {
    const date = new Date(plan.month+"-01T00:00:00Z");
    date.setUTCMonth(date.getUTCMonth()+n);
    return date.toISOString().slice(0,7);
  };
  const history = plan.activity;
  const itemDetails = (i:PlanItem) => [
    i.kind==="budget" ? i.category : i.dueOn ? "Due "+i.dueOn : null,
    i.monthly ? "Monthly" : null, i.holderId ? "Collector · "+name(i.holderId) : null,
    i.claimedBy ? "Handled by "+name(i.claimedBy) : null
  ].filter(Boolean).join(" · ");
  const eventDetails = (e:PlanEvent) => [e.date, name(e.actorId), planLabels[e.action] ?? e.action,
    e.memberId ? name(e.memberId) : null, e.amountMinor ? fmt(e.amountMinor) : null,
    e.reversed ? "Reversed" : null].filter(Boolean).join(" · ");
  const update = (key:string,value:string) => {
    setMessage("");
    if (editor) edit({...editor,values:{...editor.values,[key]:value}});
  };

  const router = useRouter();
  const [limit, setLimit] = useState(20);
  async function run(input?:PlanInput, month = plan.month) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await updatePlan(group.id,month,plan.version,input);
      if (result.plan) {
        setPlan(result.plan);
        if (input?.action==="pay" && input.weights) rememberPlanSplit(plan.meId,input.weights);
        edit(undefined);
        setMessage(input ? "Saved to the group." : "");
        if (input) router.refresh();
      } else { setMessage(result.error); edit(undefined); router.refresh(); }
    } catch { setMessage("Check your connection and refresh before retrying."); }
    finally { setBusy(false); }
  }
  const kindNow: GroupKind = plan.household ? "household" : "casual";
  const change = groupKindSwitch(plan.household ? "casual" : "household");
  // The way back is offered only to the coordinator. Anyone may ask for a household; the ledger refuses all but the creator.
  const canSwitch = !plan.household || plan.coordinatorId===plan.meId;
  async function switchKind() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      let said = groupKindSwitchError(0,change.to);
      let switched = false;
      try {
        const result = await switchGroupKind(group.id,change.to);
        switched = !result.error;
        said = result.error ?? change.done;
      } catch { /* no answer from the server: keep the connection message */ }
      // Read the plan and the group again either way, so nothing after this is based on the board from before.
      try {
        const fresh = await updatePlan(group.id,plan.month,plan.version);
        if (fresh.plan) setPlan(fresh.plan); else if (switched) said += " Refresh before making changes.";
      } catch { if (switched) said += " Refresh before making changes."; }
      setMessage(said);
      setConfirming(false);
      edit(undefined);
      router.refresh();
    } finally { sending.current = false; setBusy(false); }
  }
  const act = (a:string,i?:PlanItem,e?:PlanEvent) =>
    <button key={a} type="button" className="quiet px-3 text-sm" onClick={()=>start(a,i,e)}>{planLabels[a]}</button>;
  const field = "block w-full rounded-xl border border-(--line) bg-transparent px-3 py-2 text-base";
  return <fieldset disabled={busy} className="min-w-0 space-y-4" aria-busy={busy}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-xl font-bold">{plan.household?"Our household":"Plan together"}</h2>
      {!editor && <button className="quiet" onClick={()=>void run()}>Refresh</button>}
    </div>
    {message && <p role="status" className="panel text-sm">{message}</p>}
    {editor && form ? <form className="panel space-y-4" onSubmit={ev=>{
      ev.preventDefault();
      if(form.error) setMessage(form.error); else void run(form.input);
    }}>
      <h3 className="font-bold">{planLabels[editor.action]} · {editor.item?.title ?? title(editor.event?.itemId ?? null) ?? group.name}</h3>
      {editor.event && <p>{eventDetails(editor.event)}</p>}
      <p className="text-sm">{planHints[editor.action]}</p>
      {form.fields.map(f=>{
        const props = {className:field,value:editor.values[f.key] ?? f.fallback ?? ""};
        return <label key={f.key} className="block space-y-1 text-sm font-medium">{f.label}
          {f.choices ? <select {...props} onChange={e=>update(f.key,e.target.value)}>{f.choices.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select> :
            <input {...props} type={["date","due"].includes(f.key)?"date":"text"} inputMode={f.numeric?"decimal":"text"} onChange={e=>update(f.key,e.target.value)}/>}
        </label>;
      })}
      {form.preview && <p className="font-semibold tabular-nums">{form.preview}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="quiet" onClick={()=>changeTab(tab)}>Back</button>
        <button type="submit" className="go">{busy?"Saving…":"Confirm"}</button>
      </div>
    </form> : <>
      <div className="flex flex-wrap gap-2">{(Object.keys(planTabs) as PlanTab[]).map(k=>
        <button type="button" aria-pressed={tab===k} className={tab===k?"go":"quiet"} key={k} onClick={()=>changeTab(k)}>{planTabs[k]}</button>)}</div>
      {tab==="settings" ? <div className="panel space-y-3">
        <p>{plan.reminders?"Reminders on":"Reminders off"}</p>{act("reminders")}
        <p>Members can see the full shared history, including earlier purchases and contributions. Personal bills and income stay private.</p>
        {plan.coordinatorId ? <><p>Coordinator · {name(plan.coordinatorId)}</p>
          {plan.coordinatorId===plan.meId && <div className="flex gap-2">{act("transfer")}{act("remove")}</div>}</> : null}
        <p>Group type · {groupDefaults(kindNow).wording.name}</p>
        {confirming ? <section className="space-y-3" aria-labelledby="kind-switch-title">
          <h3 id="kind-switch-title" ref={confirmHeading} tabIndex={-1} className="font-bold">{change.title}</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">{change.consequences.map(c=><li key={c}>{c}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="quiet" onClick={()=>setConfirming(false)}>{change.keep}</button>
            <button type="button" className="go" onClick={()=>void switchKind()}>{busy?"Switching…":change.confirm}</button>
          </div>
        </section> : canSwitch && <button type="button" className="quiet" onClick={()=>{setMessage("");setConfirming(true);}}>{change.offer}</button>}
      </div> : tab==="history" ? <>
        {!history.length && <p>Activity will appear here.</p>}
        {history.slice(0,limit).map(e=><div key={e.id} className="panel space-y-2 text-sm">
          <strong>{title(e.itemId)}</strong><p>{eventDetails(e)}</p>{e.note && <p>{e.note}</p>}
          {e.action==="pledge" && !e.reversed && e.actorId===plan.meId && act("reverse",undefined,e)}
          {hasPlanEvidence(e) && (e.actorId===plan.meId || e.memberId===plan.meId) && <><Documents groupId={group.id} kind="entry" parentId={e.id}/>
            {e.actorId===plan.meId && act("reverse",undefined,e)}</>}
        </div>)}
        {history.length>limit && <button className="quiet" onClick={()=>setLimit(limit+20)}>More activity</button>}
      </> : <>
        {tab==="budget" && <>
          <div className="flex items-center justify-between"><button className="quiet" onClick={()=>void run(undefined,monthAt(-1))}>Previous</button>
            <strong>{plan.month}</strong><button className="quiet" onClick={()=>void run(undefined,monthAt(1))}>Next</button></div>
          {plan.missingRates>0 && <p role="alert">Totals incomplete · {plan.missingRates} missing exchange rates.</p>}
        </>}
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="max-w-sm text-sm text-(--muted)">{planHints[tab]}</p>{act(tab)}</div>
        {items.map(i=><article key={i.id} className="panel space-y-3">
          <div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold wrap-anywhere">{i.title}</h3><strong>{fmt(i.amountMinor)}</strong></div>
          <p className="text-sm text-(--muted)">{itemDetails(i)}</p>
          <progress className="w-full accent-orange-600" aria-label={i.title} value={Math.min(i.usedMinor,i.amountMinor)} max={i.amountMinor}/>
          <p className="font-medium tabular-nums">{planSummary(i,plan)}</p>
          <div className="flex flex-wrap gap-2">{planActions(plan,i).map(a=>act(a,i))}</div>
          {i.kind==="bill" && <Documents groupId={group.id} kind="bill" parentId={i.id}/>}
        </article>)}
      </>}
    </>}
  </fieldset>;
}
