import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "../../api/client";
import { newNoteFolder } from "../../app/shell/folderTree";
import { useCrystal } from "../crystals/choice";
import { mapBus } from "../map/bus";
import type { Family } from "../map/model";
import type { LinkProposal, Proposal } from "./proposal";
import { enqueue, type Pending } from "./submitQueue";

/** Записать пакет с окном отмены; по успеху — перечитать всё, что могло измениться, и заменить временный атом. */
export function useSubmit() {
  const qc = useQueryClient();
  // new records go to the chosen crystal; with «Все кристаллы» — to the main one (no crystal in the batch)
  const { id: crystal } = useCrystal();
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
        onDone?: Pending["onDone"];
        onIssues?: Pending["onIssues"];
      },
    ) => {
      let id = "";
      const target = body.crystal ?? crystal ?? undefined;
      id = enqueue(
        {
          label: meta.label,
          what: meta.what,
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
            if (folder && made.length)
              await api.POST("/records/move", { body: { refs: made, folder } }).catch(() => undefined);
            for (const k of [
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
            ])
              qc.invalidateQueries({ queryKey: [k] });
            meta.onDone?.(r);
          },
          onIssues: meta.onIssues,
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
