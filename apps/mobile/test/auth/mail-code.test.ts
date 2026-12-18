import { fetch } from "expo/fetch";
import { normalizeCode, openPasswordReset, submitNewPassword, verifyEmailWithCode } from "../../src/auth/mail-code";

jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
const mockFetch = fetch as unknown as jest.Mock;

const ISSUER = "http://localhost:8180/realms/kitty";
const LINK = `${ISSUER}/login-actions/action-token?key=k.e.y&client_id=kitty-mobile&tab_id=t1`;
const REQUIRED = `${ISSUER}/login-actions/required-action?execution=UPDATE_PASSWORD&client_id=kitty-mobile&tab_id=t1`;
const CODE = "ABCDEFGHJKLMNPQR";
const proof = { issuer: ISSUER, email: "a@b.com", code: CODE };

type Reply = { status: number; body?: string; headers?: Record<string, string> };

/** Queues Keycloak's answers, in order. */
function replies(...list: Reply[]) {
  for (const { status, body = "", headers = {} } of list) {
    mockFetch.mockResolvedValueOnce({
      status,
      text: async () => body,
      headers: {
        get: (name: string) => headers[name.toLowerCase()] ?? null,
        getSetCookie: () => (headers["set-cookie"] ? [headers["set-cookie"]] : []),
      },
    });
  }
}

const calls = () => mockFetch.mock.calls.map(([url, init]) => ({ url: url as string, ...(init as RequestInit) }));
const fields = (body: unknown) => Object.fromEntries(new URLSearchParams(body as string));
const escaped = (url: string) => url.replace(/&/g, "&amp;");
const info = (instruction: string, extra = "") => `<html><body data-page-id="login-info"><p class="instruction">${instruction}</p>${extra}</body></html>`;
const confirmPage = (href = LINK) => info("Confirm validity of e-mail address a@b.com.", `<a href="${escaped(href)}">» Click here to proceed</a>`);
const passwordPage = (state: string, error = "") =>
  `<html><body data-page-id="login-login-update-password">${error}<form id="kc-passwd-update-form" action="${escaped(REQUIRED)}" method="post"><input type="hidden" name="stateChecker" value="${state}"><input type="password" name="password-new"></form></body></html>`;

beforeEach(() => mockFetch.mockReset());

test("codes are read however they're grouped or cased, and anything ambiguous or the wrong length is refused", () => {
  expect(normalizeCode(" abcd-efgh jklm-npqr ")).toBe(CODE);
  expect(normalizeCode("ABCD-EFGH-JKLM-NPQ0")).toBeNull();
  expect(normalizeCode("ABCD-EFGH-JKLM-NPQ")).toBeNull();
  expect(normalizeCode("ABCD-EFGH-JKLM-NPQRS")).toBeNull();
});

test("a verify code is traded once at kitty-mail for its action link, which is then confirmed on Keycloak itself", async () => {
  replies({ status: 200, body: LINK }, { status: 200, body: confirmPage() }, { status: 200, body: info("Your email address has been verified.") });
  await expect(verifyEmailWithCode({ ...proof, email: " a@b.com " })).resolves.toBe("verified");
  const [redeem, link, proceed, ...rest] = calls();
  expect(redeem).toMatchObject({ url: `${ISSUER}/kitty-mail`, method: "POST", redirect: "manual", credentials: "omit" });
  expect(redeem?.headers).not.toHaveProperty("cookie");
  expect(fields(redeem?.body)).toEqual({ purpose: "verify-email", email: "a@b.com", code: CODE });
  expect(link).toMatchObject({ url: LINK, method: "GET", redirect: "manual", credentials: "omit" });
  expect(proceed?.url).toBe(LINK);
  expect(rest).toHaveLength(0);
});

