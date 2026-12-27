import type { AuthRequest } from "expo-auth-session";
import { fetch } from "expo/fetch";
import { extractFieldError, extractForm, findActionLink, isVerifyEmailPage } from "./html";
import { assertLoginAction, assertTrusted, CookieJar, isAppRedirect, parseUrl, trustedOrigin, type LoginAction } from "./trusted-url";

export type NativeOutcome = { kind: "code"; code: string } | { kind: "verifyEmail" } | { kind: "rejected"; message?: string };

const MAX_REDIRECTS = 6;

/** The one login-actions endpoint each of Keycloak's own forms may ever post credentials to. */
const FORM_ACTIONS: Record<"kc-form-login" | "kc-register-form", LoginAction> = { "kc-form-login": "authenticate", "kc-register-form": "registration" };

export type Step = { kind: "toApp"; url: URL } | { kind: "page"; html: string; url: URL };

/**
 * Follows manual redirects itself, never letting a hop leave Keycloak's own server (or anything but the exact
 * callback URI, and with none, e.g. for an emailed action link, not even that). Each request carries only this
 * attempt's own cookie jar, never the engine's shared one.
 */
export async function follow(url: string, init: RequestInit, origin: URL, redirectUri: URL | null, jar: CookieJar, hop = 0): Promise<Step> {
  const target = parseUrl(url);
  if (redirectUri && isAppRedirect(target, redirectUri)) return { kind: "toApp", url: target };
  assertTrusted(target, origin);
  if (hop > MAX_REDIRECTS) throw new Error("Too many redirects while signing in.");
  const res = await fetch(target.toString(), {
    ...init,
    redirect: "manual",
    credentials: "omit",
    headers: { ...(init.headers as Record<string, string> | undefined), cookie: jar.header() },
  });
  jar.absorb(res.headers);
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) throw new Error("Keycloak redirected with no destination.");
    return follow(parseUrl(location, target).toString(), { method: "GET" }, origin, redirectUri, jar, hop + 1);
  }
  return { kind: "page", html: await res.text(), url: target };
}

function outcomeFromAppRedirect(url: URL, request: AuthRequest): NativeOutcome {
  const result = request.parseReturnUrl(url.toString());
  if (result.type !== "success" || !result.params.code) return { kind: "rejected" };
  return { kind: "code", code: result.params.code };
}

/**
 * Authorization Code + PKCE, talked to Keycloak's own login or registration form directly instead of through a
 * browser: fetch the page the authorize URL leads to, post the credentials to the exact form Keycloak rendered
 * there (trusted only by its id, and only once its action is confirmed to be that form's own login-actions endpoint), and
 * read the authorization code off the final redirect back to the app — `state` and the code itself are validated by
 * `request.parseReturnUrl`, the same check the browser-based flow relied on. Credentials and tokens only ever pass
 * through as request bodies: nothing here logs or stores either.
 */
export async function nativeAuthorize(opts: {
  issuer: string;
  authorizeUrl: string;
  request: AuthRequest;
  formId: "kc-form-login" | "kc-register-form";
  fields: Record<string, string>;
}): Promise<NativeOutcome> {
  const origin = trustedOrigin(opts.issuer);
  const redirectUri = new URL(opts.request.redirectUri);
  const jar = new CookieJar();
  let step = await follow(opts.authorizeUrl, { method: "GET" }, origin, redirectUri, jar);
  if (step.kind === "toApp") return outcomeFromAppRedirect(step.url, opts.request);
  const form = extractForm(step.html, opts.formId);
  if (!form) return { kind: "rejected" };
  const action = assertLoginAction(parseUrl(form.action, step.url), origin, FORM_ACTIONS[opts.formId]);
  const body = new URLSearchParams({ ...form.hidden, ...opts.fields }).toString();
  step = await follow(action.toString(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }, origin, redirectUri, jar);
  if (step.kind === "toApp") return outcomeFromAppRedirect(step.url, opts.request);
  if (isVerifyEmailPage(step.html)) return { kind: "verifyEmail" };
  return { kind: "rejected", message: opts.formId === "kc-register-form" ? (extractFieldError(step.html) ?? undefined) : undefined };
}

/**
 * Keycloak always answers the same way whether or not the address has an account, so this only ever reports whether
 * it could reach the reset form at all — never whether the email was recognised.
 */
export async function nativePasswordReset(opts: { issuer: string; authorizeUrl: string; redirectUri: string; email: string }): Promise<boolean> {
  const origin = trustedOrigin(opts.issuer);
  const redirectUri = new URL(opts.redirectUri);
  const jar = new CookieJar();
  const loginPage = await follow(opts.authorizeUrl, { method: "GET" }, origin, redirectUri, jar);
  if (loginPage.kind !== "page") return false;
  const link = findActionLink(loginPage.html, "reset-credentials", (href) => {
    try {
      return assertLoginAction(new URL(href, loginPage.url), origin, "reset-credentials");
    } catch {
      return null;
    }
  });
  if (!link) return false;
  const resetPage = await follow(link.toString(), { method: "GET" }, origin, redirectUri, jar);
  if (resetPage.kind !== "page") return false;
  const form = extractForm(resetPage.html, "kc-reset-password-form");
  if (!form) return false;
  const action = assertLoginAction(parseUrl(form.action, resetPage.url), origin, "reset-credentials");
  const body = new URLSearchParams({ ...form.hidden, username: opts.email }).toString();
  const result = await follow(action.toString(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }, origin, redirectUri, jar);
  return result.kind === "page";
}
