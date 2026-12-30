import { useEffect, useRef, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { Slot } from "expo-router";
import { AuthProvider, useAuth } from "../auth/AuthProvider";
import { createKeycloakClient } from "../auth/client";
import { secureTokenStore } from "../auth/secure-store";
import { config } from "../config";
import { AiProvider } from "../ai";
import { AppearanceShell } from "../appearance";
import { LedgerProvider } from "../ledger";
import { useOwedTokenDeletion } from "../notifications/privacy";
import { OfflineProvider } from "../offline/OfflineProvider";

const keycloak = createKeycloakClient(config.authIssuer);

export default function RootLayout() {
  return (
    <AppearanceShell>
      <AuthProvider client={keycloak} store={secureTokenStore}>
        <LedgerProvider>
          <OfflineProvider>
            <AiProvider>
              <OwedTokenDeletion />
              <LiveSlot />
            </AiProvider>
          </OfflineProvider>
        </LedgerProvider>
      </AuthProvider>
    </AppearanceShell>
  );
}

/** Here, not in (app): it's mostly for when no one is signed in. */
function OwedTokenDeletion() {
  useOwedTokenDeletion(useAuth().status);
  return null;
}

// Android can keep Fabric's old text measurements when only fontScale changes.
// Briefly change the available width by one dp to remeasure the mounted
// screen without replacing the navigator or discarding an in-progress form.
function LiveSlot() {
  const { fontScale } = useWindowDimensions();
  const previous = useRef(fontScale);
  const [measuring, setMeasuring] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "android" || previous.current === fontScale) return;
    previous.current = fontScale;
    setMeasuring(true);
    const timer = setTimeout(() => setMeasuring(false), 120);
    return () => clearTimeout(timer);
  }, [fontScale]);

  return (
    <View style={{ flex: 1, paddingEnd: measuring ? 1 : 0 }}>
      <Slot />
    </View>
  );
}
