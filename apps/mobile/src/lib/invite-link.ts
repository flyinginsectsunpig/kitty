import { config } from "../config";

/**
 * The token in a pasted invite: Kitty's own site (`<webUrl>/invite/<token>`) or the app's link
 * (`kitty://invite/<token>`), found anywhere in the text, since people copy the whole "Join me on Kitty…" message.
 * A trailing slash, a query, a hash or punctuation after the token is fine. Another site's link is null.
 * Plain text matching rather than `URL`: React Native's `URL` only understands http(s).
 */
export function inviteToken(input: string, webUrl: string = config.webUrl): string | null {
  const lower = input.toLowerCase();
  const site = webUrl.replace(/\/+$/, "").toLowerCase();
  for (const prefix of ["kitty://invite/", `${site}/invite/`]) {
    const at = lower.indexOf(prefix);
    if (at < 0) continue;
    const token = /^([A-Za-z0-9_-]+)(?=$|[/?#\s.,;:!)"'])/.exec(input.slice(at + prefix.length))?.[1];
    if (token) return token;
  }
  return null;
}
