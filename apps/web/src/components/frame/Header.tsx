import Link from "next/link";
import { AccountMenu, type User } from "./AccountMenu";

/** The name, top left on every page: to your groups, or to the front page when signed out. */
export function HomeLink({ user, className = "" }: { user: User | null; className?: string }) {
  return (
    <Link href={user ? "/groups" : "/"} className={`flex h-[53px] items-center text-[22px] font-bold tracking-[-.03em] text-(--link) ${className}`}>
      Kitty
    </Link>
  );
}

/**
 * The top of a page that has no halves. 53 px high, like the header before it, so Wrapped's page is where it was.
 * It brings the new font for itself only.
 */
export function Header({ user }: { user: User | null }) {
  return (
    <header className="frame flex h-[53px] items-center justify-between px-4 wide:px-7">
      <HomeLink user={user} />
      {user && <AccountMenu user={user} />}
    </header>
  );
}
