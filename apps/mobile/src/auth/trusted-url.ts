const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function isLoopback(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

function hasUserinfo(url: URL): boolean {
  return url.username !== "" || url.password !== "";
}

/** The realm's own path on its server, e.g. "/realms/kitty", never with a trailing slash. */
export function realmPath(origin: URL): string {
  return origin.pathname.endsWith("/") ? origin.pathname.slice(0, -1) : origin.pathname;
}

/** Parses a URL out of Keycloak's own answers, never echoing it in an error: it may carry session codes. */
export function parseUrl(input: string, base?: URL): URL {
  try {
    return new URL(input, base);
  } catch {
    throw new Error("Refusing to follow a malformed sign-in URL.");
  }
}

/** The Keycloak origin every request of a sign-in attempt must stay on: HTTPS, except loopback for local dev. */
export function trustedOrigin(issuer: string): URL {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new Error("Kitty's sign-in server address is malformed.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) throw new Error("Kitty's sign-in server must be HTTPS.");
  if (hasUserinfo(url)) throw new Error("Kitty's sign-in server address must not carry credentials.");
  return url;
}

/**
 * Throws unless `target` is on `origin` *and* under its realm path: no step of a sign-in attempt ever leaves
 * Keycloak's own server, or strays onto another realm merely because it shares that server.
 */
export function assertTrusted(target: URL, origin: URL): URL {
  const base = realmPath(origin);
  const underRealm = target.pathname === base || target.pathname.startsWith(`${base}/`);
  if (!sameOrigin(target, origin) || hasUserinfo(target) || !underRealm) throw new Error("Refusing to follow a sign-in redirect outside Kitty's server.");
  return target;
}

export type LoginAction = "authenticate" | "registration" | "reset-credentials" | "action-token" | "required-action";

/**
 * Throws unless `target` is exactly this realm's own `login-actions/<action>` endpoint: credentials (or an email) are
 * only ever posted there, never to some other page that merely shares Keycloak's server and realm.
 */
export function assertLoginAction(target: URL, origin: URL, action: LoginAction): URL {
  assertTrusted(target, origin);
  if (target.pathname !== `${realmPath(origin)}/login-actions/${action}`) throw new Error("Refusing to post to anything but Keycloak's own sign-in form.");
  return target;
}

/** Only the exact callback URI (scheme, host, port and path, with no userinfo) is ever read as the redirect back to the app. */
export function isAppRedirect(target: URL, redirectUri: URL): boolean {
  return sameOrigin(target, redirectUri) && target.pathname === redirectUri.pathname && !hasUserinfo(target);
}

/**
 * Cookies for one sign-in attempt, held only here — never the engine's shared cookie store (each `fetch` below is
 * `credentials: "omit"`), so nothing of the attempt lingers once it's done.
 */
export class CookieJar {
  private jar = new Map<string, string>();

  header(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  absorb(headers: Headers): void {
    for (const cookie of setCookiesOf(headers)) {
      const pair = cookie.slice(0, cookie.indexOf(";") === -1 ? cookie.length : cookie.indexOf(";"));
      const at = pair.indexOf("=");
      if (at > 0) this.jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
}

/**
 * Every `Set-Cookie` value, however this `Headers` exposes them. `getSetCookie()` (the modern, spec-correct way) is
 * tried first; without it, `get` folds multiple `Set-Cookie` lines into one comma-joined string on some RN builds,
 * which this splits on a best-effort basis. Getting that wrong just means a login attempt that doesn't complete —
 * never a cookie sent somewhere it shouldn't be, since every request still only goes to the trusted origin.
 */
function setCookiesOf(headers: Headers): string[] {
  const modern = headers.getSetCookie?.();
  if (modern && modern.length > 0) return modern;
  const raw = headers.get("set-cookie");
  return raw ? raw.split(/,(?=\s*[^;,]+?=[^;,]*(?:;|$))/) : [];
}
