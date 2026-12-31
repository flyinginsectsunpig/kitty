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

// Which website the stack serves: the companion site by default, or the full one, whose web container has
// KITTY_WEB_UI=full (docs/web-retirement.md says how to start that). E2E_WEB_UI=full runs the full one's journeys.
const webUi = process.env.E2E_WEB_UI || "companion";
if (webUi !== "companion" && webUi !== "full") throw new Error(`E2E_WEB_UI is "${webUi}": use "full", or leave it out.`);

// What needs the full website. Named one by one, so a new spec or test runs by default.
const FULL_SPECS = ["change-expense", "join", "live-table", "plan-journeys", "planning", "roulette", "sign-in", "split-and-settle"];
const FULL_TESTS = [
  "signing in again, with your email shown, fits a 320px screen",
  "a password manager can fill and submit without selecting a box",
  "Kitty Wrapped tells the group's story one moment at a time",
];
const selection =
  webUi === "full"
    ? { testIgnore: "**/companion.spec.ts" }
    : { testIgnore: FULL_SPECS.map((name) => `**/${name}.spec.ts`), grepInvert: FULL_TESTS.map((title) => new RegExp(title)) };

// Said once, not again by each worker, and never left out quietly.
if (process.env.TEST_WORKER_INDEX === undefined)
  console.warn(
    webUi === "full"
      ? "Full website journeys. Not run: companion.spec.ts."
      : `Companion site journeys. Not run, because they need the full website (E2E_WEB_UI=full): ${[...FULL_SPECS.map((name) => `${name}.spec.ts`), ...FULL_TESTS.map((title) => `"${title}"`)].join(", ")}.`,
  );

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
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] }, ...selection }],
});
