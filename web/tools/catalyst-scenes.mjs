// Scenes of tools/ui-review.mjs for «Каталист» in the settings (src/features/keeper) and for what he says in the panel
// and over the status bar: every state a person can meet there, each picture under the name of its drawing. No program
// is asked and the base stays as it is: `now` is what the service of a scene knows, and a scene changes it as it goes.
import synthetic from "../src/features/maintenance/synthetic.json" with { type: "json" };
import { catalystNotices } from "../src/mocks/catalystNotices.ts";
import { catalystUsage, emptyUsage, OFFER_WEEKS } from "../src/mocks/catalystUsage.ts";
import { atWidths } from "./news-scenes.mjs";

const HOUR = 60;
const DAY = 24 * HOUR;
const PANEL = "#agent-chat-panel .talk";
/** Hand-made ids: tools/time_requests.py takes no 404 for them as a fault. */
const made = (n) => `0193b7c2-0000-7000-8000-0000000f61${String(n).padStart(2, "0")}`;
/** The moment so many minutes from now; a past one is below zero. */
const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();

const model = (id, label, aliases = []) => ({
  id,
  label,
  exact: true,
  aliases,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  default_effort: null,
});
const MODELS = {
  claude: [
    model("claude-opus-5-5", "Opus 5.5", ["default", "opus"]),
    model("claude-fable-5-2", "Fable 5.2", ["fable"]),
    model("claude-sonnet-5-5", "Sonnet 5.5", ["sonnet"]),
    model("claude-haiku-5-5", "Haiku 5.5", ["haiku"]),
  ],
  openai: [model("gpt-6.2-sol", "GPT-6.2-Sol"), model("gpt-5.5-codex", "GPT-5.5 Codex")],
};
const SIGN = { id: "system", kind: "system", label: null, hint: null, active: true };
const KEY = { id: made(1), kind: "api_key", label: "Рабочий", hint: "…7f3a", active: true };
const UNUSED = { ...SIGN, active: false };
const provider = (id, name, client, more) => ({
  id,
  name,
  client,
  installed: true,
  account: { state: "signed_in", label: null },
  accounts: [SIGN],
  api_keys: true,
  login: null,
  ...more,
});
const CLAUDE = provider("claude", "Claude", "claude-code", {
  account: { state: "signed_in", label: "lunina@example.org" },
  accounts: [SIGN, { ...KEY, active: false }],
  login: "claude /login",
});
const OPENAI = provider("openai", "OpenAI", "codex", { login: "codex login" });
const OPENCODE = provider("opencode", "OpenCode", "opencode", {
  installed: false,
  account: { state: "missing", label: null },
  api_keys: false,
});
const OUT = { state: "signed_out", label: null };
/** OpenAI with a key of its own: the second model that can say which model it is. */
const OPENAI_KEY = { ...OPENAI, client: "codex-api", accounts: [UNUSED, { ...KEY, id: made(2) }] };

const agent = (slot, client, model) => ({
  slot,
  client: client ?? "",
  model: model ?? "",
  effort: client && slot === "linker" ? "high" : null,
  connected: !!client,
  available: !!client,
  pictures: !!client,
  source: "settings",
  reason: client ? null : "agent_not_connected",
});
const idle = { state: "idle", reason: null };

/** A model of the person's own on this computer, what a check finds there, and the refusals of a check. */
const ownAgent = (name) => ({ ...agent("linker", "own", name), effort: null, pictures: false });
const OWN = () => ({
  address: "http://localhost:11434/v1",
  name: "qwen3:14b",
  hint: null,
  result: "answers",
  checked_at: at(-HOUR),
  active: true,
});
const FOUND = {
  result: "answers",
  models: ["qwen3:14b", "gemma3:12b", "llama3.2:3b"],
  sizes: { "qwen3:14b": 9_276_198_565, "gemma3:12b": 8_149_190_253, "llama3.2:3b": 2_019_393_189 },
  seconds: 0.8,
};
const refusal = (result) => ({ result, models: [], sizes: {}, seconds: null });
const CHECK = "/chat/own-model/check";

/** One run of the background work: when it ended, how long it took, what came out of it. */
const pass = (n, ended, minutes, groups, more) => ({
  id: made(10 + n),
  started_at: at(ended - minutes),
  finished_at: at(ended),
  result: "done",
  reason: null,
  groups: Object.entries(groups).map(([group, count]) => ({ group, n: count })),
  tokens: null,
  partial: false,
  ...more,
});
const PASSES = () => [
  pass(1, -95, 3, { linked: 4, typos: 5 }, { tokens: 84_000 }),
  pass(2, -DAY - 40, 2, { merged: 1, tidied: 7 }, { tokens: 41_000 }),
  pass(3, -2 * DAY, 0, {}),
  pass(4, -3 * DAY, 1, {}, { result: "stopped", tokens: 12_000, partial: true }),
  pass(5, -4 * DAY, 0, {}, { result: "failed", reason: "auth_required" }),
  pass(6, -5 * DAY, 6, { compared: 58, no_proof: 2 }, { tokens: 190_000 }),
];
/** The background work as he leaves it after an ordinary day. */
const work = (state = "idle", more = {}) => ({
  ...synthetic[state],
  last_run:
    state === "idle" ? { ...synthetic.idle.last_run, started_at: at(-98), finished_at: at(-95) } : null,
  allow_clarity: true,
  auto_merge: true,
  catalyst_verifies: true,
  keeper_writes: true,
  tidies: false,
  ...more,
});
/** The week is nearly gone: he waits until it starts anew. */
const HELD = () => ({ reason: "week_full", until: at(3 * DAY) });

/** One window of a limit; his — the points of it that were Catalyst's, level — how sure they are. */
const limit = (
  kind,
  percent,
  minutes,
  his,
  { level = "estimate", scope = null, read = -2, ...more } = {},
) => ({
  kind,
  scope,
  percent,
  minutes: { session: 300, week: 10080 }[kind] ?? null,
  resets_at: at(minutes),
  read_at: at(read),
  tokens: kind === "session" ? 84_000 : 1_800_000,
  partial: false,
  share: { level, points: level === "tokens" ? null : his },
  ...more,
});
const LIMITS = (more) => [
  limit("session", 41, 2 * HOUR, 2, more),
  limit("week", 33, 3 * DAY, more?.level === "bound" ? 9 : 6, more),
];
/** The page of the spending as the journal knows it, with these windows of the limit of Claude. */
const spent = (windows, more, week) => {
  const usage = catalystUsage(week);
  const claude = { provider: "claude", read_at: windows[0]?.read_at ?? at(-2), windows };
  return { ...usage, limits: windows.length ? [claude, ...usage.limits.slice(1)] : [], ...more };
};
/** The same windows as the programs themselves show them. */
const shown = (windows, state = "ok") => [
  {
    provider: "claude",
    name: "Claude",
    client: "claude-code",
    state,
    read_at: windows[0]?.read_at ?? null,
    windows: windows.map(({ kind, percent, resets_at, minutes, scope }) => ({
      kind,
      percent,
      resets_at,
      minutes,
      scope,
    })),
  },
];

