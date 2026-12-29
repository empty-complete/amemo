import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { pictureMime } from "../features/chat/picture";
import { type LangString, pickText, slotOf } from "../ui/lang";
import { catalystNotices, type NoticeAnswer } from "./catalystNotices";
import { catalystMemory, catalystTeam, helperChoices, type Remembered } from "./catalystTeam";
import { catalystUsage, emptyUsage } from "./catalystUsage";
import { db, MAIN_CRYSTAL, retireSample } from "./db";
import graph from "./fixtures/graph-base.json";
import type { Talk } from "./talk";

type Agents = components["schemas"]["ChatAgents"];
type Slot = components["schemas"]["ChatSlot"];
type Turn = components["schemas"]["ChatTurn"];
type Own = components["schemas"]["OwnModel"];
type Input = components["schemas"]["OwnModelInput"];
type Check = components["schemas"]["OwnModelCheck"];

/** Each scene can set the initial model, what the next check will say, what he has to say and what he keeps. */
export interface CatalystScene {
  model?: Own;
  result?: Check["result"];
  /** What the address of the own model has, and the bytes of each. */
  models?: string[];
  sizes?: Check["sizes"];
  /** What the last question to the own model has ended with: «own_silent». */
  fault?: string;
  pass?: { profile: string; state: "organizing" | "reviewing" | "background_error"; reason?: string };
  says?: Parameters<typeof catalystNotices>[0];
  helpers?: Parameters<typeof catalystTeam>[0];
  remembers?: Remembered;
  replies?: { match?: RegExp; text: string; ref: string; followup: string }[];
  write?: (offer: NonNullable<Turn["offer"]>) => void;
  /** The providers whose program is signed out. */
  signedOut?: string[];
}

