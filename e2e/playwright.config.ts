import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// The stack's settings (base URL, Keycloak admin) come from deploy/compose/e2e.env, written by e2e-up.sh, unless CI
// or the shell already set them.
const envFile = fileURLToPath(new URL("../deploy/compose/e2e.env", import.meta.url));
try {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  // No stack started from this checkout: the tests fail at their first request with a clear connection error.
}

const ci = !!process.env.CI;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: ci,
  // One retry in CI, only to capture a trace: a test that needed it still fails the run (no flaky tests).
  retries: ci ? 1 : 0,
  failOnFlakyTests: ci,
  reporter: ci ? [["list"], ["html", { open: "never" }]] : "list",
  // Two people, two sign-ins and a whole journey per test; a stuck click or page names its step within 10–15 s.
  timeout: 60_000,
  // The first sign-in on a cold stack (Keycloak, the Auth.js callback, the ledger's first JWKS fetch) can take more than
  // Playwright's 5 s default; with failOnFlakyTests a slow runner must not turn CI red.
  expect: { timeout: 10_000 },
  use: {
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    baseURL: process.env.E2E_BASE_URL ?? "http://kitty.localhost",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  // Kitty is mobile-first: phone-sized Chromium with touch.
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
});
