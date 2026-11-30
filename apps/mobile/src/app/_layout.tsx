import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { AuthProvider } from "../auth/AuthProvider";
import { createKeycloakClient } from "../auth/client";
import { secureTokenStore } from "../auth/secure-store";
import { config } from "../config";
import { AiProvider } from "../ai";
import { LedgerProvider } from "../ledger";
import { OfflineProvider } from "../offline/OfflineProvider";

const keycloak = createKeycloakClient(config.authIssuer);

export default function RootLayout() {
  return (
    <AuthProvider client={keycloak} store={secureTokenStore}>
      <LedgerProvider>
        <OfflineProvider>
          <AiProvider>
            {/* The app has only a light theme, so the bar's icons stay dark even when the phone is in dark mode. */}
            <StatusBar style="dark" />
            <Slot />
          </AiProvider>
        </OfflineProvider>
      </LedgerProvider>
    </AuthProvider>
  );
}
