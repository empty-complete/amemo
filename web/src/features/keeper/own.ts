// The one model of the person's own, for the answers in the panel (amemo/agents/own_model.py): what is saved of it, and
// who answers. Only the window that checks and saves it knows its key, so that goes past the cache of the queries.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { type Agent, profileOf, useConnections } from "../chat/api";
import { useNeeds } from "../settings/needs";

export type OwnModel = components["schemas"]["OwnModel"];
export type OwnInput = components["schemas"]["OwnModelInput"];
export type OwnCheck = components["schemas"]["OwnModelCheck"];

export const isOwn = (agent: Agent | undefined) => agent?.client === "own";

/** An address of this very computer: nothing leaves it. */
export const atHome = (address: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(address.trim());

/** «localhost:11434»: an address without what every one of them has. */
export const shortOf = (address: string) => address.replace(/^https?:\/\//i, "").replace(/(\/v1)?\/*$/, "");

/** Who answered before, for «Вернуть»; an agent the environment of the service keeps takes no name. */
type Before = { profile: string | null; effort: string | null };
export const before = (agent: Agent | undefined): Before | undefined =>
  agent && !isOwn(agent)
    ? { profile: agent.source === "env" ? null : profileOf(agent), effort: agent.effort ?? null }
    : undefined;

/** Only the person at this computer has it: for anybody else there is no such model and no way to one. */
export function useOwn() {
  const qc = useQueryClient();
  const { scope, key } = useConnections();
  const open = useNeeds().met.has("own");
  const place = ["own-model", ...scope];
  const query = useQuery({
    queryKey: place,
    queryFn: async () => data(await api.GET("/chat/own-model")),
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });
  // one after another with the choice of a provider: the last word is the one that holds
  const { mutateAsync: answers } = useMutation({
    scope: { id: "chat-agents" },
    mutationFn: async (who: Before) =>
      data(await api.PUT("/chat/agents", { body: { slot: "linker", ...who } })),
    onSuccess: (now) => qc.setQueryData(key, now),
  });
  return {
    open,
    query,
    saved: query.data?.model ?? undefined,
    /** The model saved before answers again. */
    take: (name: string) => answers({ profile: `own:${name}`, effort: null }),
    /** Who answered before the own model answers again. */
    giveBack: answers,
    /** Asks the address of the model; signal — the window is gone or something in it was changed. */
    check: async (body: OwnInput, signal: AbortSignal) =>
      data(await api.POST("/chat/own-model/check", { body, signal })),
    /** Keeps what was checked; from now on it answers. */
    keep: async (body: OwnInput) => {
      qc.setQueryData(place, data(await api.PUT("/chat/own-model", { body })));
      await qc.invalidateQueries({ queryKey: key });
    },
  };
}
