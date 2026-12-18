import { TokenError } from "expo-auth-session";
import { createKeycloakClient } from "../../src/auth/client";
import { SessionRejected } from "../../src/auth/tokens";

const mockRefreshAsync = jest.fn();
const mockExchangeCodeAsync = jest.fn();
const mockFetchDiscoveryAsync = jest.fn();
const mockNativeAuthorize = jest.fn();
const mockNativePasswordReset = jest.fn();
const mockFetch = jest.fn();
let lastRequestConfig: Record<string, unknown> | undefined;

const ISSUER = "https://kc.test/realms/kitty";
const DISCOVERY = {
  authorizationEndpoint: "https://kc.test/realms/kitty/auth",
  tokenEndpoint: "https://kc.test/realms/kitty/token",
  endSessionEndpoint: "https://kc.test/realms/kitty/logout",
};

jest.mock("expo-auth-session", () => {
  const actual = jest.requireActual("expo-auth-session");
  return {
    ...actual,
    makeRedirectUri: () => "kitty://auth/callback",
    fetchDiscoveryAsync: (...args: unknown[]) => mockFetchDiscoveryAsync(...args),
    refreshAsync: (...args: unknown[]) => mockRefreshAsync(...args),
    exchangeCodeAsync: (...args: unknown[]) => mockExchangeCodeAsync(...args),
    AuthRequest: jest.fn().mockImplementation(function (this: Record<string, unknown>, config: Record<string, unknown>) {
      lastRequestConfig = config;
      this.codeVerifier = "verifier";
      this.redirectUri = config.redirectUri;
      this.makeAuthUrlAsync = async () => "https://kc.test/realms/kitty/auth?built=1";
    }),
  };
});
jest.mock("../../src/auth/native-flow", () => ({
  nativeAuthorize: (...args: unknown[]) => mockNativeAuthorize(...args),
  nativePasswordReset: (...args: unknown[]) => mockNativePasswordReset(...args),
}));
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));

const issuedTokens = { accessToken: "a", refreshToken: "r", idToken: "i", issuedAt: 1000, expiresIn: 300 };

beforeEach(() => {
  mockRefreshAsync.mockReset();
  mockExchangeCodeAsync.mockReset().mockResolvedValue(issuedTokens);
  mockFetchDiscoveryAsync.mockReset().mockResolvedValue(DISCOVERY);
  mockNativeAuthorize.mockReset();
  mockNativePasswordReset.mockReset();
  mockFetch.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  lastRequestConfig = undefined;
});

test("Keycloak refusing the refresh token is a SessionRejected", async () => {
  mockRefreshAsync.mockRejectedValueOnce(new TokenError({ error: "invalid_grant", error_description: "Token is not active" }));
  await expect(createKeycloakClient(ISSUER).refresh("r")).rejects.toBeInstanceOf(SessionRejected);
});

test("no signal is passed on as it is, not as a rejection", async () => {
  mockRefreshAsync.mockRejectedValueOnce(new TypeError("Network request failed"));
  await expect(createKeycloakClient(ISSUER).refresh("r")).rejects.toBeInstanceOf(TypeError);
});

test("signing in asks Keycloak for a fresh login (prompt=login), not registration", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "rejected" });
  await createKeycloakClient(ISSUER).login({ email: "a@b.com", password: "pw" });
  expect(lastRequestConfig?.extraParams).toEqual({ prompt: "login" });
  expect(lastRequestConfig?.usePKCE).toBe(true);
});

test("signing up asks Keycloak to open registration directly (prompt=create)", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "rejected" });
  await createKeycloakClient(ISSUER).register({ email: "a@b.com", password: "pw", firstName: "A", lastName: "B" });
  expect(lastRequestConfig?.extraParams).toEqual({ prompt: "create" });
});

