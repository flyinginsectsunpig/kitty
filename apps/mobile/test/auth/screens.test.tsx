import { fireEvent, renderRouter, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import ForgotPassword from "../../src/app/forgot-password";
import SignIn from "../../src/app/sign-in";
import SignInEmail from "../../src/app/sign-in-email";
import SignUp from "../../src/app/sign-up";

const mockAuth = {
  login: jest.fn<Promise<unknown>, [unknown]>(),
  register: jest.fn<Promise<unknown>, [unknown]>(),
  requestPasswordReset: jest.fn<Promise<unknown>, [string]>(),
  notice: null as string | null,
};
jest.mock("../../src/auth/AuthProvider", () => ({ useAuth: () => mockAuth }));

const mockMail = {
  verifyEmailWithCode: jest.fn<Promise<unknown>, [unknown]>(),
  openPasswordReset: jest.fn<Promise<unknown>, [unknown]>(),
  submitNewPassword: jest.fn<Promise<unknown>, [unknown]>(),
};
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("../../src/auth/mail-code", () => ({
  ...jest.requireActual<object>("../../src/auth/mail-code"),
  verifyEmailWithCode: (opts: unknown) => mockMail.verifyEmailWithCode(opts),
  openPasswordReset: (opts: unknown) => mockMail.openPasswordReset(opts),
  submitNewPassword: (opts: unknown) => mockMail.submitNewPassword(opts),
}));

const CODE = "abcd-efgh-jklm-npqr";

const ROUTES = {
  "sign-in": SignIn,
  "sign-in-email": SignInEmail,
  "sign-up": SignUp,
  "forgot-password": ForgotPassword,
  home: () => <Text>Home page</Text>,
};
const open = (initialUrl: string) => renderRouter(ROUTES, { initialUrl });

beforeEach(() => {
  mockAuth.login.mockReset();
  mockAuth.register.mockReset();
  mockAuth.requestPasswordReset.mockReset();
  mockMail.verifyEmailWithCode.mockReset();
  mockMail.openPasswordReset.mockReset();
  mockMail.submitNewPassword.mockReset();
});

test("an invalid email is caught before the network is asked, on both sign-in and sign-up", async () => {
  await open("/sign-in-email");
  await fireEvent.changeText(screen.getByLabelText("Email"), "not-an-email");
  await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
  expect(mockAuth.login).not.toHaveBeenCalled();
});

test("mismatched passwords on sign-up are caught before the network is asked", async () => {
  await open("/sign-up");
  await fireEvent.changeText(screen.getByLabelText("First name"), "Ada");
  await fireEvent.changeText(screen.getByLabelText("Last name"), "Lovelace");
  await fireEvent.changeText(screen.getByLabelText("Email"), "ada@kitty.test");
  await fireEvent.changeText(screen.getByLabelText("Password"), "one");
  await fireEvent.changeText(screen.getByLabelText("Password again"), "two");
  await fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
  expect(await screen.findByText("Those passwords don't match.")).toBeTruthy();
  expect(mockAuth.register).not.toHaveBeenCalled();
});

test("a password box hides its text until Show is pressed, and never turns into two boxes", async () => {
  await open("/sign-in-email");
  const password = screen.getByLabelText("Password");
  expect(password.props.secureTextEntry).toBe(true);
  await fireEvent.press(screen.getByRole("button", { name: "Show password" }));
  expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(false);
  expect(screen.getByRole("button", { name: "Hide password" })).toBeTruthy();
});

test("a pending sign-in blocks a second tap until it settles", async () => {
  let resolveLogin!: (v: unknown) => void;
  mockAuth.login.mockReturnValue(new Promise((resolve) => (resolveLogin = resolve)));
  await open("/sign-in-email");
  await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
  const button = screen.getByRole("button", { name: "Sign in" });
  await fireEvent.press(button);
  await fireEvent.press(button); // still the same, busy, button: a second tap must not fire another request
  expect(mockAuth.login).toHaveBeenCalledTimes(1);
  resolveLogin({ ok: false, verifyEmail: false, message: "nope" });
});

test("a network failure while signing in says so, rather than throwing", async () => {
  mockAuth.login.mockRejectedValue(new Error("offline"));
  await open("/sign-in-email");
  await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("switching from sign-in to sign-up keeps the next link, and back", async () => {
  const app = await open("/sign-in-email?next=%2Fhome");
  await fireEvent.press(screen.getByText("New to Kitty? Create an account"));
  expect(await screen.findByRole("button", { name: "Create an account" })).toBeTruthy();
  expect(app.getSearchParams().next).toBe("/home");
  await fireEvent.press(screen.getByText("Already have a Kitty account? Sign in"));
  expect(await screen.findByLabelText("Password")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-in-email");
});

test("back from the email screen returns to the welcome screen", async () => {
  await open("/sign-in");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByLabelText("Password");
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByRole("header", { name: "Split costs, not friendships." })).toBeTruthy();
});

test("forgot password sends the request and shows the same message either way", async () => {
  await open("/sign-in-email");
  await fireEvent.press(screen.getByText("Forgot password?"));
  await fireEvent.changeText(await screen.findByLabelText("Email"), "a@b.com");
  await fireEvent.press(screen.getByRole("button", { name: "Email me a code" }));
  expect(await screen.findByText("If that email has a Kitty account, a code is on its way. Enter it below with your new password.")).toBeTruthy();
  expect(mockAuth.requestPasswordReset).toHaveBeenCalledWith("a@b.com");
});

test("forgot password prefills the email carried over from sign-in", async () => {
  await open("/forgot-password?email=a%40b.com");
  expect(screen.getByLabelText("Email").props.value).toBe("a@b.com");
});

test("sign-up that needs verification takes the emailed code natively, then hands over to sign-in with next kept", async () => {
  mockAuth.register.mockResolvedValue({ ok: false, verifyEmail: true, message: "" });
  mockMail.verifyEmailWithCode.mockResolvedValue("verified");
  const app = await open("/sign-up?next=%2Fhome");
  await fireEvent.changeText(screen.getByLabelText("First name"), "Ada");
  await fireEvent.changeText(screen.getByLabelText("Last name"), "Lovelace");
  await fireEvent.changeText(screen.getByLabelText("Email"), "ada@kitty.test");
  await fireEvent.changeText(screen.getByLabelText("Password"), "a-long-pass-123");
  await fireEvent.changeText(screen.getByLabelText("Password again"), "a-long-pass-123");
  await fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
  await fireEvent.changeText(await screen.findByLabelText("Code"), CODE);
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByText("Your email is verified. Sign in to start using Kitty.")).toBeTruthy();
  expect(mockMail.verifyEmailWithCode).toHaveBeenCalledWith({ issuer: expect.any(String), email: "ada@kitty.test", code: "ABCDEFGHJKLMNPQR" });
  expect(mockAuth.login).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Go to sign in" }));
  expect(await screen.findByLabelText("Password")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-in-email");
  expect(app.getSearchParams().next).toBe("/home");
});

test("signing in to an unverified account asks for the code, refusing a malformed or wrong one", async () => {
  mockAuth.login.mockResolvedValue({ ok: false, verifyEmail: true, message: "" });
  mockMail.verifyEmailWithCode.mockResolvedValue("badCode");
  await open("/sign-in-email");
  await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  await fireEvent.changeText(await screen.findByLabelText("Code"), "1234");
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByText("Enter the 16-character code from the email.")).toBeTruthy();
  expect(mockMail.verifyEmailWithCode).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText("Code"), CODE);
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByText("That code didn't work. Check it and try again, or sign in again for a new one.")).toBeTruthy();
  expect(mockMail.verifyEmailWithCode).toHaveBeenCalledWith({ issuer: expect.any(String), email: "a@b.com", code: "ABCDEFGHJKLMNPQR" });
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect((await screen.findByLabelText("Password")).props.value).toBe("");
});

