import type { ExpenseDto, GroupDto } from "@kitty/api-client";
import { formatMoney } from "@kitty/money";
import { hasPlanEvidence, planActions, planForm, planHints, planLabels, planSummary, planTabs, takePlanDraft, rememberPlanSplit,
  type Plan, type PlanEditor, type PlanEvent, type PlanInput, type PlanItem, type PlanTab } from "@kitty/core";
import { useEffect, useState } from "react";
import { groupDefaults, groupKindSwitch, groupKindSwitchError, planning, type GroupKind } from "@kitty/core";
import { randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";
import { Text, TextInput, ScrollView, View, Pressable } from "react-native";
import { IconCat } from "../../../../mascot/IconCat";
import { Button } from "../../../../components/Button";
import { Documents } from "../../../../groups/Documents";
import { useGroup } from "../../../../group/GroupContext";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, space } from "../../../../theme";

export default function Planning() {
  const { group, reload } = useGroup();
  const ledger = useLedger();
  const styles = useStyles();
  const [data,setData] = useState<{initial:Plan;expenses:ExpenseDto[]}>();
  const [failed,setFailed] = useState(false);
  const focus = useCallback(()=>{
    let active = true;
    setFailed(false);
    void Promise.all([
      planning(ledger,group.id,randomUUID).read(),
      ledger.GET("/groups/{groupId}/expenses",{params:{path:{groupId:group.id},query:{limit:100}}}),
    ]).then(([initial,expenses])=>{
      if (active) setData({initial,expenses:expenses.data?.items ?? []});
    }).catch(()=>{if(active){setData(undefined);setFailed(true);void reload();}});
    return ()=>{active=false;};
  },[ledger,group.id,reload]);
  useFocusEffect(focus);
  if (!data) return <View style={styles.page}><Text style={styles.text}>{failed?"Connect and reopen the group to check access.":"Loading plan…"}</Text></View>;
  return <Board key={group.id+data.initial.version} group={group} {...data}/>;
}

