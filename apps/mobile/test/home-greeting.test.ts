import { greeting } from "../src/home/greeting";

const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m);

test("greets by time of day", () => {
  expect(greeting(at(4, 59), "Sam")).toBe("Good evening, Sam");
  expect(greeting(at(5), "Sam")).toBe("Good morning, Sam");
  expect(greeting(at(11, 59), "Sam")).toBe("Good morning, Sam");
  expect(greeting(at(12), "Sam")).toBe("Good afternoon, Sam");
  expect(greeting(at(18), "Sam")).toBe("Good evening, Sam");
});

test("uses the first name only", () => {
  expect(greeting(at(9), "Sam Smith")).toBe("Good morning, Sam");
  expect(greeting(at(9), "  Thandi   Mokoena ")).toBe("Good morning, Thandi");
});
