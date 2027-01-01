import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { errorMessage, isPlainDraft, PLAN_DRAFT_MESSAGES, planDraftKind } from "@kitty/core";
import { getAccessToken } from "@/auth/token";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PlainPage } from "@/components/frame/PlainPage";
import { PlainEntry } from "@/components/PlainEntry";
import { getDraft } from "@/lib/ai";
import { fullWeb } from "@/lib/companion";

/** Draft ids are random URL-safe text (see the ai service's drafts.py). */
const DRAFT_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** As for an invite: the companion site's address for a draft goes to no other site, and into no search engine. */
export function generateMetadata(): Metadata {
  return fullWeb() ? {} : { title: "Your draft — Kitty", referrer: "no-referrer", robots: { index: false, follow: false } };
}

/**
 * The link an AI assistant (ChatGPT, Claude: MCP) gives with a draft it prepared. Kitty shows its usual card, filled
 * in; nothing is saved or sent until the person taps Save or Send here (a plan: Check, then Confirm). Only the person it
 * was made for can open it. Opening it never writes anything.
 */
export default async function DraftLinkPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ app?: string }> }) {
  const { id } = await params;
  if (!DRAFT_ID.test(id)) notFound();
  if (!(await getAccessToken())) {
    if (fullWeb()) redirect(`/?next=${encodeURIComponent(`/d/${id}`)}`);
    const { DraftHandoff, onAndroid } = await import("@/components/Companion");
    return <DraftHandoff path={`/d/${id}`} android={await onAndroid()} missing={(await searchParams)?.app === "missing"} />;
  }

  const result = await getDraft(id);
  // A reply that isn't a card, or a planning card that fails its checks, opens nothing: no card, no details from it.
  const usable = result.draft !== undefined && isPlainDraft(result.draft) && planDraftKind(result.draft) !== "invalid";
  if (!result.draft || !usable) {
    return (
      <PlainPage title="Couldn't open this draft">
        {result.draft ? (
          <p role="alert">{PLAN_DRAFT_MESSAGES.invalid}</p>
        ) : result.error === "draft_gone" ? (
          <p>{errorMessage("draft_gone")}</p>
        ) : (
          <ErrorBanner code={result.error} />
        )}
        <Link href="/groups" className="btn-secondary inline-block">
          Your groups
        </Link>
      </PlainPage>
    );
  }

  return (
    <PlainPage title="Check and save" back="/groups">
      <p className="text-sm text-stone-600 dark:text-stone-400">
        {planDraftKind(result.draft) === "plan"
          ? "Your AI assistant prepared this. Nothing is saved until you check it and tap Confirm."
          : "Your AI assistant prepared this. Nothing is saved until you tap Save."}
      </p>
      <PlainEntry groupId={result.draft.groupId ?? undefined} initial={{ draft: result.draft, draftId: id }} />
    </PlainPage>
  );
}
