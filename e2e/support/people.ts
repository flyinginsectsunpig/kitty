import { randomBytes } from "node:crypto";
import { type Browser, type Page, expect } from "@playwright/test";
import { createKeycloakUser } from "./keycloak";

export interface Person {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  /** How Kitty names them: the token's name claim, "First Last". */
  displayName: string;
}

export interface Actor {
  person: Person;
  page: Page;
}

const token = () => randomBytes(4).toString("hex");

/** A new, verified person with a random email, so tests never share users (and can run in parallel). */
export async function createUser(firstName = "Thandi"): Promise<Person> {
  const id = token();
  const person: Person = {
    email: `e2e-${id}@kitty.test`,
    password: `E2e-${randomBytes(12).toString("hex")}`,
    firstName,
    lastName: `E2e${id}`,
    displayName: `${firstName} E2e${id}`,
  };
  await createKeycloakUser(person);
  return person;
}

/** Signs in the way a person does: Kitty's button, then Keycloak's login page. */
export async function signIn(page: Page, person: Person): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in or create an account" }).click();
  await page.waitForURL(/\/(auth\/)?realms\/kitty\//); // Aspire serves /realms/kitty/, Compose /auth/realms/kitty/
  await page.locator("#username").fill(person.email);
  await page.locator("#password").fill(person.password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
}

/** Thandi and Sipho, each signed in on their own phone (a separate browser context). */
export async function twoPeople(browser: Browser): Promise<{ thandi: Actor; sipho: Actor; close(): Promise<void> }> {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [thandi, sipho] = await Promise.all(
    (["Thandi", "Sipho"] as const).map(async (name, i) => {
      const person = await createUser(name);
      const page = await contexts[i]!.newPage();
      await signIn(page, person);
      return { person, page };
    }),
  );
  return { thandi: thandi!, sipho: sipho!, close: async () => void (await Promise.all(contexts.map((c) => c.close()))) };
}
