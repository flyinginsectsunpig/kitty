import { AuthRequest } from "expo-auth-session";
import { nativeAuthorize, nativePasswordReset } from "../../src/auth/native-flow";

const mockFetch = jest.fn();
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));

const ISSUER = "http://localhost:8180/realms/kitty";
const AUTHORIZE_URL = `${ISSUER}/protocol/openid-connect/auth?client_id=kitty-mobile&response_type=code&redirect_uri=kitty%3A%2F%2Fauth%2Fcallback&state=s1`;
const LOGIN_ACTIONS_URL = `${ISSUER}/login-actions/authenticate?session_code=abc&execution=xyz&client_id=kitty-mobile&tab_id=t1`;
const REDIRECT_URI = "kitty://auth/callback";

function response(status: number, headers: Record<string, string | string[]> = {}, body = ""): Response {
  const h = new Headers();
  for (const [key, values] of Object.entries(headers)) for (const value of Array.isArray(values) ? values : [values]) h.append(key, value);
  return new Response(body, { status, headers: h });
}

function loginPage(action: string) {
  return `<html><body data-page-id="login"><form id="kc-form-login" action="${action.replace(/&/g, "&amp;")}" method="post">
    <input type="hidden" name="credentialId" value="" />
    <input id="username" name="username" />
    <input id="password" name="password" type="password" />
  </form></body></html>`;
}

function registerPage(action: string) {
  return `<html><body data-page-id="register"><form id="kc-register-form" action="${action.replace(/&/g, "&amp;")}" method="post">
    <input id="email" name="email" />
    <input id="password" name="password" type="password" />
  </form></body></html>`;
}

function request(state = "s1") {
  return new AuthRequest({ clientId: "kitty-mobile", redirectUri: REDIRECT_URI, state, usePKCE: true });
}

beforeEach(() => mockFetch.mockReset());

test("the login page's own form, posted to its own action, ends with the code from the app redirect", async () => {
  mockFetch
    .mockResolvedValueOnce(response(302, { location: LOGIN_ACTIONS_URL, "set-cookie": "AUTH_SESSION_ID=abc123; Path=/; HttpOnly" }))
    .mockResolvedValueOnce(response(200, {}, loginPage(LOGIN_ACTIONS_URL)))
    .mockResolvedValueOnce(response(302, { location: `${REDIRECT_URI}?code=the-code&state=s1` }));

  const outcome = await nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } });

  expect(outcome).toEqual({ kind: "code", code: "the-code" });
  const [postUrl, postInit] = mockFetch.mock.calls[2] as [string, RequestInit];
  expect(postUrl).toBe(LOGIN_ACTIONS_URL);
  expect(postInit.body).toBe("credentialId=&username=a%40b.com&password=pw");
  expect((postInit.headers as Record<string, string>).cookie).toBe("AUTH_SESSION_ID=abc123");
  expect(postInit.credentials).toBe("omit"); // never the engine's own shared cookie store
});

test("wrong credentials re-render the same form: rejected, not thrown", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, loginPage(LOGIN_ACTIONS_URL))).mockResolvedValueOnce(response(200, {}, loginPage(LOGIN_ACTIONS_URL)));

  const outcome = await nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "wrong" } });

  expect(outcome).toEqual({ kind: "rejected", message: undefined });
});

test("a registration that lands on Keycloak's verify-email page is reported as needing verification, not a code", async () => {
  mockFetch
    .mockResolvedValueOnce(response(200, {}, registerPage(`${ISSUER}/login-actions/registration?execution=xyz`)))
    .mockResolvedValueOnce(response(200, {}, `<body data-page-id="login-verify-email"><p>Check your inbox</p></body>`));

  const outcome = await nativeAuthorize({
    issuer: ISSUER,
    authorizeUrl: AUTHORIZE_URL,
    request: request(),
    formId: "kc-register-form",
    fields: { email: "a@b.com", password: "pw", "password-confirm": "pw", firstName: "A", lastName: "B" },
  });

  expect(outcome).toEqual({ kind: "verifyEmail" });
});

