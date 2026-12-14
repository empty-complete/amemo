import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type Agents = components["schemas"]["ChatAgents"];
type Slot = components["schemas"]["ChatSlot"];
type Turn = components["schemas"]["ChatTurn"];

export function chatHandlers() {
  type Account = components["schemas"]["KeeperAccount"];
  const system = (active = true): Account => ({
    id: "system",
    kind: "system",
    label: null,
    hint: null,
    active,
  });
  const providers: components["schemas"]["AgentProvider"][] = [
    {
      id: "claude",
      name: "Claude",
      client: "claude-code",
      installed: true,
      account: { state: "signed_in", label: "owner@example.com", plan: "max" },
      accounts: [system()],
      api_keys: true,
      login: "claude /login",
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      client: "codex",
      installed: true,
      account: { state: "signed_in", label: null },
      accounts: [system()],
      api_keys: false,
      login: "codex login",
    },
    {
      id: "openai",
      name: "OpenAI API",
      client: "codex-api",
      installed: true,
      account: { state: "signed_out", label: null },
      accounts: [system()],
      api_keys: true,
      login: null,
    },
    {
      id: "opencode",
      name: "OpenCode",
      client: "opencode",
      installed: false,
      account: { state: "missing", label: null },
      accounts: [system()],
      api_keys: false,
      login: "opencode auth login",
    },
  ];
  let added = 0;
  const choose = (p: (typeof providers)[number], id: string) => {
    p.accounts = p.accounts.map((a) => ({ ...a, active: a.id === id }));
  };
  const models: Record<string, components["schemas"]["ProviderModels"]> = {
    claude: {
      provider: "claude",
      source: "aliases",
      models: [
        { id: "opus", label: "Opus", exact: false },
        { id: "sonnet", label: "Sonnet", exact: false },
        { id: "haiku", label: "Haiku", exact: false },
      ],
    },
    chatgpt: {
      provider: "chatgpt",
      source: "cli",
      models: [{ id: "gpt-5.5-codex", label: "GPT-5.5 Codex", exact: true }],
    },
  };
  const state: Agents = {
    enabled: false,
    paused: false,
    independent_review: false,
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
    http.get("/api/v1/chat/providers", () => HttpResponse.json({ providers })),
    http.get("/api/v1/chat/usage", () => {
      // расход лимитов: время сброса — от текущего, чтобы «через 3ч 30м» не уходило в прошлое
      const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
      const usage: components["schemas"]["ProviderUsageList"] = {
        providers: [
          {
            provider: "claude",
            name: "Claude",
            client: "claude-code",
            state: "ok",
            read_at: new Date().toISOString(),
            windows: [
              { kind: "session", percent: 2, resets_at: at(210), minutes: 300, scope: null },
              { kind: "week", percent: 33, resets_at: at(6 * 1440), minutes: 10080, scope: null },
              { kind: "model", percent: 33, resets_at: at(6 * 1440), minutes: null, scope: "Fable" },
            ],
          },
          {
            provider: "chatgpt",
            name: "ChatGPT",
            client: "codex",
            state: "ok",
            read_at: new Date().toISOString(),
            windows: [
              { kind: "week", percent: 44, resets_at: at(4 * 1440 + 13 * 60), minutes: 10080, scope: null },
            ],
          },
        ],
      };
      return HttpResponse.json(usage);
    }),
    http.post("/api/v1/chat/providers/:provider/accounts", async ({ params, request }) => {
      const p = providers.find((x) => x.id === params.provider && x.api_keys);
      if (!p) return HttpResponse.json({ code: "not_found", status: 404 }, { status: 404 });
      const body = (await request.json()) as { label: string; key: string };
      added += 1;
      const id = `00000000-0000-4000-8000-${String(added).padStart(12, "0")}`;
      p.accounts = [
        ...p.accounts.map((a) => ({ ...a, active: false })),
        { id, kind: "api_key", label: body.label, hint: `…${body.key.slice(-4)}`, active: true },
      ];
      return HttpResponse.json({ providers });
    }),
    http.put("/api/v1/chat/providers/:provider/accounts", async ({ params, request }) => {
      const p = providers.find((x) => x.id === params.provider);
      if (p) choose(p, ((await request.json()) as { active: string }).active);
      return HttpResponse.json({ providers });
    }),
    http.delete("/api/v1/chat/providers/:provider/accounts/:account", ({ params }) => {
      const p = providers.find((x) => x.id === params.provider);
      if (p) {
        const was = p.accounts.find((a) => a.id === params.account)?.active;
        p.accounts = p.accounts.filter((a) => a.id !== params.account);
        if (was) choose(p, "system");
      }
      return HttpResponse.json({ providers });
    }),
    http.post("/api/v1/chat/providers/:provider/login", ({ params }) =>
      HttpResponse.json({
        opened: false,
        command: providers.find((x) => x.id === params.provider)?.login ?? "",
      }),
    ),
    http.get("/api/v1/chat/providers/:provider/models", ({ params }) => {
      const found = models[String(params.provider)];
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json(
            {
              type: "about:blank",
              title: "Not found",
              status: 404,
              code: "not_found",
              detail: "unknown provider",
            },
            { status: 404, headers: { "Content-Type": "application/problem+json" } },
          );
    }),
    http.put("/api/v1/chat/agents", async ({ request }) => {
      const body = (await request.json()) as { slot: Slot; profile: string | null; process_new?: boolean };
      const [client, model] = (body.profile ?? "").split(":");
      const agent = state.agents.find((a) => a.slot === body.slot);
      const exact = client === "claude-code" && model && !model.includes("-") ? `claude-${model}-5-5` : model;
      if (agent)
        Object.assign(agent, {
          client,
          model: exact ?? "",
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
