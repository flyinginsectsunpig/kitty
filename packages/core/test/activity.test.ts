import { expect, test } from "vitest";
import { activitySentence, describeActivity } from "../src/activity";

test("an expense names its description and amount", () => {
  expect(describeActivity("expense", { description: "Petrol", amountMinor: 60000, currency: "ZAR" })).toMatch(/^expense "Petrol" \(R\s600,00\)$/);
});

test("a settlement is a payment with its amount", () => {
  expect(describeActivity("settlement", { amountMinor: 500, currency: "ZAR" })).toMatch(/^a payment \(R\s5,00\)$/);
});

test("a member is their display name", () => expect(describeActivity("member", { displayName: "Sam" })).toBe("Sam"));

test("a group is named when the snapshot has one", () => {
  expect(describeActivity("group", { name: "Flat" })).toBe('the group "Flat"');
  expect(describeActivity("group", {})).toBe("the group");
});

test("an unknown currency drops the amount instead of throwing", () => {
  expect(describeActivity("expense", { description: "X", amountMinor: 1, currency: "XXX" })).toBe('expense "X"');
});

test("no snapshot falls back to the entity type", () => expect(describeActivity("expense", null)).toBe("expense"));

test("an expense a schedule added says so", () => {
  expect(
    describeActivity("expense", { description: "Rent", amountMinor: 1200000, currency: "ZAR", recurringScheduleId: "s1" }),
  ).toMatch(/^expense "Rent" \(R\s12\s000,00\), added automatically$/);
});

test("a repeating schedule is named", () => {
  expect(describeActivity("recurring", { description: "Rent", amountMinor: 1200000, currency: "ZAR" })).toMatch(
    /^repeating expense "Rent" \(R\s12\s000,00\)$/,
  );
});

const entry = (over: Partial<Parameters<typeof activitySentence>[0]> = {}) => ({
  actorDisplayName: "Zee",
  actorUserId: "user-zee",
  entityType: "expense",
  action: "created",
  before: null,
  after: { description: "Petrol", amountMinor: 60000, currency: "ZAR" },
  ...over,
});

test("your own actions say You", () => {
  expect(activitySentence(entry(), "user-zee")).toMatch(/^You created expense "Petrol" \(R\s600,00\)$/);
});

test("someone else's actions use their name", () => {
  expect(activitySentence(entry(), "user-sam")).toMatch(/^Zee created expense "Petrol"/);
});

test("adding yourself to a group reads as joining it", () => {
  const joined = entry({ entityType: "member", after: { displayName: "Zee", userId: "user-zee" } });
  expect(activitySentence(joined, "user-zee")).toBe("You joined the group");
  expect(activitySentence(joined, "user-sam")).toBe("Zee joined the group");
});

test("adding someone else is still created", () => {
  const added = entry({ entityType: "member", after: { displayName: "Sam", userId: null } });
  expect(activitySentence(added, "user-zee")).toBe("You created Sam");
});

test("a deletion describes what was there before", () => {
  const deleted = entry({ action: "deleted", before: { description: "Petrol", amountMinor: 60000, currency: "ZAR" }, after: null });
  expect(activitySentence(deleted, null)).toMatch(/^Zee deleted expense "Petrol"/);
});

test("claiming a placeholder through an invite reads as joining", () => {
  const claimed = entry({ entityType: "member", action: "updated", before: { displayName: "Friend", userId: null }, after: { displayName: "Friend", userId: "user-zee" } });
  expect(activitySentence(claimed, "user-zee")).toBe("You joined the group");
  expect(activitySentence(claimed, "user-sam")).toBe("Zee joined the group");
});

test("renaming yourself is still an update", () => {
  const renamed = entry({ entityType: "member", action: "updated", before: { displayName: "Z", userId: "user-zee" }, after: { displayName: "Zee", userId: "user-zee" } });
  expect(activitySentence(renamed, "user-zee")).toBe("You updated Zee");
});
