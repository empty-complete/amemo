// Moving records to another crystal (spec 2026-12-13-amemo-crystals-design, «Действия»): one request, at once, with
// the same «… · Отменить» line as a move between folders — Undo sends every record back to its own crystal.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { crystalApi, refreshCrystals } from "../../api/queries/crystals";
import { enqueue } from "../write/submitQueue";

export function useMoveToCrystal() {
  const qc = useQueryClient();
  return useCallback(
    (refs: string[] | (() => Promise<string[]>), to: string, what: string, restore?: () => void) => {
      let moved: { ref: string; from: string; moved: boolean }[] = [];
      return enqueue({
        label: what,
        what,
        toast: what,
        kind: "move",
        about: [],
        body: { proposals: [], links: [] },
        apply: async () => {
          const list = typeof refs === "function" ? await refs() : refs;
          moved = (await crystalApi.move(to, list)).moved;
          refreshCrystals(qc);
        },
        revert: async () => {
          const back = new Map<string, string[]>();
          for (const m of moved.filter((x) => x.moved))
            back.set(m.from, [...(back.get(m.from) ?? []), m.ref]);
          for (const [from, list] of back) await crystalApi.move(from, list);
          await qc.invalidateQueries({ queryKey: ["records"] });
          restore?.();
          refreshCrystals(qc);
        },
        onDone: () => refreshCrystals(qc),
      });
    },
    [qc],
  );
}
