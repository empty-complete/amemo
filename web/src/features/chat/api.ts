import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type ChatSlot = components["schemas"]["ChatSlot"];
export type Connections = components["schemas"]["ChatAgents"];
export type Agent = Connections["agents"][number];
export type Turn = components["schemas"]["ChatTurn"];
export type Thread = components["schemas"]["ChatThread"];

export type KeeperTask = "ask" | "statistics" | "organize";
export const keeperOf = (connections?: Connections) =>
  connections?.agents.find((a) => a.slot === "linker" && a.connected);
const clientNames: Record<string, string> = {
  "claude-code": "Claude",
  codex: "OpenAI",
  "codex-api": "OpenAI",
  opencode: "OpenCode",
};
export const clientName = (client: string) => clientNames[client] ?? client;

export function useConnections() {
  const identity = useSyncExternalStore(
    auth.subscribe,
    auth.generation,
    auth.generation,
  );
  const session = useQuery(q.session());
  const scope = [session.data?.base, identity];
  const key = ["chat-agents", ...scope];
  const owner = session.data?.owner === true;
  const busy = useIsMutating({ mutationKey: ["keeper-work", ...scope] }) > 0;
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/chat/agents")),
    enabled: owner,
    retry: false,
    refetchInterval: (q) =>
      busy
        ? 500
        : [
              "working",
              "searching",
              "statistics",
              "organizing",
              "reviewing",
              "answering",
            ].includes(q.state.data?.activity?.state ?? "")
          ? 1_500
          : 10_000,
  });
  return { query, key, scope, owner, session };
}

export const profileOf = (agent: Agent) => `${agent.client}:${agent.model}`;

export function historyParams(slot: ChatSlot, profile: string, thread: string) {
  return { path: { slot }, query: { profile, thread } };
}

/** Чаты этого человека с Каталистом (свежие первыми). */
export function useThreads(slot: ChatSlot, scope: unknown[], enabled: boolean) {
  const key = ["chat-threads", ...scope, slot];
  const query = useQuery({
    queryKey: key,
    queryFn: async () =>
      data(
        await api.GET("/chat/threads/{slot}", { params: { path: { slot } } }),
      ),
    enabled,
    retry: false,
  });
  return { query, key };
}

/** Первые вопросы пустого чата: служба выбирает их по состоянию кристалла, без модели. */
export function useStarters(scope: unknown[], enabled: boolean) {
  return useQuery({
    queryKey: ["chat-starters", ...scope],
    queryFn: async () => data(await api.GET("/chat/starters")),
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}
