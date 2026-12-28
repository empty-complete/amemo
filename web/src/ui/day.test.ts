import { dayOf, isDay, typedDay } from "./day";

test("a day is read in the order of the language, and as the base keeps it", () => {
  for (const x of ["5.11.2026", "05/11/2026", "05112026", "2026-11-05"])
    expect(dayOf(x, "ru")).toBe("2026-11-05");
  for (const x of ["11/5/2026", "11052026", "2026-11-05"]) expect(dayOf(x, "en")).toBe("2026-11-05");
  expect([typedDay("2026-11-05", "ru"), typedDay("2026-11-05", "en")]).toEqual(["05.11.2026", "11/05/2026"]);
});

test("what is no day is none, and stays as it was typed", () => {
  for (const x of ["", "05.1", "31.02.2026", "11/25/2026", "05.11.26", "весной"])
    expect(dayOf(x, "ru")).toBeNull();
  expect(typedDay("31.02.2026", "ru")).toBe("31.02.2026");
  expect(["2026-11-05", "2026-02-31", "05.11.2026", "05.1", ""].filter(isDay)).toEqual(["2026-11-05"]);
});