const NOTES = [
  "Вам удобнее таблицы, чем сплошной текст",
  "Датчик В-2 с инеем завышает влажность на 10 %",
  "Показания вы снимаете утром, до девяти",
  "Мачту вы осматриваете после ветра сильнее 15 м/с",
  "Отчёт за месяц вы собираете в последнюю пятницу",
  "Высоту вы пишете в метрах, давление – в гектопаскалях",
  "Чертежи лежат отдельно от таблиц с показаниями",
  "Психрометру вы доверяете больше, чем датчику В-2",
  "Номер пункта вам нужен у каждой ссылки на стандарт",
];
const RULES = ["Отвечать без вступлений", "У каждого числа называть источник"];
const kept = (purpose, texts, from) =>
  texts.map((note, i) => ({
    ref: `atm:${made(from + i)}`,
    revision: 1,
    label: note,
    note,
    purpose,
    at: at(-(i + 1) * DAY),
    partition: "",
    sources: [],
  }));
const MEMORY = () => [...kept("observation", NOTES, 20), ...kept("agreement", RULES, 40)];

/** The connections a helper can be given. */
const CHOICES = [
  { id: "claude", client: "claude-code", model: "claude-opus-5-5", effort: null },
  { id: "claude", client: "claude-code", model: "claude-sonnet-5-5", effort: null },
  { id: "openai", client: "codex", model: "gpt-6.2-sol", effort: null },
];
const LETTERS = {
  id: "letters",
  name: "Редактор писем",
  purpose: "Правит письма поставщикам",
  instruction: "Сократи письмо вдвое и оставь одну просьбу.",
};
const SITES = ["normy", "beton", "biblioteka", "katalog", "zhurnal", "steklo", "standart", "ispytaniya"];

/** What the service answers when it could not do it, and what the program of a model says when it could not start. */
const failure = (status, code, more) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ type: "about:blank", title: code, status, code, detail: code, ...more }),
});
const BROKEN = failure(500, "internal");
const STOPPED = failure(503, "agent_failed", { client_output: "Error: model is overloaded", exit_code: 1 });

// Inspect the saved frame, including on a phone where one CSS pixel covers four pixels of the PNG.
async function offlinePixels({ png, areas }) {
  const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(png)], { type: "image/png" }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const scale = image.width / innerWidth;
  for (const { part, x, y, width, height, line } of areas) {
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    const { data } = ctx.getImageData(Math.round(x * scale), Math.round(y * scale), w, h);
    // Sample the background at the bottom right. A separator runs across most of the row.
    const ground = data[data.length - 3];
    let ink = 0;
    for (let i = 1; i < data.length; i += 4) {
      if (Math.abs(data[i] - ground) >= (line ? 3 : 32)) ink++;
    }
    if (ink < (line ? w * 0.8 : w * h * 0.03)) throw new Error(`Нет на снимке: ${part} (${ink} px)`);
  }
}

