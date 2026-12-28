import { listStart, periodStart } from "./period";

test("a period starts at the local midnight; a month before the 31st ends with its own last day", () => {
  const now = new Date(2027, 2, 31, 15, 40);
  expect(periodStart("today", now)).toEqual(new Date(2027, 2, 31));
  expect(periodStart("week", now)).toEqual(new Date(2027, 2, 24));
  expect(periodStart("month", now)).toEqual(new Date(2027, 1, 28));
  expect(listStart("year", now)).toEqual(new Date(2027, 0, 1));
  expect(periodStart("year", now)).toEqual(new Date(2026, 2, 31));
  expect(periodStart("2026-12-01", now)).toEqual(new Date(2026, 11, 1));
  expect(periodStart("when", now)).toBeNull();
});
