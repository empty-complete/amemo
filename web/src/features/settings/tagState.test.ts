import { followRename, renamed } from "./tagState";

const SCOPE = "amemo.map.scope";

afterEach(() => {
  localStorage.removeItem(SCOPE);
  vi.restoreAllMocks();
});

test("the old name becomes the new one, once; a list without it stays the same object", () => {
  expect(renamed(["a", "yfxer", "научка"], "yfxer", "научка")).toEqual(["a", "научка"]);
  const list = ["a", "b"];
  expect(renamed(list, "yfxer", "научка")).toBe(list);
});

test("the map filter remembered on this device follows the rename", () => {
  localStorage.setItem(SCOPE, JSON.stringify({ tag: ["yfxer"], folder: "x" }));
  followRename("yfxer", "научка");
  expect(JSON.parse(localStorage.getItem(SCOPE) ?? "{}")).toEqual({ tag: ["научка"], folder: "x" });
  followRename("нет", "да");
  expect(JSON.parse(localStorage.getItem(SCOPE) ?? "{}")).toEqual({ tag: ["научка"], folder: "x" });
});

test("a storage that throws breaks nothing", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("no storage");
  });
  expect(() => followRename("a", "b")).not.toThrow();
});
