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

test("the chips as the service takes them: the names of one person together, the time as its first moment", () => {
  expect(narrow(ALL, new Date(2026, 11, 28, 15))).toEqual({
    crystal: ["a"],
    author: ["person:boris", "person:bob"],
    kind: ["artifact", "detail"],
    tag: ["ветер", "крепёж"],
    since: new Date(2026, 11, 28).toISOString(),
  });
});

test("the address of the results keeps every chip but the authors; kinds of one name come back as one", () => {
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

test("«Все записи» gets the author of the column under its own name, a person by the names they wrote under", () => {
  expect(toRecords([chip("crystal", "a"), chip("author", "keeper")])).toMatchObject({
    crystal: "a",
    author: "library,keeper",
  });
  const person = toRecords([chip("author", "person:boris,person:bob")]);
  expect(person.writers).toEqual(["person:boris", "person:bob"]);
  expect(person.author).toBeUndefined();
});
