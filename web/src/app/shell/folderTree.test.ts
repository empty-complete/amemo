import { addressAuthor, authorOf, treeAuthor, writersOf } from "./folderTree";

test("several authors are one filter in the order of the menu", () => {
  expect(authorOf(["others", "mine"])).toBe("mine,others");
  expect(writersOf("others,mine")).toEqual(["mine", "others"]);
  expect(authorOf([])).toBe("all");
  // Catalyst's own notes stand in a node of their own, so its records are asked for without them
  expect(treeAuthor("mine,keeper")).toBe("library,mine,keeper");
  expect(treeAuthor("mine,agents")).toBe("mine,agents");
});

test.each([
  ["mine", "mine"],
  ["agents,mine", "mine,agents"],
  ["library,keeper", "library,keeper"],
  ["library", "library"],
  ["memory", "memory"],
  ["mine,nobody", "mine"],
  ["nobody", undefined],
])("an address with author=%s asks for %s", (value, asked) => {
  expect(addressAuthor(value)).toBe(asked);
});
