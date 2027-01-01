import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CompanionPage } from "@/components/Companion";
import { fullWeb, sharedLink } from "@/lib/companion";
import { signInAtTable } from "../t/[sessionId]/actions";

export const metadata: Metadata = { title: "Sign in — Kitty", robots: { index: false, follow: false } };

/** The table Auth.js was signing someone in for: it keeps where they were going in a cookie of its own. */
async function tableBefore(): Promise<{ path: string; sessionId: string; groupId: string } | null> {
  const jar = await cookies();
  const kept = (jar.get("__Secure-authjs.callback-url") ?? jar.get("authjs.callback-url"))?.value;
  if (!kept || !URL.canParse(kept, "https://kitty.invalid")) return null;
  const { pathname, search } = new URL(kept, "https://kitty.invalid");
  const path = sharedLink(pathname + search);
  if (!path?.startsWith("/t/")) return null;
  const table = new URL(path, "https://kitty.invalid");
  return { path, sessionId: table.pathname.split("/")[2]!, groupId: table.searchParams.get("g") ?? "" };
}

/** Where a sign-in that didn't work out comes back to. Only a table asks for one here; everything else signs in in the app. */
export default async function SignInPage() {
  if (fullWeb()) redirect("/");
  const table = await tableBefore();

  return (
    <CompanionPage title="You're not signed in">
      <section className="panel space-y-4 p-6">
        <p role="status">Signing in didn&apos;t finish, so nothing has changed.</p>
        {table ? (
          <>
            {table.groupId && (
              <form action={signInAtTable}>
                <input type="hidden" name="sessionId" value={table.sessionId} />
                <input type="hidden" name="groupId" value={table.groupId} />
                <button className="go w-full">Try again</button>
              </form>
            )}
            {/* A whole new page load, so the table is asked for afresh. */}
            <a href={table.path} className="quiet w-full">Back to the table</a>
            <p className="text-sm text-(--muted)">You can also join the table as a guest, with just your name.</p>
          </>
        ) : (
          <p>If you were joining a table, scan its QR code again. For your groups, sign in to the Kitty app.</p>
        )}
      </section>
    </CompanionPage>
  );
}
