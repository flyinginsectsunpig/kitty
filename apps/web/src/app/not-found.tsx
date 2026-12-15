import Link from "next/link";
import { Halves } from "@/components/frame/Halves";
import { currentUser } from "@/lib/user";

export default async function NotFound() {
  const user = await currentUser();
  return (
    <Halves colour="sky" user={user} title="Page not found" left={null}>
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
