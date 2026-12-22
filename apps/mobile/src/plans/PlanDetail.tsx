import type { GroupDto, LedgerClient } from "@kitty/api-client";
import { groupDefaults, isGroupKind, PlanRequestError, planResources, type PlanResourceDetail } from "@kitty/core";
import { formatMoney, parseMoney, previewSplit } from "@kitty/money";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { AmountInput } from "../components/AmountInput";
import { Button } from "../components/Button";
import { Chips } from "../components/Chips";
import { ErrorBanner } from "../components/ErrorBanner";
import { Card, Screen } from "../components/Screen";
import { TextField } from "../components/TextField";
import { setWidth } from "../groups/HouseholdFridge";
import { useLivePlan } from "../hooks/useLivePlan";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useLedger } from "../ledger";
import { useOffline } from "../offline/OfflineProvider";
import { font, makeStyles, radius, space, useColors } from "../theme";
import {
  CLAIM_MESSAGES,
  CLAIM_NAMES,
  claimFor,
  claimReview,
  claimStale,
  createClaimSubmitter,
  type ClaimKind,
  type ClaimOutcome,
  type ClaimReview,
} from "./billClaims";
import {
  createFinaliseSubmitter,
  FINALISE_MESSAGES,
  FINALISE_NAME,
  finaliseFor,
  finaliseReview,
  finaliseScope,
  finaliseStale,
  finaliseWithheld,
  type FinaliseOutcome,
  type FinaliseReview,
} from "./billFinalise";
import {
  ACTION_NAMES,
  actionsFor,
  createActionSubmitter,
  detailContext,
  detailView,
  MAX_SHARES,
  MESSAGES,
  newDraft,
  paidAsName,
  paidAsOptions,
  payDefault,
  recipientStale,
  review,
  shareLine,
  sharePreview,
  sharesText,
  splitStale,
  stale,
  type ActionDraft,
  type ActionKind,
  type ActionMoney,
  type ActionOutcome,
  type ActionReview,
  type DetailContext,
} from "./planActions";
import { billPayments } from "./billPaymentModel";
import { BillPayments } from "./BillPayments";
import { LinkedPurchase, useLinkedPurchases } from "./LinkedPurchase";
import { LINK_MESSAGES, LINK_NAMES, linkReview, linkScope, linkWithheld, purchaseCheck, purchaseList, readPurchase } from "./linkedPurchaseModel";
import { BillInvoices, EntryProof } from "./PlanEvidence";
import { localDay, type PlanReactions } from "./planFeed";
import { PlanManagement, usePlanManagement } from "./PlanManagement";
import { editorFor, MANAGE_MESSAGES, manageContext, type EditorAction } from "./planManagementModel";
import { planReactions, PotBar } from "./PlannerKitty";
import { PlanMark } from "./PlanMark";
import { BudgetPeek } from "./PlanMoments";
import { budgetMood } from "./planMomentsModel";
import { PlanPeople } from "./PlanPeople";
import { PotCorrections } from "./PotCorrections";
import { CORRECTION_MESSAGES, CORRECTION_NAME, correctionReview, correctionsFor, correctionsWithheld } from "./potCorrectionModel";
import { FactRow, fit, PotPeople, useRoom } from "./PotPeople";
import { potFunds, potPeople } from "./potPeopleModel";
import { PotReturns } from "./PotReturns";
import {
  newReturnDraft,
  RETURN_MESSAGES,
  RETURN_NAMES,
  returnForm,
  returnReview,
  returnsFor,
  returnsWithheld,
  type ReturnDraft,
  type ReturnKind,
} from "./potReturnModel";

const money: ActionMoney = {
  parse: parseMoney,
  format: (minor, currency) => formatMoney(minor, currency),
  split: (totalMinor, participants) => previewSplit(totalMinor, "shares", participants),
};

const kindOf = (e: unknown) => (e instanceof PlanRequestError ? e.kind : "network");
const messageOf = (e: unknown) => (e instanceof PlanRequestError ? e.message : new PlanRequestError("network", 0, undefined, undefined).message);

/** The group, its members, kind and currency, failing as the plan client does. */
async function readGroup(ledger: LedgerClient, groupId: string): Promise<GroupDto> {
  let reply;
  try {
    reply = await ledger.GET("/groups/{groupId}", { params: { path: { groupId } } });
  } catch (cause) {
    throw new PlanRequestError("network", 0, undefined, undefined, cause);
  }
  if (reply.data) return reply.data;
  const status = reply.response.status;
  throw new PlanRequestError(status === 403 ? "forbidden" : status === 404 ? "not-found" : "http", status, undefined, undefined);
}

const KIND_NAMES = { pot: "Pot", bill: "Bill", budget: "Budget" } as const;
const AMOUNT_LABELS: Record<ActionKind, string> = { contribute: "Amount to add", pledge: "Amount to pledge", spend: "Amount spent", pay: "Amount paid" };

export type PlanDetailProps = {
  groupId: string;
  planId: string;
  /** Said under the title; the feed already knows it. */
  groupName?: string;
  /** Where confirmed saves go; the app's one queue by default. */
  reactions?: PlanReactions;
  /** Opens the group's People page. Without it, who the plan is shared with isn't shown. */
  onPeople?: () => void;
  /** Goes up each time the screen is back in view (from the group's People page): the plan and its people are read again. */
  returns?: number;
  /**
   * Opens the group's focused editor for what these details can't do (EditorAction), against the plan's month as read.
   * Without it, nothing is offered for them.
   */
  onEdit?: (action: EditorAction, month: string) => void;
};