/** sample — a talk that is there already (sampleTalk), Catalyst connected; without it the chats are empty. */
export function chatHandlers(sample?: Talk, scene: CatalystScene = {}) {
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
      account: { state: "signed_in", label: scene.replies ? "lunina@example.org" : "owner@example.com" },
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
  for (const p of providers)
    if (scene.signedOut?.includes(p.id)) p.account = { state: "signed_out", label: null };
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
  if (scene.replies) {
    models.opencode = {
      provider: "opencode",
      client: "opencode",
      stale: false,
      models: [],
      checked: null,
      source: "cli",
    };
  }
  const state: Agents = {
    enabled: !!scene.replies,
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
  type Question = components["schemas"]["ChatQuestion"];
  const threads: { meta: Thread; turns: Turn[]; unanswered: Question[] }[] = [];
  const dialogues = new Map<string, components["schemas"]["DialogueHistory"]["items"]>();
  if (sample) {
    threads.push({ meta: sample.thread, turns: sample.turns, unanswered: sample.unanswered });
    dialogues.set(sample.thread.id, sample.jobs);
    const linker = { client: "claude-code", model: "claude-opus-5-5", connected: true, available: true };
    Object.assign(state.agents[0] ?? {}, { ...linker, reason: null });
    const last = sample.unanswered.at(-1);
    const answered = sample.turns.at(-1);
    state.activity =
      last?.state === "failed" && (!answered || Date.parse(last.created_at) > Date.parse(answered.created_at))
        ? { state: "error", reason: last.reason, thread: last.thread }
        : { state: "idle", reason: null };
  }
  const turnOf = (id: unknown) => threads.flatMap((x) => x.turns).find((turn) => turn.id === id);
  type Offer = NonNullable<Turn["offer"]>;
  /** «Запиши: …» is written at once, «зафиксируй» puts a thought of the talk on a card. */
  const offerOf = (message: string, folder?: string): Offer | null => {
    const said = /^\s*(?:запиши|write down)\s*:\s*(\S[\s\S]*)$/i.exec(message)?.[1]?.trim();
    const card = { id: crypto.randomUUID(), links: [], crystal: null, folder: null, record: null };
    if (said) {
      const place = { folder: folder ?? null, record: `atm:${crypto.randomUUID()}` };
      return { ...card, ...place, how: "said", title: said.slice(0, 60), text: said, state: "written" };
    }
    if (!/зафиксируй|write that down/i.test(message)) return null;
    const text = "Запасной трос смазать до мая.";
    return { ...card, how: "folded", title: "Запасной трос", text, state: "offered" };
  };
  const sourceOf = (ref: string): Turn["sources"][number] => {
    const view = db.views[ref];
    const node = graph.nodes.find((n) => n.ref === ref);
    const label = (view && pickText(view.payload.label, "ru")) || node?.label || ref;
    return { ref, revision: view?.revision ?? 1, label, snippet: "" };
  };
  const inWork = () => threads.flatMap((x) => x.unanswered).find((q) => q.state === "working") ?? null;
  let nextReply = 0;
  let growing: { id: string; text: () => string; stop: () => void } | undefined;
  let saved: Own | null = scene.model ?? null;
  let secret: string | undefined;
  let checked: { input: Input; result: Own["result"]; at: string } | null = null;
  const chosen = () => (saved?.active ? saved : null);
  const resolveKey = (input: Input) => input.key ?? (input.address === saved?.address ? secret : "");
  const agents = (): Agents => {
    const own = chosen();
    const rows = state.agents.map((a) => ({ ...a, pictures: a.connected && a.client === "claude-code" }));
    if (own) {
      rows[0] = {
        slot: "linker",
        connected: true,
        client: "own",
        model: own.name,
        effort: null,
        source: "settings",
        available: true,
        reason: null,
        pictures: false,
      };
    }
    const asking = rows[0]?.connected ? inWork() : null;
    let activity = state.activity;
    if (own) activity = { state: scene.fault ? "error" : "idle", reason: scene.fault ?? null };
    const background = state.agents[0];
    const pass = scene.pass;
    if (
      pass &&
      background &&
      pass.profile === `${background.client}:${background.model}` &&
      (activity.state === "idle" || (activity.state === "error" && pass.state !== "background_error"))
    ) {
      activity = { state: pass.state, reason: pass.reason ?? null };
    }
    if (asking?.stage) activity = { state: asking.stage, reason: null };
    return { ...state, agents: rows, asking, activity, catalyst_enabled: resourceSettings.enabled };
  };
  const path = "/api/v1/chat/conversations/:slot";
  const list = () => ({
    threads: [...threads]
      .sort((a, b) => b.meta.updated_at.localeCompare(a.meta.updated_at))
      .map((x) => x.meta),
  });
  const problem = (status: number, code: string, more: Record<string, string> = {}) =>
    HttpResponse.json(
      { type: "about:blank", title: code, status, code, detail: code, ...more },
      { status, headers: { "Content-Type": "application/problem+json" } },
    );
  type Upload = components["schemas"]["ChatUpload"];
  const uploads = new Map<string, { meta: Upload; file: File; sent: boolean }>();
  function receipts(ids: string[] = []) {
    const files: components["schemas"]["ChatAttachment"][] = [];
    let bytes = 0;
    let missing: string | undefined;
    for (const id of ids) {
      const row = uploads.get(id);
      if (!row) {
        missing ??= id;
        continue;
      }
      const { meta } = row;
      if (meta.kind === "image") {
        uploads.delete(id);
        bytes += meta.size;
        files.push({ id, kind: "image" });
      } else {
        files.push({ ...meta, read: meta.pages, total: meta.pages });
      }
    }
    if (missing) return problem(404, "file_gone", { file_id: missing });
    if (bytes > 7_000_000) return problem(413, "pictures_too_large");
    return files;
  }
  function markSent(ids: string[] = []) {
    for (const id of ids) {
      const row = uploads.get(id);
      if (row) row.sent = true;
    }
  }
  let browserPolicy: components["schemas"]["BrowserPolicy"] = {
    enabled: true,
    allowed: [],
    denied: [],
    generation: 0,
  };
  let resourceSettings: components["schemas"]["CatalystSettings"] = {
    usage: [],
    parallel: 2,
    cost: 0,
    tokens: 0,
    calls: 0,
    runs: 40,
    enabled: true,
    followups: true,
    chat_reserve: 0,
    mode: "balanced",
    currency: "USD",
    order: ["claude-code", "codex", "opencode", "claude-api", "codex-api"],
    roles: {},
    choices: helperChoices(),
    tariff: {
      version: "openai-standard-2026-12-21",
      checked: "2026-12-21",
      review_by: "2027-03-21",
      stale: false,
    },
  };
  let usageErased = false;
  let offByHand = false;
  const notices = catalystNotices(scene.says);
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
  const policy = crystalPolicy.crystals[0];
  if (scene.replies && policy)
    crystalPolicy.crystals = db.crystals.map(({ id, name }) => ({
      ...policy,
      crystal: id,
      name,
    }));
  return [
    http.post("/api/v1/chat/files", async ({ request }) => {
      const file = (await request.formData()).get("file");
      if (!file || typeof file === "string") return problem(400, "bad_request");
      const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
      const picture = pictureMime(head);
      if (file.size > (picture ? 5 : 20) * 1024 * 1024) return problem(413, "too_large");
      if (!picture && !head.startsWith("%PDF-") && !head.startsWith("PK")) {
        const text = await file.text();
        if (text.includes("\0")) return problem(415, "unsupported_file");
        if (!text.trim()) return problem(422, "no_text");
        const publicText = text.replace(/<private>[\s\S]*?(<\/private>|$)/gi, "").trim();
        if (!publicText) return problem(422, "private_only");
      }
      const meta: Upload = {
        id: crypto.randomUUID(),
        kind: picture ? "image" : "text",
        name: file.name,
        type: picture ?? (head.startsWith("%PDF-") ? "application/pdf" : "text/plain"),
        size: file.size,
        pages: picture ? 0 : 1,
      };
      uploads.set(meta.id, { meta, file, sent: false });
      return HttpResponse.json(meta, { status: 201 });
    }),
    http.get("/api/v1/chat/files/:id", ({ params }) => {
      const row = uploads.get(String(params.id));
      return row ? new HttpResponse(row.file) : problem(404, "file_gone");
    }),
    http.delete("/api/v1/chat/files/:id", ({ params }) => {
      const row = uploads.get(String(params.id));
      if (!row) return problem(404, "file_gone");
      if (row.sent) return problem(409, "file_sent");
      uploads.delete(row.meta.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("/api/v1/catalyst/dialogue/badge", () => HttpResponse.json({ count: 0 })),
    http.post("/api/v1/catalyst/dialogue/threads/:thread", ({ params }) =>
      HttpResponse.json({ items: dialogues.get(String(params.thread)) ?? [] }),
    ),
    http.get("/api/v1/catalyst/dialogue/mentions", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const offset = Number(query.get("offset") ?? 0),
        term = (query.get("q") ?? "").toLowerCase();
      const items = Object.entries(db.views)
        .map(([ref, view]) => ({ id: ref.slice(4), label: pickText(view.payload.label, "ru") }))
        .filter((row) => row.label.toLowerCase().includes(term))
        .sort((a, b) => a.label.localeCompare(b.label));
      return HttpResponse.json({
        items: items.slice(offset, offset + 25),
        next: offset + 25 < items.length ? offset + 25 : null,
      });
    }),
    http.post("/api/v1/catalyst/dialogue/context", async ({ request }) => {
      const { atoms, language, map } = (await request.json()) as {
        atoms: string[];
        language: string;
        map?: boolean;
      };
      const refs = atoms.map((a) => "atm:" + a);
      const sources = refs.flatMap((ref, i) => {
        const view = db.views[ref],
          node = graph.nodes.find((n) => n.ref === ref);
        if (!view && !node) return [];
        const p = view?.payload as { body?: LangString; label?: LangString } | undefined;
        const field = p?.body ? "body" : "label";
        const text = p?.[field] ?? { ru: node?.label ?? ref };
        const lang = slotOf(text, language) ?? "en";
        const quote = Array.from(pickText(text, lang)).slice(0, 320).join("");
        return [
          {
            atom: atoms[i],
            revision: atoms[i],
            crystal: MAIN_CRYSTAL,
            number: view?.revision ?? 1,
            field,
            language: lang,
            start: 0,
            end: Array.from(quote).length,
            quote,
          },
        ];
      });
      // like the server: the chat refuses a set with an unknown or hidden record, the map gets the rest
      if (sources.length !== atoms.length && !map) return problem(403, "source_unavailable");
      const edges = graph.edges
        .filter((e) => refs.includes(e.src) && refs.includes(e.dst))
        .map(({ src, dst, rel }) => ({ src, dst, rel }));
      const nodes = sources.map(({ atom, revision, number }) => ({
        atom,
        revision,
        number,
        status: (graph.nodes.find((n) => n.ref === "atm:" + atom)?.status ?? "verified") as never,
        title: graph.nodes.find((n) => n.ref === "atm:" + atom)?.label ?? "atm:" + atom,
        kind: graph.nodes.find((n) => n.ref === "atm:" + atom)?.kind_or_class ?? null,
        crystal: { id: MAIN_CRYSTAL, name: "amemo" },
        degree: new Set(
          edges
            .flatMap((e) => (e.src === "atm:" + atom ? [e.dst] : e.dst === "atm:" + atom ? [e.src] : []))
            .filter((id) => id !== "atm:" + atom),
        ).size,
      }));
      return HttpResponse.json({
        sources,
        edges,
        nodes,
        ...(map ? { missing: atoms.length - sources.length } : {}),
      });
    }),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      const b = (await request.json()) as components["schemas"]["DialogueStart"];
      if (b.intent !== "open" && !(b.context.files?.length && ["chat", "compare"].includes(b.intent))) {
        return problem(409, "connection_required");
      }
      const files = receipts(b.context.files);
      if (!Array.isArray(files)) return files;
      if (files.some((f) => f.kind === "image")) return problem(422, "file_scoped");
      const id = crypto.randomUUID(),
        thread = b.thread ?? crypto.randomUUID(),
        now = new Date().toISOString();
      if (!b.thread)
        threads.push({
          meta: { id: thread, title: "Catalyst", created_at: now, updated_at: now },
          turns: [],
          unanswered: [],
        });
      markSent(b.context.files);
      dialogues.set(thread, [
        ...(dialogues.get(thread) ?? []),
        {
          message: b.context.message,
          files,
          created_at: now,
          answered_at: now,
          job: {
            id,
            state: "completed",
            version: 3,
            proposal: null,
            steps: [
              {
                step: "open",
                role: "catalyst",
                attempt_id: crypto.randomUUID(),
                attempt: 1,
                state: "completed",
                result: { sources: b.context.sources },
                reason: null,
                connection: { id: "local", client: "local", model: null, effort: null },
                observed_model: null,
                usage: { calls: 0, cost: 0, tokens: 0 },
              },
            ],
          },
        },
      ]);
      return HttpResponse.json({ thread, id, version: 1, state: "queued" });
    }),
    http.get("/api/v1/catalyst/policy", () => HttpResponse.json(crystalPolicy)),
    http.put("/api/v1/catalyst/policy", async ({ request }) => {
      const change = (await request.json()) as components["schemas"]["CatalystPolicyChange"];
      if (change.version !== crystalPolicy.version) return problem(409, "policy_changed");
      const row = crystalPolicy.crystals.find((c) => c.crystal === change.crystal);
      if (!row) return problem(404, "not_found");
      if (row.priority !== change.priority) {
        row.priority = change.priority;
        crystalPolicy.version++;
      }
      return HttpResponse.json(crystalPolicy);
    }),
    ...catalystTeam(scene.helpers),
    ...catalystMemory(scene.remembers),
    http.get("*/api/v1/catalyst/reports", () => HttpResponse.json({ reports: [] })),
    http.get("*/api/v1/catalyst/research/browser", () => HttpResponse.json(browserPolicy)),
    http.put("*/api/v1/catalyst/research/browser", async ({ request }) => {
      const next = (await request.json()) as components["schemas"]["BrowserPolicy"];
      browserPolicy = { ...next, generation: browserPolicy.generation + 1 };
      return HttpResponse.json(browserPolicy);
    }),
    http.get("*/api/v1/catalyst/jobs", () =>
      HttpResponse.json({ jobs: [], active: 0, ...(scene.replies ? { session: true } : {}) }),
    ),
    http.get("*/api/v1/catalyst/jobs/:id", ({ params }) => {
      const item = [...dialogues.values()].flat().find(({ job }) => job.id === params.id);
      return item ? HttpResponse.json(item.job) : problem(404, "not_found");
    }),
    http.get("*/api/v1/catalyst/settings", () => HttpResponse.json(resourceSettings)),
    http.put("*/api/v1/catalyst/settings", async ({ request }) => {
      const patch = (await request.json()) as components["schemas"]["CatalystSettingsUpdate"];
      resourceSettings = { ...resourceSettings, ...patch };
      return HttpResponse.json(resourceSettings);
    }),
    http.get("*/api/v1/catalyst/usage", () =>
      HttpResponse.json(usageErased ? emptyUsage() : catalystUsage()),
    ),
    http.delete("*/api/v1/catalyst/usage", () => {
      usageErased = true;
      return HttpResponse.json(emptyUsage());
    }),
    http.get("*/api/v1/catalyst/notices", () => HttpResponse.json(notices.list())),
    http.post("*/api/v1/catalyst/notices/:id", async ({ params, request }) => {
      const { answer } = (await request.json()) as { answer: NoticeAnswer };
      return notices.answer(String(params.id), answer)
        ? HttpResponse.json(notices.list())
        : problem(404, "not_found");
    }),
    http.get("/api/v1/chat/agents", () => HttpResponse.json(agents())),
    http.get("/api/v1/chat/own-model", () => HttpResponse.json({ model: saved })),
    http.post("/api/v1/chat/own-model/check", async ({ request }) => {
      const input = (await request.json()) as Input;
      const result = scene.result ?? "answers";
      const at = new Date().toISOString();
      checked = null;
      if (result !== "answers" && result !== "no_search") {
        const models = result === "no_model" ? (scene.models ?? []) : [];
        const said: Check = { result, models, sizes: {}, name: input.name, seconds: null, checked_at: at };
        return HttpResponse.json(said);
      }
      // as the service: without a name the first model of the address is tried
      const name = input.name || (scene.models?.[0] ?? "qwen3:14b");
      checked = { input: { ...input, name, key: resolveKey(input) }, result, at };
      const { models = [name], sizes = {} } = scene;
      return HttpResponse.json({ result, models, sizes, name, seconds: 0.8, checked_at: at } satisfies Check);
    }),
    http.put("/api/v1/chat/own-model", async ({ request }) => {
      const input = (await request.json()) as Input;
      const { address, name } = input;
      const key = resolveKey(input);
      if (
        !checked ||
        address !== checked.input.address ||
        name !== checked.input.name ||
        key !== checked.input.key
      ) {
        return problem(409, "own_not_checked");
      }
      secret = key;
      let hint = key === undefined ? (saved?.hint ?? null) : null;
      if (key) hint = key.length > 4 ? `…${key.slice(-4)}` : "…";
      saved = { address, name, hint, result: checked.result, checked_at: checked.at, active: true };
      return HttpResponse.json({ model: saved });
    }),
    http.delete("/api/v1/chat/own-model", () => {
      checked = null;
      secret = undefined;
      saved = null;
      return HttpResponse.json({ model: null });
    }),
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
        background?: boolean;
      };
      if (body.profile?.startsWith("own:")) {
        if (body.slot !== "linker" || body.effort != null || body.process_new !== undefined) {
          return problem(400, "bad_request");
        }
        if (!saved || body.profile !== `own:${saved.name}`) return problem(409, "own_not_checked");
        saved = { ...saved, active: true };
        return HttpResponse.json(agents());
      }
      if (body.slot === "linker" && saved?.active && !body.background) {
        saved = { ...saved, active: false };
        // the agent of the environment has only stood behind the own model
        if (body.profile === null) return HttpResponse.json(agents());
      }
      const [client, model] = (body.profile ?? "").split(":");
      const agent = state.agents.find((a) => a.slot === body.slot);
      // as the service: the first agent turns the work in the background on, unless the person turned it off
      if (body.slot === "linker" && client && !agent?.connected && !offByHand) state.enabled = true;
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
      if (typeof body.process_new === "boolean") {
        state.enabled = body.process_new;
        offByHand = !body.process_new;
      }
      return HttpResponse.json(agents());
    }),
    http.get(path, ({ request }) => {
      const id = new URL(request.url).searchParams.get("thread");
      if (!id) return HttpResponse.json({ thread: null, turns: [], unanswered: [] });
      const found = threads.find((x) => x.meta.id === id);
      return found
        ? HttpResponse.json({ thread: found.meta, turns: found.turns, unanswered: found.unanswered })
        : problem(404, "no_thread");
    }),
    http.post(path, async ({ request, params }) => {
      const body = (await request.json()) as {
        message: string;
        client_key: string;
        thread?: string;
        task?: Turn["task"];
        files?: string[];
        repeat_pictures?: boolean;
        folder?: string;
        seen?: string[];
      };
      const { message, client_key, thread, task, files = [], repeat_pictures, seen = [] } = body;
      const replay = threads.flatMap((x) => x.turns).find((t) => t.id === client_key);
      if (replay) {
        const sent = replay.files ?? [];
        const same =
          replay.question === message &&
          replay.task === (task ?? "ask") &&
          (!thread || thread === replay.thread) &&
          sent.some((f) => f.repeated) === !!repeat_pictures &&
          sent.length === files.length &&
          files.every((id, i) => {
            const item = sent[i];
            return item?.id === id || (item?.kind === "image" && uploads.get(id)?.meta.kind === "image");
          });
        for (const id of files) if (uploads.get(id)?.meta.kind === "image") uploads.delete(id);
        return same ? HttpResponse.json(replay) : problem(409, "key_reused");
      }
      if (files.length > 5) return problem(409, "too_many_files");
      const attached = receipts(files);
      if (!Array.isArray(attached)) return attached;
      if (repeat_pictures) {
        if (!thread || !attached.length || attached.some((f) => f.kind !== "image")) {
          return problem(400, "bad_request");
        }
        for (const file of attached) file.repeated = true;
      }
      if (attached.some((f) => f.kind === "image") && !agents().agents[0]?.pictures) {
        return problem(422, "file_no_images");
      }
      const busy = inWork();
      if (busy) {
        const works = threads.find((x) => x.meta.id === busy.thread);
        return problem(409, "chat_busy", { thread: busy.thread, thread_title: works?.meta.title ?? "" });
      }
      // a question without an answer, asked again: it is answered in its own chat
      const again = threads.find((x) => x.unanswered.some((q) => q.id === client_key));
      if (again) again.unanswered = again.unanswered.filter((q) => q.id !== client_key);
      let target = again ?? threads.find((x) => x.meta.id === thread);
      const now = new Date().toISOString();
      if (!target) {
        target = {
          meta: { id: crypto.randomUUID(), title: message.slice(0, 60), created_at: now, updated_at: now },
          turns: [],
          unanswered: [],
        };
        threads.push(target);
      }
      target.meta = { ...target.meta, updated_at: now };
      const offer = offerOf(message, body.folder);
      const replies = scene.replies;
      const reply =
        !offer && replies?.length
          ? (replies.find((r) => r.match?.test(message)) ?? replies[nextReply++ % replies.length])
          : undefined;
      // the answer names every record the question was about
      const sources = offer ? [] : reply ? [sourceOf(reply.ref)] : seen.map(sourceOf);
      const links = sources.map(({ ref, label }) => ` [[${ref}|${label}]]`).join("");
      const turn: Turn = {
        id: client_key,
        ...(params.slot === "linker" && chosen()?.result === "no_search" ? { without_search: true } : {}),
        question: message,
        files: attached,
        answer: offer?.text ?? `Sample reply / Ответ на примере${links}`,
        offer,
        created_at: now,
        answered_at: now,
        sources,
        task: task ?? "ask",
        thread: target.meta.id,
        followups: offer ? [] : [reply?.followup ?? "Next? / Дальше?"],
      };
      if (reply) {
        target.unanswered.push({
          id: client_key,
          thread: turn.thread,
          question: message,
          task: turn.task,
          created_at: now,
          state: "working",
          stage: "answering",
          reason: null,
        });
        // The talk asks for the visible part every 700 ms. Stop releases the same pending POST.
        const words = reply.text.split(" ");
        const start = Date.now();
        const text = () => words.slice(0, 1 + Math.floor((Date.now() - start) / 700)).join(" ");
        turn.answer = `${reply.text} [1]`;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4200);
          const stop = () => {
            clearTimeout(timer);
            Object.assign(turn, { cut: true, answer: text(), sources: [], followups: [] });
            resolve();
          };
          growing = { id: client_key, text, stop };
        });
        growing = undefined;
        turn.answered_at = new Date().toISOString();
        target.unanswered = target.unanswered.filter((q) => q.id !== client_key);
      }
      if (offer?.state === "written") scene.write?.(offer);
      // a newer card puts aside the ones that still wait
      if (offer) for (const { offer: old } of target.turns) if (old?.state === "offered") old.state = "left";
      target.turns.push(turn);
      markSent(files);
      state.activity = { state: "idle", reason: null };
      return HttpResponse.json(turn);
    }),
    http.post(`${path}/stop`, async ({ request }) => {
      const { client_key } = (await request.json()) as { client_key: string };
      const asking = inWork();
      if (asking?.id !== client_key) return HttpResponse.json({ stopped: false });
      if (growing?.id === client_key) growing.stop();
      Object.assign(asking, { state: "stopped", stage: null });
      return HttpResponse.json({ stopped: true });
    }),
    http.get(`${path}/turns/:id/events`, ({ params }) => {
      if (scene.replies) {
        const text = growing?.id === params.id ? growing?.text() : turnOf(params.id)?.answer;
        return HttpResponse.json({ stage: "answering", text: text ?? "" });
      }
      const asking = inWork();
      if (!asking || asking.id !== params.id) return problem(404, "no_turn");
      return HttpResponse.json({ stage: asking.stage ?? "working", text: "" });
    }),
    http.post(`${path}/turns/:id/note`, async ({ params, request }) => {
      const turn = turnOf(params.id);
      if (!turn) return problem(404, "no_turn");
      type Note = { text: string; title?: string; links?: string[]; crystal?: string; folder?: string };
      const { text, title, links = [], crystal, folder } = (await request.json()) as Note;
      const known = [...turn.sources, ...(turn.offer?.links ?? [])];
      turn.offer = {
        id: turn.offer?.id ?? crypto.randomUUID(),
        how: turn.offer?.how ?? "answer",
        title: title?.trim() || (text.trim().split("\n")[0] ?? ""),
        text,
        links: links.map((ref) => ({ ref, label: known.find((one) => one.ref === ref)?.label ?? ref })),
        crystal: crystal ?? null,
        folder: folder ?? null,
        record: turn.offer?.record ?? `atm:${crypto.randomUUID()}`,
        state: "written",
      };
      scene.write?.(turn.offer);
      return HttpResponse.json(turn);
    }),
    http.patch(`${path}/turns/:id/note`, async ({ params, request }) => {
      const turn = turnOf(params.id);
      if (!turn) return problem(404, "no_turn");
      const { left } = (await request.json()) as { left: boolean };
      const { offer } = turn;
      if (scene.write && !left && offer?.state === "written" && offer.record) {
        if (!retireSample(offer.record)) return problem(409, "changed_since");
        offer.record = null;
      }
      if (offer && offer.state !== "gone" && !(left && offer.state === "written"))
        offer.state = left ? "left" : "offered";
      return HttpResponse.json(turn);
    }),
    http.post("/api/v1/chat/threads/:slot/:id/followups", ({ params }) => {
      const found = threads.find((x) => x.meta.id === params.id);
      if (!found) return problem(404, "no_thread");
      const last = resourceSettings.followups === false ? undefined : found.turns.at(-1);
      if (last?.followups_pending)
        Object.assign(last, { followups: ["Next? / Дальше?"], followups_pending: false });
      return HttpResponse.json({ questions: last?.followups ?? [] });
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
      dialogues.delete(String(params.id));
      if (state.activity?.thread === params.id) state.activity = { state: "idle", reason: null };
      const kept = [...threads.flatMap((t) => t.turns), ...Array.from(dialogues.values()).flat()];
      const linked = new Set(kept.flatMap((turn) => turn.files?.map((file) => file.id) ?? []));
      for (const [id, row] of uploads) if (row.sent && !linked.has(id)) uploads.delete(id);
      return HttpResponse.json(list());
    }),
    http.get("/api/v1/chat/starters", () =>
      HttpResponse.json({
        // «kinds» is for a base without records
        starters: sample ? ["news", "unlinked", "recent", "stats"] : ["start", "kinds", "import", "can"],
      }),
    ),
  ];
}
