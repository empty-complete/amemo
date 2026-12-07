import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type Agents = components["schemas"]["ChatAgents"];
type Slot = components["schemas"]["ChatSlot"];
type Turn = components["schemas"]["ChatTurn"];

export function chatHandlers() {
  const clients = [
    { client: "codex", model: "gpt-5.5-codex", available: true },
    { client: "claude-code", model: "claude-opus-5-5", available: true },
  ];
  const state: Agents = {
    enabled: false,
    paused: false,
    clients,
    activity: { state: "disconnected", reason: null },
    agents: (["linker", "reviewer"] as const).map((slot) => ({
      slot,
      connected: false,
      client: "",
      model: "",
      source: "settings",
      available: false,
      reason: "agent_not_connected",
    })),
  };
  const threads = new Map<string, Turn[]>();
  const path = "/api/v1/chat/conversations/:slot";
  return [
    http.get("/api/v1/chat/agents", () => HttpResponse.json(state)),
    http.put("/api/v1/chat/agents", async ({ request }) => {
      const body = (await request.json()) as { slot: Slot; profile: string | null; process_new?: boolean };
      const [client, model] = (body.profile ?? "").split(":");
      const agent = state.agents.find((a) => a.slot === body.slot);
      if (agent)
        Object.assign(agent, {
          client,
          model: model ?? "",
          available: !!client,
          connected: !!client,
          reason: client ? null : "agent_not_connected",
        });
      if (body.slot === "linker") state.activity = { state: client ? "idle" : "disconnected", reason: null };
      if (typeof body.process_new === "boolean") state.enabled = body.process_new;
      return HttpResponse.json(state);
    }),
    http.get(path, ({ request, params }) =>
      HttpResponse.json({
        turns: threads.get(`${params.slot}/${new URL(request.url).searchParams.get("profile")}`) ?? [],
      }),
    ),
    http.delete(path, ({ request, params }) => {
      threads.delete(`${params.slot}/${new URL(request.url).searchParams.get("profile")}`);
      return HttpResponse.json({ turns: [] });
    }),
    http.post(path, async ({ request, params }) => {
      const { message, client_key, profile } = (await request.json()) as {
        message: string;
        client_key: string;
        profile: string;
      };
      const key = `${params.slot}/${profile}`;
      const turns = threads.get(key) ?? [];
      const replay = turns.find((t) => t.id === client_key);
      if (replay) return HttpResponse.json(replay);
      const turn: Turn = {
        id: client_key,
        question: message,
        answer: "Sample reply / Ответ на примере",
        created_at: new Date().toISOString(),
        sources: [],
      };
      threads.set(key, [...turns, turn]);
      return HttpResponse.json(turn);
    }),
  ];
}
