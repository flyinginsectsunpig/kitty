import type { LedgerClient } from "@kitty/api-client";
import { Slot } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import type { ComponentType } from "react";
import AppLayout from "../../src/app/(app)/_layout";
import { AuthProvider } from "../../src/auth/AuthProvider";
import type { AuthClient } from "../../src/auth/client";
import type { TokenStore } from "../../src/auth/tokens";
import { AiProvider, type AiClient } from "../../src/ai";
import { LedgerProvider } from "../../src/ledger";
import { OfflineProvider } from "../../src/offline/OfflineProvider";
import { fakeAccessToken } from "./token";

export function memoryStore(): TokenStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
}

export const fakeAuthClient = (): AuthClient => ({
  login: jest.fn(async () => ({ kind: "rejected" as const })),
  register: jest.fn(async () => ({ kind: "rejected" as const })),
  refresh: jest.fn(async () => Promise.reject(new Error("no refresh in tests"))),
  signOut: jest.fn(async () => {}),
  requestPasswordReset: jest.fn(async () => {}),
});

/**
 * Renders signed-in app routes (keys under "(app)/") against a fake ledger. `ledger` undefined is the app's own client,
 * which sends the signed-in person's token through the global fetch (for tests about whose request it is).
 */
export async function renderApp(routes: Record<string, ComponentType<any>>, ledger: LedgerClient | undefined, initialUrl: string, ai?: AiClient) {
  const store = memoryStore();
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  await store.set("kitty.tokens", JSON.stringify({ accessToken: fakeAccessToken(), refreshToken: "r", expiresAt, idToken: "id" }));
  const authClient = fakeAuthClient();
  const app = await renderRouter(
    {
      _layout: () => (
        <AuthProvider client={authClient} store={store}>
          <LedgerProvider client={ledger}>
            <OfflineProvider>
              <AiProvider client={ai}>
                <Slot />
              </AiProvider>
            </OfflineProvider>
          </LedgerProvider>
        </AuthProvider>
      ),
      "(app)/_layout": AppLayout,
      "sign-in": () => null,
      ...routes,
    },
    { initialUrl },
  );
  return { app, store, authClient };
}
