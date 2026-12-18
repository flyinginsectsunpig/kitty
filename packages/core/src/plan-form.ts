import type { ExpenseDto, MemberDto } from "@kitty/api-client";
import { exponent, formatMoney, MAX_TOTAL_MINOR, parseMoney, previewSplit, toDecimalString } from "@kitty/money";
import type { Plan, PlanEvent, PlanInput, PlanItem } from "./planning";

export const planTabs = { bill: "Upcoming", collection: "Collections", budget: "Budgets", goal: "Goals", history: "History", settings: "Settings" };
export type PlanTab = keyof typeof planTabs;
const create = ["bill", "collection", "budget", "goal"];
const payments = ["pay", "link", "deposit", "refund", "contribute", "withdraw", "spend"];
export const planLabels: Record<string, string> = {
  bill: "Add bill", collection: "Collect in advance", budget: "Set budget", goal: "Add goal",
  pay: "Record payment", link: "Link purchase", deposit: "Record deposit", refund: "Record refund",
  contribute: "Add savings", pledge: "Pledge savings", withdraw: "Withdraw", spend: "Use funds", reverse: "Reverse",
  claim: "I’ll handle it", release: "Release", cancel: "Close", stop: "Stop monthly bills",
  finalise: "Set final total", household: "Enable household", transfer: "Transfer leadership",
  remove: "Remove member", reminders: "Change reminders",
};
export const planHints: Record<string, string> = {
  bill: "Plan a cost without adding debt. Choose who pays when it happens.",
  collection: "Record money gathered before a purchase. The collector holds it outside Kitty.",
  budget: "Actual purchases count towards this limit. Going over it never creates debt.",
  goal: "Track reported savings held outside Kitty. Contributions are visible to the group.",
  reverse: "This can undo a linked payment and change balances. Check the original entry before confirming.",
  cancel: "Close this item and keep the history. Recorded payments stay in place.",
  household: "Only the creator can enable this. Members share history, never personal bills or income. The coordinator manages access.",
  remove: "This person will lose group access. Historical records stay visible to remaining members.",
  transfer: "This person will take over membership controls.",
  pay: "Only record money already paid to a supplier. For repayments to members use Settle up.",
  link: "Choose a purchase you paid for. Linking it won’t add a second expense.",
  deposit: "Record only money you actually gave the collector. No debt is created.",
  refund: "Record money already returned to this contributor.",
  contribute: "Record only funds you hold. Kitty cannot verify or move them.",
  withdraw: "Reduce your reported savings without creating a purchase.",
  pledge: "Record what you intend to save. A pledge is not money held, and a new pledge replaces your previous one.",
  spend: "Use only funds you hold. A new purchase records spending without creating debt.",
  stop: "Stop future occurrences. Existing bills stay in the group.",
};
export type PlanEditor = { action: string; item?: PlanItem; event?: PlanEvent; values: Record<string,string> };
type Draft = {kind:string;title:string;amountMinor:number;currency:string;dueOn?:string|null;itemId?:string|null};
let staged: {groupId:string;draft:Draft;memberId:string;expires:number} | undefined;
// Session-only, on this device. Member IDs are unique per group and account.
const splits = new Map<string,Record<string,number>>();
export function rememberPlanSplit(memberId:string, weights:Record<string,number>) { splits.set(memberId, {...weights}); }
export function stagePlanDraft(groupId:string, draft:Draft, memberId:string) { staged = {groupId, draft, memberId, expires: Date.now()+60000}; }
export function takePlanDraft(groupId:string, plan:Plan): PlanEditor | undefined {
  const current = staged;
  staged = undefined;
  if (!current || current.memberId !== plan.meId || current.groupId !== groupId || current.expires < Date.now()) return;
  const d = current.draft;
  if (d.currency !== plan.currency || !["goal","bill"].includes(d.kind) || !Number.isSafeInteger(d.amountMinor)) return;
  const item = plan.items.find(i => i.kind === "goal" && i.id === d.itemId);
  if (d.itemId && !item) return;
  return {action:item ? "contribute" : d.kind, item, values: {title:d.title, due:d.dueOn ?? "", amount:toDecimalString(d.amountMinor,exponent(plan.currency))}};
}
export function planActions(plan: Plan, item: PlanItem) {
  const me = plan.meId;
  const manage = plan.coordinatorId === me || plan.activity.some(e => e.action === item.kind && e.itemId === item.id && e.actorId === me);
  const result:string[] = [];
  if (!item.closed) {
    if (item.kind === "bill") {
      result.push("pay", "link");
      if (!item.claimedBy) result.push("claim");
      else if (manage || item.claimedBy === me) result.push("release");
      if (item.estimated && (manage || item.claimedBy === me)) result.push("finalise");
    }
    if (item.kind === "collection") {
      if (item.remainingMinor > 0) result.push("deposit");
      if (item.holderId === me && item.usedMinor > 0) result.push("spend","refund");
    }
    if (item.kind === "goal") {
      result.push("pledge");
      if (item.remainingMinor > 0) result.push("contribute");
      if (item.usedMinor > 0) result.push("withdraw","spend");
    }
    if (manage && (item.kind === "bill" || item.kind === "budget" || !item.usedMinor)) result.push("cancel");
  }
  if (manage && item.monthly) result.push("stop");
  return result;
}
export const planPledged = (plan:Plan, item:PlanItem) => plan.activity.filter(e => e.itemId===item.id && e.action==="pledge" &&
  !e.reversed && !plan.removedIds.includes(e.actorId)).reduce((n,e)=>n+e.amountMinor,0);