const EDITOR_NAMES: Record<EditorAction, string> = { stop: "Stop monthly bills", reverse: "Reverse an entry" };
const EDITOR_HINTS: Record<EditorAction, string> = {
  stop: "Opens a short form to check and confirm it",
  reverse: "Opens a short form to choose the entry, then check and confirm it",
};

/**
 * A pot's, bill's or budget's details (phase 5), for embedding: the ledger's figures, its history, and adding money,
 * pledging, spending what the caller holds or paying, claiming or releasing a bill, and confirming an estimated bill's total,
 * where the ledger allows it. A new payment starts as the group's approved default (payDefault: a household split by
 * shares, a casual group equally, the payer's own when alone), only ever sent once its review is confirmed. A bill's invoices, and proof for the caller's own payments in its history, are a tap away
 * (PlanEvidence). A bill says who paid what, by date, from the same read (BillPayments). A pot says who put in what and who holds it, from the same read (PotPeople), and its holder can give
 * money back, or each person take out or spend what they hold, up to what that says (PotReturns), all only recorded. Each
 * person can reverse an entry of their own on a pot that nothing later depends on (PotCorrections), kept in the history as
 * reversed. A purchase already in the group's expenses can be linked to a bill, or spent from a pot's money the caller holds,
 * from a list read only when asked for (LinkedPurchase), with no new expense. Its creator or the group's coordinator can rename it or close it for good (PlanManagement), a pot only once it
 * holds nothing; every other action waits while that's out. Online only: nothing is kept on the phone or queued. It stays live
 * through the plan hub and never shows an older copy over a newer one. Each save the ledger confirms goes to `reactions`
 * once, for Kitty to react to on the feed. With `onPeople`, it says who's in the group, from the group it already read,
 * and leads to the group's People page. With `onEdit`, what it can't do itself (stopping a monthly bill, reversing a bill's
 * payment or a pledge) is handed to the group's focused editor, where it's checked and confirmed.
 */
export function PlanDetail(props: PlanDetailProps) {
  const { userKey } = useOffline();
  // A new account or plan is a new screen: no form, review, pending write or error carries over, and replies to the last
  // one's requests land on a screen that's gone.
  return <DetailScreen key={`${userKey}:${props.groupId}:${props.planId}`} {...props} />;
}

