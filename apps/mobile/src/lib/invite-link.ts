import { config } from "../config";

/**
 * The token in a pasted invite link: Kitty's own site (`<webUrl>/invite/<token>`) or the app's link
 * (`kitty://invite/<token>`), with surrounding spaces, a trailing slash, a query or a hash tolerated. Anything else,
 * another site included, is null. Plain text matching rather than `URL`: React Native's `URL` only understands http(s).
 */
export function inviteToken(input: string, webUrl: string = config.webUrl): string | null {
  const text = input.trim().replace(/[?#].*$/, "");
  const site = webUrl.replace(/\/+$/, "").toLowerCase();
  for (const prefix of ["kitty://invite/", `${site}/invite/`]) {
    if (!text.toLowerCase().startsWith(prefix)) continue;
    return /^([A-Za-z0-9_-]+)\/?$/.exec(text.slice(prefix.length))?.[1] ?? null;
  }
  return null;
}
