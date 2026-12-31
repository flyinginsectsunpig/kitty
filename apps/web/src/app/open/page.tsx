import { isUuid } from "@kitty/core";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GroupHandoff, onAndroid } from "@/components/Companion";
import { fullWeb } from "@/lib/companion";

export const metadata: Metadata = { title: "Open Kitty", robots: { index: false, follow: false } };

/** Where the companion site sends the old group pages, and the links in emails to them: on to the app, at the same group. */
export default async function OpenPage({ searchParams }: { searchParams: Promise<{ group?: string; app?: string }> }) {
  const { group, app } = await searchParams;
  const groupId = isUuid(group) ? group : null;
  if (fullWeb()) redirect(groupId ? `/groups/${groupId}` : "/groups");
  return <GroupHandoff groupId={groupId} android={await onAndroid()} missing={app === "missing"} />;
}
