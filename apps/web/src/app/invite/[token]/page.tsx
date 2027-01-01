import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getAccessToken } from "@/auth/token";
import { InviteHandoff, onAndroid } from "@/components/Companion";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PlainPage } from "@/components/frame/PlainPage";
import { fullWeb, sharedLink } from "@/lib/companion";
import { getLedger, problemCode } from "@/lib/ledger";
import { acceptInvite } from "../../groups/actions";

/** The companion site's address for an invite is the invite: no other site hears it, and no search engine keeps it. */
export function generateMetadata(): Metadata {
  return fullWeb() ? {} : { title: "You're invited — Kitty", referrer: "no-referrer", robots: { index: false, follow: false } };
}

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string; app?: string }>;
}) {
  const { token } = await params;
  const { error: actionError, app } = await searchParams;
  if (!fullWeb()) {
    const path = sharedLink(`/invite/${token}`);
    if (!path) notFound();
    return <InviteHandoff path={path} android={await onAndroid()} missing={app === "missing"} />;
  }
  if (!(await getAccessToken())) redirect(`/?next=${encodeURIComponent(`/invite/${token}`)}`);

  const ledger = await getLedger();
  const { data: invite, error } = await ledger.GET("/invites/{token}", { params: { path: { token } } });
  const code = actionError ?? (error ? problemCode(error) : undefined);

  return (
    <PlainPage>
      <section className="card space-y-4 text-center">
        {invite ? (
          <>
            <p className="text-sm uppercase tracking-wide text-stone-500">You&apos;re invited to</p>
            <h1 className="text-2xl font-bold">{invite.groupName}</h1>
            {invite.placeholderName && (
              <p className="text-stone-600 dark:text-stone-400">
                You&apos;ll take over the spot named <strong>{invite.placeholderName}</strong>, with everything already
                recorded for them.
              </p>
            )}
            <ErrorBanner code={code} />
            <p className="text-sm text-(--muted)">Members can see the full shared history, including earlier purchases and contributions. Personal bills and income stay private.</p>
            <form action={acceptInvite}>
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
              <button className="btn-primary w-full">Join group</button>
            </form>
          </>
        ) : (
          <ErrorBanner code={code ?? "not_found"} />
        )}
      </section>
    </PlainPage>
  );
}
