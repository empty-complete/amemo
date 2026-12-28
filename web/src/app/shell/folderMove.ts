import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { folderApi } from "../../api/folders";
import type { components } from "../../api/schema";
import { savedScope, saveScope } from "../../features/map/prefs";
import { enqueue, failed } from "../../features/write/submitQueue";
import { lightUp } from "../../ui/motion/light";
import { inFolder, moveFolderPreferences, remapFolderPath, setFolderOpen } from "./folderTree";

type Folder = components["schemas"]["Folder"];
export const pathsOf = (folders: Folder[]): string[] =>
  folders.flatMap((f) => [f.path, ...pathsOf(f.children)]);
export const leafOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const within = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

/** A folder in the tree: the same path stands under every crystal that has records in it. */
export type FolderAt = { path: string; crystal: string | null };
/** Whether a folder can go into this one ("" — the top of its crystal): not where it is, not into itself. */
export const fits = (from: string, parent: string) => parent !== parentOf(from) && !inFolder(parent, from);

export const wordsOf = (e: unknown) =>
  (e instanceof ApiError ? problemText(e) : String(e)).replace(/\.$/, "");

/** What is done to a folder: a new one, another name, another place. After it the tree goes to the folder. */
export function useFolderMove(folders: Folder[] | undefined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  const paths = useMemo(() => new Set(pathsOf(folders ?? [])), [folders]);
  const [sought, seek] = useState<FolderAt | null>(null);
  // the tree on screen comes from its own queries (by crystal and author): look again once they have arrived
  const loading = useIsFetching({ queryKey: ["folders"] });
  // biome-ignore lint/correctness/useExhaustiveDependencies: loading — the trees on screen changed
  useEffect(() => {
    if (!sought || !paths.has(sought.path)) return;
    const rows = document.querySelectorAll<HTMLElement>(`[data-folder-path="${CSS.escape(sought.path)}"]`);
    const row = [...rows].find((el) => el.dataset.crystal === (sought.crystal ?? ""));
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest" });
    row.focus({ preventScroll: true });
    lightUp(row);
    seek(null);
  }, [sought, paths, loading]);

  /** The folder, everything inside and whatever remembers its path on this device. */
  async function take(source: string, destination: string) {
    const { from, to } = await folderApi.rename(source, destination);
    moveFolderPreferences(from, to);
    const scope = savedScope();
    if (scope.folder) {
      const folder = remapFolderPath(scope.folder, from, to);
      if (folder !== scope.folder) saveScope({ ...scope, folder });
    }
    const active = router.state.location.search.folder;
    if (active && inFolder(active, from)) {
      await navigate({
        search: (prev) => ({ ...prev, folder: remapFolderPath(active, from, to) }) as never,
        replace: true,
      });
    }
    await Promise.all(
      ["folders", "records", "records-about", "record", "history", "changes", "graph"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  return {
    /** Another name in the same place; throws the refusal of the service. */
    async rename({ path, crystal }: FolderAt, name: string) {
      const to = within(parentOf(path), name);
      await take(path, to);
      seek({ path: to, crystal });
    },
    /** A new folder; throws the refusal of the service. An empty folder stands in the main crystal: main is its id
     * in the tree. */
    async create(parent: string, name: string, main: string | null) {
      const path = within(parent, name);
      await folderApi.create(path);
      if (main) setFolderOpen(`crystal:${main}`, true);
      for (let at = parent; at; at = parentOf(at)) setFolderOpen(at, true);
      seek({ path, crystal: main });
      await qc.invalidateQueries({ queryKey: ["folders"] });
    },
    /** Another place in the same crystal ("" — the top): at once, with «Отменить». */
    move({ path, crystal }: FolderAt, parent: string) {
      if (!fits(path, parent)) return;
      const name = leafOf(path);
      const to = within(parent, name);
      if (paths.has(to)) return failed(t("tree.taken", { name }));
      const what = t("folders.moved", { to: parent ? leafOf(parent) : t("folders.root") });
      const go = async (a: string, b: string) => {
        await take(a, b);
        seek({ path: b, crystal });
      };
      enqueue({
        label: name,
        what,
        toast: what,
        kind: "move",
        about: [],
        body: { proposals: [], links: [] },
        apply: () => go(path, to),
        revert: () => go(to, path),
      });
    },
  };
}
