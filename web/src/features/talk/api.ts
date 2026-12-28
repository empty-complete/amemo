import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components, operations } from "../../api/schema";
import { historyParams } from "../chat/api";
import type { Job, Turn } from "./rows";
import { type History, historyKey, SLOT } from "./sent";

/** Without an agent the service gives the history for any profile. */
export const NOBODY = ":";
export const GOING = ["queued", "running"];

export async function readHistory(profile: string, thread: string): Promise<History> {
  return data(await api.GET("/chat/conversations/{slot}", { params: historyParams(SLOT, profile, thread) }));
}

export function useHistory(scope: readonly unknown[], profile: string, thread: string | null) {
  return useQuery({
    queryKey: historyKey(scope, thread ?? ""),
    queryFn: () => readHistory(profile, thread ?? ""),
    enabled: !!thread,
    retry: false,
  });
}

export const jobsKey = (owner: string, thread: string | null) => ["dialogue-history", owner, thread];

/** Long work of Catalyst asked for in this talk: a check of the base, a research, a list of kinds. */
export function useJobs(owner: string, thread: string | null) {
  return useQuery({
    queryKey: jobsKey(owner, thread),
    enabled: !!thread,
    retry: false,
    gcTime: 0,
    queryFn: async () =>
      data(
        await api.POST("/catalyst/dialogue/threads/{thread}", {
          params: { path: { thread: thread ?? "" } },
          body: {},
        }),
      ),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => GOING.includes(item.job.state)) ? 1000 : 5000,
  });
}

/** «Остановить» of such work. */
export const endJob = async ({ job }: Job) =>
  data(
    await api.POST("/catalyst/jobs/{id}/actions", {
      params: { path: { id: job.id } },
      body: { action: "cancel", action_key: crypto.randomUUID(), expected_version: job.version },
    }),
  );

/** What he has written so far, by whole pieces, and what he does. A service that does not tell gives nothing, and the
 * answer comes as one piece. */
export function useGrowth(id: string, on: boolean): components["schemas"]["ChatGrowing"] | undefined {
  const query = useQuery({
    queryKey: ["talk-growth", id],
    queryFn: async () =>
      data(
        await api.GET("/chat/conversations/{slot}/turns/{turn_id}/events", {
          params: { path: { slot: SLOT, turn_id: id } },
        }),
      ),
    enabled: on,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 700,
  });
  return on ? query.data : undefined;
}

export type Next = { id: string; thread: string; questions: readonly string[]; pending: boolean };

/** Questions to go on with under the last answer. One that came without them can still get them, once. */
export function useNext(last: Next | null): readonly string[] {
  const query = useQuery({
    queryKey: ["talk-next", last?.id],
    queryFn: async () =>
      data(
        await api.POST("/chat/threads/{slot}/{thread_id}/followups", {
          params: { path: { slot: SLOT, thread_id: last?.thread ?? "" } },
        }),
      ),
    enabled: !!last?.pending && !last.questions.length,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return last ? (last.questions.length ? last.questions : (query.data?.questions ?? [])) : [];
}

export type Note = operations["writeTalkNote"]["requestBody"]["content"]["application/json"];

export const writeNote = async (id: string, body: Note): Promise<Turn> =>
  data(
    await api.POST("/chat/conversations/{slot}/turns/{turn_id}/note", {
      params: { path: { slot: SLOT, turn_id: id } },
      body,
    }),
  );

/** «Не записывать» and «Вернуть» of a card that is not written. */
export const leaveNote = async (id: string, left: boolean): Promise<Turn> =>
  data(
    await api.PATCH("/chat/conversations/{slot}/turns/{turn_id}/note", {
      params: { path: { slot: SLOT, turn_id: id } },
      body: { left },
    }),
  );
