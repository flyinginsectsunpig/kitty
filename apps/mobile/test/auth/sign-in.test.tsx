import { Slot } from "expo-router";
import { renderRouter, screen, fireEvent, waitFor } from "expo-router/testing-library";
import { useEffect } from "react";
import { Text } from "react-native";
import AppLayout from "../../src/app/(app)/_layout";
import AuthCallback from "../../src/app/auth/callback";
import ForgotPassword from "../../src/app/forgot-password";
import Index from "../../src/app/index";
import SignIn from "../../src/app/sign-in";
import SignInEmail from "../../src/app/sign-in-email";
import SignUp from "../../src/app/sign-up";
import { AuthProvider, useAuth } from "../../src/auth/AuthProvider";
import type { AuthClient, AuthOutcome } from "../../src/auth/client";
import { SessionRejected, type TokenStore, type Tokens } from "../../src/auth/tokens";
import { LedgerProvider } from "../../src/ledger";
import { fakeLedger } from "../support/fake-ledger";

function memoryStore(): TokenStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
}

const now = () => Math.floor(Date.now() / 1000);
const good: Tokens = { accessToken: "a", refreshToken: "r", expiresAt: now() + 300, idToken: "id" };

function fakeClient(overrides: Partial<AuthClient> = {}): AuthClient {
  return {
    login: jest.fn(async (): Promise<AuthOutcome> => ({ kind: "signedIn", tokens: good })),
    register: jest.fn(async (): Promise<AuthOutcome> => ({ kind: "signedIn", tokens: good })),
    refresh: jest.fn(async () => good),
    signOut: jest.fn(async () => {}),
    requestPasswordReset: jest.fn(async () => {}),
    ...overrides,
  };
}

function Groups() {
  const { getAccessToken } = useAuth();
  useEffect(() => {
    getAccessToken().catch(() => {});
  }, [getAccessToken]);
  return <Text>Home screen</Text>;
}

async function renderApp(client: AuthClient, store: TokenStore, initialUrl = "/home") {
  const ledger = fakeLedger({}).client; // the app's tree always has one; signed-in screens register for push
  return renderRouter(
    {
      _layout: () => (
        <AuthProvider client={client} store={store}>
          <LedgerProvider client={ledger}>
            <Slot />
          </LedgerProvider>
        </AuthProvider>
      ),
      index: Index,
      "sign-in": SignIn,
      "sign-in-email": SignInEmail,
      "sign-up": SignUp,
      "forgot-password": ForgotPassword,
      "auth/callback": AuthCallback,
      "(app)/_layout": AppLayout,
      "(app)/t/[sessionId]": () => <Text>Table link</Text>,
      "(app)/(tabs)/home": Groups,
    },
    { initialUrl },
  );
}

