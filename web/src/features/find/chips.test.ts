import type { KindGroup } from "../records/kindGroups";
import { type Chip, fromSearch, narrow, toRecords, toSearch, withChip } from "./chips";

const chip = (of: Chip["of"], value: string): Chip => ({ of, value });
const PART = [{ label: "Изделие", codes: ["artifact", "detail"], aliases: [] }] as unknown as KindGroup[];
const ALL = [
  chip("crystal", "a"),
  chip("author", "person:boris,person:bob"),
  chip("kind", "artifact,detail"),
  chip("tag", "ветер"),
  chip("tag", "крепёж"),
  chip("when", "today"),
];

test("the service gets every name of a person and the start of the period", () => {
  expect(narrow(ALL, new Date(2026, 11, 28, 15))).toEqual({
    crystal: ["a"],
    author: ["person:boris", "person:bob"],
    kind: ["artifact", "detail"],
    tag: ["ветер", "крепёж"],
    since: new Date(2026, 11, 28).toISOString(),
  });
});

test("the address omits authors and restores kinds with one name as one chip", () => {
  const search = toSearch(ALL);
  expect(search).toEqual({
    crystal: ["a"],
    kind: ["artifact", "detail"],
    tag: ["ветер", "крепёж"],
    period: "today",
  });
  expect(fromSearch(search, PART)).toEqual(ALL.filter((x) => x.of !== "author"));
});

test("one of a kind is chosen once, and another time takes the place of the first", () => {
  const two = [chip("kind", "artifact,detail"), chip("when", "today")];
  expect(withChip(two, chip("kind", "detail"))).toEqual(two);
  expect(withChip(two, chip("when", "week"))).toEqual([two[0], chip("when", "week")]);
});

test("«Все записи» gets the column author or all the names a person wrote under", () => {
  expect(toRecords([chip("crystal", "a"), chip("author", "keeper")])).toMatchObject({
    crystal: "a",
    author: "library,keeper",
  });
  // several stand in the column too; with a person among them they are the filter of the page
  const both = toRecords([chip("author", "agents"), chip("author", "mine")]);
  expect(both).toMatchObject({ author: "mine,agents" });
  expect(both.writers).toBeUndefined();
  const mixed = toRecords([chip("author", "mine"), chip("author", "person:boris")]);
  expect(mixed.writers).toEqual(["mine", "person:boris"]);
  const person = toRecords([chip("author", "person:boris,person:bob")]);
  expect(person.writers).toEqual(["person:boris", "person:bob"]);
  expect(person.author).toBeUndefined();
});
