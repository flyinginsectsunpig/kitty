import Link from "next/link";
import { Halves } from "@/components/frame/Halves";
import { fullWeb } from "@/lib/companion";
import { currentUser } from "@/lib/user";

export default async function NotFound() {
  const user = await currentUser();
  return (
    // The companion site has no account menu (see components/Companion.tsx).
    <Halves colour="sky" user={fullWeb() ? user : null} title="Page not found" left={null}>
      <div className="panel space-y-5 p-6">
        <p>There&apos;s nothing at this address. The link may be old, or it belongs to a group you&apos;re not in.</p>
        {user ? (
          <Link href="/groups" className="go">
            Your groups
          </Link>
        ) : (
          <Link href="/" className="go">
            Go to the front page
          </Link>
        )}
      </div>
    </Halves>
  );
}
