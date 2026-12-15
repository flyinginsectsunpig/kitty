import "server-only";
import { cache } from "react";
import { auth } from "@/auth/config";
import type { User } from "@/components/frame/AccountMenu";

/** Who's signed in, for the top of the page. Nobody, when their session can't be refreshed: they have to sign in again. */
export const currentUser = cache(async (): Promise<User | null> => {
  const session = await auth();
  if (!session?.user || session.error) return null;
  const email = session.user.email ?? "";
  return { name: session.user.name || email, email };
});
