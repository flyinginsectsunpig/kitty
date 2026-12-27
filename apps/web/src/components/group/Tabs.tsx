"use client";

import { groupDefaults, isGroupKind, type GroupSection } from "@kitty/core";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { section: "expenses", href: "", label: "Expenses" },
  { section: "plans", href: "/planning", label: "Plans" },
  { section: "settle", href: "/settle", label: "Settle up" },
  { section: "people", href: "/members", label: "People" },
  { section: "activity", href: "/activity", label: "Activity" },
] as const satisfies readonly { section: GroupSection; href: string; label: string }[];

/** The tabs in the group's own order: a household's Plans come first, a casual group's Expenses. */
export function tabsFor(kind: unknown) {
  const order = groupDefaults(isGroupKind(kind) ? kind : "casual").sections;
  return [...TABS].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}

/** Which tab a path belongs to: the expense form and the repeating expenses are part of Expenses. */
export function activeTab(pathname: string, groupId: string): string {
  const rest = pathname.slice(`/groups/${groupId}`.length);
  return TABS.find((t) => t.href !== "" && (rest === t.href || rest.startsWith(`${t.href}/`)))?.href ?? "";
}

/** The group's tabs. When they don't fit on one line (a narrow screen, large text) they wrap rather than being cut off. */
export function TabLinks({ groupId, active, kind }: { groupId: string; active: string; kind?: unknown }) {
  return (
    <nav aria-label="This group" className="flex w-full flex-wrap gap-0.5 rounded-[14px] bg-(--box) p-1 text-[13px] wide:inline-flex wide:w-auto wide:bg-(--subtle) wide:text-[length:inherit]">
      {tabsFor(kind).map((t) => (
        <Link
          key={t.href}
          href={`/groups/${groupId}${t.href}`}
          aria-current={active === t.href ? "page" : undefined}
          className="flex-[1_0_auto] rounded-[10px] px-1.5 py-2 text-center font-semibold whitespace-nowrap text-(--muted) hover:text-(--text) aria-[current=page]:bg-(--card) aria-[current=page]:text-(--text) aria-[current=page]:shadow-[0_1px_2px_rgba(0,0,0,.08)] wide:flex-none wide:px-4"
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function Tabs({ groupId, kind }: { groupId: string; kind?: unknown }) {
  return <TabLinks groupId={groupId} active={activeTab(usePathname(), groupId)} kind={kind} />;
}
