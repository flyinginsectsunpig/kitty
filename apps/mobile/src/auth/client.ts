import { AuthRequest, exchangeCodeAsync, fetchDiscoveryAsync, makeRedirectUri, refreshAsync, TokenError, type DiscoveryDocument, type TokenResponse } from "expo-auth-session";
import { fetch } from "expo/fetch";
import { nativeAuthorize, nativePasswordReset } from "./native-flow";
import { SessionRejected, type Tokens } from "./tokens";
import { assertTrusted, trustedOrigin } from "./trusted-url";

export type Credentials = { email: string; password: string };
export type Registration = Credentials & { firstName: string; lastName: string };

export type AuthOutcome = { kind: "signedIn"; tokens: Tokens } | { kind: "verifyEmail" } | { kind: "rejected"; message?: string };

/** What the app needs from Keycloak. Tests pass a fake. */
export type AuthClient = {
  login(credentials: Credentials): Promise<AuthOutcome>;
  /** Direct registration; `verifyEmail` means the account exists but needs its email confirmed before it can sign in. */
  register(input: Registration): Promise<AuthOutcome>;
  /** Throws SessionRejected when Keycloak refuses; anything else (no signal) is passed on unchanged. */
  refresh(refreshToken: string): Promise<Tokens>;
  /** Ends the Keycloak session too, so the next sign-in asks again. */
  signOut(refreshToken: string | undefined): Promise<void>;
  /** Resolves whether or not the address has a Kitty account (Keycloak never says which); rejects if its reset form can't be reached. */
  requestPasswordReset(email: string): Promise<void>;
};

export const CLIENT_ID = "kitty-mobile";
export const REDIRECT_URI = makeRedirectUri({ scheme: "kitty", path: "auth/callback" });

function toTokens(t: TokenResponse): Tokens {
  if (!t.refreshToken) throw new Error("Keycloak returned no refresh token.");
  return {
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    expiresAt: t.issuedAt + (t.expiresIn ?? 0),
    ...(t.idToken ? { idToken: t.idToken } : {}),
  };
}

/**
 * Authorization Code + PKCE against the kitty realm, talked to directly: no browser, tab or WebView opens for
 * sign-in, sign-up or sign-out.
 */
export function createKeycloakClient(issuer: string): AuthClient {
  const origin = trustedOrigin(issuer);
  let discovery: Promise<DiscoveryDocument> | null = null;
  const discover = () =>
    (discovery ??= fetchDiscoveryAsync(issuer)
      .then((doc) => {
        // The discovery document is Keycloak's own, but every endpoint it names is checked here too: no step of a
        // sign-in attempt leaves Keycloak's server, even one the document itself might point elsewhere.
        for (const endpoint of [doc.authorizationEndpoint, doc.tokenEndpoint, doc.endSessionEndpoint]) {
          if (endpoint) assertTrusted(new URL(endpoint), origin);
        }
        return doc;
      })
      .catch((e: unknown) => {
        discovery = null; // offline at start-up: try again next time
        throw e;
      }));

  async function authorize(prompt: "login" | "create", formId: "kc-form-login" | "kc-register-form", fields: Record<string, string>): Promise<AuthOutcome> {
    const doc = await discover();
    const request = new AuthRequest({
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      scopes: ["openid", "profile", "email"],
      usePKCE: true,
      extraParams: { prompt },
    });
    const authorizeUrl = await request.makeAuthUrlAsync(doc);
    const outcome = await nativeAuthorize({ issuer, authorizeUrl, request, formId, fields });
    if (outcome.kind !== "code") return outcome;
    if (!request.codeVerifier) return { kind: "rejected" };
    const tokens = toTokens(await exchangeCodeAsync({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI, code: outcome.code, extraParams: { code_verifier: request.codeVerifier } }, doc));
    return { kind: "signedIn", tokens };
  }

  return {
    login: ({ email, password }) => authorize("login", "kc-form-login", { username: email, password }),

    register: ({ email, password, firstName, lastName }) =>
      authorize("create", "kc-register-form", { email, password, "password-confirm": password, firstName, lastName }),

    async refresh(refreshToken) {
      let response: TokenResponse;
      try {
        response = await refreshAsync({ clientId: CLIENT_ID, refreshToken }, await discover());
      } catch (e) {
        // An OAuth error answer (invalid_grant: expired, revoked, signed out elsewhere) is final; no signal is not.
        if (e instanceof TokenError) throw new SessionRejected(e.code);
        throw e;
      }
      if (!response.refreshToken) throw new SessionRejected("no refresh token");
      return toTokens(response);
    },

    async signOut(refreshToken) {
      if (!refreshToken) return;
      const doc = await discover();
      if (!doc.endSessionEndpoint) return;
      // The non-browser form of RP-Initiated Logout: Keycloak ends the session straight from this POST; any
      // redirect it answers with is never followed.
      await fetch(doc.endSessionEndpoint, {
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: CLIENT_ID, refresh_token: refreshToken }).toString(),
      });
    },

    async requestPasswordReset(email) {
      const doc = await discover();
      // No code is ever exchanged here, but kitty-mobile is a public client that requires an S256 PKCE challenge on
      // every authorization request: without one Keycloak bounces straight back to the app, never to its login page.
      const request = new AuthRequest({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI, usePKCE: true });
      const authorizeUrl = await request.makeAuthUrlAsync(doc);
      if (!(await nativePasswordReset({ issuer, authorizeUrl, redirectUri: REDIRECT_URI, email }))) throw new Error("Couldn't reach Kitty's password reset form.");
    },
  };
}
