import { expect, test } from "@playwright/test";
import { createUser, signIn } from "../support/people";

test("a new person can sign in and sees their groups page", async ({ page }) => {
  const person = await createUser();
  await signIn(page, person);
  await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
});
