import type { ReactNode } from "react";
import { Header } from "@/components/frame/Header";
import { currentUser } from "@/lib/user";

/** Wrapped keeps its look: the narrow column it has always had, under the new header. */
export default async function WrappedLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Header user={await currentUser()} />
      <main className="mx-auto max-w-xl px-4 py-6">{children}</main>
    </>
  );
}
