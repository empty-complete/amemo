import { familyFrom } from "./families";

const kinds = [
  { code: "fact", family: "source" as const },
  { code: "note", family: "work" as const },
  { code: "project", family: "object" as const },
  { code: "lesson" },
];

test("the family comes from the kind vocabulary only", () => {
  expect(familyFrom(kinds, "fact")).toBe("source");
  expect(familyFrom(kinds, "project")).toBe("object");
  expect(familyFrom(kinds, "lesson")).toBe("work");
  expect(familyFrom(kinds, "unknown_kind")).toBe("work");
});

test("before the vocabulary arrives every kind is work", () => {
  expect(familyFrom(undefined, "project")).toBe("work");
});
