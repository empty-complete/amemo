import { type InfiniteData, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { lazy, useCallback } from "react";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { type Move, type MoveRecord, moveCrystals, pathsOf, placeName } from "./moveTree";
import { enqueue } from "./submitQueue";

export const MoveDialog = lazy(() => import("./MoveDialog").then((m) => ({ default: m.MoveDialog })));

type List = components["schemas"]["RecordList"];

/** В дереве остаётся выбор и в свёрнутых папках. Перетащить запись можно и из списка на странице. */
export function cachedRecords(qc: QueryClient, refs: string[], drag = false): MoveRecord[] {
  const known = new Map<string, MoveRecord>();
  const wanted = new Set(refs);
  const seen = new Map<string, number>();
  const lists = qc.getQueriesData<List | InfiniteData<List>>({
    queryKey: ["records"],
    predicate: ({ queryKey }) => queryKey[2] === "tree" || (drag && queryKey[2] === "pages"),
  });
  for (const [key, list] of lists) {
    if (!list) continue;
    const at = qc.getQueryState(key)?.dataUpdatedAt ?? 0;
    for (const page of "pages" in list ? list.pages : [list]) {
      for (const r of page.items) {
        if (!wanted.has(r.ref) || (seen.get(r.ref) ?? -1) > at) continue;
        known.set(r.ref, r);
        seen.set(r.ref, at);
      }
    }
  }
  return refs.map((ref) => known.get(ref) ?? { ref });
}

/** И после перетаскивания, и после выбора в окне — одно имя места, из уже прочитанного дерева. */
export function movedTo(qc: QueryClient, of: Move, path: string | null) {
  const all = qc.getQueryData(q.crystals().queryKey)?.crystals ?? [];
  const crystals = moveCrystals(of, all);
  const count = "folder" in of ? 1 : of.records.length;
  const crystal = crystals.length === 1 ? crystals[0] : undefined;
  if (!path && !crystal) return i18n.t("folders.loose_many", { count });
  const paths = path
    ? crystals.flatMap(({ id }) => {
        const tree = qc.getQueryData(q.folders({ crystal: id }).queryKey);
        if (tree) return pathsOf(tree.folders);
        // У единственного кристалла в колонке нет своей строки и отдельного запроса.
        const branches = qc.getQueriesData<components["schemas"]["FolderTree"]>({
          queryKey: ["folders", all.length === 1 ? null : id],
        });
        return branches.flatMap(([, data]) => pathsOf(data?.folders ?? []));
      })
    : [];
  const to = placeName(path ?? "", paths, crystal?.name ?? "");
  return count === 1 ? i18n.t("folders.moved", { to }) : i18n.t("folders.moved_many", { count, to });
}

const KEYS = ["records", "records-about", "record", "folders", "changes"];

/** Перенос записи в папку: уходит сразу, «Перенесено в Архив · Отменить» возвращает в прежнюю папку. */
export function useMoveRecord() {
  const qc = useQueryClient();
  return useCallback(
    (record: MoveRecord, folder: string | null) => {
      const { ref } = record;
      const what = movedTo(qc, { records: [record] }, folder);
      // прежняя папка — для «Отменить»; узнаём у службы, а не из кэша: перетаскивают и из списков без папки
      let before: string | null | undefined;
      const patch = (to: string | null) =>
        api.PATCH("/records/{ref}/folder", { params: { path: { ref } }, body: { folder: to } });
      return enqueue({
        label: ref,
        what,
        toast: what,
        kind: "move",
        about: [],
        body: { proposals: [], links: [] },
        apply: async () => {
          before = data(await api.GET("/records/{ref}", { params: { path: { ref } } })).folder ?? null;
          await patch(folder);
        },
        revert: async () => {
          if (before !== undefined) await patch(before);
        },
        onDone: () => {
          for (const k of KEYS) qc.invalidateQueries({ queryKey: [k] });
        },
      });
    },
    [qc],
  );
}

/** Перенос списком (выбор в списке): один запрос службе и одна строка «Отменить» — каждая запись вернётся в свою
 * прежнюю папку. */
export function useMoveRecords() {
  const qc = useQueryClient();
  return useCallback(
    (records: MoveRecord[], folder: string | null, restore?: () => void) => {
      const what = movedTo(qc, { records }, folder);
      let moved: { ref: string; from: string | null; moved: boolean }[] = [];
      return enqueue({
        label: what,
        what,
        toast: what,
        kind: "move",
        about: [],
        body: { proposals: [], links: [] },
        apply: async () => {
          const refs = records.map((r) => r.ref);
          moved = data(await api.POST("/records/move", { body: { refs, folder } })).moved;
        },
        revert: async () => {
          const back = new Map<string | null, string[]>();
          for (const m of moved.filter((x) => x.moved))
            back.set(m.from, [...(back.get(m.from) ?? []), m.ref]);
          for (const [from, list] of back)
            await api.POST("/records/move", { body: { refs: list, folder: from } });
          await qc.invalidateQueries({ queryKey: ["records"] });
          restore?.();
        },
        onDone: () => {
          for (const k of KEYS) qc.invalidateQueries({ queryKey: [k] });
        },
      });
    },
    [qc],
  );
}
