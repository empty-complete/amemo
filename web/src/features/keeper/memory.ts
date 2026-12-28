// What Catalyst keeps, for «Память»: the notes he took (conclusions about the person, what he saw in the records and
// the lessons of his passes, which are no records) and the rules the person wrote.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { useConnections } from "../chat/api";
import { memoryKey, refreshMemory } from "./profile";

type Note = components["schemas"]["CatalystMemoryState"]["items"][number];
/** note — without it it is a lesson: that one can only be forgotten. */
export type Kept = { id: string; text: string; at: string; note?: Note };
export type Sheet = "notes" | "rules";

const LESSONS = ["catalyst-lessons"] as const;
const newest = (a: Kept, b: Kept) => Date.parse(b.at) - Date.parse(a.at);

export function useMemory() {
  const qc = useQueryClient();
  const { owner } = useConnections();
  const kept = useQuery({
    queryKey: memoryKey,
    queryFn: async () => data(await api.GET("/catalyst/memory")),
    enabled: owner,
    retry: false,
  });
  const lessons = useQuery({
    queryKey: LESSONS,
    queryFn: async () => data(await api.GET("/maintenance/lessons")).items,
    enabled: owner,
    retry: false,
  });
  const notes = (kept.data?.items ?? []).map((n): Kept => ({ id: n.ref, text: n.note, at: n.at, note: n }));
  const learnt = (lessons.data ?? []).map((l): Kept => ({ id: l.id, text: l.text, at: l.created_at }));
  const isRule = (k: Kept) => k.note?.purpose === "agreement";
  // he has changed it himself meanwhile: the next press goes to what is there now
  const moved = () => qc.invalidateQueries({ queryKey: memoryKey });
  /** The new text of a note or of a rule; without one a new rule. */
  const save = useMutation({
    mutationFn: async ({ text, kept: { note } = {} }: { text: string; kept?: Partial<Kept> }) => {
      if (!note) data(await api.POST("/catalyst/memory", { body: { text } }));
      else
        data(
          await api.POST("/catalyst/memory/{atom}", {
            params: { path: { atom: note.ref.slice(4) } },
            body: { action: "correct", revision: note.revision, text },
          }),
        );
    },
    onSuccess: () => refreshMemory(qc),
    onError: moved,
  });
  /** A note is forgotten and is not taken again, a rule is only taken away. */
  const drop = useMutation({
    mutationFn: async (gone: Kept) => {
      const { note } = gone;
      if (!note) {
        data(await api.DELETE("/maintenance/lessons/{id}", { params: { path: { id: gone.id } } }));
        return qc.invalidateQueries({ queryKey: LESSONS });
      }
      data(
        await api.POST("/catalyst/memory/{atom}", {
          params: { path: { atom: note.ref.slice(4) } },
          body: { action: isRule(gone) ? "delete" : "forget", revision: note.revision },
        }),
      );
      return refreshMemory(qc);
    },
    onError: moved,
  });
  const read = kept.data && lessons.data;
  return {
    /** nothing until both lists are here: a number that grows a moment later is a wrong one */
    lists: read && {
      notes: [...notes.filter((k) => !isRule(k)), ...learnt].sort(newest),
      rules: notes.filter(isRule).sort(newest),
    },
    error: kept.error ?? lessons.error,
    again: () => void Promise.all([kept.refetch(), lessons.refetch()]),
    save,
    drop,
  };
}
