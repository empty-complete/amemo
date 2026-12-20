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
      id: "openai",
      name: "OpenAI",
      client: "codex",
      installed: true,
      account: { state: "signed_in", label: null },
      accounts: [system()],
      api_keys: true,
      login: "codex login",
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
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const entry = (
    id: string,
    label: string,
    aliases: string[] = [],
    default_effort: string | null = null,
  ) => ({
    id,
    label,
    exact: true,
    aliases,
    efforts: levels,
    default_effort,
  });
  const models: Record<string, components["schemas"]["ProviderModels"]> = {
    claude: {
      provider: "claude",
      client: "claude-code",
      source: "cli",
      stale: false,
      checked: null,
      models: [
        entry("claude-opus-5-5", "Opus 5.5", ["default", "opus"]),
        entry("claude-fable-5-2", "Fable 5.2", ["fable"]),
        entry("claude-sonnet-5-5", "Sonnet 5.5", ["sonnet"]),
        entry("claude-haiku-5-5", "Haiku 5.5", ["haiku"]),
        { ...entry("claude-haiku-4-5-20251001", "Haiku 4.5"), efforts: [] },
      ],
    },
    openai: {
      provider: "openai",
      client: "codex",
      source: "cli",
      stale: false,
      checked: null,
      models: [
        entry("gpt-6.2-sol", "GPT-6.2-Sol", [], "low"),
        entry("gpt-5.5-codex", "GPT-5.5 Codex", [], "medium"),
      ],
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
      effort: null,
      source: "settings",
      available: false,
      reason: "agent_not_connected",
    })),
  };
  // чаты: по одному списку обменов на чат; заголовок — первый вопрос (как у службы)
  type Thread = components["schemas"]["ChatThread"];
  const threads: { meta: Thread; turns: Turn[] }[] = [];
  const path = "/api/v1/chat/conversations/:slot";
  const list = () => ({
    threads: [...threads]
      .sort((a, b) => b.meta.updated_at.localeCompare(a.meta.updated_at))
      .map((x) => x.meta),
  });
  const problem = (status: number, code: string) =>
    HttpResponse.json(
      { type: "about:blank", title: code, status, code, detail: code },
      { status, headers: { "Content-Type": "application/problem+json" } },
    );
  let resourceSettings: components["schemas"]["CatalystSettings"] = {
    parallel: 2,
    cost: 0,
    tokens: 0,
    calls: 0,
    chat_reserve: 0,
    mode: "balanced",
    currency: "USD",
    order: ["claude-code", "codex", "opencode", "claude-api", "codex-api"],
    roles: {},
    choices: {},
  };
  const crystalPolicy: components["schemas"]["CatalystPolicy"] = {
    epoch: 0,
    version: 0,
    crystals: [
      {
        crystal: "0193b000-0000-7000-8000-000000000001",
        name: "Метеоплощадка",
        mode: "service",
        effective: "service",
        server: "service",
        priority: "auto",
      },
    ],
  };
  return [
    http.get("/api/v1/catalyst/policy", () => HttpResponse.json(crystalPolicy)),
    http.put("/api/v1/catalyst/policy", async ({ request }) => {
      const change = (await request.json()) as components["schemas"]["CatalystPolicyChange"];
      if (change.version !== crystalPolicy.version) return problem(409, "policy_changed");
      const row = crystalPolicy.crystals.find((c) => c.crystal === change.crystal);
      if (!row) return problem(404, "not_found");
      if (row.mode !== change.mode || row.priority !== change.priority) {
        if (row.mode !== change.mode) crystalPolicy.epoch++;
        Object.assign(row, { mode: change.mode, effective: change.mode, priority: change.priority });
        crystalPolicy.version++;
      }
      return HttpResponse.json(crystalPolicy);
    }),
    http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [] })),
    http.get("*/api/v1/catalyst/settings", () => HttpResponse.json(resourceSettings)),
    http.put("*/api/v1/catalyst/settings", async ({ request }) => {
      const patch = (await request.json()) as components["schemas"]["CatalystSettingsUpdate"];
      resourceSettings = { ...resourceSettings, ...patch };
      return HttpResponse.json(resourceSettings);
    }),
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
            provider: "openai",
            name: "OpenAI",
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
      const body = (await request.json()) as {
        slot: Slot;
        profile: string | null;
        effort?: string | null;
        process_new?: boolean;
      };
      const [client, model] = (body.profile ?? "").split(":");
      const agent = state.agents.find((a) => a.slot === body.slot);
      if (agent)
        Object.assign(agent, {
          client,
          model: model ?? "",
          effort: body.effort ?? null,
          available: !!client,
          connected: !!client,
          reason: client ? null : "agent_not_connected",
        });
      if (body.slot === "linker") state.activity = { state: client ? "idle" : "disconnected", reason: null };
      if (typeof body.process_new === "boolean") state.enabled = body.process_new;
      return HttpResponse.json(state);
    }),
    http.get(path, ({ request }) => {
      const id = new URL(request.url).searchParams.get("thread");
      if (!id) return HttpResponse.json({ thread: null, turns: [] });
      const found = threads.find((x) => x.meta.id === id);
      return found
        ? HttpResponse.json({ thread: found.meta, turns: found.turns })
        : problem(404, "no_thread");
    }),
    http.post(path, async ({ request }) => {
      const { message, client_key, thread, task } = (await request.json()) as {
        message: string;
        client_key: string;
        thread?: string;
        task?: Turn["task"];
      };
      const replay = threads.flatMap((x) => x.turns).find((t) => t.id === client_key);
      if (replay) return HttpResponse.json(replay);
      let target = threads.find((x) => x.meta.id === thread);
      const now = new Date().toISOString();
      if (!target) {
        target = {
          meta: { id: crypto.randomUUID(), title: message.slice(0, 60), created_at: now, updated_at: now },
          turns: [],
        };
        threads.push(target);
      }
      target.meta = { ...target.meta, updated_at: now };
      const turn: Turn = {
        id: client_key,
        question: message,
        answer: "Sample reply / Ответ на примере",
        created_at: now,
        sources: [],
        task: task ?? "ask",
        thread: target.meta.id,
        followups: ["Next? / Дальше?"],
      };
      target.turns.push(turn);
      return HttpResponse.json(turn);
    }),
    http.get("/api/v1/chat/threads/:slot", () => HttpResponse.json(list())),
    http.patch("/api/v1/chat/threads/:slot/:id", async ({ params, request }) => {
      const found = threads.find((x) => x.meta.id === params.id);
      if (!found) return problem(404, "no_thread");
      found.meta = { ...found.meta, title: ((await request.json()) as { title: string }).title.trim() };
      return HttpResponse.json(found.meta);
    }),
    http.delete("/api/v1/chat/threads/:slot/:id", ({ params }) => {
      const at = threads.findIndex((x) => x.meta.id === params.id);
      if (at < 0) return problem(404, "no_thread");
      threads.splice(at, 1);
      return HttpResponse.json(list());
    }),
    http.get("/api/v1/chat/starters", () =>
      HttpResponse.json({ starters: ["start", "kinds", "import", "can"] }),
    ),
  ];
}