function Board({group,initial,expenses}:{group:GroupDto;initial:Plan;expenses:ExpenseDto[]}) {
  const [plan,setPlan] = useState(initial);
  const [tab,select] = useState<PlanTab>("bill");
  const [editor,edit] = useState<PlanEditor>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [confirming,setConfirming] = useState(false);
  const sending = useRef(false); // a second press while a switch is on its way does nothing
  useEffect(() => {
    const draft = takePlanDraft(group.id, initial);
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

  const styles = useStyles();
  const {reload} = useGroup();
  const ledger = useLedger();
  const [limit,setLimit] = useState(20);
  const scroll = useRef<import("react").ComponentRef<typeof ScrollView>>(null);
  useEffect(()=> {scroll.current?.scrollTo({y:0,animated:false});}, [editor?.action,tab]);
  async function run(input?:PlanInput, month=plan.month) {
    if(busy) return;
    setBusy(true);
    try {
      const api = planning(ledger,group.id,randomUUID);
      setPlan(input ? await api.submit(plan,input) : await api.read(month));
      if (input?.action==="pay" && input.weights) rememberPlanSplit(plan.meId,input.weights);
      edit(undefined);
      setMessage(input ? "Saved to the group." : "");
      if(input?.action==="remove") await reload();
    } catch(e) {
      setMessage(e instanceof Error?e.message:"Refresh to check this record.");
      edit(undefined);
      void reload();
    } finally {setBusy(false);scroll.current?.scrollTo({y:0,animated:false});}
  }
  const kindNow: GroupKind = plan.household ? "household" : "casual";
  const change = groupKindSwitch(plan.household ? "casual" : "household");
  // The way back is offered only to the coordinator. Anyone may ask for a household; the ledger refuses all but the creator.
  const canSwitch = !plan.household || plan.coordinatorId===plan.meId;
  async function switchKind() {
    if(sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      let said = groupKindSwitchError(0,change.to);
      let switched = false;
      try {
        const {data,response} = await ledger.PATCH("/groups/{groupId}",{params:{path:{groupId:group.id}},body:{kind:change.to},
          headers:{"Idempotency-Key":randomUUID()}});
        switched = !!data;
        said = data ? change.done : groupKindSwitchError(response.status,change.to);
      } catch { /* no answer from the ledger: keep the connection message */ }
      // Read the plan and the group again either way, so nothing after this is based on the board from before.
      try { setPlan(await planning(ledger,group.id,randomUUID).read(plan.month)); }
      catch { if(switched) said += " Refresh before making changes."; }
      try { await reload(); } catch { /* the group's screens say when it can't load */ }
      setMessage(said);
      setConfirming(false);
      edit(undefined);
    } finally {sending.current=false;setBusy(false);scroll.current?.scrollTo({y:0,animated:false});}
  }
  const chip = (key:string,label:string,press:()=>void,selected=false) =>
    <Pressable key={key} disabled={busy} accessibilityRole="button" accessibilityState={{selected,disabled:busy}}
      onPress={press} style={[styles.chip,selected && styles.active]}>
      <Text style={selected?styles.selected:styles.text}>{label}</Text>
    </Pressable>;
  const act = (a:string,i?:PlanItem,e?:PlanEvent) => chip(a,planLabels[a] ?? a,()=>start(a,i,e));
  return <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <View style={styles.header}>
      {!editor && <IconCat width={68} currency={group.baseCurrency === plan.currency ? group.baseCurrency : undefined} />}
      <Text style={styles.heading}>{plan.household?"Our household":"Plan together"}</Text>
      {!editor && chip("refresh","Refresh",()=>void run())}</View>
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.text}>{message}</Text>}
    {editor && form ? <View style={styles.card}>
      <Text style={styles.title}>{planLabels[editor.action]} · {editor.item?.title ?? title(editor.event?.itemId ?? null) ?? group.name}</Text>
      {editor.event && <Text style={styles.text}>{eventDetails(editor.event)}</Text>}
      <Text style={styles.muted}>{planHints[editor.action]}</Text>
      {form.fields.map(f=>{
        const value = editor.values[f.key] ?? f.fallback ?? "";
        return <View key={f.key} style={styles.stack}>
          <Text style={styles.text}>{f.label}</Text>
          {f.choices ? <View style={styles.row}>{f.choices.map(([k,label])=>chip(k,label,()=>update(f.key,k),k===value))}</View> :
            <TextInput value={value} accessibilityLabel={f.label} onChangeText={x=>update(f.key,x)} editable={!busy}
              style={styles.input} keyboardType={f.numeric?"decimal-pad":"default"}/>}
        </View>;
      })}
      {!!form.preview && <Text style={styles.title}>{form.preview}</Text>}
      <Button title="Confirm" busy={busy} onPress={()=>{
        if(form.error) { setMessage(form.error);scroll.current?.scrollTo({y:0}); }
        else void run(form.input);
      }}/>
      <Button title="Back" variant="secondary" disabled={busy} onPress={()=>changeTab(tab)}/>
    </View> : <>
      <View style={styles.row}>{(Object.keys(planTabs) as PlanTab[]).map(k=>chip(k,planTabs[k],()=>changeTab(k),k===tab))}</View>
      {tab==="settings" ? <View style={styles.card}>
        <Text style={styles.text}>{plan.reminders?"Reminders on":"Reminders off"}</Text>{act("reminders")}
        <Text style={styles.muted}>Members can see the full shared history, including earlier purchases and contributions. Personal bills and income stay private.</Text>
        {plan.coordinatorId ? <><Text style={styles.text}>Coordinator · {name(plan.coordinatorId)}</Text>
          {plan.coordinatorId===plan.meId && <View style={styles.row}>{act("transfer")}{act("remove")}</View>}</> : null}
        <Text style={styles.text}>{"Group type · "+groupDefaults(kindNow).wording.name}</Text>
        {confirming ? <View style={styles.stack}>
          <Text accessibilityRole="header" style={styles.title}>{change.title}</Text>
          {change.consequences.map(c=><Text key={c} style={styles.text}>{c}</Text>)}
          <View style={styles.row}>
            <Pressable disabled={busy} accessibilityRole="button" accessibilityState={{disabled:busy,busy}}
              onPress={()=>void switchKind()} style={[styles.chip,styles.active]}>
              <Text style={styles.selected}>{change.confirm}</Text>
            </Pressable>
            {chip("keep",change.keep,()=>setConfirming(false))}
          </View>
        </View> : canSwitch && chip("switch",change.offer,()=>{setMessage("");setConfirming(true);})}
      </View> : tab==="history" ? <>
        {!history.length && <Text style={styles.muted}>Activity will appear here.</Text>}
        {history.slice(0,limit).map(e=><View key={e.id} style={styles.card}>
          <Text style={styles.title}>{title(e.itemId)}</Text><Text style={styles.text}>{eventDetails(e)}</Text>
          {!!e.note && <Text style={styles.muted}>{e.note}</Text>}
          {e.action==="pledge" && !e.reversed && e.actorId===plan.meId && act("reverse",undefined,e)}
          {hasPlanEvidence(e) && (e.actorId===plan.meId || e.memberId===plan.meId) && <>
            <Documents groupId={group.id} kind="entry" parentId={e.id}/>
            {e.actorId===plan.meId && act("reverse",undefined,e)}</>}
        </View>)}
        {history.length>limit && chip("more","More activity",()=>setLimit(limit+20))}
      </> : <>
        {tab==="budget" && <>
          <View style={styles.row}>{chip("prev","Previous",()=>void run(undefined,monthAt(-1)))}
            <Text style={styles.title}>{plan.month}</Text>{chip("next","Next",()=>void run(undefined,monthAt(1)))}</View>
          {plan.missingRates>0 && <Text style={styles.text}>Totals incomplete · {plan.missingRates} missing exchange rates.</Text>}
        </>}
        <Text style={styles.muted}>{planHints[tab]}</Text>
        <Button title={planLabels[tab] ?? tab} busy={busy} onPress={()=>start(tab)}/>
        {items.map(i=><View key={i.id} style={styles.card}>
          <Text style={styles.title}>{i.title} · {fmt(i.amountMinor)}</Text>
          {!!itemDetails(i) && <Text style={styles.muted}>{itemDetails(i)}</Text>}
          <View style={styles.track}><View style={[styles.fill,{width:`${Math.min(100,100*i.usedMinor/i.amountMinor)}%`}]}/></View>
          <Text style={styles.text}>{planSummary(i,plan)}</Text>
          <View style={styles.row}>{planActions(plan,i).map(a=>act(a,i))}</View>
          {i.kind==="bill" && <Documents groupId={group.id} kind="bill" parentId={i.id}/>}
        </View>)}
      </>}
    </>}
  </ScrollView>;
}

