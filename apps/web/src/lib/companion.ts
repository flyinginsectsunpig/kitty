import { isUuid, safeNext } from "@kitty/core";

/*
 * The companion site: Kitty lives in the Android app, and the web keeps what a phone without it needs (docs/web-retirement.md).
 * This is the one place that says which addresses are still served. The proxy asks it before anything else runs.
 */

/** The old website, whole, is only there when this is set to exactly "full". Anything else, or nothing, is the companion site. */
export function fullWeb(): boolean {
  return process.env.KITTY_WEB_UI === "full";
}

export const ANDROID_PACKAGE = "za.kitty.app";
export const PROJECT_URL = "https://github.com/flyinginsectsunpig/kitty";
export const RELEASES_URL = `${PROJECT_URL}/releases`;

export type CompanionRoute =
  /** Served as it is, without looking at who's signed in. */
  | { kind: "public" }
  /** A table: Auth.js runs first, so a member's sign-in is refreshed. */
  | { kind: "session" }
  /** Table handlers check access themselves. Never renew a cookie on a background response. */
  | { kind: "tableRequest" }
  | { kind: "redirect"; to: string }
  | { kind: "missing" }
  | { kind: "refuse"; status: 403 | 405 };

const UUID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const INVITE = /^\/invite\/[A-Za-z0-9_-]{16,128}$/;
/** The ids the ai service gives drafts (see app/d/[id]/page.tsx). */
const DRAFT = /^\/d\/[A-Za-z0-9_-]{16,64}$/;
const TABLE = new RegExp(`^/t/(${UUID})$`);
const TABLE_READ = new RegExp(`^/t/${UUID}/(?:state|listen-token)$`);
const PAGES = new Set(["/", "/open", "/sign-in", "/privacy", "/terms", "/support", "/wrapped/card", "/.well-known/assetlinks.json"]);

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** What the companion site does with a request. Only what's named here is served: a page added later is missing until it's added. */
export function companionRoute(method: string, pathname: string): CompanionRoute {
  const path = pathname.replace(/\/+$/, "") || "/";
  // Members' documents, for any method.
  if (under(path, "/web-api")) return { kind: "refuse", status: 403 };

  const table = TABLE.test(path);
  // Server actions are POSTs to a page's own address. Only the pages with a form of their own take one, and the share card.
  const takesPost = table || path === "/sign-in" || path === "/wrapped/card";
  if (method !== "GET" && method !== "HEAD" && !(method === "POST" && takesPost)) return { kind: "refuse", status: 405 };

  if (table && method === "GET") return { kind: "session" };
  if (table || TABLE_READ.test(path)) return { kind: "tableRequest" };
  if (PAGES.has(path) || INVITE.test(path) || DRAFT.test(path) || path.startsWith("/_next/")) return { kind: "public" };
  if (under(path, "/groups")) {
    const id = path.split("/")[2];
    return { kind: "redirect", to: isUuid(id) ? `/open?group=${id}` : "/open" };
  }
  if (under(path, "/plans") || under(path, "/settings")) return { kind: "redirect", to: "/" };
  return { kind: "missing" };
}

export function tablePath(sessionId: string, groupId: string | null | undefined): string {
  return `/t/${sessionId}${isUuid(groupId) ? `?g=${groupId}` : ""}`;
}

/** The invite, draft or table a `next` address points to, with nothing else from it; null for any other address. */
export function sharedLink(next: unknown): string | null {
  const path = safeNext(typeof next === "string" ? next : undefined, "");
  if (!path) return null;
  const url = new URL(path, "https://kitty.invalid");
  if (INVITE.test(url.pathname) || DRAFT.test(url.pathname)) return url.pathname;
  const sessionId = TABLE.exec(url.pathname)?.[1];
  return sessionId ? tablePath(sessionId, url.searchParams.get("g")) : null;
}

/** This site as people reach it. */
export function siteUrl(): string {
  return new URL(process.env.AUTH_URL ?? "http://localhost:3000").origin;
}

export const isAndroid = (userAgent: string | null): boolean => /\bAndroid\b/i.test(userAgent ?? "");

/*
 * Opening the app. An Android intent link names the package, so only Kitty can answer it, and the browser comes back to
 * the fallback when it isn't installed. A plain kitty:// link would go to any app that claims the scheme.
 */
function intentLink(address: string, scheme: string, fallback: string): string {
  return `intent://${address}#Intent;scheme=${scheme};package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}

/** The app at a group, or at the list of them: kitty://groups/<id>, as its notifications open it. */
export function openGroupsLink(groupId: string | null): string {
  const path = groupId ? `groups/${groupId}` : "groups";
  return intentLink(path, "kitty", `${siteUrl()}/open?${groupId ? `group=${groupId}&` : ""}app=missing`);
}

/** The app at an invite or a draft, by this site's own address for it: what's private in it is never in a kitty:// link. */
export function openSharedLink(path: string): string {
  const site = new URL(siteUrl());
  return intentLink(`${site.host}${path}`, site.protocol.slice(0, -1), `${site.origin}${path}?app=missing`);
}