test("signed-out users land on sign-in", async () => {
  const app = await renderApp(fakeClient(), memoryStore());
  expect(await screen.findByText("Sign in")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-in");
});

test("signing in with the right email and password stores tokens and routes to home", async () => {
  const store = memoryStore();
  const login = jest.fn(async (): Promise<AuthOutcome> => ({ kind: "signedIn", tokens: good }));
  const app = await renderApp(fakeClient({ login }), store);
  await fireEvent.press(await screen.findByText("Sign in"));
  await fireEvent.changeText(await screen.findByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Home screen")).toBeTruthy();
  expect(app.getPathname()).toBe("/home");
  expect(store.data.size).toBe(1);
  expect(login).toHaveBeenCalledWith({ email: "a@b.com", password: "hunter2" });
});

test("a rejected sign-in shows its message and stores nothing", async () => {
  const store = memoryStore();
  const login = jest.fn(async (): Promise<AuthOutcome> => ({ kind: "rejected" }));
  await renderApp(fakeClient({ login }), store);
  await fireEvent.press(await screen.findByText("Sign in"));
  await fireEvent.changeText(await screen.findByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "wrong");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("That email and password don't match. Try again.")).toBeTruthy();
  expect(store.data.size).toBe(0);
});

test("signing up with every field filled in creates the account and lands on home", async () => {
  const store = memoryStore();
  const register = jest.fn(async (): Promise<AuthOutcome> => ({ kind: "signedIn", tokens: good }));
  const app = await renderApp(fakeClient({ register }), store);
  await fireEvent.press(await screen.findByText("Sign up"));
  await fireEvent.changeText(await screen.findByLabelText("First name"), "Ada");
  await fireEvent.changeText(screen.getByLabelText("Last name"), "Lovelace");
  await fireEvent.changeText(screen.getByLabelText("Email"), "ada@kitty.test");
  await fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
  await fireEvent.changeText(screen.getByLabelText("Password again"), "hunter2");
  await fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
  expect(await screen.findByText("Home screen")).toBeTruthy();
  expect(app.getPathname()).toBe("/home");
  expect(register).toHaveBeenCalledWith({ email: "ada@kitty.test", password: "hunter2", firstName: "Ada", lastName: "Lovelace" });
});

test("a registration that needs email verification says so, and stores nothing", async () => {
  const store = memoryStore();
  const register = jest.fn(async (): Promise<AuthOutcome> => ({ kind: "verifyEmail" }));
  await renderApp(fakeClient({ register }), store);
  await fireEvent.press(await screen.findByText("Sign up"));
  await fireEvent.changeText(await screen.findByLabelText("First name"), "Ada");
  await fireEvent.changeText(screen.getByLabelText("Last name"), "Lovelace");
  await fireEvent.changeText(screen.getByLabelText("Email"), "ada@kitty.test");
  await fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
  await fireEvent.changeText(screen.getByLabelText("Password again"), "hunter2");
  await fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
  expect(await screen.findByText(/We've emailed a code to ada@kitty\.test/)).toBeTruthy();
  expect(screen.getByLabelText("Code")).toBeTruthy();
  expect(store.data.size).toBe(0);
});

test("the signed-out notice is shown after a forced sign-out", async () => {
  const store = memoryStore();
  await store.set("kitty.tokens", JSON.stringify({ ...good, expiresAt: now() - 10 }));
  await renderApp(fakeClient({ refresh: jest.fn(async () => Promise.reject(new SessionRejected("invalid_grant"))) }), store);
  expect(await screen.findByText("You've been signed out. Sign in again.")).toBeTruthy();
  expect(store.data.size).toBe(0);
});

test("no signal on start-up keeps the user signed in", async () => {
  const store = memoryStore();
  await store.set("kitty.tokens", JSON.stringify({ ...good, expiresAt: now() - 10 }));
  await renderApp(fakeClient({ refresh: jest.fn(async () => Promise.reject(new TypeError("Network request failed"))) }), store);
  expect(await screen.findByText("Home screen")).toBeTruthy();
  expect(screen.queryByText("You've been signed out. Sign in again.")).toBeNull();
  expect(store.data.size).toBe(1);
});

test("the sign-in redirect (kitty://auth/callback) opening the app lands somewhere real", async () => {
  const store = memoryStore();
  await store.set("kitty.tokens", JSON.stringify(good));
  const app = await renderApp(fakeClient(), store, "/auth/callback");
  expect(await screen.findByText("Home screen")).toBeTruthy();
  expect(app.getPathname()).toBe("/home");
});

test("after signing out, the redirect back to the app shows sign-in", async () => {
  const app = await renderApp(fakeClient(), memoryStore(), "/auth/callback");
  expect(await screen.findByText("Sign in")).toBeTruthy();
  expect(app.getPathname()).toBe("/sign-in");
});

test("a signed-out QR scan keeps the whole link, group included, for after sign-in", async () => {
  const store = memoryStore();
  const login = jest.fn(async (): Promise<AuthOutcome> => ({ kind: "signedIn", tokens: good }));
  const app = await renderApp(fakeClient({ login }), store, "/t/s1?g=g1");
  expect(await screen.findByText("Sign in")).toBeTruthy();
  expect(app.getSearchParams().next).toBe("/t/s1?g=g1");
  await fireEvent.press(screen.getByText("Sign in"));
  await fireEvent.changeText(await screen.findByLabelText("Email"), "a@b.com");
  await fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(app.getPathnameWithParams()).toBe("/t/s1?g=g1"));
  expect(await screen.findByText("Table link")).toBeTruthy();
});
