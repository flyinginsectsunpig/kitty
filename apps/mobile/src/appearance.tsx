import { DarkTheme, DefaultTheme, ThemeProvider, type Theme } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import { dark, light } from "./theme";

/** React Navigation's theme (headers, the page behind screens) from Kitty's palette for the setting. */
export function navigationTheme(scheme: "light" | "dark"): Theme {
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const c = scheme === "dark" ? dark : light;
  return { ...base, colors: { ...base.colors, primary: c.brand600, background: c.bg, card: c.card, text: c.text, border: c.border } };
}

/**
 * Follows the phone's light or dark setting outside the screens themselves: navigation headers, the status bar's
 * icons, and the native window behind the app (seen during transitions and behind the keyboard).
 */
export function AppearanceShell({ children }: { children: ReactNode }) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  useEffect(() => {
    SystemUI.setBackgroundColorAsync((scheme === "dark" ? dark : light).bg).catch(() => {}); // cosmetic: never block the app
  }, [scheme]);
  return (
    <ThemeProvider value={navigationTheme(scheme)}>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      {children}
    </ThemeProvider>
  );
}
