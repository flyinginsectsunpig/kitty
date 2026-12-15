import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { errorMessage } from "@kitty/core";
import { getAccessToken } from "@/auth/token";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PlainPage } from "@/components/frame/PlainPage";
import { PlainEntry } from "@/components/PlainEntry";
import { getDraft } from "@/lib/ai";

/** Draft ids are random URL-safe text (see the ai service's drafts.py). */
const DRAFT_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * The link an AI assistant (ChatGPT, Claude: MCP) gives with a draft it prepared. Kitty shows its usual card, filled
 * in; nothing is saved or sent until the person taps Save or Send here. Only the person it was made for can open it.
 */
export default async function DraftLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!DRAFT_ID.test(id)) notFound();
  if (!(await getAccessToken())) redirect(`/?next=${encodeURIComponent(`/d/${id}`)}`);

  const result = await getDraft(id);
  if (!result.draft) {
    return (
      <PlainPage title="Couldn't open this draft">
        {result.error === "draft_gone" ? <p>{errorMessage("draft_gone")}</p> : <ErrorBanner code={result.error} />}
        <Link href="/groups" className="btn-secondary inline-block">
          Your groups
        </Link>
      </PlainPage>
    );
  }

  return (
    <PlainPage title="Check and save" back="/groups">
      <p className="text-sm text-stone-600 dark:text-stone-400">
        Your AI assistant prepared this. Nothing is saved until you tap Save.
      </p>
      <PlainEntry groupId={result.draft.groupId ?? undefined} initial={{ draft: result.draft, draftId: id }} />
    </PlainPage>
  );
}
