import { Slot } from "expo-router";
import { AuthProvider } from "../auth/AuthProvider";
import { createKeycloakClient } from "../auth/client";
import { secureTokenStore } from "../auth/secure-store";
import { config } from "../config";
import { AiProvider } from "../ai";
import { AppearanceShell } from "../appearance";
import { LedgerProvider } from "../ledger";
import { OfflineProvider } from "../offline/OfflineProvider";

const keycloak = createKeycloakClient(config.authIssuer);

export default function RootLayout() {
  return (
    <AppearanceShell>
      <AuthProvider client={keycloak} store={secureTokenStore}>
        <LedgerProvider>
          <OfflineProvider>
            <AiProvider>
              <Slot />
            </AiProvider>
          </OfflineProvider>
        </LedgerProvider>
      </AuthProvider>
    </AppearanceShell>
  );
}
