import { fetch } from "expo/fetch";
import { extractFieldError, extractForm, findActionLink, infoInstruction } from "./html";
import { follow, type Step } from "./native-flow";
import { assertLoginAction, assertTrusted, CookieJar, parseUrl, realmPath, trustedOrigin } from "./trusted-url";

/** The only client whose emails carry codes (see infra/mail-codes): Keycloak still emails everyone else its own links. */
const MOBILE_CLIENT_ID = "kitty-mobile";
/** 16 symbols with no 0/O or 1/I (80 random bits), exactly as infra/mail-codes generates them. */
const CODE_RE = /^[2-9A-HJ-NP-Z]{16}$/;
const MAX_LINK_LENGTH = 4096;
const EMAIL_VERIFIED = "Your email address has been verified.";
const ACCOUNT_UPDATED = "Your account has been updated.";
const FORM_POST = { "content-type": "application/x-www-form-urlencoded" };

export type CodePurpose = "verify-email" | "reset-password";

/** The canonical code however it's typed (any case, spaces or dashes), or null if it can't be one. */
export function normalizeCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** Throws unless `target` is exactly this realm's own action-token endpoint, for kitty-mobile, with one token key. */
function assertActionToken(target: URL, origin: URL): URL {
  assertLoginAction(target, origin, "action-token");
  const clientIds = target.searchParams.getAll("client_id");
  const keys = target.searchParams.getAll("key");
  if (clientIds.length !== 1 || clientIds[0] !== MOBILE_CLIENT_ID || keys.length !== 1 || !keys[0] || target.hash) {
    throw new Error("Refusing to follow anything but Keycloak's own action link.");
  }
  return target;
}

/**
 * Trades a code, once, for the action link it stands for, at this realm's own kitty-mail endpoint (never following a
 * redirect away from it). Any refusal is just null: a wrong, expired or spent code all look the same, as do unknown emails.
 * A network failure throws, so the caller can say so and keep the code.
 */
async function redeem(origin: URL, purpose: CodePurpose, email: string, code: string): Promise<URL | null> {
  const endpoint = assertTrusted(parseUrl(`${realmPath(origin)}/kitty-mail`, origin), origin);
  const res = await fetch(endpoint.toString(), {
    method: "POST",
    redirect: "manual",
    credentials: "omit",
    headers: FORM_POST,
    body: new URLSearchParams({ purpose, email: email.trim(), code }).toString(),
  });
  if (res.status !== 200) return null;
  const text = (await res.text()).trim();
  if (!text || text.length > MAX_LINK_LENGTH) return null;
  try {
    return assertActionToken(parseUrl(text), origin);
  } catch {
    return null;
  }
}

/** `badCode`: refused before anything else was tried (wrong, expired or spent); `failed`: the code is spent but didn't verify. */
export type VerifyResult = "verified" | "badCode" | "failed";

/**
 * Verifies an email with its emailed code. Keycloak's action link first shows its own confirmation page, whose "Click
 * here to proceed" link back to the same action is followed once; only Keycloak's own "verified" message counts. It never
 * signs in: no redirect may leave the realm.
 */
export async function verifyEmailWithCode(opts: { issuer: string; email: string; code: string }): Promise<VerifyResult> {
  const origin = trustedOrigin(opts.issuer);
  const link = await redeem(origin, "verify-email", opts.email, opts.code);
  if (!link) return "badCode";
  try {
    const jar = new CookieJar();
    const first = await follow(link.toString(), { method: "GET" }, origin, null, jar);
    if (first.kind !== "page") return "failed";
    const instruction = infoInstruction(first.html);
    if (instruction === EMAIL_VERIFIED) return "verified";
    if (instruction === null) return "failed";
    const base = first.url;
    const proceed = findActionLink(first.html, "action-token", (href) => {
      try {
        return assertActionToken(parseUrl(href, base), origin);
      } catch {
        return null;
      }
    });
    if (!proceed) return "failed";
    const second = await follow(proceed.toString(), { method: "GET" }, origin, null, jar);
    return second.kind === "page" && infoInstruction(second.html) === EMAIL_VERIFIED ? "verified" : "failed";
  } catch {
    return "failed";
  }
}

/** Keycloak's update-password form for one reset, held only in memory: its cookies, exact action and hidden fields. */
export type PasswordForm = { readonly origin: URL; readonly jar: CookieJar; readonly action: URL; readonly hidden: Readonly<Record<string, string>> };

/** The update-password form on a page Keycloak served at, and posting back to, this realm's login-actions/required-action. */
function passwordFormOf(step: Step, origin: URL, jar: CookieJar): PasswordForm | null {
  if (step.kind !== "page") return null;
  const form = extractForm(step.html, "kc-passwd-update-form");
  if (!form) return null;
  try {
    assertLoginAction(step.url, origin, "required-action");
    return { origin, jar, action: assertLoginAction(parseUrl(form.action, step.url), origin, "required-action"), hidden: form.hidden };
  } catch {
    return null;
  }
}

export type OpenResetResult = { kind: "form"; form: PasswordForm } | { kind: "badCode" } | { kind: "failed" };

/** Trades a reset code for Keycloak's own update-password form, which its action link redirects to. */
export async function openPasswordReset(opts: { issuer: string; email: string; code: string }): Promise<OpenResetResult> {
  const origin = trustedOrigin(opts.issuer);
  const link = await redeem(origin, "reset-password", opts.email, opts.code);
  if (!link) return { kind: "badCode" };
  try {
    const jar = new CookieJar();
    const form = passwordFormOf(await follow(link.toString(), { method: "GET" }, origin, null, jar), origin, jar);
    return form ? { kind: "form", form } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** `retry`: Keycloak turned the password down (its policy, chiefly) and sent back a fresh form to try again on. */
export type NewPasswordResult = { kind: "updated" } | { kind: "retry"; form: PasswordForm; message: string | null } | { kind: "failed" };

/**
 * Posts the new password to Keycloak's own update-password form only, signing out every other session. It never signs
 * in: Keycloak's own "account updated" page is the only success, and anything unreadable is `failed`.
 */
export async function submitNewPassword(opts: { form: PasswordForm; password: string; confirm: string }): Promise<NewPasswordResult> {
  const { origin, jar, action, hidden } = opts.form;
  try {
    assertLoginAction(action, origin, "required-action");
    const body = new URLSearchParams({ ...hidden, "password-new": opts.password, "password-confirm": opts.confirm, "logout-sessions": "on" }).toString();
    const step = await follow(action.toString(), { method: "POST", headers: FORM_POST, body }, origin, null, jar);
    if (step.kind !== "page") return { kind: "failed" };
    if (infoInstruction(step.html) === ACCOUNT_UPDATED) return { kind: "updated" };
    const fresh = passwordFormOf(step, origin, jar);
    return fresh ? { kind: "retry", form: fresh, message: extractFieldError(step.html) } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}
