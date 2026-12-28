import { remote } from "../../mocks/team";
import type { Crystal } from "../crystals/choice";
import {
  type FolderAt,
  findPlaces,
  moveCrystals,
  moveTree,
  type Place,
  pathsOf,
  placeName,
  visiblePlaces,
} from "./moveTree";

const main: Crystal = { id: "m", name: "Main", main: true, atoms: 0, created_at: "" };
const inbox: Crystal = { ...main, id: "i", name: "Inbox", main: false, purpose: "inbox" };
const work = { ...main, id: "w", name: "Work", main: false, remote: remote() as Crystal["remote"] };
const child = (path: string) => ({ path, name: path, count: 0, children: [] });
const folders = [
  { ...child("A"), children: [child("A/B"), child("A/Борт")] },
  { ...child("X"), children: [child("X/B")] },
  child("Y"),
];
const first = { crystal: main, folders };
const second = { crystal: work, folders: [child("A"), child("Y"), child("Z")] };
const registry = new Set([...pathsOf(folders), "X/A", "Y/a"]);
const column = new Set<string>();
const path = (r: Place) => r.path;
const folder: FolderAt = { path: "A", crystal: main.id };

test("a folder leaves its own branch out, but checks exact names in the whole registry", () => {
  expect(moveCrystals({ folder }, [main, work])).toEqual([main]);
  const tree = moveTree({ folder }, [first], registry, "None", column);
  const rows = visiblePlaces(tree.roots, tree.open);
  expect(rows.map(path)).toEqual(["", "X", "X/B", "Y"]);
  expect(rows.map((r) => r.why)).toEqual(["here", "taken", undefined, undefined]);
  expect(tree.count).toBe(3);
  expect(tree.chosen).toBeUndefined();
  expect(column.size).toBe(0);
});

test("several records see their common paths and only a shared, known place says here", () => {
  const a = { ref: "a", folder: "A", crystal: main };
  const b = { ref: "b", folder: "A", crystal: work };
  expect(moveCrystals({ records: [b] }, [main, work])).toEqual([work]);
  expect(moveCrystals({ records: [a, b] }, [main, work])).toEqual([main, work]);
  const tree = moveTree({ records: [a, b] }, [first, second], registry, "None", column);
  expect(tree.roots.map((r) => r.name)).toEqual(["None", "A", "Y"]);
  expect(tree.roots[1]?.why).toBe("here");
  for (const other of [undefined, null, "Y"]) {
    const records = [a, { ...b, folder: other }];
    expect(moveTree({ records }, [first, second], registry, "None", column).current).toBeUndefined();
  }
  const loose = moveTree({ records: [{ ...a, folder: null }] }, [first], registry, "None", column);
  expect(loose.roots[0]).toMatchObject({ name: "Main", why: "here" });
});

test("only inbox records can use the main folders alongside their own", () => {
  const local = { ...work, remote: null };
  const crystals = [main, inbox, local];
  const of = { records: [{ ref: "a", folder: null, crystal: { id: inbox.id, name: inbox.name } }] };
  const sources = moveCrystals(of, crystals);
  expect(sources).toEqual([main, inbox]);
  const branches = sources.map((crystal) => ({ crystal, folders: crystal.main ? folders : [] }));
  const tree = moveTree(of, branches, registry, "None", column);
  expect(tree.none).toBe(false);
  expect(tree.roots[0]).toMatchObject({ name: "Inbox", crystal: inbox.id, why: "here" });
  expect(visiblePlaces(tree.roots, tree.open).map(path)).toEqual(["", ...pathsOf(folders)]);
  const other = { ref: "b", crystal: local };
  expect(moveCrystals({ records: [other] }, crystals)).toEqual([local]);
  expect(moveCrystals({ records: [...of.records, other] }, crystals)).toEqual([inbox, local]);
});

test("inbox records combine children of a shared path, mixed records keep only common paths", () => {
  const own = { crystal: inbox, folders: [{ ...child("A"), children: [child("A/B"), child("A/C")] }] };
  const a = { ref: "a", crystal: inbox, folder: "A/C" };
  const b = { ...a, ref: "b" };
  const of = { records: [a, b] };
  expect(moveCrystals(of, [main, inbox, work])).toEqual([main, inbox]);
  const tree = moveTree(of, [first, own], registry, "None", column);
  const rows = visiblePlaces(tree.roots, tree.open);
  expect(rows.map(path)).toEqual(["", "A", "A/B", "A/Борт", "A/C", "X", "X/B", "Y"]);
  expect(rows.find((r) => r.path === "A/C")?.why).toBe("here");
  const mixed = { records: [a, { ...b, crystal: main }] };
  const shared = moveTree(mixed, [first, own], registry, "None", column);
  expect(shared.roots[0]?.name).toBe("None");
  expect(visiblePlaces(shared.roots, shared.open).map(path)).toEqual(["", "A", "A/B"]);
});

test("a new record can choose a writable crystal itself or one of its folders", () => {
  const of = { place: { path: "Y", crystal: work.id } };
  const read = { ...work, id: "r", remote: remote({ role: "reader" }) as Crystal["remote"] };
  const own = { ...main, id: "c", purpose: "catalyst" as const };
  expect(moveCrystals(of, [main, work, read, own])).toEqual([main, work]);
  const tree = moveTree(of, [first, second], registry, "None", column);
  expect(tree.roots.map((r) => r.icon)).toEqual(["crystal", "cloud"]);
  const rows = visiblePlaces(tree.roots, tree.open);
  expect(rows.every((r) => !r.why)).toBe(true);
  expect(rows.find((r) => r.id === tree.chosen)).toMatchObject({ path: "Y", crystal: "w" });
});

test("letters keep the way to a hit and choose exactly one available match", () => {
  const records = [{ ref: "a", folder: "A/B", crystal: main }];
  const { roots } = moveTree({ records }, [first], registry, "None", column);
  const result = findPlaces(roots, "b");
  const rows = visiblePlaces(result.roots, result.open);
  expect(rows.map(path)).toEqual(["A", "A/B", "X", "X/B"]);
  expect(result.hits.size).toBe(2);
  expect(result.chosen).toBe(rows[3]?.id);
  expect(findPlaces(roots, "орт").roots).toEqual([]);
  expect(findPlaces(roots, "бор").hits.size).toBe(1);
  const other = moveTree({ place: folder }, [first], registry, "None", column);
  expect(findPlaces(other.roots, "B").chosen).toBeUndefined();
});

test("more than twelve folders keep the column folds and open the way to the current folder", () => {
  const branch = { ...first, folders: [...folders, ...Array.from({ length: 7 }, (_, i) => child(`${i}`))] };
  const of = { records: [{ ref: "a", folder: "A/B", crystal: main }] };
  const tree = moveTree(of, [branch], registry, "None", column);
  expect(tree.many).toBe(true);
  expect(visiblePlaces(tree.roots, tree.open).map(path)).toContain("A/B");
  expect(visiblePlaces(tree.roots, tree.open).map(path)).not.toContain("X/B");
  const opened = moveTree(of, [branch], registry, "None", new Set(["X"]));
  expect(visiblePlaces(opened.roots, opened.open).map(path)).toContain("X/B");
  expect(moveTree({ folder }, [branch], registry, "None", column).many).toBe(false);
});

test("a place with a namesake includes just its immediate parent", () => {
  expect(placeName("Top/A/B", ["Top/A/B", "B"], "Main")).toBe("A › B");
  expect(placeName("Top/A/B", ["Top/A/B"], "Main")).toBe("B");
  expect(placeName("", [], "Main")).toBe("Main");
});