test("a login's email becomes Keycloak's username field, with the password, and nothing else", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "rejected" });
  await createKeycloakClient(ISSUER).login({ email: "a@b.com", password: "pw" });
  const call = mockNativeAuthorize.mock.calls[0]?.[0] as { formId: string; fields: Record<string, string> };
  expect(call.formId).toBe("kc-form-login");
  expect(call.fields).toEqual({ username: "a@b.com", password: "pw" });
});

test("a registration posts to Keycloak's own register form id, with a matching password confirmation", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "rejected" });
  await createKeycloakClient(ISSUER).register({ email: "a@b.com", password: "pw", firstName: "A", lastName: "B" });
  const call = mockNativeAuthorize.mock.calls[0]?.[0] as { formId: string; fields: Record<string, string> };
  expect(call.formId).toBe("kc-register-form");
  expect(call.fields).toEqual({ email: "a@b.com", password: "pw", "password-confirm": "pw", firstName: "A", lastName: "B" });
});

test("a code from the native flow is exchanged for tokens", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "code", code: "c1" });
  const outcome = await createKeycloakClient(ISSUER).login({ email: "a@b.com", password: "pw" });
  expect(outcome).toEqual({ kind: "signedIn", tokens: { accessToken: "a", refreshToken: "r", idToken: "i", expiresAt: 1300 } });
  expect(mockExchangeCodeAsync).toHaveBeenCalledWith(expect.objectContaining({ code: "c1", extraParams: { code_verifier: "verifier" } }), DISCOVERY);
});

test("a rejected or verify-email outcome is passed straight through, with no token exchange", async () => {
  mockNativeAuthorize.mockResolvedValue({ kind: "verifyEmail" });
  await expect(createKeycloakClient(ISSUER).register({ email: "a@b.com", password: "pw", firstName: "A", lastName: "B" })).resolves.toEqual({ kind: "verifyEmail" });
  expect(mockExchangeCodeAsync).not.toHaveBeenCalled();
});

test("signing out posts the refresh token to end_session (non-browser RP-initiated logout), never a browser", async () => {
  await createKeycloakClient(ISSUER).signOut("rt1");
  expect(mockFetch).toHaveBeenCalledWith("https://kc.test/realms/kitty/logout", expect.objectContaining({ method: "POST", redirect: "manual", credentials: "omit", body: "client_id=kitty-mobile&refresh_token=rt1" }));
});

test("signing out with no session does nothing", async () => {
  await createKeycloakClient(ISSUER).signOut(undefined);
  expect(mockFetch).not.toHaveBeenCalled();
});

test("requesting a password reset asks the native flow with the typed email", async () => {
  mockNativePasswordReset.mockResolvedValue(true);
  await createKeycloakClient(ISSUER).requestPasswordReset("a@b.com");
  expect(mockNativePasswordReset).toHaveBeenCalledWith(expect.objectContaining({ issuer: ISSUER, email: "a@b.com" }));
  expect(lastRequestConfig?.usePKCE).toBe(true); // a public client: Keycloak refuses any authorize request without PKCE
});

test("a password reset that never reached Keycloak's reset form is reported, not passed off as sent", async () => {
  mockNativePasswordReset.mockResolvedValue(false);
  await expect(createKeycloakClient(ISSUER).requestPasswordReset("a@b.com")).rejects.toThrow(/password reset form/);
});

test("a discovery document pointing anywhere outside the issuer's own origin is refused", async () => {
  mockFetchDiscoveryAsync.mockResolvedValue({ ...DISCOVERY, tokenEndpoint: "https://evil.example/token" });
  await expect(createKeycloakClient(ISSUER).login({ email: "a@b.com", password: "pw" })).rejects.toThrow(/outside Kitty's server/);
  expect(mockNativeAuthorize).not.toHaveBeenCalled();
});

test("a non-HTTPS, non-loopback issuer is refused immediately", () => {
  expect(() => createKeycloakClient("http://not-loopback.example/realms/kitty")).toThrow(/HTTPS/);
});