const useStyles = makeStyles(c=>({
  screen:{backgroundColor:c.bg},
  page:{padding:space.lg,gap:space.lg,paddingBottom:80},
  stack:{gap:space.sm},
  row:{flexDirection:"row",flexWrap:"wrap",gap:space.sm,alignItems:"center"},
  card:{backgroundColor:c.card,borderRadius:20,padding:space.lg,gap:space.md},
  header:{flexDirection:"row",alignItems:"center",gap:space.sm},
  heading:{flex:1,fontSize:font.xl,fontWeight:"700",color:c.text},
  title:{fontSize:font.lg,fontWeight:"600",color:c.text},
  text:{fontSize:font.base,color:c.text},
  muted:{fontSize:font.sm,color:c.muted},
  chip:{paddingHorizontal:space.md,minHeight:44,justifyContent:"center",backgroundColor:c.inset,borderRadius:16,maxWidth:"100%"},
  active:{backgroundColor:c.brand600},
  selected:{fontSize:font.base,color:c.onBrand,fontWeight:"600"},
  input:{padding:space.md,borderColor:c.fieldBorder,borderWidth:1,borderRadius:12,color:c.text,fontSize:font.base},
  track:{height:8,backgroundColor:c.track,borderRadius:4,overflow:"hidden"},
  fill:{height:8,backgroundColor:c.brand600,borderRadius:4},
}));