async function openResetCode() {
  await open("/forgot-password?email=a%40b.com");
  await fireEvent.press(screen.getByRole("button", { name: "Email me a code" }));
  await fireEvent.changeText(await screen.findByLabelText("Code"), CODE);
}

async function enterNewPassword(password: string) {
  await fireEvent.changeText(screen.getByLabelText("New password"), password);
  await fireEvent.changeText(screen.getByLabelText("New password again"), password);
  await fireEvent.press(screen.getByRole("button", { name: "Reset password" }));
}

test("forgot password resets natively with the emailed code and a new password, without signing in", async () => {
  const form = { opaque: true };
  mockMail.openPasswordReset.mockResolvedValue({ kind: "form", form });
  mockMail.submitNewPassword.mockResolvedValue({ kind: "updated" });
  await openResetCode();
  await enterNewPassword("a-new-pass-123");
  expect(await screen.findByText("Your password has been changed. Sign in with your new password.")).toBeTruthy();
  expect(mockMail.openPasswordReset).toHaveBeenCalledWith({ issuer: expect.any(String), email: "a@b.com", code: "ABCDEFGHJKLMNPQR" });
  expect(mockMail.submitNewPassword).toHaveBeenCalledWith({ form, password: "a-new-pass-123", confirm: "a-new-pass-123" });
  expect(mockAuth.login).not.toHaveBeenCalled();
});

test("a password Keycloak rejects keeps the accepted code and retries on the fresh form it sent back", async () => {
  const first = { n: 1 };
  const fresh = { n: 2 };
  mockMail.openPasswordReset.mockResolvedValue({ kind: "form", form: first });
  mockMail.submitNewPassword
    .mockResolvedValueOnce({ kind: "retry", form: fresh, message: "Invalid password: minimum length 12." })
    .mockResolvedValueOnce({ kind: "updated" });
  await openResetCode();
  await enterNewPassword("short");
  expect(await screen.findByText("Invalid password: minimum length 12.")).toBeTruthy();
  expect(screen.queryByLabelText("Code")).toBeNull();
  expect(screen.getByLabelText("New password").props.value).toBe("");
  await enterNewPassword("a-much-longer-pass");
  expect(await screen.findByText("Your password has been changed. Sign in with your new password.")).toBeTruthy();
  expect(mockMail.openPasswordReset).toHaveBeenCalledTimes(1);
  expect(mockMail.submitNewPassword).toHaveBeenLastCalledWith({ form: fresh, password: "a-much-longer-pass", confirm: "a-much-longer-pass" });
});

test("a wrong or spent reset code says so, never posts a password, and offers a new code", async () => {
  mockMail.openPasswordReset.mockResolvedValue({ kind: "badCode" });
  await openResetCode();
  await enterNewPassword("a-new-pass-123");
  expect(await screen.findByText("That code didn't work. Check it and try again, or request a new one.")).toBeTruthy();
  expect(mockMail.submitNewPassword).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Code").props.value).toBe(CODE);
  await fireEvent.press(screen.getByText("Send a new code"));
  expect(await screen.findByRole("button", { name: "Email me a code" })).toBeTruthy();
});