function DetailScreen({ groupId, planId, groupName, reactions = planReactions, onPeople, returns = 0, onEdit }: PlanDetailProps) {
  const styles = useStyles();
  const c = useColors();
  // Where the cards' words and figures have to fit, measured from the headline's card.
  const { room, onLayout } = useRoom();
  const ledger = useLedger();
  const { userKey, online } = useOffline();
  const plans = useMemo(() => planResources(ledger, groupId, randomUUID), [ledger, groupId]);

  const [ctx, setCtx] = useState<DetailContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [draft, setDraft] = useState<ActionDraft | null>(null);
  // Money back out of a pot, as typed: its review is an action like any other, sent by the same submitter.
  const [back, setBack] = useState<ReturnDraft | null>(null);
  // Reversing one of the caller's own pot entries, as picked: its review is an action too, sent by the same submitter.
  const [fixing, setFixing] = useState<{ entryId: string | null } | null>(null);
  const [action, setAction] = useState<ActionReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const shown = useRef(-1); // the version on screen: older answers never replace it
  const onScreen = useRef<DetailContext | null>(null); // that version's context, for checks that finish after a read
  // A linked purchase being read again for its review, before anything is confirmed.
  const [checking, setChecking] = useState(false);
  const group = useRef<GroupDto | null>(null);
  const latest = useRef(0);
  const alive = useRef(true);
  const reachable = useRef(online);
  // One per screen, so an action sent without an answer stays the one to send again, however often the review closes.
  const [submitter] = useState(() =>
    userKey === null
      ? null
      : createActionSubmitter({ plans, groupId, planId, user: userKey, online: () => reachable.current, confirm: (signal) => reactions.confirm(signal) }),
  );
  // Claiming or releasing the bill: its own one per screen, so a claim sent without an answer stays the one to send again.
  const [claim, setClaim] = useState<ClaimReview | null>(null);
  const [claimSending, setClaimSending] = useState(false);
  const [claimPending, setClaimPending] = useState(false);
  const [claimer] = useState(() =>
    userKey === null ? null : createClaimSubmitter({ client: ledger, groupId, planId, uuid: randomUUID, online: () => reachable.current }),
  );
  // Confirming an estimated bill's total: the total as typed, its review, and its own one per screen, as with claims.
  const [total, setTotal] = useState<string | null>(null);
  const [finalise, setFinalise] = useState<FinaliseReview | null>(null);
  const [finaliseSending, setFinaliseSending] = useState(false);
  const [finalisePending, setFinalisePending] = useState(false);
  const [finaliser] = useState(() =>
    userKey === null ? null : createFinaliseSubmitter({ client: ledger, groupId, planId, uuid: randomUUID, online: () => reachable.current }),
  );

  useEffect(() => {
    reachable.current = online;
  }, [online]);

  const goneNow = useCallback(() => {
    shown.current = Number.MAX_SAFE_INTEGER; // nothing more of this plan shows
    onScreen.current = null;
    setCtx(null);
    setGone(true);
    setDraft(null);
    setBack(null);
    setFixing(null);
    setAction(null);
    setClaim(null);
    setTotal(null);
    setFinalise(null);
  }, []);

  /** Shows `detail` unless a newer copy is already up, against `fresh` or the group last read. */
  const show = useCallback((detail: PlanResourceDetail, fresh?: GroupDto) => {
    if (!alive.current || detail.version < shown.current) return;
    const g = fresh ?? group.current;
    if (!g) return;
    const next = detailContext(groupId, detail, g);
    if ("problem" in next) {
      if (next.problem === "gone") return goneNow();
      setCtx(null);
      setLoadError(MESSAGES.currency);
      return;
    }
    group.current = g;
    shown.current = detail.version;
    onScreen.current = next;
    setCtx(next);
    setLoadError(null);
  }, [groupId, goneNow]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    const current = () => alive.current && request === latest.current;
    try {
      const [detail, g] = await Promise.all([plans.get(planId), readGroup(ledger, groupId)]);
      if (!current()) return;
      show(detail, g);
    } catch (e) {
      if (!current()) return;
      const kind = kindOf(e);
      if (kind === "forbidden" || kind === "not-found") return goneNow();
      setLoadError(messageOf(e));
    }
  }, [plans, planId, ledger, groupId, show, goneNow]);

  // The group's purchases to link, read only once asked for; refused by the group, the plan is read again to see why.
  const linker = useLinkedPurchases({ ledger, groupId, onGone: () => void load() });

  // Keyed by account, group and plan (PlanDetail), so this runs once per screen: it starts from nothing.
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      submitter?.close();
      claimer?.close();
      finaliser?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gone: nothing read for linking shows or answers.
  useEffect(() => {
    if (gone) linker.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  useLivePlan(groupId, (version) => {
    if (version === null || version > shown.current) void load();
  }, !gone);

  // Back in view: people added or joined there don't change the plan's version, so the group is read again with it.
  const returned = useRef(returns);
  useEffect(() => {
    if (returned.current === returns) return;
    returned.current = returns;
    if (!gone) void load();
  }, [returns, gone, load]);

  const pull = usePullToRefresh(load);

  // Renaming or closing: held back while any other write here is out or waiting, and holding every other one back in turn.
  const othersOut = sending || checking || claimSending || finaliseSending || submitter?.pending != null || claimer?.pending != null || finaliser?.pending != null;
  const manage = usePlanManagement({
    plans,
    planId,
    ctx: ctx ? manageContext(ctx, ctx.coordinatorId) : null,
    online,
    held: othersOut ? MANAGE_MESSAGES.held : null,
    money,
    onBegin: () => {
      setSaved(null);
      setError(null);
      setAction(null);
      setDraft(null);
      setBack(null);
      setFixing(null);
      linker.close();
      setClaim(null);
      setTotal(null);
      setFinalise(null);
    },
    // Saved by the ledger's word: its answer straight away, then the plan and its group read again.
    onDone: (detail) => {
      show(detail);
      void load();
    },
    onGone: goneNow,
    onReload: () => void load(),
  });

  // One write at a time on this screen: a money action, a claim change, a bill's total, a rename or a close, never two, and
  // nothing new while one waits.
  const claimBusy = () => claimer?.sending === true || claimer?.pending != null || manage.isBusy();
  const actionBusy = () => submitter?.sending === true || submitter?.pending != null || manage.isBusy();
  const finaliseBusy = () => finaliser?.sending === true || finaliser?.pending != null || manage.isBusy();

  const begin = (kind: ActionKind) => {
    if (!ctx || claimBusy() || finaliseBusy()) return;
    manage.reset();
    setSaved(null);
    setError(null);
    setAction(null);
    setClaim(null);
    setTotal(null);
    setFinalise(null);
    setBack(null);
    setFixing(null);
    linker.close();
    // A payment starts as the group's approved default (GroupDefaults.split), from the group read with the plan on screen.
    const kindNow = group.current?.kind;
    const split = groupDefaults(isGroupKind(kindNow) ? kindNow : "casual").split;
    setDraft(newDraft(kind, kind === "pay" ? payDefault(ctx, split) : "mine"));
  };

  const beginReturn = (kind: ReturnKind) => {
    if (claimBusy() || finaliseBusy()) return;
    manage.reset();
    setSaved(null);
    setError(null);
    setAction(null);
    setClaim(null);
    setTotal(null);
    setFinalise(null);
    setDraft(null);
    setFixing(null);
    linker.close();
    setBack(newReturnDraft(kind));
  };

  const beginFix = () => {
    if (claimBusy() || finaliseBusy()) return;
    manage.reset();
    setSaved(null);
    setError(null);
    setAction(null);
    setClaim(null);
    setTotal(null);
    setFinalise(null);
    setDraft(null);
    setBack(null);
    linker.close();
    setFixing({ entryId: null });
  };

  const beginLink = () => {
    if (!online || claimBusy() || finaliseBusy() || actionBusy()) return;
    manage.reset();
    setSaved(null);
    setError(null);
    setAction(null);
    setClaim(null);
    setTotal(null);
    setFinalise(null);
    setDraft(null);
    setBack(null);
    setFixing(null);
    linker.open(); // read only now, and only this group's
  };

  const pickLink = (expenseId: string) => {
    setError(null);
    setAction(null);
    linker.pick(expenseId);
  };

  /** The pick, read again as it is now, checked against the plan as it's on screen now, then shown to confirm. */
  const toLinkReview = async () => {
    const picked = linker.current()?.picked ?? null;
    if (!ctx || checking || submitter?.pending || claimBusy() || finaliseBusy()) return;
    if (picked === null) return setError(LINK_MESSAGES.pick);
    if (!online) return setError(MESSAGES.offline);
    setError(null);
    setChecking(true);
    try {
      const fresh = await readPurchase(ledger, groupId, picked);
      // Only for the pick that asked, on the screen that asked.
      if (!alive.current || linker.current()?.picked !== picked) return;
      if (fresh.kind === "missing") {
        // Deleted, or the caller is out of the group: the plan read again says which.
        linker.drop(picked);
        setError(LINK_MESSAGES.missing);
        return void load();
      }
      if (fresh.kind === "gone") return void load();
      if (fresh.kind === "failed") return setError(fresh.message);
      linker.update(fresh.value);
      const now = onScreen.current;
      if (now === null) return;
      const checked = linkReview(now, potFunds(now), fresh.value, money);
      if ("error" in checked) return setError(checked.error);
      setAction(checked);
    } finally {
      if (alive.current) setChecking(false);
    }
  };

  const beginClaim = (kind: ClaimKind) => {
    if (!ctx || actionBusy() || claimBusy() || finaliseBusy()) return;
    manage.reset();
    setSaved(null);
    setAction(null);
    setDraft(null);
    setBack(null);
    setFixing(null);
    linker.close();
    setTotal(null);
    setFinalise(null);
    const checked = claimReview(ctx, kind);
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setClaim(checked);
  };

  const settleClaim = (result: ClaimOutcome) => {
    setClaimPending(claimer?.pending != null);
    switch (result.kind) {
      case "done":
        // Saved by the ledger's word: the bill's details are read again for what it says now, never filled in here.
        setClaim(null);
        setSaved(`Saved: ${result.review.heading}.`);
        return void load();
      case "gone":
        return goneNow();
      case "uncertain":
        // Only the very one sent can go again, shown exactly as it was kept.
        if (claimer?.pending) setClaim(claimer.pending);
        return setError(result.message);
      case "offline":
        return setError(result.message);
      case "stale":
      case "refused":
      case "unconfirmed":
        setClaim(null);
        setError(result.message);
        return void load();
      case "closed":
        return;
    }
  };

  const confirmClaim = async () => {
    if (!ctx || !claim || !claimer || claimSending || claimer.sending || actionBusy() || finaliseBusy()) return;
    setError(null);
    if (!claimer.pending) {
      // A new claim change: only against the bill as it's on screen, with a connection.
      if (!online) return setError(CLAIM_MESSAGES.offline);
      if (claimStale(claim, ctx)) return settleClaim({ kind: "stale", message: CLAIM_MESSAGES.stale });
    }
    setClaimSending(true);
    try {
      const result = await (claimer.pending ? claimer.retry() : claimer.submit(claim));
      if (alive.current) settleClaim(result);
    } finally {
      if (alive.current) setClaimSending(false);
    }
  };

  const beginFinalise = () => {
    if (!ctx || actionBusy() || claimBusy() || finaliseBusy()) return;
    manage.reset();
    setSaved(null);
    setError(null);
    setAction(null);
    setDraft(null);
    setBack(null);
    setFixing(null);
    linker.close();
    setClaim(null);
    setFinalise(null);
    setTotal("");
  };

  const changeTotal = (text: string) => {
    setError(null);
    setFinalise(null);
    setTotal(text);
  };

  const toFinaliseReview = () => {
    if (!ctx || total === null || actionBusy() || claimBusy() || finaliseBusy()) return;
    const checked = finaliseReview(ctx, total, money);
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setFinalise(checked);
  };

  const settleFinalise = (result: FinaliseOutcome) => {
    setFinalisePending(finaliser?.pending != null);
    switch (result.kind) {
      case "done":
        // Saved by the ledger's word: the bill's details are read again for what it says now, never filled in here.
        setFinalise(null);
        setTotal(null);
        setSaved(`Saved: ${result.review.heading}.`);
        return void load();
      case "gone":
        return goneNow();
      case "uncertain":
        // Only the very one sent can go again, shown exactly as it was kept, with no total left to change.
        setTotal(null);
        if (finaliser?.pending) setFinalise(finaliser.pending);
        return setError(result.message);
      case "offline":
        return setError(result.message);
      case "unconfirmed":
        setTotal(null);
        setFinalise(null);
        setError(result.message);
        return void load();
      case "stale":
      case "refused":
        // Back to the total as typed, against the bill read again.
        setFinalise(null);
        setError(result.message);
        return void load();
      case "closed":
        return;
    }
  };

  const confirmFinalise = async () => {
    if (!ctx || !finalise || !finaliser || finaliseSending || finaliser.sending || actionBusy() || claimBusy()) return;
    setError(null);
    if (!finaliser.pending) {
      // A new total: only against the bill as it's on screen, with a connection.
      if (!online) return setError(FINALISE_MESSAGES.offline);
      if (finaliseStale(finalise, ctx)) return settleFinalise({ kind: "stale", message: FINALISE_MESSAGES.stale });
    }
    setFinaliseSending(true);
    try {
      const result = await (finaliser.pending ? finaliser.retry() : finaliser.submit(finalise));
      if (alive.current) settleFinalise(result);
    } finally {
      if (alive.current) setFinaliseSending(false);
    }
  };

  // Any change to the form drops a review made from it: only what's on screen can be confirmed.
  const change = (next: Partial<ActionDraft>) => {
    setError(null);
    setAction(null);
    setDraft((d) => (d ? { ...d, ...next } : d));
  };

  const setShares = (memberId: string, text: string) => {
    setError(null);
    setAction(null);
    setDraft((d) => (d ? { ...d, shares: { ...d.shares, [memberId]: text } } : d));
  };

  const toReview = () => {
    if (!ctx || !draft || submitter?.pending || claimBusy() || finaliseBusy()) return; // with one waiting, only that one goes
    const checked = review(ctx, draft, money, localDay(new Date()));
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setAction(checked);
  };

  const changeBack = (next: Partial<ReturnDraft>) => {
    setError(null);
    setAction(null);
    setBack((d) => (d ? { ...d, ...next } : d));
  };

  const toReturnReview = () => {
    if (!ctx || !back || submitter?.pending || claimBusy() || finaliseBusy()) return;
    // Against what the pot's history says each person has, as read with the figures on screen.
    const checked = returnReview(ctx, potFunds(ctx), back, money, localDay(new Date()));
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setAction(checked);
  };

  const pickFix = (entryId: string) => {
    setError(null);
    setAction(null);
    setFixing((f) => (f ? { entryId } : f));
  };

  const toFixReview = () => {
    if (!ctx || !fixing || submitter?.pending || claimBusy() || finaliseBusy()) return;
    // Against the pot's history as read with the figures on screen: what depends on the entry is checked here, and again by the ledger.
    const checked = correctionReview(ctx, potFunds(ctx), fixing.entryId, money);
    if ("error" in checked) return setError(checked.error);
    setError(null);
    setAction(checked);
  };

  const settle = (result: ActionOutcome) => {
    setPending(submitter?.pending != null);
    switch (result.kind) {
      case "done":
        show(result.detail); // the ledger's figures straight away
        setAction(null);
        setDraft(null);
        setBack(null);
        setFixing(null);
        linker.close();
        setSaved(`Saved: ${result.review.heading}.`);
        return;
      case "gone":
        return goneNow();
      case "uncertain":
        // Only the very one sent can go again: shown exactly as it was kept, with no form left to change.
        setDraft(null);
        setBack(null);
        setFixing(null);
        linker.close();
        if (submitter?.pending) setAction(submitter.pending);
        return setError(result.message);
      case "offline":
        return setError(result.message);
      case "stale":
        setAction(null);
        setError(result.message);
        return void load();
      case "refused":
        setAction(null);
        setError(result.message);
        // A reversal the ledger refused has something depending on it that the screen didn't know of: the history is read again.
        if (action?.request.kind === "reverse") void load();
        // A purchase the ledger wouldn't link (counted elsewhere, or changed): it isn't offered again, and both are read again.
        if (action?.purchase) {
          linker.refuse(action.purchase.id);
          linker.refresh();
          void load();
        }
        return;
      case "closed":
        return;
    }
  };

  const confirm = async () => {
    if (!ctx || !action || !submitter || sending || submitter.sending || claimBusy() || finaliseBusy()) return;
    setError(null);
    if (!submitter.pending) {
      // A new action: only against the plan as it's on screen, with a connection.
      if (!online) return setError(MESSAGES.offline);
      // A split also names who pays what, and money given back who gets it: the people on screen must still be those it names.
      if (stale(action, ctx.version) || splitStale(action, ctx.members) || recipientStale(action, ctx.members)) {
        return settle({ kind: "stale", message: MESSAGES.stale });
      }
    }
    setSending(true);
    try {
      if (!submitter.pending && action.purchase) {
        // A new link: the purchase read again first, so only the very one confirmed goes. One waiting goes again as it was.
        const problem = purchaseCheck(action, await readPurchase(ledger, groupId, action.purchase.id));
        if (!alive.current) return;
        if (problem !== null) {
          setError(problem.message);
          if (problem.kind === "failed") return; // nothing sent: the same review can be confirmed again
          setAction(null);
          if (problem.kind === "missing") linker.drop(action.purchase.id);
          linker.refresh();
          return void load();
        }
        // The plan moved on while it was read: confirmed again against the new figures.
        if (stale(action, shown.current)) return settle({ kind: "stale", message: MESSAGES.stale });
      }
      const result = await (submitter.pending ? submitter.retry() : submitter.submit(action));
      if (alive.current) settle(result);
    } finally {
      if (alive.current) setSending(false);
    }
  };

  if (gone) {
    return (
      <Screen>
        <View style={styles.center} accessibilityRole="alert">
          <Text style={styles.muted}>{MESSAGES.gone}</Text>
        </View>
      </Screen>
    );
  }

  if (!ctx) {
    return (
      <Screen>
        {loadError ? (
          <View style={styles.center}>
            <ErrorBanner message={loadError} />
            <Button title="Try again" variant="secondary" onPress={() => void load()} />
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator accessibilityLabel="Loading the plan" />
          </View>
        )}
      </Screen>
    );
  }

  const view = detailView(ctx, money, localDay(new Date()));
  const mood = budgetMood(ctx.plan);
  const potView = potPeople(ctx, money);
  const billView = billPayments(ctx, money);
  const funds = potFunds(ctx);
  const outs = returnsFor(ctx, funds);
  const outsWithheld = returnsWithheld(ctx, funds);
  const fixes = correctionsFor(ctx, funds, money);
  const fixesWithheld = correctionsWithheld(ctx, funds);
  const linkable = linkScope(ctx, funds);
  const linkHeld = linkWithheld(ctx, funds);
  // What's read so far, checked against the plan on screen now: a pick it no longer allows isn't offered.
  const linkList = linker.state ? purchaseList(ctx, funds, linker.state.purchases, linker.state.refused, money) : null;
  const can = actionsFor(ctx);
  const waiting = submitter?.pending ?? null;
  const claimable = claimFor(ctx);
  const claimWaiting = claimer?.pending ?? null;
  const finalisable = finaliseFor(ctx);
  const finaliseWaiting = finaliser?.pending ?? null;
  // Any write out or waiting holds every other one back.
  const held = waiting !== null || claimWaiting !== null || finaliseWaiting !== null || sending || checking || claimSending || finaliseSending || manage.busy;
  const preview = draft ? sharePreview(ctx, draft, money) : null;
  const entries = new Map(ctx.activity.map((e) => [e.id, e]));
  const handOver = onEdit ? editorFor(manageContext(ctx, ctx.coordinatorId), ctx.activity) : [];
  // A button's title wraps between words, but a figure in it would split unless it fits whole inside the button's own
  // border and padding: past that, the figure is the one above it in the review, and the button's name still says it all.
  const finaliseIntro = total !== null && finalisable
    ? `The estimate was ${money.format(ctx.plan.targetMinor!, ctx.currency)} and ${money.format(ctx.plan.usedMinor, ctx.currency)} is paid so far. Enter the bill's actual total: at least what's paid.`
    : "";
  const confirmTitle = (amountText: string) =>
    setWidth(amountText, font.base) * room.scale <= room.width - 2 * (space.lg + 1) ? `Confirm ${amountText}` : "Confirm";

  return (
    <Screen onRefresh={pull.onRefresh} refreshing={pull.refreshing}>
      <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
      <View style={styles.kindRow}>
        {/* Its kind's mark, as on the feed, with a budget's Kitty over its tin at 90% spent or over: a picture of the ledger's figures. */}
        <View style={styles.mark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <PlanMark kind={view.kind} size={20} color={c.brand700} />
          {mood && <BudgetPeek mood={mood} />}
        </View>
        <Text style={[styles.small, styles.grow]}>{[KIND_NAMES[view.kind], groupName].filter(Boolean).join(" · ")}</Text>
      </View>
      {loadError && <ErrorBanner message={loadError} />}

      <View style={styles.card} accessible accessibilityLabel={view.label} onLayout={onLayout}>
        <Text style={styles.small}>{view.status}</Text>
        <Text style={styles.amount} {...fit(view.headline.amount, font.xl, room)}>{view.headline.amount}</Text>
        <Text style={styles.body} {...fit(view.headline.note, font.base, room)}>{view.headline.note}</Text>
        {view.progress && <PotBar fraction={view.progress.fraction} pencil={null} timing={null} />}
      </View>

      <View style={styles.card}>
        {view.facts.map((f, i) => (
          <FactRow key={f.label} label={f.label} value={f.value} room={room} line={i > 0} />
        ))}
      </View>
      {view.notes.map((n) => (
        <Text key={n} style={styles.small} {...fit(n, font.sm, room)}>{n}</Text>
      ))}
      {finaliseWithheld(ctx) && <Text style={styles.small}>{FINALISE_MESSAGES.monthly}</Text>}

      {potView && <PotPeople view={potView} room={room} />}
      {billView && <BillPayments view={billView} room={room} />}

      {onPeople && (
        <PlanPeople
          groupName={group.current?.name.trim() || groupName || "this group"}
          names={ctx.members.map((m) => m.name)}
          online={online}
          onOpen={onPeople}
        />
      )}

      {(can.length > 0 || outs.length > 0 || outsWithheld || fixes.length > 0 || fixesWithheld || linkable !== null || linkHeld || claimable !== null || finalisable || waiting !== null ||
        claimWaiting !== null || finaliseWaiting !== null || saved !== null) && (
        <Card>
          {saved && <Text style={styles.body} accessibilityLiveRegion="polite" {...fit(saved, font.base, room)}>{saved}</Text>}
          {claim ? (
            <>
              <Text accessibilityRole="header" style={styles.heading}>Check before saving</Text>
              <View accessible accessibilityLabel={claim.summary} style={styles.field}>
                <Text style={styles.body}>{claim.heading}</Text>
                {claim.consequences.map((c, i) => <Text key={i} style={styles.body} {...fit(c, font.base, room)}>{c}</Text>)}
              </View>
              <ErrorBanner message={error} />
              {claimPending ? (
                <>
                  <Button title="Send it again" accessibilityLabel="Send the same again" onPress={() => void confirmClaim()} busy={claimSending} />
                  <Button title="Close" variant="secondary" onPress={() => setClaim(null)} disabled={claimSending} />
                </>
              ) : (
                <>
                  <Button title="Confirm" accessibilityLabel={`Confirm: ${claim.heading}`} onPress={() => void confirmClaim()} busy={claimSending} />
                  <Button title="Back" variant="secondary" onPress={() => setClaim(null)} disabled={claimSending} />
                </>
              )}
            </>
          ) : finalise ? (
            <>
              <Text accessibilityRole="header" style={styles.heading}>Check before saving</Text>
              <View accessible accessibilityLabel={finalise.summary} style={styles.field}>
                <Text style={styles.amount} {...fit(finalise.totalText, font.xl, room)}>{finalise.totalText}</Text>
                <Text style={styles.small}>{finalise.currency}</Text>
                <Text style={styles.body} {...fit(finalise.heading, font.base, room)}>{finalise.heading}</Text>
                {finalise.figures.map((f) => <Text key={f} style={styles.body} {...fit(f, font.base, room)}>{f}</Text>)}
                {finalise.consequences.map((c, i) => <Text key={i} style={styles.body} {...fit(c, font.base, room)}>{c}</Text>)}
              </View>
              <ErrorBanner message={error} />
              {finalisePending ? (
                <>
                  <Button title="Send it again" accessibilityLabel="Send the same again" onPress={() => void confirmFinalise()} busy={finaliseSending} />
                  <Button title="Close" variant="secondary" onPress={() => setFinalise(null)} disabled={finaliseSending} />
                </>
              ) : (
                <>
                  <Button title={confirmTitle(finalise.totalText)} accessibilityLabel={`Confirm: ${finalise.heading}`} onPress={() => void confirmFinalise()} busy={finaliseSending} />
                  <Button title="Back" variant="secondary" onPress={() => setFinalise(null)} disabled={finaliseSending} />
                </>
              )}
            </>
          ) : action ? (
            <>
              <Text accessibilityRole="header" style={styles.heading}>Check before saving</Text>
              <View accessible accessibilityLabel={action.summary} style={styles.field}>
                <Text style={styles.amount} {...fit(action.amountText, font.xl, room)}>{action.amountText}</Text>
                <Text style={styles.small}>{action.currency}</Text>
                <Text style={styles.body} {...fit(action.heading, font.base, room)}>{action.heading}</Text>
                {action.consequences.map((c, i) => <Text key={i} style={styles.body} {...fit(c, font.base, room)}>{c}</Text>)}
                {action.shares?.map((l) => <Text key={l.id} style={styles.small} {...fit(shareLine(l), font.sm, room)}>{shareLine(l)}</Text>)}
              </View>
              <ErrorBanner message={error} />
              {pending ? (
                <>
                  <Button title="Send it again" accessibilityLabel="Send the same again" onPress={() => void confirm()} busy={sending} />
                  <Button title="Close" variant="secondary" onPress={() => setAction(null)} disabled={sending} />
                </>
              ) : (
                <>
                  <Button
                    title={action.request.kind === "reverse" ? "Confirm the reversal" : confirmTitle(action.amountText)}
                    accessibilityLabel={`Confirm: ${action.heading}`}
                    onPress={() => void confirm()}
                    busy={sending}
                  />
                  <Button title="Back" variant="secondary" onPress={() => setAction(null)} disabled={sending} />
                </>
              )}
            </>
          ) : draft ? (
            <>
              <Text accessibilityRole="header" style={styles.heading}>{ACTION_NAMES[draft.kind]}</Text>
              <View style={styles.field}>
                <Text style={styles.small}>{`${AMOUNT_LABELS[draft.kind]} (${ctx.currency})`}</Text>
                <AmountInput label={AMOUNT_LABELS[draft.kind]} currency={ctx.currency} value={draft.amount} onChange={(amount) => change({ amount })} style={styles.input} />
              </View>
              {draft.kind === "pay" && (
                <Chips label="Who is it for?" options={paidAsOptions(ctx)} value={draft.paidAs} onChange={(paidAs) => change({ paidAs })} render={(o) => paidAsName(ctx, o)} />
              )}
              {draft.kind === "pay" && draft.paidAs === "split" && ctx.household && (
                <View style={styles.field}>
                  <Text style={styles.small}>{`Give each person a whole number of shares, up to ${MAX_SHARES}. Everyone starts with 1.`}</Text>
                  {ctx.members.map((m) => (
                    <TextField
                      key={m.id}
                      label={`Shares for ${m.name}`}
                      value={sharesText(draft, m.id)}
                      onChangeText={(text) => setShares(m.id, text)}
                      keyboardType="number-pad"
                      maxLength={4}
                    />
                  ))}
                  {preview && (
                    <View accessible accessibilityLabel={`Each person's part: ${preview.map(shareLine).join(". ")}.`}>
                      {preview.map((l) => <Text key={l.id} style={styles.small} {...fit(shareLine(l), font.sm, room)}>{shareLine(l)}</Text>)}
                    </View>
                  )}
                </View>
              )}
              <ErrorBanner message={error} />
              <Button title="Review" onPress={toReview} />
              <Button title="Cancel" variant="secondary" onPress={() => { setDraft(null); setError(null); }} />
            </>
          ) : linker.state !== null && linkList !== null ? (
            <LinkedPurchase
              kind={linkList.scope.kind}
              state={linker.state}
              list={linkList}
              error={error}
              checking={checking}
              onPick={pickLink}
              onMore={linker.more}
              onRetry={linker.refresh}
              onReview={() => void toLinkReview()}
              onCancel={() => { linker.close(); setError(null); }}
            />
          ) : back !== null && outs.includes(back.kind) ? (
            <PotReturns
              form={returnForm(ctx, funds, back, money)}
              draft={back}
              currency={ctx.currency}
              error={error}
              room={room}
              onChange={changeBack}
              onReview={toReturnReview}
              onCancel={() => { setBack(null); setError(null); }}
            />
          ) : fixing !== null && fixes.length > 0 ? (
            <PotCorrections
              corrections={fixes}
              entryId={fixing.entryId}
              error={error}
              room={room}
              onPick={pickFix}
              onReview={toFixReview}
              onCancel={() => { setFixing(null); setError(null); }}
            />
          ) : total !== null && finalisable ? (
            <>
              <Text accessibilityRole="header" style={styles.heading}>{FINALISE_NAME}</Text>
              {finaliseScope(ctx) && <Text style={styles.body}>{finaliseScope(ctx)}</Text>}
              <Text style={styles.small} {...fit(finaliseIntro, font.sm, room)}>{finaliseIntro}</Text>
              <View style={styles.field}>
                <Text style={styles.small}>{`Final total (${ctx.currency})`}</Text>
                <AmountInput label="Final total" currency={ctx.currency} value={total} onChange={changeTotal} style={styles.input} />
              </View>
              <ErrorBanner message={error} />
              <Button title="Review" accessibilityLabel="Review the total" onPress={toFinaliseReview} />
              <Button title="Cancel" variant="secondary" onPress={() => { setTotal(null); setError(null); }} />
            </>
          ) : (
            <>
              <ErrorBanner message={error} />
              {can.map((k) => (
                <Button
                  key={k}
                  title={ACTION_NAMES[k]}
                  onPress={() => begin(k)}
                  disabled={!online || waiting !== null || claimWaiting !== null || claimSending || finaliseWaiting !== null || finaliseSending || manage.busy}
                />
              ))}
              {outs.map((k) => (
                <Button key={k} title={RETURN_NAMES[k]} variant="secondary" onPress={() => beginReturn(k)} disabled={!online || held} />
              ))}
              {outsWithheld && <Text style={styles.small}>{RETURN_MESSAGES.withheld}</Text>}
              {fixes.length > 0 && <Button title={CORRECTION_NAME} variant="secondary" onPress={beginFix} disabled={!online || held} />}
              {fixesWithheld && <Text style={styles.small}>{CORRECTION_MESSAGES.withheld}</Text>}
              {linkable !== null && <Button title={LINK_NAMES[linkable.kind]} variant="secondary" onPress={beginLink} disabled={!online || held} />}
              {linkHeld && <Text style={styles.small}>{LINK_MESSAGES.withheld}</Text>}
              {claimable !== null && (
                <Button title={CLAIM_NAMES[claimable]} variant="secondary" onPress={() => beginClaim(claimable)} disabled={!online || held} />
              )}
              {finalisable && <Button title={FINALISE_NAME} variant="secondary" onPress={beginFinalise} disabled={!online || held} />}
              {waiting !== null && (
                <>
                  <Text style={styles.small}>Your last one is waiting for an answer.</Text>
                  <Button title="Check it" accessibilityLabel="Check the one waiting for an answer" variant="secondary" onPress={() => setAction(waiting)} />
                </>
              )}
              {claimWaiting !== null && (
                <>
                  <Text style={styles.small}>Your claim change is waiting for an answer.</Text>
                  <Button title="Check it" accessibilityLabel="Check the claim change waiting for an answer" variant="secondary" onPress={() => setClaim(claimWaiting)} />
                </>
              )}
              {finaliseWaiting !== null && (
                <>
                  <Text style={styles.small}>Your total is waiting for an answer.</Text>
                  <Button title="Check it" accessibilityLabel="Check the total waiting for an answer" variant="secondary" onPress={() => setFinalise(finaliseWaiting)} />
                </>
              )}
              {!online && (can.length > 0 || outs.length > 0 || fixes.length > 0 || linkable !== null || waiting !== null) &&<Text style={styles.small}>{MESSAGES.offline}</Text>}
              {!online && (claimable !== null || claimWaiting !== null) && <Text style={styles.small}>{CLAIM_MESSAGES.offline}</Text>}
              {!online && (finalisable || finaliseWaiting !== null) && <Text style={styles.small}>{FINALISE_MESSAGES.offline}</Text>}
            </>
          )}
        </Card>
      )}

      <PlanManagement manage={manage} />

      {handOver.length > 0 && (
        <Card>
          {handOver.map((a) => (
            <Button
              key={a}
              title={EDITOR_NAMES[a]}
              variant="secondary"
              accessibilityLabel={`${EDITOR_NAMES[a]}. ${EDITOR_HINTS[a]}`}
              onPress={() => onEdit?.(a, ctx.month)}
              disabled={!online || held}
            />
          ))}
          {!online && <Text style={styles.small}>{MESSAGES.offline}</Text>}
        </Card>
      )}

      {view.kind === "bill" && (
        <Card>
          <Text accessibilityRole="header" style={styles.heading}>Documents</Text>
          <BillInvoices groupId={groupId} plan={ctx.plan} />
        </Card>
      )}

      <Card>
        <Text accessibilityRole="header" style={styles.heading}>History</Text>
        {view.history.length === 0 ? (
          <Text style={styles.small}>Nothing recorded yet.</Text>
        ) : (
          view.history.map((h) => (
            <View key={h.id} style={styles.field}>
              <View style={styles.entry} accessible accessibilityLabel={h.label}>
                <Text style={[styles.body, h.reversed && styles.reversed]} {...fit(h.text, font.base, room)}>{h.text}</Text>
                <Text style={styles.small}>{[h.date, h.reversed ? "Reversed" : null].filter(Boolean).join(" · ")}</Text>
              </View>
              {/* Its proof beside it, not inside it, so each button is reached on its own. */}
              {entries.has(h.id) && <EntryProof groupId={groupId} planId={ctx.plan.id} meId={ctx.meId} entry={entries.get(h.id)!} about={h.label} />}
            </View>
          ))
        )}
      </Card>
    </Screen>
  );
}

const useStyles = makeStyles((c) => ({
  center: { gap: space.md, paddingVertical: space.xxl, alignItems: "stretch", justifyContent: "center" },
  title: { fontSize: font.xl, fontWeight: "700", color: c.text },
  kindRow: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingTop: space.sm },
  mark: { width: 34, height: 34, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.brand50 },
  grow: { flex: 1 },
  heading: { fontSize: font.lg, fontWeight: "700", color: c.text },
  // Even digits, so a figure that changes doesn't shift.
  amount: { fontSize: font.xl, fontWeight: "700", color: c.text, fontVariant: ["tabular-nums"] },
  muted: { color: c.muted, fontSize: font.base, textAlign: "center" },
  body: { fontSize: font.base, color: c.text },
  small: { fontSize: font.sm, color: c.muted },
  card: { backgroundColor: c.card, borderRadius: radius.card, borderWidth: 1, borderColor: c.border, padding: space.lg, gap: space.xs },
  field: { gap: space.xs },
  entry: { gap: 2, paddingVertical: space.xs },
  reversed: { textDecorationLine: "line-through", color: c.muted },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: c.fieldBorder,
    borderRadius: radius.field,
    paddingHorizontal: space.md,
    fontSize: font.base,
    color: c.text,
    backgroundColor: c.card,
  },
}));