export function planSummary(i:PlanItem, plan:Plan) {
  const fmt = (n:number) => formatMoney(n,plan.currency);
  const verb = {bill:"paid",budget:"used",collection:"held",goal:"saved"}[i.kind];
  const rest = i.remainingMinor < 0 ? fmt(-i.remainingMinor)+" over" :
    fmt(i.remainingMinor)+(i.kind === "budget" ? " available" : " left");
  return fmt(i.usedMinor)+" "+verb+" · "+(i.closed ? "Closed" : i.estimated ? "Estimate "+fmt(i.amountMinor) : rest)+
    (i.kind === "goal" && planPledged(plan,i) ? " · "+fmt(planPledged(plan,i))+" pledged" : "");
}
export const hasPlanEvidence = (e:PlanEvent) => payments.includes(e.action) && !e.reversed;
export type PlanField = { key:string; label:string; choices?:[string,string][]; numeric?:boolean; fallback?:string };
export function planForm(edit:PlanEditor, plan:Plan, members:MemberDto[], expenses:ExpenseDto[]) {
  const {action:a, item, event, values:v} = edit;
  const people = members.filter(m => m.userId && !plan.removedIds.includes(m.id));
  const fields:PlanField[] = [];
  const input:PlanInput = {action:a, itemId:item?.id ?? event?.itemId ?? undefined, sourceId:event?.id};
  const fmt = (n:number) => formatMoney(n,plan.currency);
  let error = "", preview = "";
  const field = (key:string,label:string, choices?:[string,string][], fallback = "", numeric = false) => {
    fields.push({key,label,choices,fallback,numeric});
    return (v[key] ?? fallback).trim();
  };
  const flag = (key:string,label:string) => field(key,label,[["no","No"],["yes","Yes"]],"no")==="yes";
  const validDate = (s:string) => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if (create.includes(a)) {
    input.title = field("title","Name");
    if (!input.title || input.title.length > 120) error = "Enter a name up to 120 characters.";
    input.category = field("category","Category", ["food","groceries","transport","accommodation","utilities","rent","entertainment","shopping","other"].map(c=>[c,c]),"other");
    if (a !== "budget") {
      const due = field("due", "Due date · YYYY-MM-DD (optional)");
      if (due && !validDate(due)) error ||= "Check the due date.";
      if (due) input.dueOn = due;
    }
    if (a === "bill") {
      input.estimated = flag("estimate","Estimated total");
      input.monthly = flag("monthly","Repeat monthly");
      if (input.monthly && !input.dueOn) error ||= "Choose a first due date.";
    }
  }
  if (["collection","refund","transfer","remove"].includes(a)) {
    const eligible = people.filter(m=> !["remove","transfer"].includes(a) || m.id !== plan.meId);
    const who = field("member", a==="collection"?"Collector":a==="refund"?"Refund recipient":"Member",
      [["","Choose a member"], ...eligible.map(m=>[m.id,m.displayName] as [string,string])],a==="collection"?plan.meId:"");
    if (!who) error ||= "Choose a member.";
    input.memberId = who;
    preview = eligible.find(m=>m.id===who)?.displayName ?? "";
  }
  const link = a === "link" || (a==="spend" && flag("existing","Link existing purchase"));
  if (link) {
    const eligible = expenses.filter(e=>e.currency===plan.currency && e.payers.some(p=>p.memberId===plan.meId));
    const source = field("source","Recent purchases", [["","Choose a purchase"], ...eligible.map(e=>[e.id,e.occurredOn+" · "+e.description+" · "+fmt(e.amountMinor)] as [string,string])]);
    const found = eligible.find(e=>e.id===source);
    if (!found) error ||= "Choose a purchase you paid for.";
    else { input.sourceId = found.id; input.amountMinor = found.amountMinor; preview = "Already recorded · "+fmt(found.amountMinor); }
  } else if (create.includes(a) || payments.includes(a) || a==="finalise" || a==="pledge") {
    const amount = parseMoney(field("amount","Amount · "+plan.currency,undefined,"",true),plan.currency);
    if (!amount || amount < 0 || amount>MAX_TOTAL_MINOR) error ||= "Enter a positive amount within the expense limit.";
    else { input.amountMinor = amount; preview += " "+fmt(amount); }
    if (payments.includes(a)) {
      const date = field("date","Payment date · YYYY-MM-DD (default today)");
      if (date && !validDate(date)) error ||= "Check the payment date.";
      if (date) input.date = date;
    }
  }
  if (a==="spend") input.pooled = !link;
  if (a==="pay") {
    const last = splits.get(plan.meId);
    const suggested = last && Object.keys(last).length &&
      Object.entries(last).every(([id,w])=>people.some(m=>m.id===id) && Number.isSafeInteger(w) && w>=1) ? last : undefined;
    const modes:[string,string][] = [["own","I paid · no debt"],["split","Split by shares"]];
    if (suggested) modes.push(["last","Split like last time · check shares"]);
    if (plan.household) modes.push(["pool","Shared funds · no debt"]);
    const mode = field("mode","How to record it",modes,"own");
    input.pooled = mode==="pool";
    if (mode==="last" && !suggested) error ||= "Choose how to record it.";
    else if (mode==="split" || mode==="last") {
      const participants = people.map(m=>({memberId:m.id,value:Number(field(m.id,m.displayName+" · shares (0 to omit)",undefined,mode==="last" ? String(suggested?.[m.id] ?? 0) : "1",true))}));
      const included = participants.filter(p=>p.value!==0);
      if (!included.length || included.some(p=>!Number.isSafeInteger(p.value)||p.value<1)) error ||= "Choose positive whole shares.";
      if (!error) {
        input.weights = Object.fromEntries(included.map(p=>[p.memberId,p.value]));
        const shares = previewSplit(input.amountMinor!, "shares", included);
        if (!Array.isArray(shares)) error = "Check the split.";
        else preview = "This instalment is rounded separately. Check each share before confirming. " + shares.map(p=>people.find(m=>m.id===p.memberId)?.displayName+" "+fmt(p.minor)).join(" · ");
      }
    }
  }
  if (payments.includes(a)) {
    input.note = field("note",a==="contribute"?"Where is it held? No bank details":"Shared note (optional)");
    if (input.note.length > 200) error ||= "Keep the note under 201 characters.";
  }
  return {input,fields,error,preview};
}
