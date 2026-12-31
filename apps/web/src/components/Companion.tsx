import { art, drawnViewBox } from "@kitty/core/art";
import { headers } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { CopyButton } from "@/components/CopyButton";
import { Halves } from "@/components/frame/Halves";
import { ArtPaths } from "@/components/ui/Cat";
import { isAndroid, openGroupsLink, openSharedLink, RELEASES_URL, siteUrl } from "@/lib/companion";

/*
 * The companion site's pages. They have no account menu: it leads to the old website, and its sign-out posts to whatever
 * page it's on, which only a table answers.
 */

export function CompanionPage({ title, footer = true, children }: {
  title: string;
  /** Off where something is fixed to the bottom of the screen. */
  footer?: boolean;
  children: ReactNode;
}) {
  return (
    <Halves colour="sky" user={null} title={title} left={null}>
      <div className="space-y-4">
        {children}
        {footer && <SmallPrint />}
      </div>
    </Halves>
  );
}

function SmallPrint() {
  return (
    <nav aria-label="About Kitty" className="flex flex-wrap justify-center gap-x-5 text-sm">
      {([["/privacy", "Privacy"], ["/terms", "Terms"], ["/support", "Support"]] as const).map(([href, label]) => (
        <Link key={href} href={href} className="inline-flex min-h-11 items-center px-1 text-(--muted) underline underline-offset-4">
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** One part of a page that's only words: privacy, terms, support. */
export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel space-y-2 p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}

export function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} rel="noreferrer" className="font-semibold text-(--link) underline underline-offset-4">
      {children}
    </a>
  );
}

/** Whether this request came from an Android phone, the only place Open Kitty can work. */
export async function onAndroid(): Promise<boolean> {
  return isAndroid((await headers()).get("user-agent"));
}

function OpenKitty({ href, android }: { href: string; android: boolean }) {
  if (!android) return <p className="font-semibold">Kitty is an Android app. Open this page on an Android phone to carry on there.</p>;
  return (
    <a href={href} className="go w-full">
      Open Kitty
    </a>
  );
}

function Install({ title }: { title: string }) {
  return (
    <Part title={title}>
      <p>
        Get the latest Android app (.apk) from{" "}
        <Outside href={RELEASES_URL}>Kitty&apos;s releases page</Outside>.
      </p>
      <p className="text-sm text-(--muted)">Kitty runs on Android phones.</p>
    </Part>
  );
}

export function Landing({ android }: { android: boolean }) {
  return (
    <Halves colour="sky" user={null} left={<LandingIntro />}>
      <div className="space-y-4">
        <section className="panel space-y-4 p-6">
          <div className="space-y-1">
            <h2 className="text-lg font-bold">Your groups are in the app</h2>
            <p className="text-(--muted)">Add expenses, plan together, scan receipts and settle up from your phone.</p>
          </div>
          <OpenKitty href={openGroupsLink(null)} android={android} />
        </section>
        <Install title="Get Kitty" />
        <section className="panel space-y-1 p-6">
          <h2 className="text-lg font-bold">Splitting a bill at the table?</h2>
          <p className="text-(--muted)">Scan the QR code on the host&apos;s phone and tap what you had. You don&apos;t need the app or an account.</p>
        </section>
        <SmallPrint />
      </div>
    </Halves>
  );
}

function LandingIntro() {
  const asleep = art.asleep;
  return (
    <div className="mt-3 wide:flex wide:flex-1 wide:flex-col wide:justify-center">
      <h1 className="text-[length:calc(34*var(--u))] leading-[1.1] font-bold tracking-[-.03em]">Split costs, not friendships.</h1>
      <p className="mt-3 max-w-md text-(--muted) wide:text-[length:calc(17*var(--u))]">
        Unlimited expenses, no ads, free forever. Track who owes what in your flat, your friend group or your next trip.
      </p>
      <svg aria-hidden="true" viewBox={drawnViewBox(asleep)} className="mx-auto mt-5 mb-2 w-36 wide:mt-10 wide:w-[min(50%,280px)]">
        <ArtPaths paths={asleep.paths} />
      </svg>
    </div>
  );
}

/**
 * Where a link meant for the app lands without it: open the app, or get it and come back. `missing` is after Open Kitty
 * found no app and the phone came back here. It knows nothing about what the link is for beyond its kind.
 */
function Handoff({ title, open, link, android, missing, children }: {
  title: string;
  open: string;
  /** This page's own address, to keep or send on to an Android phone. */
  link: string;
  android: boolean;
  missing: boolean;
  children: ReactNode;
}) {
  return (
    <CompanionPage title={title}>
      <section className="panel space-y-4 p-6">
        {missing && <p role="status" className="font-semibold">Kitty didn&apos;t open. It may not be on this phone yet.</p>}
        {children}
        <OpenKitty href={open} android={android} />
        <CopyButton text={link} label="Copy link" />
      </section>
      <Install title={missing ? "Get Kitty, then come back" : "Don't have Kitty yet?"} />
      <p className="px-2 text-sm text-(--muted)">Once it&apos;s installed, open this link again.</p>
    </CompanionPage>
  );
}

type Shared = { path: string; android: boolean; missing: boolean };

export function InviteHandoff({ path, android, missing }: Shared) {
  return (
    <Handoff title="You're invited to a group" open={openSharedLink(path)} link={siteUrl() + path} android={android} missing={missing}>
      <p>Open the invite in Kitty to see which group it&apos;s for and join it. Nothing happens until you say so there.</p>
      <p className="text-sm text-(--muted)">
        You can also copy the link and paste it in the app, under Join a group. It works once and it expires, and anyone who has it can use it, so keep it to yourself.
      </p>
    </Handoff>
  );
}

export function DraftHandoff({ path, android, missing }: Shared) {
  return (
    <Handoff title="Your draft is ready" open={openSharedLink(path)} link={siteUrl() + path} android={android} missing={missing}>
      <p>Your AI assistant prepared this. Open it in Kitty to check it. Nothing is saved until you do.</p>
      <p className="text-sm text-(--muted)">Only the person it was made for can open it, and it expires, so don&apos;t leave it too long.</p>
    </Handoff>
  );
}

export function GroupHandoff({ groupId, android, missing }: { groupId: string | null; android: boolean; missing: boolean }) {
  return (
    <Handoff title={groupId ? "This group is in the app" : "Your groups are in the app"} open={openGroupsLink(groupId)} link={`${siteUrl()}/open${groupId ? `?group=${groupId}` : ""}`} android={android} missing={missing}>
      <p>Everything is where you left it. Sign in to the app with the same email and password.</p>
    </Handoff>
  );
}
