// The ordering rule @ shares between the record editor and the quick capture: names that start with what is
// typed come first, then the others by name, eight at most.
import { mentionMatches } from "./mentionKind";

test("names that start with what is typed come first, eight at most", () => {
  const list = ["Иван Анин", "Анна", "Банан", ...Array.from({ length: 10 }, (_, i) => `Ан ${i}`)].map(
    (label, i) => ({
      ref: `atm:${i}`,
      label,
    }),
  );
  const got = mentionMatches(list, "ан");
  expect(got).toHaveLength(8);
  expect(got.every((h) => h.label.toLowerCase().startsWith("ан"))).toBe(true);
  expect(got[0]?.label).toBe("Ан 0");
  // a name with the text inside comes after the ones that start with it
  const few = mentionMatches(list.slice(0, 3), "ан");
  expect(few.map((h) => h.label)).toEqual(["Анна", "Банан", "Иван Анин"]);
  expect(mentionMatches(list, "банан").map((h) => h.label)).toEqual(["Банан"]);
});
