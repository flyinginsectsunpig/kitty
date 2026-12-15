"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "", label: "Expenses" },
  { href: "/settle", label: "Settle up" },
  { href: "/members", label: "People" },
  { href: "/activity", label: "Activity" },
] as const;

/** Which tab a path belongs to: the expense form and the repeating expenses are part of Expenses. */
export function activeTab(pathname: string, groupId: string): string {
  const rest = pathname.slice(`/groups/${groupId}`.length);
  return TABS.find((t) => t.href !== "" && (rest === t.href || rest.startsWith(`${t.href}/`)))?.href ?? "";
}

export function TabLinks({ groupId, active }: { groupId: string; active: string }) {
  return (
    <nav aria-label="This group" className="inline-flex w-full gap-0.5 rounded-[14px] bg-(--box) p-1 text-[13px] wide:w-auto wide:bg-(--subtle) wide:text-[length:inherit]">
      {TABS.map((t) => (
        <Link
          key={t.href}
          href={`/groups/${groupId}${t.href}`}
          aria-current={active === t.href ? "page" : undefined}
          className="flex-1 rounded-[10px] px-0.5 py-2 text-center font-semibold whitespace-nowrap text-(--muted) hover:text-(--text) aria-[current=page]:bg-(--card) aria-[current=page]:text-(--text) aria-[current=page]:shadow-[0_1px_2px_rgba(0,0,0,.08)] wide:flex-none wide:px-4"
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function Tabs({ groupId }: { groupId: string }) {
  return <TabLinks groupId={groupId} active={activeTab(usePathname(), groupId)} />;
}
