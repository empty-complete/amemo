// The destinations of a move, in the order of the library. Only a new record can choose its crystal.
import type { components } from "../../api/schema";
import { inFolder } from "../../app/shell/folderTree";
import type { Crystal } from "../crystals/choice";
import { begins } from "../find/lit";
import { writeGate } from "../team/state";

type Folder = components["schemas"]["Folder"];
export type FolderAt = { path: string; crystal: string | null };
export type MoveRecord = {
  ref: string;
  label?: string;
  /** Not known is different from known to be without a folder. */
  folder?: string | null;
  crystal?: components["schemas"]["CrystalRef"];
};
export type Move = { folder: FolderAt } | { records: MoveRecord[] };
export type Moving = Move | { place: FolderAt };

export const pathsOf = (folders: Folder[]): string[] =>
  folders.flatMap((f) => [f.path, ...pathsOf(f.children)]);
export const leafOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const within = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
export const fits = (from: string, parent: string) => parent !== parentOf(from) && !inFolder(parent, from);

/** The menu and the window ask the same question. Names are taken in the whole registry, across crystals. */
export function folderReason(from: string, parent: string, registry: ReadonlySet<string>) {
  if (!fits(from, parent)) return parent === parentOf(from) ? "here" : "inside";
  if (registry.has(within(parent, leafOf(from)))) return "taken";
}

/** Only a namesake calls for the parent, never the whole path. */
export function placeName(path: string, paths: readonly string[], crystal: string) {
  if (!path) return crystal;
  const name = leafOf(path);
  const up = parentOf(path);
  return up && paths.some((p) => p !== path && leafOf(p) === name) ? `${leafOf(up)} › ${name}` : name;
}

function recordInbox(of: Moving, crystals: Crystal[]) {
  if (!("records" in of) || !of.records.length) return;
  const inbox = crystals.find((c) => c.purpose === "inbox");
  return inbox && of.records.every((r) => r.crystal?.id === inbox.id) ? inbox : undefined;
}

/** Empty folders appear under the main crystal. Filing a capture there changes only its path. */
export function moveCrystals(of: Moving, crystals: Crystal[]) {
  if ("place" in of) return crystals.filter((c) => c.purpose !== "catalyst" && !writeGate(c.remote).create);
  if ("folder" in of)
    return crystals.filter((c) => (of.folder.crystal ? c.id === of.folder.crystal : c.main));
  const inbox = recordInbox(of, crystals);
  if (inbox) return crystals.filter((c) => c === inbox || c.main);
  const ids = new Set(of.records.map((r) => r.crystal?.id));
  // An unknown crystal cannot promise more than the paths all crystals have.
  return ids.has(undefined) ? crystals : crystals.filter((c) => ids.has(c.id));
}

/** The top row and the message after a move name the crystal the records stay in. */
export function moveRoot(of: Moving, crystals: Crystal[]) {
  return crystals.length === 1 ? crystals[0] : recordInbox(of, crystals);
}

export interface Place {
  id: string;
  path: string;
  crystal?: string;
  name: string;
  icon: "folder" | "cloud" | "crystal";
  why?: "here" | "taken";
  children: Place[];
}

function currentFolder(of: Moving) {
  if ("folder" in of) return parentOf(of.folder.path);
  if ("records" in of) {
    const path = of.records[0]?.folder;
    if (path !== undefined && of.records.every((r) => r.folder === path)) return path ?? "";
  }
}

type Branch = { crystal: Crystal; folders: Folder[] };

/** A path can occur in both trees with different children. Keep one row and both sets of children. */
function mergeFolders(folders: Folder[]): Folder[] {
  const byPath = new Map<string, Folder>();
  for (const folder of folders) {
    const other = byPath.get(folder.path);
    const children = other ? mergeFolders([...other.children, ...folder.children]) : folder.children;
    byPath.set(folder.path, { ...folder, children });
  }
  return [...byPath.values()];
}

/** A move has a separate top row, next to the first folders. For a new record the crystals are parents. */
export function moveTree(
  of: Moving,
  branches: Branch[],
  registry: ReadonlySet<string>,
  unfiled: string,
  column: ReadonlySet<string>,
) {
  const placing = "place" in of;
  const from = "folder" in of ? of.folder.path : undefined;
  const here = currentFolder(of);
  const top = placing
    ? undefined
    : moveRoot(
        of,
        branches.map((b) => b.crystal),
      );
  const common = placing || top ? [] : branches.slice(1).map((b) => new Set(pathsOf(b.folders)));
  const open = new Set<string>();
  let count = 0;
  let current: string | undefined;
  function branch(crystal: Crystal | undefined, folders: Folder[]) {
    const make = (path: string, children: Folder[]): Place | null => {
      if (path && !common.every((paths) => paths.has(path))) return null;
      const why = from ? folderReason(from, path, registry) : path === here ? "here" : undefined;
      if (why === "inside") return null;
      const id = `${crystal?.id ?? ""}/${path}`;
      const present = placing
        ? (of.place.crystal ? crystal?.id === of.place.crystal : crystal?.main) && of.place.path === path
        : why === "here";
      if (present) current = id;
      if (path) count++;
      if (column.has(path || `crystal:${crystal?.id}`)) open.add(id);
      return {
        id,
        path,
        crystal: crystal?.id,
        name: path ? leafOf(path) : (crystal?.name ?? unfiled),
        icon: path ? "folder" : crystal?.remote ? "cloud" : "crystal",
        why,
        children: under(children),
      };
    };
    const under = (items: Folder[]): Place[] => items.flatMap((f) => make(f.path, f.children) ?? []);
    const root = make("", placing ? folders : []);
    return [...(root ? [root] : []), ...(placing ? [] : under(folders))];
  }
  const combine = top && branches.length > 1;
  const folders = combine ? mergeFolders(branches.flatMap((b) => b.folders)) : (branches[0]?.folders ?? []);
  const roots = placing ? branches.flatMap((b) => branch(b.crystal, b.folders)) : branch(top, folders);
  const none = !!top && !folders.length;
  const many = count > 12;
  const unfold = (row: Place): boolean => {
    const onWay = row.children.map(unfold).includes(true);
    if (row.children.length && (!many || onWay)) open.add(row.id);
    return onWay || row.id === current;
  };
  for (const root of roots) unfold(root);
  return { roots, open, current, many, count, none, chosen: placing ? current : undefined };
}

/** Only hits and their ancestors survive. Search has its own folds and never guesses between two places. */
export function findPlaces(roots: Place[], words: string) {
  const open = new Set<string>();
  const hits = new Set<string>();
  const allowed: string[] = [];
  function visit(row: Place): Place[] {
    const hit = begins(row.name, words);
    if (hit) {
      hits.add(row.id);
      if (!row.why) allowed.push(row.id);
    }
    const children = row.children.flatMap(visit);
    if (children.length) open.add(row.id);
    return hit || children.length ? [{ ...row, children }] : [];
  }
  const rows = roots.flatMap(visit);
  return { roots: rows, hits, open, chosen: allowed.length === 1 ? allowed[0] : undefined };
}

export function visiblePlaces(roots: Place[], open: ReadonlySet<string>): Place[] {
  return roots.flatMap((row) => [row, ...(open.has(row.id) ? visiblePlaces(row.children, open) : [])]);
}
