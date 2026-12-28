import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/schema";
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
  "crystal-kinds",
  "versions",
  "links",
  "similar",
  "wiki-refs",
  "derived",
  "drafts",
] as const;

type Submitted = components["schemas"]["Submitted"];
type Packet = {
  proposals: Proposal[];
  links?: LinkProposal[];
  reason?: string;
  /** Кристалл пачки, когда он задан записью (отклонение — в кристалле «было»), а не полем записи. */
  crystal?: string;
  pasted?: number[][];
};
type Meta = {
  label: string;
  what: string;
  kind: string;
  about: string[];
  family?: Family;
  /** Папка новой записи («» — корень); без неё — «куда класть новые записи» из настроек. */
  folder?: string;
} & Pick<Pending, "record" | "key" | "now" | "taken" | "toast" | "talk"> &
  Pick<Pending, "run" | "onSend" | "onDone" | "onIssues" | "onUndo">;

/** Новые записи — в папку из настроек («куда класть новые записи»), как в Obsidian; правки не трогаем. chosen: папка,
 * которую выбрал человек. Ответ: положены ли. */
export async function fileMade(
  answer: Submitted | undefined,
  sent: readonly Proposal[],
  chosen?: string,
): Promise<boolean> {
  const folder = chosen ?? newNoteFolder();
  const made = ((answer?.records ?? []) as { ref?: string; created?: boolean }[])
    .filter((x, i) => x.created && x.ref && !sent[i]?.record_id)
    .map((x) => x.ref as string);
  // the default folder is a setting of this computer: a cloud crystal gets no new folder because of it
  const move = { refs: made, folder, create: chosen !== undefined };
  if (!folder || !made.length) return false;
  await api.POST("/records/move", { body: move }).catch(notFiled);
  return true;
}

/** Записать пакет с окном отмены; по успеху — перечитать всё, что могло измениться, и заменить временный атом. crystal:
 * where new records go (useCrystal, writeId). */
export function submitBatch(qc: QueryClient, crystal: string | null | undefined, body: Packet, meta: Meta) {
  const { label, kind, about, family, folder: chosen, onDone, ...rest } = meta;
  let id = "";
  // an edit stays in the crystal of its record: the service knows it, and refuses a batch that names another
  const edits = body.proposals.length > 0 && body.proposals.every((x) => x.record_id);
  const target = body.crystal ?? (edits ? undefined : (crystal ?? undefined));
  id = enqueue(
    {
      ...rest,
      label,
      kind,
      about,
      body: {
        ...body,
        links: body.links ?? [],
        ...(target ? { crystal: target } : {}),
      },
      onDone: async (r) => {
        mapBus.retract(id);
        await fileMade(r, body.proposals, chosen);
        for (const k of WRITTEN) qc.invalidateQueries({ queryKey: [k] });
        onDone?.(r);
      },
    },
    about.length
      ? {
          label,
          kind,
          family: family ?? "work",
          status: "verified",
          object: false,
          degree: about.length,
          depth: 1,
          r: 2.6,
        }
      : undefined,
  );
  return id;
}

export function useSubmit() {
  const qc = useQueryClient();
  const { writeId } = useCrystal();
  return useCallback((body: Packet, meta: Meta) => submitBatch(qc, writeId, body, meta), [qc, writeId]);
}
