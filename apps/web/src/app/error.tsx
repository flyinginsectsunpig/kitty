"use client";

import Link from "next/link";
import { Halves } from "@/components/frame/Halves";

/** It can't ask who's signed in, so "Kitty" goes to the front page, which sends anyone signed in on to their groups. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <Halves colour="sky" user={null} title="Something went wrong" left={null}>
      <div role="alert" className="panel space-y-5 p-6">
        <p>Kitty couldn&apos;t open this page. Check your connection and try again.</p>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className="go" onClick={() => retry()}>
            Try again
          </button>
          <Link href="/groups" className="quiet">
            Your groups
          </Link>
        </div>
      </div>
    </Halves>
  );
}
