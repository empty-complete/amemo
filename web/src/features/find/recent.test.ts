import { placeOf, recent, type Seen } from "./recent";

const record = (n: number): Seen => ({ of: "record", id: `atm:${n}`, name: `Запись ${n}` });
const names = (owner: string) => recent.of(owner).map((x) => x.name);

afterEach(() => recent.forget());

test("the last opened stands first and once; another person of this computer has a list of their own", () => {
  for (const n of [1, 2, 1]) recent.add("base anna", record(n));
  recent.add("base boris", record(3));
  recent.add("base anna", { ...record(2), name: "Новое имя" });
  expect(names("base anna")).toEqual(["Новое имя", "Запись 1"]);
  expect(names("base boris")).toEqual(["Запись 3"]);
  expect(names("other base anna")).toEqual([]);
  recent.drop("base anna", "record:atm:1");
  expect(names("base anna")).toEqual(["Новое имя"]);
});

test("fifty things of each of the last three people are kept, and «Выйти» leaves nothing", () => {
  for (let n = 0; n < 60; n += 1) recent.add("one", record(n));
  expect(recent.of("one")).toHaveLength(50);
  for (const owner of ["two", "three", "four"]) recent.add(owner, record(1));
  expect(names("one")).toEqual([]);
  expect(localStorage.getItem("amemo.recent")).toContain("Запись 1");
  recent.forget();
  expect(names("four")).toEqual([]);
  expect(localStorage.getItem("amemo.recent")).toBeNull();
});

test("a page is a thing only when it shows one: a crystal or a folder without filters, a record, a file", () => {
  expect(placeOf("/atom/atm%3A1", {})).toEqual({ of: "record", id: "atm:1" });
  expect(placeOf("/object/obj:2", {})).toEqual({ of: "document", id: "obj:2" });
  expect(placeOf("/records", { crystal: "c", author: "mine", tag: [] })).toEqual({ of: "crystal", id: "c" });
  expect(placeOf("/records", { crystal: "c", folder: "Акты/Май" })).toEqual({
    of: "folder",
    id: "Акты/Май",
    crystal: "c",
  });
  expect(placeOf("/records", { crystal: "c", kind: ["fact"] })).toBeNull();
  expect(placeOf("/records", { crystal: "c", folder: "-" })).toBeNull();
  expect(placeOf("/news", {})).toBeNull();
});
