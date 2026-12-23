import { type Locator, type Page, expect } from "@playwright/test";

/** A literal piece of a pattern: a member's name or a plan's title, matched exactly as written. */
export const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Today as the group pages date things (Africa/Johannesburg), YYYY-MM-DD: what a date field takes. */
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());

/** The group's Plans tab, reached the way a member does: the group, then its Plans tab. */
export async function openPlans(page: Page, groupId: string): Promise<void> {
  await page.goto(`/groups/${groupId}`);
  await page.getByRole("navigation", { name: "This group" }).getByRole("link", { name: "Plans", exact: true }).click();
  await page.waitForURL(new RegExp(`/groups/${groupId}/planning$`));
}

/** The plan board from before, a step away from the Plans tab under More plan tools. */
export async function openPlanBoard(page: Page, groupId: string): Promise<void> {
  await openPlans(page, groupId);
  await page.getByRole("link", { name: /^Plan board/ }).click();
  await page.waitForURL(new RegExp(`/groups/${groupId}/planning\\?view=board$`));
  await expect(page.getByRole("heading", { level: 2, name: /^(Plan together|Our household)$/ })).toBeVisible();
}

/** One plan's details, chosen from the Plans tab's list (Needs you or On track), not a household's fridge beside it. */
export async function openPlan(page: Page, groupId: string, title: string): Promise<void> {
  await openPlans(page, groupId);
  await page.getByRole("region", { name: /^(Needs you|On track)/ }).getByRole("link", { name: new RegExp(literal(title)) }).click();
  await page.waitForURL(/\/planning\?plan=[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
}

/** Picks a radio button by keyboard, as the plan forms' choices are real radios: focus it, then Space. */
export async function choose(scope: Page | Locator, name: string | RegExp): Promise<void> {
  const radio = scope.getByRole("radio", { name, exact: typeof name === "string" });
  await radio.focus();
  await radio.press("Space");
  await expect(radio).toBeChecked();
}

export type Card = "Pot" | "Budget" | "Bill" | "List";

/**
 * Starts a plan in this group from its Plans tab: Start a plan, one of Kitty's cards, its name and what it's for, then
 * `fill` for whatever its kind takes. Review must show every `shown` fact before Confirm and start; it lands on the plan.
 */
export async function startPlan(page: Page, groupId: string, plan: {
  card: Card; title: string; category: string; fill?: (form: Locator) => Promise<void>; shown?: (string | RegExp)[];
}): Promise<void> {
  await openPlans(page, groupId);
  await page.getByRole("button", { name: "Start a plan" }).click();
  const deal = page.getByRole("region", { name: "What are we planning?" });
  await deal.getByRole("button", { name: new RegExp(`^${plan.card}`) }).click();
  await deal.getByLabel("Name", { exact: true }).fill(plan.title);
  await deal.getByLabel("What's it for?").selectOption(plan.category);
  await plan.fill?.(deal);
  await deal.getByRole("button", { name: "Review" }).click();

  const review = deal.getByRole("group", { name: "Check and start" });
  await expect(review).toContainText(plan.title);
  for (const fact of plan.shown ?? []) await expect(review).toContainText(fact);
  await review.getByRole("button", { name: "Confirm and start" }).click();
  // Kitty deals the card, then the plan opens in this group.
  await page.waitForURL(/\/planning\?plan=[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 2, name: plan.title })).toBeVisible();
}

/** The plan's own figures: the value beside `label` in the facts under its title (not a review's figures). */
export function fact(page: Page, title: string, label: string): Locator {
  return page.getByRole("article", { name: title }).locator("dl").first()
    .locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
}

/** A plan's latest entries, newest first. */
export const latest = (page: Page) => page.getByRole("region", { name: "Latest" });

/**
 * One action in a plan's section (`Money in and out` or `Pay towards it`, or a bill's `Handling and invoices`): its
 * button, an amount when it takes one (typed, then Enter, as a keyboard sends the form), and `before` for anything else on
 * the form. The review must say every `said` line before its confirm button is pressed; then it must say it's saved.
 */
export async function act(page: Page, section: string, action: {
  button: string; amount?: { label: string; value: string }; before?: (form: Locator) => Promise<void>;
  said?: (string | RegExp)[]; confirm: string; saved: string | RegExp;
}): Promise<void> {
  const area = page.getByRole("region", { name: section });
  await area.getByRole("button", { name: action.button, exact: true }).click();
  await action.before?.(area);
  if (action.amount) {
    const field = area.getByLabel(action.amount.label, { exact: true });
    await field.fill(action.amount.value);
    await field.press("Enter");
  }
  const review = area.getByRole("group", { name: "Check and confirm" });
  for (const line of action.said ?? []) await expect(review).toContainText(line);
  await review.getByRole("button", { name: action.confirm, exact: true }).click();
  await expect(area).toContainText(action.saved);
  await expect(review).toHaveCount(0);
}
