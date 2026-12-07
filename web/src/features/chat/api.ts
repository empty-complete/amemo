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

export type KeeperTask = "ask" | "statistics" | "organize";
export const keeperOf = (connections?: Connections) =>
  connections?.agents.find((a) => a.slot === "linker" && a.connected);
const clientNames: Record<string, string> = {
  codex: "Codex",
  "codex-api": "Codex (OpenAI API)",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
};
export const clientName = (client: string) => clientNames[client] ?? client;

export function useConnections() {
  const identity = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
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
        : ["working", "searching", "statistics", "organizing", "reviewing"].includes(
              q.state.data?.activity?.state ?? "",
            )
          ? 1_500
          : 10_000,
  });
  return { query, key, scope, owner, session };
}

export const profileOf = (agent: Agent) => `${agent.client}:${agent.model}`;

export function historyParams(slot: ChatSlot, profile: string) {
  return { path: { slot }, query: { profile } };
}
