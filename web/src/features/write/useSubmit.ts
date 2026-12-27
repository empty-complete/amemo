import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "../../api/client";
import { newNoteFolder } from "../../app/shell/folderTree";
import { useCrystal } from "../crystals/choice";
import { mapBus } from "../map/bus";
import type { Family } from "../map/model";
import type { LinkProposal, Proposal } from "./proposal";
import { enqueue, notFiled, type Pending } from "./submitQueue";

/** What a written record makes stale: read again after a plain save and after a shared one (read-6 live-moved-4). */
export const WRITTEN = [
  "records",
  "templates",
  "records-about",
  "record",
  "graph",
  "card",
  "folders",
  "changes",
  "history",
  "base",
  "search",
  "crystals",
  "thought-suggestions",
  "tags",
  "replacement-chain",
  "crystal-kinds",
  "versions",
  "links",
  "similar",
  "wiki-refs",
  "derived",
  "drafts",
] as const;

/** Записать пакет с окном отмены; по успеху — перечитать всё, что могло измениться, и заменить временный атом. */
export function useSubmit() {
  const qc = useQueryClient();
  const { writeId: crystal } = useCrystal();
  return useCallback(
    (
      body: {
        proposals: Proposal[];
        links?: LinkProposal[];
        reason?: string;
        /** Кристалл пачки, когда он задан записью (отклонение — в кристалле «было»), а не переключателем. */
        crystal?: string;
      },
      meta: {
        label: string;
        what: string;
        kind: string;
        about: string[];
        family?: Family;
        /** Папка новой записи («» — корень); без неё — «куда класть новые записи» из настроек. */
        folder?: string;
        /** The words of its toast; without them — «Записано: <what>». */
        toast?: string;
        onDone?: Pending["onDone"];
        onIssues?: Pending["onIssues"];
        onUndo?: Pending["onUndo"];
      },
    ) => {
      let id = "";
      // an edit stays in the crystal of its record: the service knows it, and refuses a batch that names another
      const edits = body.proposals.length > 0 && body.proposals.every((x) => x.record_id);
      const target = body.crystal ?? (edits ? undefined : (crystal ?? undefined));
      id = enqueue(
        {
          label: meta.label,
          what: meta.what,
          toast: meta.toast,
          kind: meta.kind,
          about: meta.about,
          body: {
            ...body,
            links: body.links ?? [],
            ...(target ? { crystal: target } : {}),
          },
          onDone: async (r) => {
            mapBus.retract(id);
            // новые записи — в папку из настроек («куда класть новые записи»), как в Obsidian; правки не трогаем
            const folder = meta.folder ?? newNoteFolder();
            const made = ((r?.records ?? []) as { ref?: string; created?: boolean }[])
              .filter((x, i) => x.created && x.ref && !body.proposals[i]?.record_id)
              .map((x) => x.ref as string);
            // the default folder is a setting of this computer: a cloud crystal gets no new folder because of it
            const move = { refs: made, folder, create: meta.folder !== undefined };
            if (folder && made.length) await api.POST("/records/move", { body: move }).catch(notFiled);
            for (const k of WRITTEN) qc.invalidateQueries({ queryKey: [k] });
            meta.onDone?.(r);
          },
          onIssues: meta.onIssues,
          onUndo: meta.onUndo,
        },
        meta.about.length
          ? {
              label: meta.label,
              kind: meta.kind,
              family: meta.family ?? "work",
              status: "verified",
              pending: false,
              object: false,
              degree: meta.about.length,
              depth: 1,
              r: 2.6,
            }
          : undefined,
      );
      return id;
    },
    [qc, crystal],
  );
}
