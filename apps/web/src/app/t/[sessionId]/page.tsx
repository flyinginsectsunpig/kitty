import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { signOutEverywhere } from "@/auth/sign-out";
import { CompanionPage } from "@/components/Companion";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PlainPage } from "@/components/frame/PlainPage";
import { ClaimTable } from "@/components/table/ClaimTable";
import { isUuid } from "@kitty/core";
import { fullWeb, tablePath } from "@/lib/companion";
import { hubUrl, loadTable } from "@/lib/table";
import { currentUser } from "@/lib/user";
import { joinTable, signInAtTable } from "./actions";

/** The QR link. Members of the group claim as themselves; anyone else can join as a guest with just a name. */
export default async function TablePage({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ g?: string; error?: string }>;
}) {
  const { sessionId } = await params;
  const { g, error } = await searchParams;
  if (!isUuid(sessionId)) notFound();
  const groupId = isUuid(g) ? g : null;

  const table = await loadTable(sessionId, groupId);
  if (table.status === "ok") {
    // Guests skip the member attempt on later refreshes; members keep the group id so they stay themselves.
    const member = !fullWeb() && table.access === "member" ? await currentUser() : null;
    return (
      <Frame title={table.session.title} footer={false}>
        {member && <SignedIn>Claiming as {member.name}.</SignedIn>}
        <ClaimTable initial={table.session} groupId={table.access === "member" ? groupId : null} hubUrl={hubUrl()} />
      </Frame>
    );
  }

  if (table.status === "closed") {
    return (
      <Frame title="This bill is closed">
        <p className="card text-sm text-stone-600 dark:text-stone-400">
          The host has finished with it. If you still owe something, they&apos;ll let you know.
        </p>
      </Frame>
    );
  }

  return (
    <Frame title="Join the table">
      <p className="text-stone-600 dark:text-stone-400">Tap what you had and see your share. No account needed.</p>
      <ErrorBanner code={error} />
      <form action={joinTable} className="card space-y-3">
        <input type="hidden" name="sessionId" value={sessionId} />
        <input type="hidden" name="groupId" value={groupId ?? ""} />
        <label htmlFor="displayName" className="label">Your name</label>
        <input id="displayName" name="displayName" required maxLength={40} autoComplete="given-name" className="field" />
        <button className="btn-primary w-full text-base">Join as a guest</button>
      </form>
      {fullWeb() ? (
        <p className="text-center text-sm text-stone-500">
          In this group already?{" "}
          <Link href={`/?next=${encodeURIComponent(tablePath(sessionId, groupId))}`} className="font-medium text-brand-600 underline">Sign in</Link>
        </p>
      ) : (
        groupId && <MemberSignIn sessionId={sessionId} groupId={groupId} />
      )}
    </Frame>
  );
}

/** The old website's frame, or the companion site's, which has no account menu. */
function Frame({ title, footer, children }: { title: string; footer?: boolean; children: ReactNode }) {
  return fullWeb() ? <PlainPage title={title}>{children}</PlainPage> : <CompanionPage title={title} footer={footer}>{children}</CompanionPage>;
}

/** Who's signed in on this phone, and the way out, which the account menu would have. */
function SignedIn({ children }: { children: ReactNode }) {
  return (
    <form action={signOutEverywhere} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-(--muted)">
      <p>{children}</p>
      <button className="min-h-11 px-1 font-semibold text-(--link) underline underline-offset-4">Sign out</button>
    </form>
  );
}

/** For the group's own members, who can claim as themselves. Someone signed in who gets here isn't one, or not to this bill. */
async function MemberSignIn({ sessionId, groupId }: { sessionId: string; groupId: string }) {
  const user = await currentUser();
  if (user) return <SignedIn>{user.name} can&apos;t open this bill as a member of its group. You can still join as a guest.</SignedIn>;
  return (
    <form action={signInAtTable} className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-(--muted)">
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="groupId" value={groupId} />
      <p>In this group already?</p>
      <button className="min-h-11 px-1 font-semibold text-(--link) underline underline-offset-4">Sign in</button>
    </form>
  );
}
