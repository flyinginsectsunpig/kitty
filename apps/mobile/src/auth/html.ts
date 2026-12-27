const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Keycloak's templates HTML-escape attribute values (`&amp;` in the action URL's query string, chiefly). */
export function unescapeHtml(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** A generous cap on the page we'll parse: Keycloak's login pages are a few KB; this just bounds the regex work. */
const MAX_HTML_LENGTH = 300_000;

export type FormFields = { action: string; hidden: Record<string, string> };

/**
 * The action URL and hidden fields of the one form on the page with this id — the only thing this app ever trusts
 * enough to post credentials to. `formId` is always one of Keycloak's own ids (`kc-form-login`, `kc-register-form`,
 * `kc-reset-password-form`), never anything read from the page itself.
 */
export function extractForm(html: string, formId: string): FormFields | null {
  if (html.length > MAX_HTML_LENGTH) return null;
  const tag = new RegExp(`<form\\b[^>]*\\bid=["']${formId}["'][^>]*>`, "i").exec(html);
  if (!tag) return null;
  const tagText = tag[0]!; // the whole match, always present
  const action = /\baction=["']([^"']+)["']/i.exec(tagText)?.[1];
  if (!action) return null;
  const bodyStart = tag.index + tagText.length;
  const bodyEnd = html.indexOf("</form>", bodyStart);
  const body = bodyEnd === -1 ? html.slice(bodyStart) : html.slice(bodyStart, bodyEnd);
  const hidden: Record<string, string> = {};
  for (const input of body.matchAll(/<input\b[^>]*>/gi)) {
    const inputText = input[0]!; // the whole match, always present
    if (!/\btype=["']hidden["']/i.test(inputText)) continue;
    const name = /\bname=["']([^"']+)["']/i.exec(inputText)?.[1];
    if (!name) continue;
    hidden[unescapeHtml(name)] = unescapeHtml(/\bvalue=["']([^"']*)["']/i.exec(inputText)?.[1] ?? "");
  }
  return { action: unescapeHtml(action), hidden };
}

/**
 * Keycloak's "we sent you an email" interstitial after registering with `verifyEmail` on: no code follows it. Keycloak
 * 26 marks it `login-login-verify-email` (its `login-` prefix plus the template's own name); older ones `login-verify-email`.
 */
export function isVerifyEmailPage(html: string): boolean {
  return /<body\b[^>]*\bdata-page-id=["'](?:login-)?login-verify-email["']/i.test(html);
}

/** Keycloak's plain message page (its `info` template), e.g. once an emailed action link is used: Keycloak 26 marks it `login-info`. */
export function isInfoPage(html: string): boolean {
  return /<body\b[^>]*\bdata-page-id=["'](?:login-)?info["']/i.test(html);
}

/** The instruction an info page shows (e.g. "Your email address has been verified."), or null on any other page. */
export function infoInstruction(html: string): string | null {
  if (html.length > MAX_HTML_LENGTH || !isInfoPage(html)) return null;
  const text = /<p\b[^>]*\bclass=["'][^"']*\binstruction\b[^"']*["'][^>]*>([^<]*)</i.exec(html)?.[1];
  return text ? unescapeHtml(text).replace(/\s+/g, " ").trim() || null : null;
}

/** The first inline field error on a re-rendered form (e.g. "Email already exists."), for a clearer message than a generic one. */
export function extractFieldError(html: string): string | null {
  const text = /class=["'][^"']*kc-feedback-text[^"']*["'][^>]*>\s*([^<]+)</i.exec(html)?.[1];
  return text ? unescapeHtml(text).trim() || null : null;
}

/** The first same-origin link whose path matches a Keycloak login-actions name, e.g. "reset-credentials". */
export function findActionLink(html: string, action: string, resolve: (href: string) => URL | null): URL | null {
  for (const anchor of html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
    const url = resolve(unescapeHtml(anchor[1]!)); // the one capture group, always present
    if (url && url.pathname.includes(`/login-actions/${action}`)) return url;
  }
  return null;
}