test("Keycloak 26's real verify-email page (login-login-verify-email), redirected to after registering, needs verification, not a code", async () => {
  const requiredActionUrl = `${ISSUER}/login-actions/required-action?execution=VERIFY_EMAIL&client_id=kitty-mobile&tab_id=t1`;
  mockFetch
    .mockResolvedValueOnce(response(200, {}, registerPage(`${ISSUER}/login-actions/registration?session_code=abc&execution=xyz&client_id=kitty-mobile&tab_id=t1`)))
    .mockResolvedValueOnce(response(302, { location: requiredActionUrl }))
    .mockResolvedValueOnce(response(200, {}, `<html><body id="keycloak-bg" class="" data-page-id="login-login-verify-email"><p>You need to verify your email address to activate your account.</p></body></html>`));

  const outcome = await nativeAuthorize({
    issuer: ISSUER,
    authorizeUrl: AUTHORIZE_URL,
    request: request(),
    formId: "kc-register-form",
    fields: { email: "a@b.com", password: "pw", "password-confirm": "pw", firstName: "A", lastName: "B" },
  });

  expect(outcome).toEqual({ kind: "verifyEmail" });
  expect(mockFetch.mock.calls[2]?.[0]).toBe(requiredActionUrl);
});

test("a field error on a re-rendered registration form is surfaced", async () => {
  mockFetch
    .mockResolvedValueOnce(response(200, {}, registerPage(`${ISSUER}/login-actions/registration?execution=xyz`)))
    .mockResolvedValueOnce(response(200, {}, registerPage(`${ISSUER}/login-actions/registration?execution=xyz`).replace("</form>", '<span class="kc-feedback-text">Email already exists.</span></form>')));

  const outcome = await nativeAuthorize({
    issuer: ISSUER,
    authorizeUrl: AUTHORIZE_URL,
    request: request(),
    formId: "kc-register-form",
    fields: { email: "a@b.com", password: "pw", "password-confirm": "pw", firstName: "A", lastName: "B" },
  });

  expect(outcome).toEqual({ kind: "rejected", message: "Email already exists." });
});

test("a mismatched state is rejected: never treated as a signed-in code", async () => {
  mockFetch.mockResolvedValueOnce(response(302, { location: `${REDIRECT_URI}?code=stolen&state=not-ours` }));

  const outcome = await nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request("s1"), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } });

  expect(outcome).toEqual({ kind: "rejected" });
});

test("a form action on the same host but a different realm is refused, not just a different host", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, loginPage(`http://localhost:8180/realms/other-realm/login-actions/authenticate?execution=xyz`)));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/outside Kitty's server/);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test("a redirect that leaves Keycloak's own server is refused, never followed", async () => {
  mockFetch.mockResolvedValueOnce(response(302, { location: "https://evil.example/phish" }));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/outside Kitty's server/);
  expect(mockFetch).toHaveBeenCalledTimes(1); // the external host is never actually requested
});

test("a form action that leaves Keycloak's own server is refused before anything is posted to it", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, loginPage("https://evil.example/login-actions/authenticate")));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/outside Kitty's server/);
  expect(mockFetch).toHaveBeenCalledTimes(1); // only the GET that found the (untrusted) action happened
});

test("a non-HTTPS issuer that isn't loopback is refused before any request is made", async () => {
  await expect(
    nativeAuthorize({ issuer: "http://example.com/realms/kitty", authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/HTTPS/);
  expect(mockFetch).not.toHaveBeenCalled();
});

test.each([
  ["another page of the same realm", `${ISSUER}/account`],
  ["a look-alike action", `${ISSUER}/login-actions/authenticate-now?execution=xyz`],
  ["a path nested under the action", `${ISSUER}/login-actions/authenticate/extra?execution=xyz`],
  ["registration's action, on the login form", `${ISSUER}/login-actions/registration?execution=xyz`],
])("a login form posting to %s is refused before the credentials are sent", async (_case, action) => {
  mockFetch.mockResolvedValueOnce(response(200, {}, loginPage(action)));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/Keycloak's own sign-in form/);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test("a form action carrying userinfo is refused, even on Keycloak's own server and path", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, loginPage("http://kitty:pw@localhost:8180/realms/kitty/login-actions/authenticate?execution=xyz")));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/outside Kitty's server/);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test.each([
  ["a different path", "kitty://auth/elsewhere?code=the-code&state=s1"],
  ["a different port", "kitty://auth:1234/callback?code=the-code&state=s1"],
  ["userinfo", "kitty://evil@auth/callback?code=the-code&state=s1"],
])("a redirect to the app's scheme with %s is refused, never read for a code", async (_case, location) => {
  mockFetch.mockResolvedValueOnce(response(302, { location }));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/outside Kitty's server/);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test("a malformed redirect is refused without echoing it back in the error", async () => {
  mockFetch.mockResolvedValueOnce(response(302, { location: "http://[::1/realms/kitty/login-actions/authenticate?session_code=secret" }));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(new Error("Refusing to follow a malformed sign-in URL."));
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test.each([
  ["malformed", "not a url"],
  ["carrying userinfo", "https://kitty:secret@kc.test/realms/kitty"],
  ["neither HTTP nor HTTPS, even on loopback", "ftp://localhost/realms/kitty"],
])("an issuer that is %s is refused before any request is made", async (_case, issuer) => {
  await expect(
    nativeAuthorize({ issuer, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/sign-in server/);
  expect(mockFetch).not.toHaveBeenCalled();
});

test("an endless chain of redirects is given up on rather than followed forever", async () => {
  mockFetch.mockImplementation(async (url: string) => response(302, { location: `${url}&hop=1` }));

  await expect(
    nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } }),
  ).rejects.toThrow(/Too many redirects/);
});

test("no form on the page at all (an unsupported step) is rejected, not thrown", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, `<body data-page-id="login-update-password"><form id="kc-update-password-form"></form></body>`));

  const outcome = await nativeAuthorize({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, request: request(), formId: "kc-form-login", fields: { username: "a@b.com", password: "pw" } });

  expect(outcome).toEqual({ kind: "rejected" });
});