export default ({ base, t, open, openPlace, openMenu, shot, png, box, json, fakeRights, phone }) => {
  /** The service of Catalyst; `more` — what is not as on an ordinary day. */
  const service = async (page, more) => {
    const now = {
      providers: [CLAUDE, OPENAI, OPENCODE],
      agents: [agent("linker", "claude-code", "claude-opus-5-5"), agent("reviewer")],
      activity: idle,
      /** the saved model of the person's own, and what the next check of one says */
      model: null,
      check: FOUND,
      /** the talk of the panel; none — it is empty */
      talk: null,
      work: work(),
      passes: PASSES(),
      progress: { total: 120, seen: 43 },
      settings: {
        usage: [],
        parallel: 2,
        cost: 200,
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
        choices: { analyst: CHOICES },
        tariff: {
          version: "2026-12-21",
          checked: "2026-12-21",
          review_by: "2027-03-21",
          stale: false,
        },
      },
      usage: spent(LIMITS()),
      limits: shown(LIMITS()),
      memory: MEMORY(),
      lessons: [
        { id: made(50), text: "Один день – ещё не связь", origin: "pass", created_at: at(-30 * DAY) },
      ],
      says: catalystNotices(),
      sites: { enabled: true, allowed: [], denied: [], generation: 0 },
      /** what the person has changed of the ten helpers, and the own ones */
      helpers: {},
      own: [],
      /** «GET /path» or «/path»: these wait for `release`, those are refused with this answer */
      holds: [],
      fails: {},
      ...more,
    };
    const on = (path, answer) =>
      page.route(
        (url) => url.pathname === `/api/v1${path}`,
        (route) => answer(route, route.request().method(), route.request()),
      );
    const under = (pattern, answer) =>
      page.route(
        (url) => pattern.test(url.pathname),
        (route) => answer(route, new URL(route.request().url()).pathname.split("/"), route.request()),
      );
    const providers = (route) => json(route, { providers: now.providers });
    const agents = (route) =>
      json(route, {
        activity: now.activity,
        asking: null,
        enabled: now.work.enabled,
        paused: now.work.paused,
        independent_review: now.work.independent_review,
        agents: now.agents,
      });
    /** The helpers of the real service, read once, with what this scene says of them. */
    const team = async (route) => {
      now.team ??= await (await route.fetch()).json();
      const roles = now.team.roles.filter((r) => r.builtin);
      const own = now.own.map((helper) => ({ ...roles.at(-1), builtin: false, task: null, ...helper }));
      const ten = roles.map((r) => ({ ...r, ...now.helpers[r.id] }));
      return json(route, { ...now.team, choices: CHOICES, roles: [...ten, ...own] });
    };
    await fakeRights(page, [
      ["Метеоплощадка", "own"],
      ["Работа", "own"],
      ["Дневник", "own", { mode: "deny" }],
      ["Стройка", "cloud"],
    ]);
    await on("/chat/agents", (route, method, request) => {
      if (method === "PUT") {
        const { slot, profile, effort } = request.postDataJSON();
        const [client, name] = profile.split(":");
        now.agents = now.agents.map((a) => (a.slot === slot ? { ...agent(slot, client, name), effort } : a));
      }
      return agents(route);
    });
    await on("/chat/own-model", (route, method, request) => {
      if (method === "PUT") {
        const { key, ...body } = request.postDataJSON();
        const hint = key ? `…${key.slice(-4)}` : null;
        now.model = { ...OWN(), ...body, hint, result: now.check.result };
        now.agents = [ownAgent(body.name), now.agents[1]];
      }
      return json(route, { model: now.model });
    });
    await on(CHECK, (route, _method, request) => {
      const name = request.postDataJSON().name || (now.check.models[0] ?? "");
      return json(route, { ...now.check, name, checked_at: at(0) });
    });
    await on("/chat/providers", providers);
    await under(/\/chat\/providers\/[^/]+\/models$/, (route, path) => {
      const { id, client } = now.providers.find((p) => p.id === path.at(-2));
      const models = MODELS[id] ?? [];
      return json(route, { provider: id, client, source: "cli", stale: false, checked: null, models });
    });
    await under(/\/chat\/providers\/[^/]+\/accounts$/, (route) => route.fulfill(now.refusal ?? BROKEN));
    await under(/\/chat\/providers\/[^/]+\/login$/, (route) =>
      json(route, { opened: !now.command, command: now.command ?? "" }),
    );
    await on("/chat/usage", (route) => json(route, { providers: now.limits }));
    await on("/chat/threads/linker", (route) => json(route, { threads: now.talk ? [now.talk.thread] : [] }));
    await on("/chat/starters", (route) => json(route, { starters: ["news", "recent", "stats"] }));
    await on("/chat/conversations/linker", (route) =>
      json(route, now.talk ?? { thread: null, turns: [], unanswered: [] }),
    );
    await on("/maintenance", (route, method, request) => {
      if (method === "PUT") Object.assign(now.work, request.postDataJSON());
      return json(route, now.work);
    });
    await on("/maintenance/passes", (route) => json(route, { items: now.passes }));
    await on("/maintenance/progress", (route) =>
      json(route, {
        running: now.work.state === "running",
        run: null,
        phase: "reading",
        recent: [],
        events: [],
        proposed: null,
        last: null,
        ...now.progress,
      }),
    );
    await on("/maintenance/lessons", (route) => json(route, { items: now.lessons }));
    await on("/catalyst/settings", (route, method, request) => {
      if (method === "PUT") Object.assign(now.settings, request.postDataJSON());
      return json(route, now.settings);
    });
    await on("/catalyst/usage", (route) => json(route, now.usage));
    await on("/catalyst/notices", (route) => json(route, now.says.list()));
    await under(/\/catalyst\/notices\/[^/]+$/, (route, path, request) => {
      now.says.answer(path.at(-1), request.postDataJSON().answer);
      return json(route, now.says.list());
    });
    await on("/catalyst/consent", (route) => json(route, { profile: true, epoch: 1 }));
    await on("/catalyst/memory", (route) =>
      json(route, { profile: true, epoch: 1, legacy: [], items: now.memory }),
    );
    await under(/\/catalyst\/memory\/[^/]+$/, (route, path) => {
      now.memory = now.memory.filter((one) => one.ref !== `atm:${path.at(-1)}`);
      return json(route, { updated: true });
    });
    await on("/catalyst/team", team);
    await on("/catalyst/team/preview", (route, _method, request) => {
      const { action, data, generation } = request.postDataJSON();
      now.change = { action, data };
      const nothing = { before: {}, files: {}, matches: [], local: {} };
      const plain = { summary: action, control: null, remote: null, temporary: null };
      return json(route, { id: made(60), fingerprint: "0", generation, action, ...nothing, ...plain });
    });
    await on("/catalyst/team/apply", (route) => {
      if (now.change.action === "role") now.own.push(now.change.data.role);
      return team(route);
    });
    await on("/catalyst/research/browser", (route) => json(route, now.sites));
    // first of all: does it answer at all
    const held = [];
    await page.route("**/api/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      const path = pathname.slice("/api/v1".length);
      const names = [path, `${route.request().method()} ${path}`];
      if (names.some((name) => now.holds.includes(name))) await new Promise((go) => held.push(go));
      const refused = names.map((name) => now.fails[name]).find(Boolean);
      return refused ? route.fulfill(refused) : route.fallback();
    });
    /** Everything that waits is answered now. */
    now.release = () => {
      now.holds = [];
      for (const go of held.splice(0)) go();
    };
    return now;
  };

  const win = (page) => page.locator(".setwin");
  const ROWS = [".settings__row", ".setitem", ".setnone", ".region-msg"]
    .map((row) => `.setview__rows ${row}`)
    .join(", ");
  /** «Каталист» or a page of his, with everything read. */
  const to = async (page, id) => {
    await openPlace(page, id ? `keeper/${id}` : "keeper");
    await win(page).locator(ROWS).first().waitFor();
    await win(page).locator(".setgray").first().waitFor({ state: "detached" });
  };
  const usual = (page, name) => atWidths(page, phone, (width) => shot(page, name + width));
  /** The page before its answers: `open` would wait for them, so it is opened past it. */
  const loading = async (page, now, id, name, holds) => {
    now.holds = holds;
    await page.goto(`${base}/ui/?settings=${id ? `keeper/${id}` : "keeper"}`);
    await win(page).locator(".setgray, .skeleton-row").first().waitFor();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(600);
    await shot(page, name);
    now.release();
    await win(page).locator(".setgray, .skeleton-row").first().waitFor({ state: "detached" });
  };
  /** The page the service could not read. */
  const failed = async (page, now, id, name, path) => {
    now.fails = { [path]: BROKEN };
    await to(page, id);
    await win(page).locator(".region-msg[role=alert]").waitFor();
    await shot(page, name);
    now.fails = {};
  };
  /** A row by its name: its words begin with it, the ones behind its mark follow. */
  const row = (page, label) =>
    win(page)
      .locator(".settings__row", { hasText: new RegExp(`^${label}`) })
      .first();
  /** The list of a row, by the name of the row. */
  const list = (page, label) => win(page).getByRole("button", { name: new RegExp(`${label}$`) });
  const press = (within, name) => within.getByRole("button", { name, exact: true }).click();
  const menu = async (page, label, name) => {
    await list(page, label).click();
    const entries = page.locator(".uisel__menu").last();
    await entries.waitFor();
    await shot(page, name, { menu: await box(entries) });
    await page.keyboard.press("Escape");
    await entries.waitFor({ state: "detached" });
  };
  const pick = async (page, label, entry) => {
    await list(page, label).click();
    await page.getByRole("option", { name: entry }).click();
  };
  const hint = async (page, within, name) => {
    await within.locator(".infotip__btn").first().click();
    const words = page.locator(".infotip[data-open] .infotip__text");
    await words.waitFor();
    await shot(page, name, { words: await box(words) });
  };
  /** The line over the first page, in this state. */
  const line = async (page, state) => {
    const said = win(page).locator(`.catalyst__me[data-state="${state}"]`);
    await said.waitFor();
    return said;
  };
  const ask = (page, title) => page.getByRole("alertdialog", { name: title, exact: true });
  const dialog = (page, title) => page.getByRole("dialog", { name: title, exact: true });
  /** The window «Своя модель», opened from the list of who answers. */
  const ownWindow = async (page) => {
    await pick(page, t("keeper.who"), t("keeper.own.new"));
    const typed = dialog(page, t("keeper.own.title"));
    await typed.waitFor();
    return typed;
  };
  /** The panel with the talk, opened by its button. */
  const panel = async (page) => {
    await open(page, "/ui/records");
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    const talk = page.locator(PANEL);
    await talk.locator(".him").waitFor();
    return talk;
  };
  const card = async (page, name) => {
    const note = page.locator(`${PANEL} .catalyst__note`);
    await note.waitFor();
    await shot(page, name, { card: await box(note) });
    return note;
  };

  return {
    // the first page when all is well: who answers, his lists, and a model that is tried and does not start
    async "catalyst-main"(page) {
      const now = await service(page);
      await to(page);
      await usual(page, "catalyst-main");
      await menu(page, t("keeper.who"), "catalyst-main-who-menu");
      await menu(page, t("keeper.model"), "catalyst-main-model-menu");
      await menu(page, t("keeper.account"), "catalyst-main-account-menu");
      now.holds = ["PUT /chat/agents"];
      await pick(page, t("keeper.model"), /^Fable 5\.2/);
      await line(page, "checking");
      await shot(page, "catalyst-main-checking");
      now.fails = { "PUT /chat/agents": STOPPED };
      now.release();
      await line(page, "failed");
      await shot(page, "catalyst-main-refused");
      now.fails = {};
      await loading(page, now, "", "catalyst-main-loading", [
        "/chat/agents",
        "/chat/providers",
        "/catalyst/team",
        "/catalyst/memory",
        "/catalyst/usage",
        "/maintenance",
        "/rights",
      ]);
      await failed(page, now, "", "catalyst-main-failed", "/chat/agents");
    },
    // nobody answers yet, or no longer: the program is not there, it is signed out, nobody was chosen
    async "catalyst-main-signin"(page) {
      // the page of the program and the sign-in open in a window of the system
      await page.addInitScript(() => {
        window.open = () => null;
      });
      const claude = (more) => [{ ...CLAUDE, accounts: [SIGN], ...more }, OPENAI, OPENCODE];
      // he cannot answer, and his limits are not read: the bar and the first page say the same
      const mute = (reason) => ({
        agents: [
          { ...agent("linker", "claude-code", "claude-opus-5-5"), available: false, reason },
          agent("reviewer"),
        ],
        activity: { state: "offline", reason },
      });
      const now = await service(page, {
        providers: claude({ installed: false, account: { state: "missing", label: null } }),
        usage: spent([]),
        limits: shown([], "unavailable"),
        ...mute("executor_missing"),
      });
      await to(page);
      const missing = await line(page, "missing");
      await shot(page, "catalyst-main-missing");
      await press(missing, t("keeper.download"));
      await line(page, "installing");
      await shot(page, "catalyst-main-install");
      now.providers = claude({ account: OUT });
      Object.assign(now, mute("auth_required"));
      await to(page);
      await press(await line(page, "signin"), t("keeper.sign_in"));
      await line(page, "signing");
      await shot(page, "catalyst-main-signing");
      // no window could be opened: the person types the command
      now.command = CLAUDE.login;
      await to(page);
      const signin = await line(page, "signin");
      await usual(page, "catalyst-main-signin");
      await press(signin, t("keeper.sign_in"));
      await line(page, "signing");
      await shot(page, "catalyst-main-signing-command");
      now.providers = [CLAUDE, OPENAI, OPENCODE];
      now.agents = [agent("linker"), agent("reviewer")];
      now.activity = { state: "disconnected", reason: null };
      await to(page);
      await line(page, "idle");
      await shot(page, "catalyst-main-choose");
    },
    // he is connected and cannot answer, or is told not to; then he thinks and works: only his figure moves
    async "catalyst-main-limit"(page) {
      const full = [limit("session", 100, 5 * HOUR, 12), limit("week", 72, 3 * DAY, 9)];
      const now = await service(page, { usage: spent(full), limits: shown(full) });
      await to(page);
      const over = await line(page, "limit");
      await usual(page, "catalyst-main-limit");
      await hint(page, over, "catalyst-main-limit-hint");
      Object.assign(now, { usage: spent(LIMITS()), limits: shown(LIMITS()) });
      now.activity = { state: "error", reason: "timeout", thread: made(3) };
      await to(page);
      const fault = await line(page, "fault");
      await shot(page, "catalyst-main-fault");
      await hint(page, fault, "catalyst-main-fault-hint");
      now.providers = [{ ...CLAUDE, accounts: [UNUSED, KEY] }, OPENAI, OPENCODE];
      now.activity = { state: "error", reason: "auth_required", thread: made(3) };
      await to(page);
      await line(page, "fault");
      await shot(page, "catalyst-main-key-refused");
      now.providers = [CLAUDE, OPENAI, OPENCODE];
      now.activity = idle;
      now.settings.enabled = false;
      await to(page);
      await line(page, "idle");
      await shot(page, "catalyst-main-idle");
      now.settings.enabled = true;
      for (const [name, state] of [
        ["think", "working"],
        ["work", "organizing"],
      ]) {
        now.activity = { state, reason: null };
        if (name === "work") now.work = work("running");
        await to(page);
        await win(page).locator('h2 .cr[data-state="thinking"]').waitFor();
        await shot(page, `catalyst-main-${name}`);
      }
    },
    // «Новый ключ»: empty, refused by the provider, closed with the words in it; the question before a key goes
    async "catalyst-key"(page) {
      const now = await service(page, { refusal: failure(400, "invalid_key") });
      await to(page);
      await pick(page, t("keeper.account"), t("keeper.key.add"));
      const typed = dialog(page, t("keeper.key.new"));
      await typed.waitFor();
      await shot(page, "catalyst-key", { dialog: await box(typed) });
      await typed.getByLabel(t("keeper.key.name"), { exact: true }).fill("Рабочий");
      await typed.getByLabel(t("keeper.key.value"), { exact: true }).fill("sk-example-0000");
      await press(typed, t("keeper.save"));
      await typed.getByRole("alert").waitFor();
      await shot(page, "catalyst-key-wrong", { dialog: await box(typed) });
      await page.keyboard.press("Escape");
      await typed.getByText(t("keeper.typed"), { exact: true }).waitFor();
      await shot(page, "catalyst-key-leave", { dialog: await box(typed) });
      now.providers = [{ ...CLAUDE, accounts: [UNUSED, KEY] }, OPENAI, OPENCODE];
      await to(page);
      await pick(page, t("keeper.account"), t("keeper.key.drop"));
      const drop = ask(page, t("keeper.key.drop_ask", { name: KEY.label }));
      await drop.waitFor();
      await shot(page, "catalyst-key-drop", { dialog: await box(drop) });
    },
    // a model of the person's own answers: its address, who works in the background, what the panel and the status bar
    // say, and an address that is silent
    async "catalyst-main-own"(page) {
      const who = t("keeper.background.who");
      const now = await service(page, { model: OWN(), agents: [ownAgent("qwen3:14b"), agent("reviewer")] });
      await to(page);
      await usual(page, "catalyst-main-own");
      await menu(page, t("keeper.who"), "catalyst-main-own-menu");
      await to(page, "background");
      await usual(page, "catalyst-background-own");
      await menu(page, who, "catalyst-background-own-menu");
      now.activity = { state: "error", reason: "own_silent", thread: made(3) };
      await to(page);
      await hint(page, await line(page, "fault"), "catalyst-main-own-silent");
      now.activity = idle;
      await open(page, "/ui/records");
      await page.locator(".sbar__catalyst").click();
      const small = page.locator(".small");
      await small.getByText("qwen3:14b", { exact: true }).waitFor();
      await shot(page, "catalyst-status-own", { window: await box(small) });
      const thread = { id: made(4), title: "Иней на датчике", created_at: at(-9), updated_at: at(-8) };
      const said = {
        id: made(5),
        thread: thread.id,
        task: "ask",
        theme: null,
        question: "Почему утром влажность 100 %?",
        answer: "Чаще всего так показывает датчик в инее. Протрите его и сравните ещё раз.",
        created_at: at(-9),
        answered_at: at(-8),
        sources: [],
        followups: [],
        without_search: true,
      };
      now.talk = { thread, turns: [said], unanswered: [] };
      const talk = await panel(page);
      await talk.getByText(t("talk.without_search"), { exact: true }).waitFor();
      await shot(page, "catalyst-panel-own");
    },
    // the window «Своя модель» with a model of this computer: opened, checked, saved, opened again
    async "catalyst-own-model"(page) {
      const now = await service(page);
      const check = t("keeper.own.check");
      await to(page);
      let typed = await ownWindow(page);
      await usual(page, "catalyst-own-model");
      now.holds = [CHECK];
      await press(typed, check);
      await shot(page, "catalyst-own-model-checking", { dialog: await box(typed) });
      now.release();
      await typed.locator(".catalyst__ok").waitFor();
      await usual(page, "catalyst-own-model-ok");
      await typed.getByRole("button", { name: new RegExp(`${t("keeper.own.name")}$`) }).click();
      const names = page.locator(".uisel__menu").last();
      await names.waitFor();
      await shot(page, "catalyst-own-model-names", { menu: await box(names) });
      now.check = { ...FOUND, result: "no_search" };
      await page.getByRole("option", { name: /^llama3\.2:3b/ }).click();
      await press(typed, check);
      await hint(page, typed.locator(".catalyst__ok"), "catalyst-own-model-no-search");
      await press(typed, t("keeper.save"));
      await page
        .getByText(t("keeper.own.now", { model: "llama3.2:3b" }), { exact: true })
        .first()
        .waitFor();
      await row(page, t("keeper.own.address")).waitFor();
      await shot(page, "catalyst-own-model-saved");
      await press(win(page), t("keeper.own.change"));
      typed = dialog(page, t("keeper.own.title"));
      await typed.waitFor();
      await shot(page, "catalyst-own-model-edit", { dialog: await box(typed) });
      now.check = refusal("silent");
      await press(typed, check);
      await typed.getByRole("alert").waitFor();
      await usual(page, "catalyst-own-model-silent");
    },
    // the same window with a model somewhere else: where the question goes, and what an address, a key and a name can
    // be refused for
    async "catalyst-own-outside"(page) {
      const now = await service(page);
      await to(page);
      const typed = await ownWindow(page);
      const where = async (entry) => {
        await typed.getByRole("button", { name: new RegExp(`${t("keeper.own.where")}$`) }).click();
        await page.getByRole("option", { name: entry, exact: true }).click();
      };
      const fill = (label, words) => typed.getByLabel(t(label), { exact: true }).fill(words);
      const refused = async (code, name) => {
        const words = t(`keeper.own.fault.${code}`);
        await press(typed, t("keeper.own.check"));
        await typed.getByRole("alert").filter({ hasText: words }).waitFor();
        await shot(page, name, { dialog: await box(typed) });
      };
      await where("OpenRouter");
      await usual(page, "catalyst-own-model-outside");
      await fill("keeper.key.value", "sk-example-0000");
      await fill("keeper.own.name", "qwen/qwen3-32b");
      now.check = refusal("key_refused");
      await refused("key_refused", "catalyst-own-model-key");
      await fill("keeper.own.name", "qwen/qwen9");
      now.check = refusal("no_model");
      await refused("no_model", "catalyst-own-model-no-model");
      await where(t("keeper.own.other"));
      await usual(page, "catalyst-own-model-other");
      await fill("keeper.own.address", "http://model.example/v1");
      await fill("keeper.own.name", "qwen3");
      now.fails = { [CHECK]: failure(400, "not_https") };
      await refused("not_https", "catalyst-own-model-open");
      await hint(page, typed, "catalyst-own-model-outside-hint");
    },
    // «Ответы»: the usual page, its lists and marks, a switch that was not taken
    async "catalyst-answers"(page) {
      const now = await service(page);
      const next = t("keeper.followups");
      await to(page, "answers");
      await usual(page, "catalyst-answers");
      await menu(page, t("keeper.effort"), "catalyst-answers-effort");
      now.fails = { "PUT /catalyst/settings": BROKEN };
      await win(page).getByRole("switch", { name: next, exact: true }).click();
      await row(page, next).locator(".setfault").waitFor();
      await shot(page, "catalyst-answers-failed-switch");
      now.fails = {};
      await to(page, "answers");
      await hint(page, row(page, next), "catalyst-answers-hint");
      const read = ["/catalyst/team", "/catalyst/settings", "/chat/agents", "/chat/providers"];
      await loading(page, now, "answers", "catalyst-answers-loading", read);
      await failed(page, now, "answers", "catalyst-answers-failed", "/catalyst/team");
    },
    // «Работа в фоне» on an ordinary day, and the row «Последний раз» in each of its words
    async "catalyst-background"(page) {
      const now = await service(page);
      await to(page, "background");
      await usual(page, "catalyst-background");
      await menu(page, t("keeper.background.when"), "catalyst-background-when");
      await hint(page, row(page, t("keeper.background.when")), "catalyst-background-hint");
      await to(page, "background");
      await hint(page, row(page, t("keeper.background.tidies")), "catalyst-background-tidy");
      now.work = work("running");
      now.activity = { state: "organizing", reason: null };
      await to(page, "background");
      await win(page).getByText(t("keeper.background.linker")).waitFor();
      await usual(page, "catalyst-background-running");
      now.activity = idle;
      now.work = work("idle", { last_run: null });
      now.passes = [];
      await to(page, "background");
      await win(page).getByText(t("keeper.background.never")).waitFor();
      await shot(page, "catalyst-background-never");
      now.work = work("off");
      now.passes = PASSES();
      await to(page, "background");
      await shot(page, "catalyst-background-off");
      now.work = work();
      const read = ["/maintenance", "/maintenance/passes", "/chat/agents", "/chat/providers"];
      await loading(page, now, "background", "catalyst-background-loading", read);
      await failed(page, now, "background", "catalyst-background-failed", "/maintenance");
    },
    // what the background work waits for: an account, the week, a second model
    async "catalyst-background-waits"(page) {
      const near = [limit("session", 41, 2 * HOUR, 2), limit("week", 92, 3 * DAY, 14)];
      const now = await service(page, {
        providers: [{ ...CLAUDE, account: OUT, accounts: [SIGN] }, OPENAI, OPENCODE],
        activity: { state: "background_error", reason: "auth_required" },
        passes: [pass(0, -DAY, 0, {}, { result: "failed", reason: "auth_required" }), ...PASSES().slice(1)],
      });
      const label = t("keeper.background.now");
      await to(page, "background");
      await row(page, label).locator(".setfault").waitFor();
      await usual(page, "catalyst-background-signin");
      Object.assign(now, { providers: [CLAUDE, OPENAI, OPENCODE], activity: idle, passes: PASSES() });
      now.work = work("idle", { held: HELD() });
      Object.assign(now, { usage: spent(near), limits: shown(near) });
      await to(page, "background");
      await row(page, label).waitFor();
      await usual(page, "catalyst-background-week");
      await press(row(page, label), t("keeper.background.run"));
      const spend = ask(page, t("keeper.background.spend"));
      await spend.waitFor();
      await shot(page, "catalyst-background-ask", { dialog: await box(spend) });
      // the end of the page: nobody else can check, one cannot say what checked, then somebody does
      now.work = work();
      const second = t("keeper.background.second");
      for (const [name, providers] of [
        ["alone", [CLAUDE, OPENCODE]],
        ["unsure", [CLAUDE, OPENAI, OPENCODE]],
      ]) {
        now.providers = providers;
        await to(page, "background");
        await row(page, second).scrollIntoViewIfNeeded();
        await hint(page, row(page, second), `catalyst-background-${name}`);
      }
      now.providers = [CLAUDE, OPENAI_KEY, OPENCODE];
      now.work = work("idle", { independent_review: true });
      now.work.executors = {
        ...now.work.executors,
        reviewer: { ...now.work.executors.reviewer, client: "codex-api", model: "gpt-6.2-sol" },
      };
      await to(page, "background");
      const checker = row(page, t("keeper.background.checker"));
      await checker.scrollIntoViewIfNeeded();
      await usual(page, "catalyst-background-second");
    },
    async "catalyst-log"(page) {
      const now = await service(page);
      await to(page, "background/log");
      await usual(page, "catalyst-log");
      now.passes = [];
      await to(page, "background/log");
      await shot(page, "catalyst-log-empty");
      await failed(page, now, "background/log", "catalyst-log-failed", "/maintenance/passes");
    },
    // «Память» with nothing agreed, with something, with nothing at all; «Договорились»
    async "catalyst-memory"(page) {
      const now = await service(page);
      await to(page, "memory");
      await usual(page, "catalyst-memory");
      now.says = catalystNotices(["links", "clean", "cards"]);
      await to(page, "memory/agreed");
      await shot(page, "catalyst-agreed-empty");
      for (let given = 0; given < 3; given++) now.says.answer(now.says.list().open.id, "yes");
      await to(page, "memory");
      await row(page, t("settings.keeper.agreed")).waitFor();
      await shot(page, "catalyst-memory-agreed");
      await to(page, "memory/agreed");
      await usual(page, "catalyst-agreed");
      Object.assign(now, { memory: [], lessons: [], says: catalystNotices() });
      await to(page, "memory");
      await shot(page, "catalyst-memory-empty");
      const read = ["/maintenance", "/maintenance/lessons", "/catalyst/memory", "/catalyst/consent"];
      await loading(page, now, "memory", "catalyst-memory-loading", read);
      await failed(page, now, "memory", "catalyst-memory-failed", "/catalyst/memory");
    },
    // «Что запомнил» and «Ваши правила»: the search, «⋯», the window of a text, the questions
    async "catalyst-notes"(page) {
      const now = await service(page);
      const more = (text) => win(page).getByRole("button", { name: t("keeper.memory.more", { text }) });
      const deed = async (text, name) => {
        await more(text).click();
        await page.getByRole("menuitem", { name, exact: true }).click();
      };
      await to(page, "memory/notes");
      await usual(page, "catalyst-notes");
      const find = win(page).getByRole("searchbox", { name: t("keeper.memory.find"), exact: true });
      await find.fill("таблиц");
      await more(NOTES[6]).waitFor();
      await shot(page, "catalyst-notes-found");
      await find.fill("краска");
      await win(page).getByText(t("keeper.memory.found_none"), { exact: true }).waitFor();
      await shot(page, "catalyst-notes-nothing");
      await find.fill("");
      await more(NOTES[0]).click();
      const deeds = page.getByRole("menu");
      await deeds.waitFor();
      await shot(page, "catalyst-notes-menu", { menu: await box(deeds) });
      await page.getByRole("menuitem", { name: t("keeper.memory.correct"), exact: true }).click();
      const fix = dialog(page, t("keeper.memory.note_fix"));
      await fix.waitFor();
      await shot(page, "catalyst-text-note", { dialog: await box(fix) });
      await press(fix, t("keeper.cancel"));
      await fix.waitFor({ state: "detached" });
      await deed(NOTES[0], t("keeper.memory.forget"));
      const forget = ask(page, t("keeper.memory.forget_ask"));
      await forget.waitFor();
      await shot(page, "catalyst-notes-forget", { dialog: await box(forget) });
      await press(forget, t("keeper.memory.forget"));
      await page.getByText(t("keeper.memory.forgot"), { exact: true }).first().waitFor();
      await more(NOTES[0]).waitFor({ state: "detached" });
      await shot(page, "catalyst-notes-forgotten");
      await to(page, "memory/rules");
      await usual(page, "catalyst-rules");
      await press(win(page), t("keeper.memory.add"));
      const rule = dialog(page, t("keeper.memory.rule_new"));
      await rule.waitFor();
      await shot(page, "catalyst-text-rule", { dialog: await box(rule) });
      Object.assign(now, { memory: [], lessons: [] });
      await to(page, "memory/notes");
      await shot(page, "catalyst-notes-empty");
      await to(page, "memory/rules");
      await shot(page, "catalyst-rules-empty");
      await failed(page, now, "memory/notes", "catalyst-notes-failed", "/catalyst/memory");
    },
    // «Расходы»: how sure his part of the limit is, which windows there are, what was never read
    async "catalyst-usage"(page) {
      const now = await service(page);
      const sees = (windows, more) =>
        Object.assign(now, { usage: spent(windows, more), limits: shown(windows) });
      const mark = () => win(page).locator(".setgroup__head").first();
      await to(page, "usage");
      await usual(page, "catalyst-usage");
      await menu(page, t("keeper.usage.cap"), "catalyst-usage-cap");
      await hint(page, mark(), "catalyst-usage-hint");
      sees(LIMITS({ level: "bound" }));
      await to(page, "usage");
      await shot(page, "catalyst-usage-bound");
      await hint(page, mark(), "catalyst-usage-bound-hint");
      const fable = limit("model", 71, 3 * DAY, 2, { scope: "Fable 5.2", minutes: 10080 });
      const over = limit("week", 92, 3 * DAY, 14);
      for (const [name, windows] of [
        ["early", LIMITS({ level: "tokens" })],
        ["silent", LIMITS({ level: "tokens", partial: true })],
        ["one", LIMITS().slice(1)],
        ["model", [...LIMITS(), fable]],
        ["old", LIMITS({ read: -5 * HOUR })],
        ["limit", [LIMITS()[0], over]],
      ]) {
        sees(windows);
        now.work = work("idle", { held: name === "limit" ? HELD() : null });
        await to(page, "usage");
        await shot(page, `catalyst-usage-${name}`);
      }
      now.work = work();
      now.usage = spent([]);
      now.limits = shown([], "unavailable");
      await to(page, "usage");
      await win(page).getByText(t("keeper.usage.unread"), { exact: true }).waitFor();
      await shot(page, "catalyst-usage-unread");
      now.usage = emptyUsage();
      now.limits = shown(LIMITS());
      await to(page, "usage");
      await shot(page, "catalyst-usage-empty");
      sees(LIMITS(), { money: { micros: 2_400_000, partial: false, prices_of: "2026-12-21" } });
      now.providers = [{ ...CLAUDE, accounts: [UNUSED, KEY] }, OPENAI, OPENCODE];
      await to(page, "usage");
      await usual(page, "catalyst-usage-key");
      now.providers = [CLAUDE, OPENAI, OPENCODE];
      const read = ["/catalyst/usage", "/chat/usage", "/maintenance", "/chat/agents", "/chat/providers"];
      await loading(page, now, "usage", "catalyst-usage-loading", read);
      await failed(page, now, "usage", "catalyst-usage-failed", "/catalyst/usage");
    },
    // what he offers on «Расходы», and both answers
    async "catalyst-usage-offer"(page) {
      const now = await service(page);
      for (const [name, kind] of [
        ["offer-clean", "clean"],
        ["offer-model", "cards"],
        ["offer-early", "limit"],
        ["offer-spare", "plenty"],
        ["offer", "links"],
      ]) {
        now.says = catalystNotices([kind]);
        now.usage = spent(LIMITS(), {}, OFFER_WEEKS[kind]);
        await to(page, "usage");
        await win(page).locator(".catalyst__ask").waitFor();
        await shot(page, `catalyst-usage-${name}`);
      }
      const asked = win(page)
        .locator(".settings__row")
        .filter({ has: page.locator(".catalyst__ask") });
      await press(asked, t("keeper.notice.yes"));
      await win(page).getByText(t("keeper.notice.links.done"), { exact: true }).waitFor();
      await shot(page, "catalyst-usage-agreed");
      await press(win(page), t("keeper.notice.back"));
      await press(asked, t("keeper.notice.no"));
      await win(page).getByText(t("keeper.notice.month"), { exact: true }).waitFor();
      await shot(page, "catalyst-usage-offer-no");
    },
    // «Подключения и траты»: the order, a key that stands above a sign-in, the statistics
    async "catalyst-more"(page) {
      const now = await service(page);
      await to(page, "usage/more");
      await usual(page, "catalyst-more");
      await press(win(page), t("keeper.more.erase"));
      const erase = ask(page, t("keeper.more.erase_ask"));
      await erase.waitFor();
      await shot(page, "catalyst-more-ask", { dialog: await box(erase) });
      now.settings.order = ["claude-api", "claude-code", "codex", "opencode", "codex-api"];
      await to(page, "usage/more");
      await shot(page, "catalyst-more-order");
      const first = win(page).locator(".settings__row:has(.catalyst__arrow)").first();
      await hint(page, first, "catalyst-more-key-first");
      await failed(page, now, "usage/more", "catalyst-more-failed", "/catalyst/settings");
    },
    // «Кристаллы» before and without its answer; the page itself is in the scenes of the rights (119, 120)
    async "catalyst-crystals"(page) {
      const now = await service(page);
      // a fresh service asks its first questions before anything else
      await to(page, "crystals");
      await loading(page, now, "crystals", "catalyst-crystals-loading", ["/rights"]);
      await failed(page, now, "crystals", "catalyst-crystals-failed", "/rights");
    },
    // «Помощники»: the list, «⋯», the sites, a new helper, the file of them all
    async "catalyst-team"(page) {
      const now = await service(page, { own: [LETTERS], helpers: { ontologist: { archived: true } } });
      await to(page, "team");
      await usual(page, "catalyst-team");
      await press(win(page), t("keeper.team.more"));
      const deeds = page.getByRole("menu");
      await deeds.waitFor();
      await shot(page, "catalyst-team-menu", { menu: await box(deeds) });
      await page.getByRole("menuitem", { name: t("keeper.team.add"), exact: true }).click();
      const making = dialog(page, t("keeper.team.new"));
      await making.waitFor();
      await shot(page, "catalyst-new-helper", { dialog: await box(making) });
      await making.getByLabel(t("keeper.team.name"), { exact: true }).fill("Переводчик");
      const task = "Переводит письма. Имена не трогает.";
      await making.getByLabel(t("keeper.team.task"), { exact: true }).fill(task);
      await press(making, t("keeper.team.create"));
      await making.waitFor({ state: "detached" });
      await win(page).getByRole("button", { name: "Переводчик", exact: true }).waitFor();
      await shot(page, "catalyst-helper-added");
      const file = { name: "team.json", mimeType: "application/json", buffer: Buffer.from(now.team.file) };
      await win(page).locator("input[type=file]").setInputFiles(file);
      const replace = ask(page, t("keeper.team.replace_ask"));
      await replace.waitFor();
      await shot(page, "catalyst-team-replace", { dialog: await box(replace) });
      await to(page, "team");
      const only = win(page).getByRole("combobox", { name: t("keeper.team.only"), exact: true });
      await row(page, t("keeper.team.except")).scrollIntoViewIfNeeded();
      await only.click();
      await shot(page, "catalyst-team-sites");
      await only.fill("beton");
      await page.waitForTimeout(300);
      await shot(page, "catalyst-team-site");
      now.sites = { ...now.sites, allowed: SITES.map((name) => `${name}.example`) };
      await to(page, "team");
      await row(page, t("keeper.team.except")).scrollIntoViewIfNeeded();
      await usual(page, "catalyst-team-many-sites");
      const read = ["/catalyst/team", "/catalyst/research/browser"];
      await loading(page, now, "team", "catalyst-team-loading", read);
      await failed(page, now, "team", "catalyst-team-failed", "/catalyst/team");
    },
    // the page of one helper: as it came, changed, the person's own, an address of nobody
    async "catalyst-helper"(page) {
      const now = await service(page, { own: [LETTERS] });
      await to(page, "team/linker");
      await usual(page, "catalyst-helper");
      // the analyst works on request and may have a model of his own
      const task = `${t("keeper.helper.analyst.task")} Не больше пяти выводов за раз.`;
      now.helpers = { analyst: { task } };
      now.settings.roles = { analyst: CHOICES[1] };
      await to(page, "team/analyst");
      await win(page).locator(".catalyst__end").waitFor();
      await shot(page, "catalyst-helper-changed");
      await to(page, `team/${LETTERS.id}`);
      await shot(page, "catalyst-helper-own");
      await press(win(page), t("keeper.delete"));
      const gone = ask(page, t("keeper.team.delete_ask", { name: LETTERS.name }));
      await gone.waitFor();
      await shot(page, "catalyst-helper-delete", { dialog: await box(gone) });
      await to(page, "team/nobody");
      await shot(page, "catalyst-helper-none");
    },
    // nobody answers: every page of his is still read, pale and under one line
    async "catalyst-offline"(page) {
      await service(page);
      const pages = ["answers", "background", "memory", "usage", "crystals", "team"];
      // on a phone the first page has «‹» too: it is pressed only on a page of his
      const up = win(page).locator(".setpage__back");
      const way = (id) => win(page).locator(`[data-to="keeper/${id}"]`);
      // a way to a page is one of its rows; without the service the rows take no pointer, only a call
      const walk = async (look) => {
        for (const id of pages) {
          await way(id).dispatchEvent("click");
          await way(id).waitFor({ state: "detached" });
          await win(page).locator(ROWS).first().waitFor();
          await win(page).locator(".setgray").first().waitFor({ state: "detached" });
          await look(id);
          await up.click();
          await way(id).waitFor();
        }
      };
      await to(page);
      await walk(() => page.waitForTimeout(500));
      await page.route("**/api/v1/**", (route) => route.abort());
      await win(page).locator(".setlost").waitFor({ timeout: 30_000 });
      const checkRow = (el, expected) => {
        const group = el.closest(".setgroup__rows");
        if (!group?.closest(".setview__rows[inert]")) return "нет inert у группы";
        const shade = getComputedStyle(group, "::after");
        if (getComputedStyle(group).opacity !== "1" || shade.opacity !== "0.5" || shade.content === "none")
          return "неверное приглушение";
        const areas = [];
        const row = el.getBoundingClientRect();
        if (el.previousElementSibling) {
          areas.push({
            part: `линия над «${expected.label}»`,
            x: row.x,
            y: row.y,
            width: row.width,
            height: 4,
            line: true,
          });
        }
        // The account also has a hidden sign-in note inside the select value.
        for (const [selector, part, text] of [
          [".settings__label", "название строки", expected.label],
          [".uisel__value", "поле", null],
          [".uisel__value > .crymenu__name", "имя", expected.value],
        ]) {
          const node = el.querySelector(selector);
          if (!node?.checkVisibility({ opacityProperty: true })) return `не видно: ${part}`;
          const box = node.getBoundingClientRect();
          if (box.top < 0 || box.bottom > innerHeight) return `${part} за границей экрана`;
          if (text !== null && node.textContent.trim() !== text) return `не совпадает ${part}`;
          if (text !== null) {
            const range = document.createRange();
            range.selectNodeContents(node);
            areas.push({ part: text, ...range.getBoundingClientRect().toJSON() });
          }
        }
        return areas;
      };
      await atWidths(page, phone, async (width) => {
        const areas = [];
        // Inert controls have no accessible role. Read the label and the face of each list on the page.
        for (const [key, value] of [
          ["who", CLAUDE.name],
          ["model", MODELS.claude[0].label],
          ["account", CLAUDE.account.label],
        ]) {
          const label = t(`keeper.${key}`);
          const result = await row(page, label).evaluate(checkRow, { label, value });
          if (typeof result === "string") throw new Error(`Строка «${label}» без связи: ${result}`);
          areas.push(...result);
        }
        const scene = "catalyst-main-offline" + width;
        await shot(page, scene);
        await page.evaluate(offlinePixels, { png: png(scene), areas });
      });
      await walk((id) => shot(page, `catalyst-${id}-offline`));
    },
    // his card over the talk: an offer and both ends of it, the new defaults, the week that is nearly gone, two at once
    async "shell-panel-offer"(page) {
      const now = await service(page, { says: catalystNotices(["links"]) });
      await panel(page);
      const offer = await card(page, "shell-panel-offer");
      if (!phone) {
        const size = page.viewportSize();
        await page.setViewportSize({ width: 1024, height: size.height });
        await card(page, "shell-panel-offer-1024");
        await page.setViewportSize(size);
      }
      await press(offer, t("keeper.notice.yes"));
      await page.locator(`${PANEL} .catalyst__note[data-said=yes]`).waitFor();
      await card(page, "shell-panel-offer-yes");
      const near = [limit("session", 41, 2 * HOUR, 2), limit("week", 92, 3 * DAY, 14)];
      Object.assign(now, { usage: spent(near), limits: shown(near), says: catalystNotices() });
      now.work = work("idle", { held: HELD() });
      await panel(page);
      await card(page, "shell-panel-limit");
      now.says = catalystNotices(["clean"]);
      await panel(page);
      const both = page.locator(`${PANEL} .catalyst__more`);
      await both.waitFor();
      await card(page, "shell-panel-messages");
      await both.click();
      await page.locator(`${PANEL} .catalyst__note:not([data-tone])`).waitFor();
      await card(page, "shell-panel-more");
    },
    // the message about the new defaults: a blue circle beside him, his small window, the panel, the way back; after
    // that only a ring is left
    async "shell-cat-window"(page) {
      await service(page, { says: catalystNotices(["defaults"]) });
      await open(page, "/ui/records");
      const figure = page.locator(".sbar__catalyst");
      await figure.locator(".cr__dot[data-kind=new]").waitFor();
      await figure.click();
      const small = page.locator(".small");
      await small.getByText(t("keeper.notice.defaults.ask"), { exact: true }).waitFor();
      await shot(page, "shell-cat-window", { window: await box(small) });
      await small.locator(".small__buttons button").first().click();
      const news = await card(page, "shell-panel-news");
      if (!phone) await figure.locator(".cr__dot[data-kind=seen]").waitFor();
      await press(news, t("keeper.notice.back"));
      await page.locator(`${PANEL} .catalyst__note[data-said=undo]`).waitFor();
      await card(page, "shell-panel-news-back");
    },
  };
};
