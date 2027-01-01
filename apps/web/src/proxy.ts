import { NextResponse } from "next/server";
import { auth } from "@/auth/config";
import { companionRoute, fullWeb, siteUrl } from "@/lib/companion";

// Runs Auth.js on every page request so expiring Keycloak tokens are refreshed and the cookie re-saved.
const refreshSession = auth(() => undefined);

/** The companion site serves only what companionRoute names; the rest is turned away here, before a page or an action runs. */
export default function proxy(...args: Parameters<typeof refreshSession>) {
  const [request] = args;
  const route = companionRoute(request.method, request.nextUrl.pathname);
  // A poll can finish after sign-out. Its Set-Cookie would sign the browser back in.
  // Both modes authenticate these requests in lib/table.ts without rewriting the session.
  if (route.kind === "tableRequest") return NextResponse.next();
  if (fullWeb()) return refreshSession(...args);

  switch (route.kind) {
    case "session":
      return refreshSession(...args);
    case "public":
      return NextResponse.next();
    case "redirect":
      // Without the old query, which could hold an invite.
      return NextResponse.redirect(new URL(route.to, siteUrl()), 307);
    case "refuse":
      return NextResponse.json(
        { code: "web_retired" },
        { status: route.status, headers: { "Cache-Control": "no-store", ...(route.status === 405 ? { Allow: "GET, HEAD" } : {}) } },
      );
    case "missing": {
      // No page can have this address (Next keeps folders starting with _ out of its routes), so it's the 404 page.
      const nowhere = request.nextUrl.clone();
      nowhere.pathname = "/_retired";
      nowhere.search = "";
      return NextResponse.rewrite(nowhere);
    }
  }
}

export const config = {
  matcher: ["/((?!api/auth|_next/static|_next/image|favicon.ico).*)"],
};