test("password reset finds the login page's own reset-credentials link and posts the email there", async () => {
  const resetUrl = `${ISSUER}/login-actions/reset-credentials?execution=xyz`;
  mockFetch
    .mockResolvedValueOnce(response(200, {}, `<body><a href="${resetUrl}">Forgot password?</a></body>`))
    .mockResolvedValueOnce(response(200, {}, `<form id="kc-reset-password-form" action="${resetUrl}"></form>`))
    .mockResolvedValueOnce(response(200, {}, "<body>Check your email</body>"));

  const sent = await nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" });

  expect(sent).toBe(true);
  const [postUrl, postInit] = mockFetch.mock.calls[2] as [string, RequestInit];
  expect(postUrl).toBe(resetUrl);
  expect(postInit.body).toBe("username=a%40b.com");
});

test("password reset with no reset-credentials link on the page reports failure, not a thrown error", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, "<body>No such link here</body>"));

  await expect(nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" })).resolves.toBe(false);
});

test("password reset ignores a reset-credentials link anywhere but the realm's own login-actions path", async () => {
  mockFetch.mockResolvedValueOnce(response(200, {}, `<body><a href="${ISSUER}/account/login-actions/reset-credentials?execution=xyz">Forgot password?</a></body>`));

  await expect(nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" })).resolves.toBe(false);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test("password reset whose form posts anywhere but reset-credentials is refused before the email is sent", async () => {
  const resetUrl = `${ISSUER}/login-actions/reset-credentials?execution=xyz`;
  mockFetch
    .mockResolvedValueOnce(response(200, {}, `<body><a href="${resetUrl}">Forgot password?</a></body>`))
    .mockResolvedValueOnce(response(200, {}, `<form id="kc-reset-password-form" action="${ISSUER}/login-actions/authenticate?execution=xyz"></form>`));

  await expect(nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" })).rejects.toThrow(/Keycloak's own sign-in form/);
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test("password reset whose reset page has no reset form reports failure, without posting anything", async () => {
  const resetUrl = `${ISSUER}/login-actions/reset-credentials?execution=xyz`;
  mockFetch
    .mockResolvedValueOnce(response(200, {}, `<body><a href="${resetUrl}">Forgot password?</a></body>`))
    .mockResolvedValueOnce(response(200, {}, "<body>Something else entirely</body>"));

  await expect(nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" })).resolves.toBe(false);
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test("password reset that Keycloak bounces straight back to the app (e.g. no PKCE challenge) reports failure", async () => {
  mockFetch.mockResolvedValueOnce(response(302, { location: `${REDIRECT_URI}?error=invalid_request&error_description=Missing+parameter%3A+code_challenge_method&state=s1` }));

  await expect(nativePasswordReset({ issuer: ISSUER, authorizeUrl: AUTHORIZE_URL, redirectUri: REDIRECT_URI, email: "a@b.com" })).resolves.toBe(false);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