test.each([
  ["another server", LINK.replace("localhost:8180", "evil.test")],
  ["another realm", LINK.replace("/realms/kitty/", "/realms/master/")],
  ["another client", LINK.replace("kitty-mobile", "kitty-web")],
  ["a URL with credentials in it", LINK.replace("http://", "http://user:pass@")],
  ["another login action", LINK.replace("action-token", "authenticate")],
  ["a link with no key", LINK.replace("key=k.e.y&", "")],
])("an action link to %s is refused without being followed", async (_name, link) => {
  replies({ status: 200, body: link });
  await expect(verifyEmailWithCode(proof)).resolves.toBe("badCode");
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test.each([400, 404, 302, 500])("a wrong, expired or replayed code (HTTP %i) is a bad code, and nothing else is fetched", async (status) => {
  const refusal = { status, body: "That code didn't work.", headers: { location: LINK } };
  replies(refusal, refusal);
  await expect(verifyEmailWithCode(proof)).resolves.toBe("badCode");
  await expect(openPasswordReset(proof)).resolves.toEqual({ kind: "badCode" });
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test("a confirmation page whose proceed link leaves the realm, or that never confirms, fails safely", async () => {
  replies({ status: 200, body: LINK }, { status: 200, body: confirmPage(LINK.replace("/realms/kitty/", "/realms/other/")) });
  await expect(verifyEmailWithCode(proof)).resolves.toBe("failed");
  expect(mockFetch).toHaveBeenCalledTimes(2);
  mockFetch.mockReset();
  replies({ status: 200, body: LINK }, { status: 200, body: confirmPage() }, { status: 200, body: info("The link you clicked is no longer valid.") });
  await expect(verifyEmailWithCode(proof)).resolves.toBe("failed");
});

test("a network failure redeeming a code throws, so the screen can say so and keep the code", async () => {
  mockFetch.mockRejectedValueOnce(new Error("offline"));
  await expect(verifyEmailWithCode(proof)).rejects.toThrow("offline");
});

test("a reset code opens Keycloak's own update-password form, and the new password goes only there", async () => {
  replies(
    { status: 200, body: LINK },
    { status: 302, headers: { location: REQUIRED, "set-cookie": "AUTH_SESSION_ID=s1; Path=/realms/kitty/; HttpOnly" } },
    { status: 200, body: passwordPage("sc1") },
    { status: 200, body: info("Your account has been updated.") },
  );
  const opened = await openPasswordReset(proof);
  if (opened.kind !== "form") throw new Error(`expected a form, got ${opened.kind}`);
  await expect(submitNewPassword({ form: opened.form, password: "a-new-pass", confirm: "a-new-pass" })).resolves.toEqual({ kind: "updated" });
  const all = calls();
  expect(all).toHaveLength(4);
  expect(fields(all[0]?.body)).toEqual({ purpose: "reset-password", email: "a@b.com", code: CODE });
  expect(all[3]).toMatchObject({ url: REQUIRED, method: "POST", redirect: "manual", credentials: "omit" });
  expect(all[3]?.headers).toMatchObject({ cookie: "AUTH_SESSION_ID=s1" });
  expect(fields(all[3]?.body)).toEqual({ stateChecker: "sc1", "password-new": "a-new-pass", "password-confirm": "a-new-pass", "logout-sessions": "on" });
});

test("a password Keycloak's policy rejects comes back with its message and the fresh form to retry on", async () => {
  replies(
    { status: 200, body: LINK },
    { status: 302, headers: { location: REQUIRED } },
    { status: 200, body: passwordPage("sc1") },
    { status: 200, body: passwordPage("sc2", '<span class="kc-feedback-text">Invalid password: minimum length 12.</span>') },
    { status: 200, body: info("Your account has been updated.") },
  );
  const opened = await openPasswordReset(proof);
  if (opened.kind !== "form") throw new Error(`expected a form, got ${opened.kind}`);
  const rejected = await submitNewPassword({ form: opened.form, password: "short", confirm: "short" });
  if (rejected.kind !== "retry") throw new Error(`expected a retry, got ${rejected.kind}`);
  expect(rejected.message).toBe("Invalid password: minimum length 12.");
  await expect(submitNewPassword({ form: rejected.form, password: "a-much-longer-pass", confirm: "a-much-longer-pass" })).resolves.toEqual({ kind: "updated" });
  expect(fields(calls()[4]?.body)).toMatchObject({ stateChecker: "sc2", "password-new": "a-much-longer-pass" });
});

test.each([
  ["posts anywhere but required-action", passwordPage("sc1").replace("required-action", "authenticate")],
  ["is no update-password form at all", info("Action expired. Please continue with login now.")],
])("a reset page that %s fails without posting a password", async (_name, page) => {
  replies({ status: 200, body: LINK }, { status: 302, headers: { location: REQUIRED } }, { status: 200, body: page });
  await expect(openPasswordReset(proof)).resolves.toEqual({ kind: "failed" });
  expect(mockFetch).toHaveBeenCalledTimes(3);
});

test("an action link that redirects off Keycloak, even to the app, is never followed and never signs in", async () => {
  replies({ status: 200, body: LINK }, { status: 302, headers: { location: "kitty://callback?code=abc" } });
  await expect(openPasswordReset(proof)).resolves.toEqual({ kind: "failed" });
  expect(mockFetch).toHaveBeenCalledTimes(2);
});
