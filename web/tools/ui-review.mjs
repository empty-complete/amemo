// Снимки настоящего приложения для визуальной проверки перед выпуском (человеком или моделью): служба и собранный
// интерфейс на русском образце (tools/seed_sample.py). Снимаются состояния, а не только страницы: ввод в поле
// записи, подсказки @ # [[, панели карты, выпадающий поиск, настройки по разделам, колонка, меню в узком окне.
// Рядом с PNG — замеры в JSON: высота поля по нажатиям, якоря панелей, сдвиги разметки, полосы прокрутки, фоны.
// Запуск из web/: node tools/ui-review.mjs <адрес службы> <light|dark> <desktop|phone> [папка]
// Визуальные различия не роняют прогон; падает он, если сцена не нашла свой элемент (тогда рядом
// failed-<сцена>.png, а остальные сцены всё равно снимаются) или если ширина содержимого изменилась, когда страница
// стала прокручиваться (layout-shift.json, failures): место под полосу прокрутки должно быть зарезервировано.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import crystalScenes, { storage as crystalStorage } from "./crystal-scenes.mjs";
import { dictionaries, literatureScenes } from "./literature-scenes/index.mjs";
import windowScenes from "./window-scenes.mjs";

const base = (process.argv[2] ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const theme = process.argv[3] ?? "light";
const viewportName = process.argv[4] ?? "desktop";
const out = process.argv[5] ?? join(tmpdir(), "ui-review");
const here = dirname(fileURLToPath(import.meta.url));
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
};
const device = VIEWPORTS[viewportName];
if (!device) throw new Error(`нет размера окна ${viewportName}: ${Object.keys(VIEWPORTS).join(", ")}`);
if (!["light", "dark"].includes(theme)) throw new Error(`нет темы ${theme}: light, dark`);
const phone = viewportName === "phone";
const TIMEOUT = 15_000;
const KEY_PASSWORD = "липа-Кедр-47-ольха"; // the password of the sample key in scenes 81 and 82
const OWNER = "Мария Лунина"; // the name on the Pass Card scene 00 signs: the sample's own person from then on

const dict = JSON.parse(readFileSync(join(here, "..", "src", "i18n", "ru.json"), "utf8"));
// Include the dictionaries that load when their respective panels open.
const merge = (a, b) => {
  for (const [k, v] of Object.entries(b))
    a[k] = v && typeof v === "object" && a[k] && typeof a[k] === "object" ? merge(a[k], v) : v;
  return a;
};
for (const feature of [
  "team",
  "keeper",
  "chat",
  "crystals",
  "crystals/about",
  "crystals/far",
  "settings",
  "review",
  "records",
  "documents",
  "versions",
  "live",
  "cloud",
  "rights",
]) {
  merge(
    dict,
    JSON.parse(readFileSync(join(here, "..", "src", "features", feature, "i18n", "ru.json"), "utf8")),
  );
}
// «Люди» (net-4) load their own texts with the settings
merge(
  dict,
  JSON.parse(readFileSync(join(here, "..", "src", "features", "people", "i18n", "ru.json"), "utf8")),
);
// the Pass Card and the first step that asks for it (a20)
for (const texts of [
  ["features", "people", "pass-i18n"],
  ["app", "first", "i18n"],
])
  merge(dict, JSON.parse(readFileSync(join(here, "..", "src", ...texts, "ru.json"), "utf8")));
// «Личный ключ» (net-5) loads its own texts with the settings
merge(
  dict,
  JSON.parse(
    readFileSync(join(here, "..", "src", "features", "settings", "identity", "i18n", "ru.json"), "utf8"),
  ),
);
// the literature dictionaries, one per part that has texts (literature-scenes/index.mjs)
for (const bundle of dictionaries("ru")) merge(dict, bundle);
// the team editor of the Catalyst loads its own texts
merge(
  dict,
  JSON.parse(readFileSync(join(here, "..", "src", "features", "keeper", "team-i18n", "ru.json"), "utf8")),
);
// the Catalyst dialogue texts (chat, refusals and command hints) load with the chat; their file has no namespace
dict.dialogue = JSON.parse(
  readFileSync(join(here, "..", "src", "features", "chat", "dialogue-i18n", "ru.json"), "utf8"),
);
const t = (key, values = {}) => {
  const s = key.split(".").reduce((o, k) => o?.[k], dict);
  if (typeof s !== "string") throw new Error(`нет перевода ${key}`);
  return s.replace(/\{\{(\w+)\}\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
};

mkdirSync(out, { recursive: true });
// Playwright прячет полосы прокрутки в безголовом Chromium; здесь они нужны — их видимость и сдвиг меряем
const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
const api = await browser.newContext();
const find = async (q) => {
  const r = await api.request.get(`${base}/api/v1/search?q=${encodeURIComponent(q)}`);
  const hit = (await r.json()).items.find((x) => (x.label ?? "").startsWith(q));
  if (!hit) throw new Error(`образец: нет записи «${q}»`);
  return hit.ref;
};

const report = { theme, viewport: viewportName, size: device.viewport, scenes: [], failed: [], skipped: [] };
const backgrounds = [];
const anchors = {};
const layoutShift = [];
// ширина, которая не должна меняться между шагами: страница стала длиннее — содержимое не сужается
const layoutFailures = [];
const sameWidth = (step, what, before, after) => {
  if (before == null || after == null || Math.abs(after - before) <= 0.5) return;
  layoutFailures.push({ step, what, before, after });
  console.error(`сдвиг разметки: ${step}: ${what} ${before} → ${after}`);
};
let textareaHeights = null;
let counter = 0;

async function newPage(storage = {}) {
  const ctx = await browser.newContext({ ...device, colorScheme: theme, locale: "ru-RU" });
  await ctx.addInitScript(
    ([th, extra]) => {
      try {
        localStorage.setItem("amemo.locale", "ru");
        localStorage.setItem("amemo.theme", th);
        // на снимке — готовый вид, не середина движения (styles/move.css)
        localStorage.setItem("amemo.motion", "still");
        for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
      } catch {
        // без хранилища тема и язык — по умолчанию
      }
    },
    [theme, storage],
  );
  // a text typed in one scene stays on the device of the sample service: no other scene lists it or delivers it
  await ctx.route((url) => url.pathname.endsWith("/api/v1/drafts"), routeJson({ drafts: [] }));
  await ctx.route(
    (url) => url.pathname.endsWith("/api/v1/drafts/deliver"),
    routeJson({ delivered: [], held: {}, failed: {} }),
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  track(page);
  return page;
}

/** Requests of a page that have no answer yet, with the time they started. */
const pending = new WeakMap();
/** Every GET address of the service the pages asked for: tools/time_requests.py times them after the scenes. */
const gets = new Set();
function track(page) {
  const requests = new Map();
  pending.set(page, requests);
  page.on("request", (r) => {
    requests.set(r, Date.now());
    const url = new URL(r.url());
    if (r.method() === "GET" && url.pathname.startsWith("/api/v1/")) gets.add(url.pathname + url.search);
  });
  for (const end of ["requestfinished", "requestfailed"]) page.on(end, (r) => requests.delete(r));
  // versions of a record: the sample service does not build them (501 not_ready, the contract's answer), and the
  // scenes answer them with fakes; neither is the service's timing, so they are not asked again
  page.on("response", (r) => {
    const url = new URL(r.url());
    if (r.status() === 501 && VERSIONS_PATH.test(url.pathname)) notTimed.add(url.pathname + url.search);
  });
}
const VERSIONS_PATH = /\/versions(\/|$)/;
/** GET addresses that time_requests.py must not ask: faked or not built by the sample service. */
const notTimed = new Set();

const slow = new Map();
/** The page has its data: no request without an answer for half a second. A request that takes longer than `limit` is
 * not waited for (networkidle waited 15 s for it on every page); its address goes to scenes.json, `slow`. */
async function idle(page, limit = 4000) {
  if (!pending.has(page)) track(page);
  const requests = pending.get(page);
  const start = Date.now();
  let quiet = start;
  while (Date.now() - quiet < 500) {
    await page.waitForTimeout(50);
    if (requests.size) quiet = Date.now();
    if (Date.now() - start < limit) continue;
    // only a request that itself waited longer than the limit is slow; a chain of quick ones is not
    const now = Date.now();
    for (const [r, began] of requests) {
      if (now - began < limit) continue;
      const key = `${r.method()} ${new URL(r.url()).pathname}`;
      slow.set(key, (slow.get(key) ?? 0) + 1);
    }
    return;
  }
}

async function open(page, path, settle = 1200) {
  await page.goto(base + path);
  await page.locator(".shell").waitFor();
  await idle(page);
  await page.waitForTimeout(settle);
  if (await firstCard(page)) await page.waitForTimeout(settle);
  await skipWizard(page);
}

/** The addresses that want the door, as DOORS of src/api/client.ts. */
const DOORS = /^\/api\/v1\/(identity\/|people\/me\/sign$|crystals\/[^/]+\/about\/(moved|owner)$)/;

/** The requests that need the private key carry the door of the keys folder, as in the desktop app: the state
 * folder of each service comes in REVIEW_STATES («address=folder …»), and the service makes the file at the first
 * refused request. False — the folder is not named, and nothing can be signed. */
async function withDoor(page) {
  const pair = (process.env.REVIEW_STATES ?? "").split(/\s+/).find((v) => v.startsWith(`${base}=`));
  if (!pair) return false;
  const file = join(pair.slice(base.length + 1), "keys", "door");
  await page.route(
    (u) => DOORS.test(u.pathname),
    async (route) => {
      if (!existsSync(file)) await route.fetch().catch(() => null); // refused (403 door), and the file is made
      const door = existsSync(file) ? { "x-amemo-door": readFileSync(file, "ascii").trim() } : {};
      return route.continue({ headers: { ...route.request().headers(), ...door } });
    },
  );
  return true;
}

/** «Ваша Pass Card» stands before everything on a fresh service: scene 00 shoots it before and after the signature;
 * any scene that still meets it signs the same card. Without the door (a run by hand) the person goes on, as after a
 * failure. */
async function firstCard(page, shoot = false) {
  const step = page.locator(".first__in");
  if (!(await step.isVisible().catch(() => false))) return false;
  if (!(await withDoor(page))) {
    await page.evaluate(() =>
      fetch("/api/v1/people/me/step", { method: "POST", credentials: "same-origin" }).then((r) => r.ok),
    );
    await page.reload();
    await page.locator(".shell").waitFor();
    await idle(page);
    return true;
  }
  const field = (line) => step.getByRole("textbox", { name: t(`pcard.${line}`), exact: true });
  await field("name").fill(OWNER);
  if (shoot) await shot(page, "00-first-card", { card: await box(step.locator(".pcard")) });
  await field("about").fill("Метеоролог, датчики ветра");
  await field("site").fill("meteo.example.org");
  await field("link").fill("lunina@example.org");
  if (shoot) await shot(page, "00-first-card-filled");
  await step.getByRole("button", { name: t("first.done"), exact: true }).click();
  await step.getByRole("heading", { name: t("first.signed") }).waitFor({ timeout: 60_000 });
  if (shoot) await shot(page, "00-first-card-signed", { card: await box(step.locator(".pcard")) });
  await step.getByRole("button", { name: t("first.next"), exact: true }).click();
  await step.waitFor({ state: "detached" });
  await idle(page);
  return true;
}

/** The connection wizard opens by itself on a fresh service: scene 00 shoots it; any scene that still meets it
 * skips every step, which never changes the runner's programs. */
async function skipWizard(page, shots = null) {
  const wizard = page.getByRole("dialog", { name: t("connections.wizard.title") });
  if (!(await wizard.isVisible().catch(() => false))) return false;
  for (let step = 1; step <= 4; step++) {
    await page.waitForTimeout(500);
    if (shots) await shot(page, `${shots}-${step}`);
    for (const name of ["connections.wizard.skip", "connections.wizard.next", "connections.wizard.close"]) {
      const button = wizard.getByRole("button", { name: t(name), exact: true });
      if (await button.isVisible().catch(() => false)) {
        await button.click();
        break;
      }
    }
    if (!(await wizard.isVisible().catch(() => false))) return true;
  }
  throw new Error("the connection wizard did not close");
}

const anchor = (b, p) =>
  b && p
    ? {
        button: b,
        panel: p,
        gapBelowButton: Math.round((p.y - (b.y + b.height)) * 10) / 10,
        leftDelta: Math.round((p.x - b.x) * 10) / 10,
        rightDelta: Math.round((p.x + p.width - (b.x + b.width)) * 10) / 10,
      }
    : { button: b, panel: p };

const box = async (locator) => {
  const b = await locator.boundingBox();
  return (
    b && { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, width: b.width, height: b.height }
  );
};

// общие замеры каждой сцены: полоса прокрутки, левый край main, ширина документа, фоны
const probe = (page) =>
  page.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    const main = document.querySelector("main");
    const bar = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const width =
        el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      return { width, overflowY: cs.overflowY, scrollable: el.scrollHeight > el.clientHeight + 1 };
    };
    const bg = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return cs.backgroundImage && cs.backgroundImage !== "none"
        ? `${cs.backgroundColor} ${cs.backgroundImage}`
        : cs.backgroundColor;
    };
    const r = main?.getBoundingClientRect();
    const first = main?.firstElementChild?.getBoundingClientRect();
    const docBar = window.innerWidth - document.documentElement.clientWidth;
    const mainBar = bar(main);
    return {
      verticalScrollbar: docBar > 0 || (mainBar?.width ?? 0) > 0,
      documentScrollbarWidth: docBar,
      mainScrollbar: mainBar,
      mainLeft: r ? Math.round(r.left * 10) / 10 : null,
      mainWidth: r ? Math.round(r.width * 10) / 10 : null,
      mainContentLeft: first ? Math.round(first.left * 10) / 10 : null,
      scrollWidth: se.scrollWidth,
      clientWidth: se.clientWidth,
      backgrounds: {
        html: getComputedStyle(document.documentElement).backgroundColor,
        body: getComputedStyle(document.body).backgroundColor,
        shell: bg(".shell"),
        main: bg("main"),
        mapWindow: bg(".memory-map-window"),
        mapCanvas: bg(".memory-map"),
        homeStage: bg(".home__stage"),
        home: bg(".home"),
        homeHead: bg(".home__head"),
      },
    };
  });

/** Снимок с замерами: NN-<сцена>-<тема>-<размер>.png */
/** Открыть «Настройки → Каталист» и дождаться провайдеров. */
async function openKeeper(page) {
  await openPlace(page, "keeper");
  await page.locator(".keeper-set .kprov").first().waitFor();
  await idle(page);
  await page.waitForTimeout(600);
}

/** Подмена провайдеров, моделей и выбора Каталиста (в CI клиентов нет): по контракту AgentProviders,
 * ProviderModels и ChatAgents. failPut — PUT /chat/agents отвечает «агент не вошёл»; linker — выбранная модель. */
async function keeperMocks(page, { failPut = false, linker = null } = {}) {
  // расход лимита у входа в систему (строка учётной записи): как ответил бы Claude Code
  const soon = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/usage"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          providers: [
            {
              provider: "claude",
              name: "Claude",
              client: "claude-code",
              state: "ok",
              read_at: soon(0),
              windows: [
                { kind: "session", percent: 12, resets_at: soon(150), minutes: 300, scope: null },
                { kind: "week", percent: 33, resets_at: soon(6 * 1440 + 1), minutes: 10080, scope: null },
              ],
            },
          ],
        }),
      }),
  );
  const system = (active = true) => ({ id: "system", kind: "system", label: null, hint: null, active });
  const row = (id, name, client, account, extra = {}) => ({
    id,
    name,
    client,
    installed: true,
    account,
    accounts: [system()],
    api_keys: false,
    login: null,
    ...extra,
  });
  const providers = [
    row(
      "claude",
      "Claude",
      "claude-code",
      { state: "signed_in", label: "owner@example.com" },
      {
        api_keys: true,
        login: "claude /login",
        accounts: [
          system(false),
          {
            id: "01938a4c-0000-7000-8000-0000000000a1",
            kind: "api_key",
            label: "Рабочий",
            hint: "…7f3a",
            active: true,
          },
        ],
      },
    ),
    row(
      "openai",
      "OpenAI",
      "codex",
      { state: "signed_in", label: null },
      { api_keys: true, login: "codex login" },
    ),
    row("opencode", "OpenCode", "opencode", { state: "signed_in", label: null }),
    row("antigravity", "Antigravity", "antigravity", { state: "missing", label: null }, { installed: false }),
  ];
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const m = (id, label, aliases = [], efforts = levels, def = null) => ({
    id,
    label,
    exact: true,
    aliases,
    efforts,
    default_effort: def,
  });
  const lists = {
    claude: [
      m("claude-opus-5-5", "Opus 5.5", ["default", "opus"]),
      m("claude-fable-5-2", "Fable 5.2", ["fable"]),
      m("claude-sonnet-5-5", "Sonnet 5.5", ["sonnet"]),
      m("claude-haiku-5-5", "Haiku 5.5", ["haiku"]),
      m("claude-fable-5-1", "Fable 5.1"),
      m("claude-opus-5", "Opus 5"),
      m("claude-opus-4-6", "Opus 4.6", [], ["low", "medium", "high", "max"]),
      m("claude-haiku-4-5-20251001", "Haiku 4.5", [], []),
    ],
    openai: [
      m("gpt-6.2-sol", "GPT-6.2-Sol", [], [...levels, "ultra"], "low"),
      m("gpt-6-luna", "GPT-6-Luna", [], levels, "medium"),
    ],
    opencode: [m("openai/gpt-6.2-sol", "openai/gpt-6.2-sol", [], [])],
  };
  const json = (body, status = 200, type = "application/json") => ({
    status,
    contentType: type,
    body: JSON.stringify(body),
  });
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/providers"),
    (route) => route.fulfill(json({ providers })),
  );
  await page.route(
    (url) => /\/api\/v1\/chat\/providers\/[^/]+\/models$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2);
      const p = providers.find((x) => x.id === id);
      return route.fulfill(
        json({
          provider: id,
          client: p?.client ?? id,
          source: "cli",
          stale: false,
          checked: null,
          models: lists[id] ?? [],
        }),
      );
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/agents"),
    async (route) => {
      if (route.request().method() === "PUT" && failPut)
        return route.fulfill(
          json(
            {
              type: "about:blank",
              title: "Service Unavailable",
              status: 503,
              code: "agent_signed_out",
              detail: "Claude Code is not signed in on the computer where amemo runs.",
              client_output: "Not logged in · Please run /login",
              exit_code: 1,
            },
            503,
            "application/problem+json",
          ),
        );
      if (route.request().method() === "GET" && linker) {
        const res = await route.fetch();
        const body = await res.json();
        body.agents = body.agents.map((a) =>
          a.slot === "linker"
            ? { ...a, ...linker, connected: true, available: true, reason: null, source: "settings" }
            : a,
        );
        return route.fulfill({ response: res, json: body });
      }
      return route.continue();
    },
  );
}

async function shot(page, scene, extra = {}) {
  counter++;
  const file = `${scene}-${theme}-${viewportName}.png`;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, file) });
  const measured = await probe(page);
  const { backgrounds: bgs, ...layout } = measured;
  report.scenes.push({ scene, file, url: page.url().replace(base, ""), ...layout, ...extra });
  backgrounds.push({ scene, ...bgs });
  console.log(file);
  return measured;
}

async function openMenu(page) {
  await page.locator(".bar__menu").click();
  await page.locator("#sidebar[data-open]").waitFor();
  await page.waitForTimeout(400);
}

/** «Фильтры» of the map: a panel under the button, on the phone a sheet. */
const mapFilters = (page) => page.getByRole("dialog", { name: t("filters.title") });

/** The records of the map have found their places: two pictures of it in a row are the same. */
async function mapRests(page) {
  const map = page.locator(".memory-map");
  await map.waitFor();
  let before = null;
  for (let i = 0; i < 40; i++) {
    const now = await map.screenshot();
    if (before?.equals(now)) return;
    before = now;
    await page.waitForTimeout(250);
  }
}

/** Настройки кнопкой с именем: место «Профиль», на телефоне — список мест. */
async function openSettings(page) {
  if (phone) await openMenu(page);
  await page.locator(".profile-link").click();
  await page.locator(".setwin .setview").waitFor();
  await page.waitForTimeout(500);
}

/** Настройки сразу на месте по его адресу (src/features/settings/places.ts), как в web/e2e/settings.ts. */
async function openPlace(page, id) {
  await open(page, `/ui/?settings=${id}`);
  await page.locator(".setwin .setview__page").waitFor();
  // the window took the focus by itself, so a first hover counts as no pointer and shows no hint: a person's mouse moves
  await page.mouse.move(2, 2);
  await page.mouse.move(3, 3);
}

/** A deed of the bar of a choice by its name: in the bar, or under «Ещё» where the bar is too narrow for it. */
async function deed(page, name) {
  const bar = page.getByRole("toolbar");
  await bar.waitFor();
  const own = bar.getByRole("button", { name, exact: true });
  if (await own.isVisible()) return own.click();
  await bar.getByRole("button", { name: t("record.more"), exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** The pointer rests on the element: only a mouse can. On the phone what opens so is opened by a press. */
const rest = (locator) => (phone ? null : locator.hover());

const lines = [
  "Проверить В-2 после ночи с инеем",
  "Сравнить с психрометром в 8:00",
  "Записать расхождение в журнал",
  "Если больше 10 % — снять датчик",
  "Обсудить обогрев корпуса",
  "Вернуться к мачте после ветра",
];

async function typeMeasured(page, field, samples, text, line) {
  for (const ch of text) {
    if (ch === "\n") await page.keyboard.press("Shift+Enter");
    else await page.keyboard.type(ch);
    const b = await box(field);
    const inner = await field.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    samples.push({ step: samples.length + 1, key: ch === "\n" ? "Shift+Enter" : ch, line, ...b, ...inner });
  }
}

function jumps(samples) {
  const found = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const dh = b.height - a.height;
    const dy = b.y - a.y;
    if (Math.abs(dh) > 0.5 || Math.abs(dy) > 0.5)
      found.push({ step: b.step, key: b.key, line: b.line, dHeight: dh, dY: dy, height: b.height, y: b.y });
  }
  return found;
}

/** Клавиши: высота строк и промежутки между клавишами одного сочетания. */
const hotkeyMetrics = (page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll(".settings__keys tr")];
    return rows.map((tr) => {
      const keys = [...tr.querySelectorAll("kbd")].map((k) => k.getBoundingClientRect());
      const gaps = keys.slice(1).map((k, i) => Math.round((k.left - keys[i].right) * 10) / 10);
      return {
        label: tr.cells[0]?.textContent,
        keys: [...tr.querySelectorAll("kbd")].map((k) => k.textContent),
        height: tr.getBoundingClientRect().height,
        gaps,
      };
    });
  });

/** Настройки → Кристалл: раскрытие «Служебных сведений» не сдвигает раздел (место под полосу зарезервировано). */
async function storageShift(page) {
  const body = page.locator(".setwin .setview__body");
  const measure = () =>
    body.evaluate((el) => {
      const section = el.querySelector("section");
      return {
        bodyClientWidth: el.clientWidth,
        bodyScrollHeight: el.scrollHeight,
        bodyClientHeight: el.clientHeight,
        horizontalOverflow: el.scrollWidth > el.clientWidth + 1,
        sectionLeft: section?.getBoundingClientRect().left ?? null,
        sectionWidth: section?.getBoundingClientRect().width ?? null,
      };
    });
  // «О кристалле» leads to the crystal's details, packs and backups (the page /base): without the line the step fails
  const about = body.getByRole("link", { name: t("nav.base"), exact: true });
  if (!(await about.count())) throw new Error("Настройки → Кристаллы: нет строки «О кристалле»");
  const summary = body.locator("details > summary, .uifold__trigger").first();
  if (!(await summary.count())) throw new Error("Настройки → Кристаллы: нет раскрываемого раздела");
  const before = await measure();
  await summary.click();
  await idle(page);
  await page.waitForTimeout(1000);
  const after = await measure();
  layoutShift.push({
    control: "settings-storage-details",
    label: ((await summary.textContent()) ?? "").trim(),
    before,
    after,
    sectionLeftShift: (after.sectionLeft ?? 0) - (before.sectionLeft ?? 0),
    sectionWidthChange: (after.sectionWidth ?? 0) - (before.sectionWidth ?? 0),
    horizontalOverflow: after.horizontalOverflow,
  });
  sameWidth("settings-storage-details", "bodyClientWidth", before.bodyClientWidth, after.bodyClientWidth);
  sameWidth("settings-storage-details", "sectionWidth", before.sectionWidth, after.sectionWidth);
  await shot(page, "12-settings-storage-details");
  await summary.click();
  await page.waitForTimeout(300);
}

// Кристаллы образца, как в макете: «Obsidian» и «Манипулятор» рядом с основным. Создаются один раз через API со
// страницы (cookie человека), записи переносятся по точному названию.
const CRYSTALS = {
  Obsidian: [
    "Руководство МС-1",
    "Точка росы",
    "Точка росы по формуле Магнуса",
    "В-2 и психрометр: наблюдения с инеем",
  ],
  Манипулятор: [
    "Проверить крепление мачты после ветра",
    "Ставим мачту на 2 м",
    "Нужен ли обогрев В-2 зимой?",
  ],
};
async function ensureCrystals(page) {
  await open(page, "/ui/", 400);
  return page.evaluate(async (plan) => {
    const call = async (method, path, body) => {
      const r = await fetch(`/api/v1${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
      return r.json();
    };
    const { crystals } = await call("GET", "/crystals");
    const out = {};
    for (const [name, labels] of Object.entries(plan)) {
      let c = crystals.find((x) => x.name === name);
      if (!c) c = await call("POST", "/crystals", { name });
      const refs = [];
      for (const label of labels) {
        const found = await call("GET", `/search?limit=20&q=${encodeURIComponent(label)}`);
        const hit = found.items.find((x) => x.label === label);
        if (hit) refs.push(hit.ref);
      }
      if (refs.length) await call("POST", `/crystals/${c.id}/atoms`, { refs });
      out[name] = { id: c.id, moved: refs.length };
    }
    return out;
  }, CRYSTALS);
}

/** Открыть переключатель кристалла (первый на странице). */
// --- командный кристалл в снимках: ответы подключённого кристалла по контракту ---
const TEAM_URL = "https://team.example.org";
const DIVERGE_ITEM = "0193b7c2-0000-7000-8000-00000000f001";
const ME_UID = "0193b7c2-0000-7000-8000-00000000a001";
const STATES = [
  { state: "in_sync" },
  { state: "pending", unsent: 3 },
  { state: "partial", parked: 2, lost: 1, reasons: "a reference outside the crystal" },
  { state: "offline", unsent: 1 },
  { state: "revoked" },
  { state: "history_changed" },
  { state: "format_newer" },
  { state: "conflict", error: "the server names another crystal" },
  { state: "exchanging" },
  { state: "off" },
  { state: "detached" },
];
const NAMES = [
  "Метеостанция",
  "Ветер",
  "Склад",
  "Площадка",
  "Архив",
  "Отчёты",
  "Мачта",
  "Датчики",
  "Поле",
  "Экспедиция",
  "Старый сервер",
];
const teamId = (i) => `0193b7c2-0000-7000-8000-0000000000${(0xd1 + i).toString(16)}`;

function remoteOf(s) {
  const state = s.state;
  return {
    name: `team-${state}`,
    url: TEAM_URL,
    role: s.role ?? "member",
    sync: !(state === "off" || state === "detached"),
    // «waiting»: connected, before the first exchange (state null with synchronisation on)
    busy: state === "exchanging",
    member: ME_UID,
    device: "0193b7c2-0000-7000-8000-00000000d001",
    state: ["pending", "exchanging"].includes(state)
      ? "in_sync"
      : state === "off" || state === "waiting"
        ? null
        : state,
    error:
      s.error ?? (s.reasons ? `2 documents of the server are set aside (for example: ${s.reasons})` : null),
    unsent: s.unsent ?? 0,
    rejected: s.rejected ?? 0,
    diverged: 0,
    parked: s.parked ?? 0,
    parked_reasons: s.reasons ? [{ reason: s.reasons, count: s.parked ?? 1 }] : [],
    incomplete: [],
    lost: s.lost ?? 0,
    synced_at: "2026-12-14T09:00:00Z",
  };
}

const json = (route, body, status = 200) => {
  const url = new URL(route.request().url());
  if (VERSIONS_PATH.test(url.pathname)) notTimed.add(url.pathname + url.search);
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
};

/** Tags of scene 50: Cyrillic and Latin, two spellings of one name, a long name and one with a slash. */
const TAG_LIST = [
  ["yfxer", 7],
  ["Научка", 12],
  ["научка", 2],
  ["метрология", 31],
  ["зима", 9],
  ["зимние-замеры", 4],
  ["проект/кампус", 3],
  ["очень-длинное-имя-тега-про-сравнение-датчиков-влажности-зимой", 1],
  ...[
    "ветер",
    "мачта",
    "иней",
    "обогрев",
    "журнал",
    "калибровка",
    "psychrometer",
    "station",
    "sensor",
    "wind",
  ].map((tag, i) => [tag, i + 1]),
  ...Array.from({ length: 22 }, (_, i) => [`тема-${i + 1}`, (i % 5) + 1]),
].map(([tag, count]) => ({ tag, count }));

/** GET /tags?all=true, POST /tags/rename (a merge of #yfxer into #Научка: 409 without merge, then a result with
 * skipped records and removed links, and the list as it is after it: 4 records moved, 3 kept #yfxer) and the
 * session of the person of the local app. */
async function tagMocks(page, tags) {
  let merged = false;
  const after = (list) =>
    list.map((x) =>
      x.tag === "yfxer" ? { ...x, count: 3 } : x.tag === "Научка" ? { ...x, count: x.count + 4 } : x,
    );
  await page.route(
    (u) => u.pathname.endsWith("/api/v1/tags") && u.searchParams.get("all") === "true",
    (route) => json(route, merged ? after(tags()) : tags()),
  );
  await page.route(
    (u) => u.pathname.endsWith("/api/v1/tags/rename"),
    (route) => {
      const body = route.request().postDataJSON();
      if (!body.merge)
        return json(
          route,
          {
            type: "about:blank",
            title: "tag_exists",
            status: 409,
            code: "tag_exists",
            detail: "the tag #Научка already exists",
            target: { tag: "Научка", count: 12, change: 4, stay: 3 },
          },
          409,
        );
      merged = true;
      return json(route, {
        from: body.from,
        to: body.to,
        merged: true,
        changed: 4,
        links_retired: 2,
        skipped: [
          { why: "pending", count: 2 },
          {
            why: "team",
            count: 1,
            crystal: "Метеостанция",
            crystal_id: "0190a000-0000-7000-8000-00000000c0de",
          },
        ],
      });
    },
  );
  await page.route(
    (u) => u.pathname.endsWith("/api/v1/session"),
    async (route) => {
      const real = await route.fetch();
      return json(route, { ...(await real.json()), local: true });
    },
  );
}

/** A title typed over the record and taken back by «Отменить» (scenes 116, 117); nothing goes to the service. The
 * answer lays that text over the record again: in another state, as a window that is gone left it, or (null) as
 * 0.1.0a19 did. */
async function typedText(page, ref, shoot = false) {
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/submit"),
    (route) => route.abort(),
  );
  await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
  await page.locator("h1").first().waitFor();
  await page.keyboard.press("ControlOrMeta+e");
  const typed = "Проверить крепление мачты и растяжки";
  await page.getByRole("textbox", { name: t("edit.title") }).fill(typed);
  if (shoot) await shot(page, "116-typed-editor", { foot: await box(page.locator(".editor__foot")) });
  const key = `amemo.draft:edit:${ref}`;
  const text = await page.evaluate((k) => localStorage.getItem(k), key);
  await page.keyboard.press("ControlOrMeta+e");
  await page.getByRole("heading", { level: 1, name: typed }).waitFor();
  const toast = page.locator(".undo");
  await toast.getByText(t("session.saved"), { exact: true }).waitFor();
  if (shoot) await shot(page, "116-typed-saved");
  await toast.getByRole("button", { name: t("write.undo") }).click();
  await toast.getByText(t("session.undone"), { exact: true }).waitFor();
  return (now) =>
    page.evaluate(
      ([k, was, over]) => {
        const { session, ...draft } = JSON.parse(was);
        const left = over && { session: { ...session, ...over, hand: "gone" } };
        localStorage.setItem(k, JSON.stringify({ ...draft, ...left }));
      },
      [key, text, now],
    );
}

/** A cloud record in the editor with a shared text open (scenes 113-115): the stream brings Борис's question,
 * «Вместе» answers it, the editor asks to enter, and the next connection of the stream opens the room with his name;
 * left: fields of a revision that could not join; revoked: the next letter is refused with 401. */
async function sharedRoom(page, { left = [], revoked = false } = {}) {
  const Y = await import("yjs");
  const ref = await find("Проверить крепление мачты");
  await fakeTeam(page, { states: [{ state: "in_sync", role: "member" }], teamRefs: [ref] });
  const record = ref.replace(/^atm:/, "");
  // the room gives the fields of the record, all but the live text: the form shows what stands there
  const stored = await page.request.get(`${base}/api/v1/records/${encodeURIComponent(ref)}`);
  const { body: _text, ...fields } = (await stored.json()).payload;
  const doc = new Y.Doc();
  doc
    .getText("body")
    .insert(0, "Крепление мачты проверить после ветра 18 м/с.\nСверить болты нижнего пояса.");
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  const people = [
    { uid: "u-me", name: "Я", n: 1, color: 0 },
    { uid: "u-boris", name: "Борис Петров", n: 2, color: 3 },
  ];
  let asked = false;
  let entered = false;
  let opened = false;
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/live"),
    async (route) => {
      const request = route.request();
      if (request.method() !== "GET") {
        const body = request.postDataJSON() ?? {};
        if (body.type === "answer")
          return route.fulfill({ status: 200, json: { room: "room-1", key: "key-1" } });
        if (body.type === "room.join" || body.type === "room.resume") {
          entered = true;
          return route.fulfill({ status: 200, json: { room: "room-1" } });
        }
        if (body.type === "room.change" && revoked)
          return route.fulfill({ status: 401, json: { title: "revoked", status: 401, code: "revoked" } });
        return route.fulfill({ status: 204 });
      }
      if (opened) return route.abort(); // the room is open: the stream waits, the client tries again later
      // the question came: this connection waits for the entry, as the one open stream of a real server does
      for (let i = 0; asked && !entered && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
      const crystals = new URL(request.url()).searchParams.getAll("crystal");
      const events = [["tab", { tab: "t1" }]];
      for (const crystal of crystals) {
        // no second hello with the room: a new one says that the server took the editor out of it
        if (entered)
          events.push([
            "room.open",
            {
              crystal,
              record,
              room: "room-1",
              origin: "origin-1",
              slot: "ru",
              update,
              version: 1,
              base: 1,
              base_id: "revision-1",
              people,
              you: 1,
              held: {},
              left,
              fields,
            },
          ]);
        else
          events.push(
            [
              "hello",
              {
                crystal,
                live: true,
                open: true,
                features: ["together"],
                you: { uid: "u-me", name: "Я" },
                editing: [],
              },
            ],
            ["ask", { crystal, record, conn: "c-boris", from: { uid: "u-boris", name: "Борис Петров" } }],
          );
      }
      const opens = entered;
      const text = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
      const headers = { "Content-Type": "text/event-stream" };
      await route.fulfill({ status: 200, headers, body: text }).catch(() => {});
      asked = true;
      opened = opens;
    },
  );
  // the draft of the shared text stays out of the real service: the next scene would be offered it, and the list of
  // drafts would hold it
  await page.route(
    (url) => url.pathname.includes("/api/v1/live/drafts/"),
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 404, json: { title: "no draft", status: 404, code: "not_found" } })
        : route.fulfill({ status: 204 }),
  );
  await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
  await page.locator("h1").first().waitFor();
  await page.keyboard.press("ControlOrMeta+e");
  const strip = page.locator(".recsync.together").first();
  // the question stands in the foot of the editor, the line of the room above its text
  const yes = page.locator(".editor__foot").getByRole("button", { name: t("live.together") });
  await yes.click();
  // a stream asked for just before the answer brings the question once more: it is answered too, and only then the
  // name on the strip is the one of the room and not of the question
  for (let i = 0; i < 50 && !(opened && (await yes.count()) === 0); i++) {
    if (await yes.count()) await yes.click({ timeout: 1000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
  await strip.getByText("Борис Петров").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  return { strip };
}

async function fakeTeam(
  page,
  { states, records = [], teamRefs = [], publish = false, diverge = null, passOn = false, chain = false },
) {
  const teams = states.map((s, i) => ({
    id: teamId(i),
    name: NAMES[i] ?? `Команда ${i}`,
    main: false,
    atoms: 12 + i,
    created_at: "2026-12-14T09:00:00Z",
    remote: remoteOf(s),
  }));
  let connected = false;
  let polls = 0;
  await page.route(
    (u) => u.pathname === "/api/v1/crystals",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const real = await (await route.fetch()).json();
      const extra = [...teams];
      if (connected) {
        polls++;
        extra.push({
          id: teamId(20),
          name: "Метеостанция",
          main: false,
          atoms: Math.min(polls * 9, 27),
          created_at: "2026-12-14T09:00:00Z",
          remote: { ...remoteOf({ state: polls < 3 ? "exchanging" : "in_sync" }) },
        });
      }
      return json(route, { crystals: [...real.crystals.map((c) => ({ ...c, remote: null })), ...extra] });
    },
  );
  await page.route("**/api/v1/remotes/preview", async (route) => {
    const body = route.request().postDataJSON();
    if (body.url.startsWith("http://"))
      return json(
        route,
        {
          type: "about:blank",
          title: "not https",
          status: 400,
          code: "not_https",
          detail: "https is required",
        },
        400,
      );
    return json(route, {
      url: TEAM_URL,
      crystal: { id: teamId(20), name: "Метеостанция" },
      role: "member",
      label: "Метеостанция",
      device: false,
      expires_at: "2026-12-21T10:00:00Z",
      name: "meteo",
      connected: false,
      detached: false,
    });
  });
  await page.route("**/api/v1/remotes", (route) => {
    connected = true;
    return json(
      route,
      { name: "meteo", crystal: { id: teamId(20), name: "Метеостанция" }, role: "member" },
      201,
    );
  });
  await page.route(
    (u) => /\/api\/v1\/crystals\/[^/]+\/sync\/records$/.test(u.pathname),
    (route) =>
      json(route, {
        records: records.map((r) => ({
          ref: r.ref,
          label: "",
          state: r.state,
          reason: r.state === "rejected" ? "the kind field: «Обход» is not a kind of the team crystal" : null,
          item: r.item ?? (r.state === "diverged" ? DIVERGE_ITEM : null),
        })),
      }),
  );
  await page.route(
    (u) => /\/api\/v1\/crystals\/[^/]+\/sync\/plan$/.test(u.pathname),
    (route) => {
      const action = new URL(route.request().url()).searchParams.get("action");
      return json(route, {
        name: "team",
        action,
        records: 12,
        unsent_count: 3,
        unsent: [
          { ref: "atm:0193b7c2-0000-7000-8000-0000000000a1", label: "Замер ветра 14 декабря" },
          { ref: "atm:0193b7c2-0000-7000-8000-0000000000a2", label: "Иней на мачте" },
          { ref: "atm:0193b7c2-0000-7000-8000-0000000000a3", label: "Отчёт за ноябрь" },
        ],
        unsent_links: 0,
        home: 5,
        removed: action === "disable" ? 4 : 0,
        homes: action === "disable" ? [{ crystal: teamId(30), name: "Основной", count: 5 }] : [],
        move_required: action === "disable",
        copy_kept: action === "disconnect",
        blocked: null,
      });
    },
  );
  await page.route(
    (u) => /\/api\/v1\/crystals\/[^/]+\/publish\/preview$/.test(u.pathname),
    (route) => {
      const refs = route.request().postDataJSON().refs;
      const chain = [
        {
          ref: "atm:0193b7c2-0000-7000-8000-0000000000b1",
          label: "Датчик влажности В-2",
          kind: "sensor",
          person: false,
          refers: ["atm:0193b7c2-0000-7000-8000-0000000000b2"],
        },
        {
          ref: "atm:0193b7c2-0000-7000-8000-0000000000b2",
          label: "Метеостанция МС-1",
          kind: "station",
          person: false,
          refers: [],
        },
      ];
      const chosen = new Set(refs);
      const missing = refs.length === 1 ? [chain[0]] : chain.filter((c) => !chosen.has(c.ref));
      return json(route, {
        name: "team",
        records: refs.map((r) => ({ ref: r, label: r, kind: "parameter", person: false })),
        missing: publish ? missing : [],
        chain: publish ? chain : [],
        // what leaves, record by record, and the digests the click carries back (amemo.outgoing)
        outgoing: [
          ...refs,
          ...(publish ? chain.filter((c) => !chosen.has(c.ref)).map((c) => c.ref) : []),
        ].map((ref, i) => {
          const row = chain.find((c) => c.ref === ref);
          return {
            record: ref,
            revision: null,
            body: {
              kind: row?.kind ?? "parameter",
              label: { ru: row?.label ?? "Погрешность влажности В-2: ±2 %" },
              summary_plain: { ru: "Погрешность нормируется от 10 до 90 %." },
            },
            removed: i === 0 ? ["provenance.import_path", "folder"] : [],
            refused: [],
            new_tags: i === 0 ? ["влажность"] : [],
            files:
              i === 0
                ? [
                    {
                      object: "obj:0193b7c2-0000-7000-8000-0000000f0f01",
                      name: "Руководство_МС-1.pdf",
                      kind: "file",
                      media_type: "application/pdf",
                      url: null,
                      retrieved_at: null,
                    },
                  ]
                : [],
            links:
              i === 0
                ? [
                    {
                      rel: "about",
                      target: chain[0].ref,
                      label: chain[0].label,
                      note: "датчик этой метеостанции",
                      qualifiers: null,
                      confidence: null,
                    },
                  ]
                : [],
            mentions: i === 0 ? [{ ref: "atm:p9", label: "Черновик о тумане", how: "title" }] : [],
            mentions_total: i === 0 ? 1 : 0,
            references: [],
            digest: `sha256:${ref}`,
          };
        }),
        digest: `sha256:${[...refs].sort().join(",")}`,
        digest_with_links: `sha256:links:${[...refs].sort().join(",")}`,
      });
    },
  );
  if (teamRefs.length)
    await page.route(
      (u) =>
        teamRefs.some(
          (r) =>
            u.pathname === `/api/v1/records/${encodeURIComponent(r)}` ||
            u.pathname === `/api/v1/records/${r}`,
        ),
      async (route) => {
        if (route.request().method() !== "GET" || new URL(route.request().url()).searchParams.has("revision"))
          return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        return route.fulfill({
          response,
          json: { ...body, crystal: { id: teams[0].id, name: teams[0].name } },
        });
      },
    );
  // a fake cloud crystal is not in the base: its templates, words, hints and tags (the editor of a record in it) are
  // the ones of the base, else the service answers 404 and the editor never opens
  const fakeIds = new Set([...teams.map((c) => c.id), teamId(20)]);
  await page.route(
    (u) =>
      ["/api/v1/templates", "/api/v1/suggest", "/api/v1/tags"].includes(u.pathname) ||
      u.pathname.startsWith("/api/v1/vocab/")
        ? fakeIds.has(u.searchParams.get("crystal") ?? "")
        : false,
    (route) => {
      const url = new URL(route.request().url());
      url.searchParams.delete("crystal");
      return route.fallback({ url: url.toString() });
    },
  );
  if (teamRefs.length)
    await page.route(
      (u) => u.pathname === "/api/v1/records",
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const items = (body.items ?? []).map((r) =>
          teamRefs.includes(r.ref) ? { ...r, crystal: { id: teams[0].id, name: teams[0].name } } : r,
        );
        return route.fulfill({ response, json: { ...body, items } });
      },
    );
  if (diverge)
    await page.route(
      (u) => u.pathname === `/api/v1/review/items/${DIVERGE_ITEM}`,
      async (route) => {
        const rec = await (
          await page.request.get(`${base}/api/v1/records/${encodeURIComponent(diverge)}`)
        ).json();
        const body = (text) => ({ ...rec.payload, body: { ru: text } });
        return json(route, {
          item: {
            id: DIVERGE_ITEM,
            ref: diverge,
            reason: "divergence",
            state: "queued",
            created_at: "2026-12-14T08:06:00Z",
            details: { base_revision: 1, current_revision: 2 },
          },
          record: rec,
          current: {
            revision: 2,
            payload: body("Мачту проверили после ветра 18 м/с. Крепление в норме, один хомут подтянут."),
            recorded_at: "2026-12-14T08:00:00Z",
            review_state: "none",
            agent: "person:boris",
          },
          proposed: {
            revision: 3,
            payload: body("Мачту проверили после ветра 20 м/с. Крепление в норме, два хомута заменены."),
            recorded_at: "2026-12-14T08:05:00Z",
            review_state: "pending",
            agent: "person:sample",
          },
          versions: null,
        });
      },
    );
  // «Команда» подключённого кристалла
  const members = [
    {
      uid: ME_UID,
      name: "Анна Смирнова",
      agent: "person:anna",
      role: "admin",
      joined_at: "2026-12-01T10:00:00Z",
      invited_by: null,
      removed_at: null,
      removed_by: null,
      tokens: 2,
    },
    {
      uid: "0193b7c2-0000-7000-8000-00000000a002",
      name: "Борис Ким",
      agent: "person:boris",
      role: "member",
      joined_at: "2026-12-05T10:00:00Z",
      invited_by: ME_UID,
      removed_at: null,
      removed_by: null,
      tokens: 1,
    },
    {
      uid: "0193b7c2-0000-7000-8000-00000000a003",
      name: "Вера Петрова",
      agent: "person:vera",
      role: "reader",
      joined_at: "2026-12-09T10:00:00Z",
      invited_by: ME_UID,
      invited_by_name: "Анна Смирнова",
      removed_at: null,
      removed_by: null,
      tokens: 1,
    },
    // «Кто приглашает» (scenes 90, 91): people Boris brought, two of them within the last 7 days
    ...(chain
      ? [
          ["0193b7c2-0000-7000-8000-00000000a004", "Глеб Орлов", "person:gleb", 1],
          ["0193b7c2-0000-7000-8000-00000000a005", "Дина Сафина", "person:dina", 2],
          ["0193b7c2-0000-7000-8000-00000000a006", "Егор Лаптев", "person:egor", 30],
        ].map(([uid, name, agent, days]) => ({
          uid,
          name,
          agent,
          role: "reader",
          joined_at: new Date(Date.now() - days * 86_400_000).toISOString(),
          invited_by: "0193b7c2-0000-7000-8000-00000000a002",
          invited_by_name: "Борис Ким",
          removed_at: null,
          removed_by: null,
          tokens: 1,
        }))
      : []),
  ];
  const tokens = [
    {
      id: "0193b7c2-0000-7000-8000-00000000d001",
      person: ME_UID,
      device: "ноутбук",
      created_at: "2026-12-01T10:00:00Z",
      last_used_at: "2026-12-14T08:00:00Z",
      revoked_at: null,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000d002",
      person: ME_UID,
      device: "телефон",
      created_at: "2026-12-02T10:00:00Z",
      last_used_at: null,
      revoked_at: null,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000d003",
      person: "0193b7c2-0000-7000-8000-00000000a002",
      device: "рабочий компьютер",
      created_at: "2026-12-05T10:00:00Z",
      last_used_at: "2026-12-13T18:00:00Z",
      revoked_at: null,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000d004",
      person: "0193b7c2-0000-7000-8000-00000000a003",
      device: "браузер",
      created_at: "2026-12-09T10:00:00Z",
      last_used_at: "2026-12-12T11:00:00Z",
      revoked_at: null,
    },
  ];
  // the unused invitations; one made in the scene joins them, as on a real server
  const invited = [
    {
      id: "0193b7c2-0000-7000-8000-00000000e001",
      role: "reader",
      member: null,
      created_by: ME_UID,
      created_at: new Date(Date.now() - 86_400_000).toISOString(),
      expires_at: new Date(Date.now() + 6 * 86_400_000).toISOString(),
      used_at: null,
      used_by: null,
    },
  ];
  await page.route(
    (u) => /\/api\/v1\/(crystals\/[^/]+\/)?team\//.test(u.pathname),
    (route) => {
      const u = new URL(route.request().url());
      const what = u.pathname.split("/team/")[1];
      const method = route.request().method();
      if (what === "members") return json(route, { members });
      if (what === "settings")
        return json(route, {
          pass_on: method === "PUT" ? route.request().postDataJSON().pass_on : passOn,
        });
      if (what === "tokens")
        return json(route, {
          tokens: u.searchParams.get("all") === "true" ? tokens : tokens.filter((x) => x.person === ME_UID),
          device_invitations: [],
        });
      if (what === "invitations" && method === "POST") {
        const code = "3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f2a4b6c8d0e2f4a6b8c0d";
        const made = {
          id: "0193b7c2-0000-7000-8000-00000000e009",
          role: "member",
          member: null,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        };
        invited.unshift({ ...made, created_by: ME_UID, used_at: null, used_by: null });
        return json(route, { ...made, code, link: `${TEAM_URL}/join#${code}` }, 201);
      }
      if (what === "invitations") return json(route, { invitations: invited });
      if (what === "log")
        return json(route, {
          entries: [
            {
              id: 4,
              at: "2026-12-13T10:00:00Z",
              action: "invite",
              actor: ME_UID,
              person: null,
              address: "203.0.113.7",
              detail: null,
            },
            {
              id: 3,
              at: "2026-12-09T10:00:00Z",
              action: "join",
              actor: members[2].uid,
              person: members[2].uid,
              address: "198.51.100.4",
              detail: null,
            },
            {
              id: 2,
              at: "2026-12-05T10:00:00Z",
              action: "join",
              actor: members[1].uid,
              person: members[1].uid,
              address: "198.51.100.9",
              detail: null,
            },
            {
              id: 1,
              at: "2026-12-03T22:10:00Z",
              action: "sign_in_refused",
              actor: null,
              person: null,
              address: "192.0.2.44",
              detail: null,
            },
          ],
        });
      return route.fallback();
    },
  );
}

async function openStorage(page) {
  await openPlace(page, "storage");
  await page.locator(".crylist").first().waitFor(); // the projects below have a list of the same look
  await page.waitForTimeout(400);
}

/** The crystal switcher of the page: by its accessible name inside `main` (the first `.crysel__btn` is the author filter
 * in the side panel's foot, which may also be closed on a phone). */
function crystalSwitcher(page) {
  return page
    .locator("main")
    .getByRole("button", { name: t("crystals.switcher") })
    .first();
}

async function openCrystalMenu(page) {
  const trigger = crystalSwitcher(page);
  await trigger.click();
  await page.locator(".crymenu").waitFor();
  await page.waitForTimeout(300);
  return trigger;
}

/** «Подключения» на образце: строка в каждом состоянии (CI-машина ничего не находит, поэтому строки — подмена
 * GET /connections по контракту Connections). due — мастер открывается сам. */
function connectionRows() {
  const base = {
    problems: [],
    detail: null,
    plugin_version: null,
    plugin_api: null,
    amemo_version: "0.1.0a19",
    last_seen: null,
    actions: [],
    reason: null,
    way: null,
    conflict: null,
    paste: null,
    write: null,
  };
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  return [
    {
      ...base,
      id: "claude-code",
      name: "Claude Code",
      kind: "agent",
      installed: true,
      state: "connected",
      way: "plugin",
      plugin_version: "0.1.0a19",
      plugin_api: 2,
      last_seen: ago(12),
      actions: ["check", "disconnect"],
    },
    {
      ...base,
      id: "cursor",
      name: "Cursor",
      kind: "agent",
      installed: true,
      state: "not_connected",
      actions: ["connect"],
    },
    {
      ...base,
      id: "codex",
      name: "Codex",
      kind: "agent",
      installed: true,
      state: "broken",
      way: "command",
      problems: ["two_servers"],
      actions: ["fix"],
      detail: "config.toml: the table mcp_servers.amemo is defined twice (line 41)",
      conflict: {
        theirs: '[mcp_servers.amemo]\ncommand = "C:\\\\Tools\\\\amemo\\\\amemo.exe"\nargs = ["mcp"]',
        ours: '[mcp_servers.amemo]\ncommand = "amemo"\nargs = ["mcp", "--agent", "model:codex"]',
        hash: "sha256:shown",
      },
    },
    {
      ...base,
      id: "claude-desktop",
      name: "Claude Desktop",
      kind: "agent",
      installed: true,
      state: "never_called",
      way: "command",
      actions: ["check"],
    },
    { ...base, id: "gemini", name: "Gemini CLI", kind: "agent", installed: false, state: "not_installed" },
    {
      ...base,
      id: "kimi",
      name: "Kimi Code",
      kind: "agent",
      installed: true,
      state: "manual_entry",
      detail: "mcp.json: the file has comments — amemo does not edit it; add the amemo entry by hand",
      paste:
        '"amemo": {\n  "url": "http://127.0.0.1:8767/mcp",\n  "headers": {\n    "X-Amemo-Agent": "model:kimi"\n  }\n}',
    },
    { ...base, id: "opencode", name: "OpenCode", kind: "agent", installed: false, state: "not_installed" },
    {
      ...base,
      id: "chatgpt",
      name: "ChatGPT",
      kind: "cloud",
      installed: true,
      state: "unavailable",
      reason: "needs_cloud",
    },
    {
      ...base,
      id: "claude-web",
      name: "Claude (claude.ai)",
      kind: "cloud",
      installed: true,
      state: "unavailable",
      reason: "needs_cloud",
    },
  ];
}

// as the service (connections.with_cloud): the cloud chat rows follow cloud access — off: «needs cloud»; not ready: the
// address waits; on: not connected until a grant for that chat's host exists, then connected with its right and last use
const CLOUD_HOSTS = {
  chatgpt: ["chatgpt.com", "openai.com"],
  "claude-web": ["claude.ai", "claude.com"],
};
function withCloud(programs, cloud, grants) {
  if (!cloud?.enabled) return programs;
  return programs.map((p) => {
    const hosts = CLOUD_HOSTS[p.id];
    if (!hosts) return p;
    if (cloud.state !== "on") return { ...p, reason: "address_wait" };
    const mine = grants.filter((g) => hosts.some((h) => g.host === h || g.host.endsWith(`.${h}`)));
    const used = mine
      .map((g) => g.last_used_at)
      .filter(Boolean)
      .sort();
    return {
      ...p,
      state: mine.length ? "connected" : "not_connected",
      reason: null,
      way: "address",
      last_seen: used.at(-1) ?? null,
      write: mine.length ? mine.some((g) => g.write) : null,
    };
  });
}

// as the service (amemo/agents/families.py): places grouped by family, only what is found; two WSL distributions —
// Claude Code called from «work» and waits for one step in «Debian», where nobody has looked for Codex
const FAMILIES = [
  ["claude", ["claude-code", "claude-desktop", "claude-web"]],
  ["chatgpt", ["codex", "chatgpt"]],
  ["others", ["cursor", "vscode", "opencode", "gemini", "kimi"]],
];
const PLACE = {
  program: null,
  kind: "local",
  where: null,
  outside: false,
  does: "settings",
  action: null,
  menu: [],
  reason: null,
  detail: null,
  last_seen: null,
  write: null,
  grants: [],
  conflict: null,
  step: null,
  note: null,
};
function placeOf(r) {
  const at = { ...PLACE, id: r.id, program: r.id, name: r.name, last_seen: r.last_seen };
  if (r.id === "claude-code") Object.assign(at, { does: "plugin", where: "Windows" });
  if (r.kind === "cloud") {
    Object.assign(at, { kind: "site", outside: true, does: "address", write: r.write });
    if (r.state === "connected")
      return { ...at, state: r.last_seen ? "connected" : "waiting", menu: ["crystals", "disconnect"] };
    if (r.reason === "address_wait") return { ...at, state: "connecting", reason: r.reason };
    return { ...at, state: "not_connected", action: "connect" };
  }
  if (r.conflict)
    return { ...at, state: "choose", action: "choose", reason: "two_servers", conflict: r.conflict };
  if (r.state === "manual_entry") {
    const step = { kind: "paste", text: r.paste, file: "C:\\Users\\me\\.kimi-code\\mcp.json" };
    return { ...at, state: "step", action: "show", reason: "by_hand", step };
  }
  if (r.state === "not_connected") return { ...at, state: "not_connected", action: "connect" };
  const menu = ["check", "crystals", "disconnect"].filter((x) => x === "crystals" || r.actions.includes(x));
  return { ...at, state: r.last_seen ? "connected" : "waiting", menu };
}
function wslPlaces() {
  const at = { ...PLACE, program: "claude-code", kind: "wsl", name: "Claude Code", does: "command" };
  const exe = "C:\\Program Files\\amemo\\amemo.exe";
  const run = `"$(wslpath '${exe}')" mcp --agent model:claude-code --place wsl:Debian`;
  const text = `claude mcp add --transport stdio --scope user amemo -- ${run}`;
  const step = { kind: "command", text, file: null };
  const left = { state: "step", action: "show", menu: ["look"], step };
  const called = { state: "connected", last_seen: new Date(Date.now() - 60 * 60_000).toISOString() };
  return [
    { ...at, id: "claude-code@wsl:Debian", where: "Debian", ...left },
    { ...at, id: "claude-code@wsl:work", where: "work", ...called, menu: ["look", "crystals", "disconnect"] },
  ];
}
function familiesOf(programs) {
  const found = programs.filter((p) => p.installed);
  const places = (id) => [
    ...found.filter((p) => p.id === id).map(placeOf),
    ...(id === "claude-code" && found.some((p) => p.id === id) ? wslPlaces() : []),
  ];
  return FAMILIES.map(([id, ids]) => ({ id, places: ids.flatMap(places) }))
    .filter((f) => f.places.length > 0)
    .map((f) => ({
      ...f,
      connected: f.places.filter((p) => p.state === "connected").length,
      total: f.places.length,
    }));
}

async function connectionMocks(
  page,
  { due = false, programs = connectionRows(), cloud = null, grants = [] } = {},
) {
  const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  const state = { programs, due, cloud, grants };
  const summary = () => {
    const rows = withCloud(state.programs, state.cloud, state.grants);
    return {
      amemo_version: "0.1.0a19",
      plugin_api: 2,
      min_plugin_api: 2,
      wizard_due: state.due,
      autostart: false,
      checked_at: new Date().toISOString(),
      programs: rows,
      families: familiesOf(rows),
      connect_all: rows.filter((r) => r.actions.includes("connect")).map((r) => r.id),
    };
  };
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/connections"),
    (route) => route.fulfill(json(summary())),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/connections/connect"),
    (route) => {
      const results = state.programs
        // as the service does: only rows with something a press can do (connect, fix)
        .filter(
          (r) =>
            r.kind === "agent" &&
            r.installed &&
            !r.conflict &&
            r.actions.some((a) => a === "connect" || a === "fix"),
        )
        .map((r) => ({
          program: r.id,
          ok: true,
          changed: true,
          left: null,
          error: null,
          notes: [],
          code: null,
          command: null,
        }));
      state.programs = state.programs.map((r) =>
        results.some((x) => x.program === r.id)
          ? { ...r, state: "never_called", problems: [], detail: null, actions: ["check"] }
          : r,
      );
      return route.fulfill(json({ results, ...summary() }));
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/connections/wizard"),
    (route) => {
      state.due = false;
      return route.fulfill(json({ wizard_due: false }));
    },
  );
  // доступ из облака (ветка feat/cloud-access): null — 404, шага нет
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/cloud-access"),
    (route) => (state.cloud ? route.fulfill(json(state.cloud)) : route.fulfill({ status: 404, body: "" })),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/cloud-access/start"),
    (route) => {
      state.cloud = {
        ...state.cloud,
        enabled: true,
        state: "needs_sign_in",
        action_url: "https://login.tailscale.com/a/example",
        detail: null,
      };
      return route.fulfill(json(state.cloud));
    },
  );
  return state;
}

// --- versions of one record (part 5): the service of the sample does not serve them yet (501), so every route of
// the contract is answered here for one record; the graph, the strip state and failures are chosen per scene ---
const VREV = (n) => `0193b7c2-0000-7000-8000-0000000f${n.toString(16).padStart(4, "0")}`;
const V_LAB = { id: teamId(0), name: NAMES[0] };
const V_FIELD = { id: teamId(1), name: NAMES[1] };
const V_AT = (h) => new Date(Date.UTC(2026, 11, 22, 8) - h * 3_600_000).toISOString();
const ANNA_V = { name: "Анна", others: false };
const vnode = (id, line, n, parents, h, over = {}) => ({
  id,
  line,
  n,
  parents,
  at: V_AT(h),
  who: { name: null, others: false },
  current: false,
  shared: false,
  merge: parents.length > 1,
  sent: false,
  only_yours: false,
  kept: false,
  has_text: true,
  proposal: null,
  can: [],
  ...over,
});
const vline = (id, kind, crystal, head, over = {}) => ({
  id,
  ref: `atm:0193b7c2-5e1a-7d40-9f2e-0000000${id.padEnd(5, "0").slice(0, 5)}`,
  kind,
  crystal,
  who: null,
  other_device: false,
  head,
  state: kind === "own" ? null : "apart_same",
  base: kind === "own" ? null : VREV(1),
  synced_at: kind === "own" ? null : V_AT(1),
  connection: kind === "own" ? null : "online",
  answer: null,
  can: kind === "own" ? [] : ["compare"],
  retired: false,
  ...(kind === "own" ? {} : { exposes: { chats: [], catalyst: false } }),
  ...over,
});
/** The pictures of the screen «Версии»: one line, a fork, a merge, three branches, a folded run, two servers. */
function versionGraph(kind, ref) {
  const S = VREV(1);
  const own = (head) => vline("mine", "own", null, head, { ref });
  const lab = (head, over) => vline("lab", "cloud", V_LAB, head, over);
  const shared = vnode(S, "mine", 1, [], 60, { shared: true, can: ["take"] });
  const graphs = {
    one: () => ({
      versions: [own(VREV(4))],
      nodes: [
        vnode(VREV(4), "mine", 4, [VREV(3)], 1, { current: true }),
        vnode(VREV(3), "mine", 3, [VREV(2)], 20, { can: ["take", "own"] }),
        vnode(VREV(2), "mine", 2, [S], 40, { who: ANNA_V, can: ["take", "own"] }),
        { ...shared, shared: false },
      ],
    }),
    fork: () => ({
      versions: [own(VREV(3)), lab(VREV(13))],
      nodes: [
        vnode(VREV(3), "mine", 3, [VREV(2)], 1, { current: true, only_yours: true, can: ["send"] }),
        vnode(VREV(13), "lab", 3, [VREV(12)], 4, { current: true, who: ANNA_V, can: ["take", "merge"] }),
        vnode(VREV(2), "mine", 2, [S], 20, { can: ["take"] }),
        vnode(VREV(12), "lab", 2, [S], 30, { who: ANNA_V, can: ["take", "merge"] }),
        shared,
      ],
    }),
    merge: () => ({
      versions: [own(VREV(4)), lab(VREV(13), { state: "newer" })],
      nodes: [
        vnode(VREV(4), "mine", 4, [VREV(3), VREV(12)], 1, { current: true }),
        vnode(VREV(13), "lab", 3, [VREV(12)], 3, { current: true, who: ANNA_V, can: ["take", "merge"] }),
        vnode(VREV(3), "mine", 3, [S], 20, { can: ["take"] }),
        vnode(VREV(12), "lab", 2, [S], 30, { who: ANNA_V, can: ["take"] }),
        shared,
      ],
    }),
    three: () => ({
      versions: [
        own(VREV(3)),
        lab(VREV(13)),
        vline("petr", "branch", V_LAB, VREV(21), {
          who: { name: "Пётр", others: false },
          state: "suggested_other",
        }),
        vline("olga", "branch", V_LAB, VREV(31), {
          who: { name: "Ольга", others: false },
          state: "suggested_other",
        }),
      ],
      nodes: [
        vnode(VREV(3), "mine", 3, [S], 1, { current: true }),
        vnode(VREV(21), "petr", 1, [VREV(13)], 2, {
          current: true,
          who: { name: "Пётр", others: false },
          proposal: "0193b7c2-0000-7000-8000-0000000e0b01",
          can: ["accept", "branch"],
        }),
        vnode(VREV(31), "olga", 1, [VREV(13)], 5, { current: true, who: { name: "Ольга", others: false } }),
        vnode(VREV(13), "lab", 2, [S], 10, { current: true, who: ANNA_V, can: ["take", "merge"] }),
        shared,
      ],
    }),
    folded: () => ({
      versions: [own(VREV(9))],
      nodes: [
        // the browser folds the run 8…4 into «ещё 4»
        vnode(VREV(9), "mine", 9, [VREV(8)], 1, { current: true }),
        ...[8, 7, 6, 5, 4].map((n) =>
          vnode(VREV(n), "mine", n, [VREV(n - 1)], 10 + (9 - n) * 3, { can: ["take"] }),
        ),
        vnode(VREV(3), "mine", 3, [VREV(2)], 30, { can: ["take"] }),
        vnode(VREV(2), "mine", 2, [S], 40, { can: ["take"] }),
        { ...shared, shared: false },
      ],
    }),
    // no common text proven (state unknown): no shared dot, the cloud line offers «Это разные»
    unproven: () => ({
      versions: [
        own(VREV(3)),
        lab(VREV(13), { state: "unknown", base: null, can: ["compare", "different"] }),
      ],
      nodes: [
        vnode(VREV(3), "mine", 3, [VREV(2)], 1, { current: true }),
        vnode(VREV(13), "lab", 2, [VREV(12)], 4, { current: true, who: ANNA_V, can: ["take", "merge"] }),
        vnode(VREV(2), "mine", 2, [], 20, { can: ["take"] }),
        vnode(VREV(12), "lab", 1, [], 30, { who: ANNA_V, can: ["take", "merge"] }),
      ],
    }),
    servers: () => ({
      versions: [
        own(VREV(3)),
        lab(VREV(13), { state: "newer" }),
        vline("field", "cloud", V_FIELD, VREV(43), {
          state: "apart_clean",
          connection: "stopped",
          synced_at: V_AT(26),
        }),
      ],
      nodes: [
        vnode(VREV(3), "mine", 3, [S], 2, { current: true }),
        vnode(VREV(13), "lab", 2, [S], 4, { current: true, who: ANNA_V, can: ["take", "merge"] }),
        vnode(VREV(43), "field", 2, [S], 26, { current: true, who: { name: null, others: true } }),
        shared,
      ],
    }),
  };
  const g = graphs[kind]();
  return { shown: g.versions[0].head, ...g, next: null, shortened: false, server: "ok" };
}
const V_CHANGES = [
  {
    field: "body",
    slot: "ru",
    kind: "text",
    from: "Проверить крепление мачты после ветра.\n\nХомуты верхний и средний.\n\nЗаписать в журнал.",
    to: "Проверить крепление мачты после ветра.\n\nХомуты верхний, средний и нижний.\n\nЗаписать в журнал.",
    added: [],
    removed: [],
  },
  {
    field: "tags",
    slot: null,
    kind: "set",
    from: null,
    to: null,
    added: [{ label: "ветер" }],
    removed: [{ label: "буря" }],
  },
];
/** Answers every versions route for `ref`; `st` is changed by the scene between shots. */
async function fakeVersions(page, ref, st) {
  const isRec = (u) => decodeURIComponent(u.pathname).endsWith(`/records/${ref}`);
  const under = (u, tail) => decodeURIComponent(u.pathname).endsWith(`/records/${ref}/versions${tail}`);
  const done = (over = {}) => ({
    ref,
    revision: 5,
    revision_id: VREV(5),
    changeset_id: "0193b7c2-0000-7000-8000-0000000c5001",
    answer: null,
    status: "verified",
    ...over,
  });
  await page.route(isRec, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    const view = await real.json();
    // route.fetch goes to the service past the earlier routes: the crystal fakeTeam gives the record comes here
    return json(route, {
      ...view,
      ...(st.crystal ? { crystal: st.crystal } : {}),
      ...(st.record ? { versions: st.record() } : {}),
    });
  });
  await page.route(
    (u) => under(u, ""),
    (route) => {
      const g = versionGraph(st.graph ?? "fork", ref);
      // st.who: Анна's dots written by someone else (her agent, scene 66)
      if (st.who) g.nodes = g.nodes.map((n) => (n.who?.name === "Анна" ? { ...n, who: st.who } : n));
      return json(route, g);
    },
  );
  await page.route(
    (u) => under(u, "/compare"),
    (route) => {
      if (st.compareFails) return json(route, { code: "internal", title: "internal", status: 500 }, 500);
      const q = new URL(route.request().url()).searchParams;
      const same = q.get("from") === q.get("to") || st.same;
      return json(route, { from: {}, to: {}, same, changes: same ? [] : V_CHANGES });
    },
  );
  const preview = (chosen = 0) => ({
    digest: "sha256:mock",
    base: st.noBase ? null : { id: VREV(1) },
    heads: { mine: VREV(3), other: VREV(13) },
    joined: st.noBase ? 0 : 4,
    places: [
      {
        id: "p1",
        field: "body",
        slot: "ru",
        name: null,
        lang: "ru",
        part: 3,
        own_text: true,
        base: st.noBase ? null : "Хомуты верхний и средний.",
        mine: "Хомуты верхний, средний и нижний.",
        other: "Хомуты верхний и средний, растяжки.",
        both_allowed: true,
      },
      {
        id: "p2",
        field: "label",
        slot: "ru",
        name: null,
        lang: null,
        part: null,
        own_text: true,
        base: st.noBase ? null : "Проверить крепление мачты",
        mine: "Проверить крепление мачты после ветра",
        other: "Проверить мачту и растяжки",
        both_allowed: false,
      },
    ],
    result: {
      payload: {},
      changes: V_CHANGES,
      digest: `sha256:result-${chosen}`,
      open: Math.max(0, 2 - chosen),
    },
    status: "verified",
    exposes: { chats: [], catalyst: false },
  });
  await page.route(
    (u) => under(u, "/merge/preview") || /\/versions\/proposals\/[^/]+\/preview$/.test(u.pathname),
    (route) => {
      // asked again with the choices: the result of those choices and its digest
      const body = route.request().postDataJSON() ?? {};
      const chosen = Array.isArray(body.choices) ? body.choices.length : 0;
      return json(route, { ...preview(chosen), take_whole: V_CHANGES.slice(0, 1) });
    },
  );
  await page.route(
    (u) => under(u, "/send/preview"),
    (route) =>
      json(route, {
        crystal: V_LAB,
        digest: "sha256:3f1c",
        body: {},
        changes: V_CHANGES,
        new_tags: ["ветер"],
        files: [
          {
            object: "obj:0193b7c2-0000-7000-8000-0000000f0a01",
            name: "паспорт-мачты.pdf",
            kind: "file",
            media_type: "application/pdf",
            url: null,
            retrieved_at: null,
          },
          {
            object: "obj:0193b7c2-0000-7000-8000-0000000f0a02",
            name: "Монтаж мачт",
            kind: "web",
            media_type: "text/html",
            url: "https://example.org/mast-guide",
            retrieved_at: V_AT(30),
          },
        ],
        mentions: [{ label: "Мой черновик", ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000016" }],
        blocked: st.blocked ?? null,
        only_yours: 2,
      }),
  );
  for (const tail of ["/take", "/keep", "/merge", "/send", "/different", "/own"])
    await page.route(
      (u) => under(u, tail),
      (route) =>
        st.fail ? json(route, { code: st.fail, title: st.fail, status: 409 }, 409) : json(route, done()),
    );
  await page.route(
    (u) => u.pathname.endsWith("/api/v1/versions/undo"),
    (route) => json(route, { undone: 1, skipped: 0 }),
  );
}
/** RecordView.versions of the strip scenes. */
const stripVersions =
  (state, over = {}) =>
  () => ({
    total: 2,
    other: {
      ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000c100b",
      crystal: V_LAB,
      state,
      who: ANNA_V,
      at: V_AT(3),
      places: state === "apart_same" ? 2 : 0,
      kept: false,
      synced_at: V_AT(1),
      connection: "online",
      head: VREV(13),
      mine: false,
      proposal: state.startsWith("suggested") ? "0193b7c2-0000-7000-8000-0000000e0b01" : null,
      parts: null,
      ...over,
    },
    dot: false,
    exposes: { chats: [], catalyst: false },
    can: {
      update: ["newer", "apart_clean", "apart_same"].includes(state),
      merge: state.startsWith("apart"),
      keep: ["newer", "apart_clean", "apart_same", "retired"].includes(state),
      send: state === "mine_newer",
      own: false,
      compare: true,
    },
    send_off: null,
  });

// постоянная громкость сцены диктовки (amemo.effects.still.voice)
const VOICE = { silent: "0", quiet: "0.3", loud: "0.85" };
const scenes = {
  // 00. первый запуск на свежей службе CI: «Ваша Pass Card» до подписи и после (имя и ключ образца — отсюда), потом
  // мастер подключения: программ нет, доступа из облака нет — он не открывается сам
  async "00-connection-wizard-quiet"(page) {
    await page.goto(`${base}/ui/`);
    await page.locator(".shell").waitFor();
    await idle(page);
    await page.waitForTimeout(1500);
    const asked = await firstCard(page, true);
    await page.waitForTimeout(3000);
    const opened = await page.getByRole("dialog", { name: t("connections.wizard.title") }).count();
    await shot(page, "00-connection-wizard-quiet", { cardAsked: asked, wizardOpened: opened > 0 });
    if (opened) await skipWizard(page);
  },
  // 39. «Приложения»: строки в каждом состоянии, не найденные раскрыты
  async "39-connections"(page) {
    await connectionMocks(page);
    await openPlace(page, "apps");
    await page.getByRole("button", { name: t("connections.connect_all") }).waitFor();
    await page.getByRole("button", { name: /Не найдены/ }).click();
    await page.waitForTimeout(600);
    await shot(page, "39-connections");
    await page.locator(".setview__body").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(400);
    await shot(page, "39-connections-end");
    // «Отключить» from the row menu asks first: the row of a connected program has the menu, the dialog says
    // that only amemo's own entries go and the file copy stays
    const more = page.getByRole("button", { name: `${t("record.more")}: Claude Code` });
    await more.scrollIntoViewIfNeeded();
    await more.click();
    await page.getByRole("menuitem", { name: t("connections.disconnect.menu") }).click();
    const leave = page.getByRole("dialog", {
      name: t("connections.disconnect.title").replace("{{name}}", "Claude Code"),
    });
    await leave.waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connections-disconnect");
    await leave.getByRole("button", { name: t("connections.disconnect.cancel") }).click();
    await leave.waitFor({ state: "detached" });
  },
  // 39. мастер: найденные программы → облако «выключено» → «войдите в браузере» → «разрешите» → адрес готов и
  // «Подключить чат» → итог «облачным чатам открыт доступ»
  async "39-connection-wizard"(page) {
    const state = await connectionMocks(page, {
      due: true,
      cloud: {
        enabled: false,
        state: "off",
        address: null,
        connector_url: null,
        action_url: null,
        detail: null,
        grants: 0,
        window_until: null,
        one_button: true,
        own_address: false,
        cloud_port: 8768,
      },
    });
    await page.goto(`${base}/ui/`);
    await page.locator(".shell").waitFor();
    const wizard = page.getByRole("dialog", { name: t("connections.wizard.title") });
    await wizard.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "39-connection-wizard-1-programs");
    await wizard.getByRole("button", { name: t("connections.wizard.accept"), exact: true }).click();
    await wizard.getByText(t("connections.wizard.cloud")).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-2-cloud-off");
    await wizard.getByRole("button", { name: t("connections.wizard.accept"), exact: true }).click();
    await wizard.getByText(t("connections.wizard.cloud_needs_sign_in")).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-3-cloud-sign-in");
    state.cloud = {
      ...state.cloud,
      state: "needs_approval",
      action_url: "https://login.tailscale.com/f/funnel",
    };
    await wizard.getByText(t("connections.wizard.cloud_needs_approval")).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-4-cloud-approve");
    state.cloud = {
      ...state.cloud,
      detail: "the permission has not reached this computer: the Tailscale policy may not cover it",
    };
    await wizard.getByRole("button", { name: t("cloud.policy"), exact: true }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-4-not-covered");
    const ready = "https://amemo.tail0c0ffee.ts.net";
    state.cloud = {
      ...state.cloud,
      state: "on",
      action_url: null,
      detail: null,
      address: ready,
      connector_url: `${ready}/mcp`,
    };
    await wizard.getByText(t("connections.wizard.cloud_on")).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-5-cloud-ready");
    await wizard.getByRole("button", { name: t("connections.wizard.next"), exact: true }).click();
    await wizard.getByRole("button", { name: t("connections.wizard.close"), exact: true }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "39-connection-wizard-6-summary");
    await wizard.getByRole("button", { name: t("connections.wizard.close"), exact: true }).click();
    await wizard.waitFor({ state: "detached" });
  },
  // 40. «Подключения», доступ включён: первым — «Claude просит доступ»; блок «Облачные чаты» с приложением, которое
  // видит не всё и только читает; окно «Доступ для Claude» с правами до нажатия; затем код для страницы входа
  async "40-connections-cloud"(page) {
    const soon = new Date(Date.now() + 8 * 60_000).toISOString();
    const now = new Date().toISOString();
    const main = "01900000-0000-7000-8000-0000000000aa";
    await connectionMocks(page, {
      cloud: {
        enabled: true,
        state: "on",
        address: "https://amemo.example.ts.net",
        connector_url: "https://amemo.example.ts.net/mcp",
        action_url: null,
        detail: null,
        grants: 1,
        window_until: soon,
        one_button: true,
        own_address: false,
        cloud_port: 8768,
      },
      grants: [{ host: "chatgpt.com", write: false, last_used_at: now }],
    });
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/cloud-access/requests"),
      (route) =>
        json(route, {
          requests: [
            {
              id: "01900000-0000-7000-8000-0000000000bb",
              redirect_host: "claude.ai",
              client_name: "Claude",
              known: true,
              name_unverified: false,
              client_host: null,
              created_at: now,
              expires_at: soon,
              age_seconds: 20,
              approved: false,
            },
          ],
          rights: rightsPage(SOME_CRYSTALS, "grant:new"),
        }),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/cloud-access/grants"),
      (route) =>
        json(route, {
          grants: [
            {
              id: "01900000-0000-7000-8000-0000000000dd",
              kind: "sign_in",
              client_name: "ChatGPT",
              redirect_host: "chatgpt.com",
              known: true,
              name_unverified: false,
              agent: "model:cloud-chatgpt.com-00dd",
              write: false,
              crystals: [main],
              key_tail: null,
              outside: true,
              outdated: false,
              created_at: now,
              last_used_at: now,
            },
          ],
          restored: [],
        }),
    );
    await page.route(
      (url) => url.pathname.includes("/api/v1/cloud-access/requests/"),
      (route) =>
        json(route, {
          id: "01900000-0000-7000-8000-0000000000bb",
          decision: "approved",
          confirm: "K7M-2QX",
          scope: "amemo.read amemo.write",
          crystals: [main, "01900000-0000-7000-8000-0000000000cc"],
        }),
    );
    await fakeAgents(page);
    await openPlace(page, "apps");
    const ask = page.locator(".cloud-asks");
    const look = ask.getByRole("button", { name: `${t("cloud.look")}: Claude`, exact: true });
    await look.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "40-connections-cloud-ask");
    const block = page.locator(".cloud-set");
    await block.waitFor();
    await block.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await shot(page, "40-connections-cloud");
    await look.click();
    const dialog = page.getByRole("dialog", { name: t("cloud.access_for", { name: "Claude" }), exact: true });
    await dialog.waitFor();
    await page.waitForTimeout(400);
    await shot(page, "40-connections-cloud-window", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("cloud.allow"), exact: true }).click();
    await ask.getByText(t("cloud.never_share")).waitFor();
    await ask.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, "40-connections-cloud-code");
  },
  // 50. «Облачные чаты» по шагам одной кнопки: выключено (одна кнопка и фраза о Tailscale) → получаем адрес → вход
  // → разрешение → проверка из интернета → готово (адрес, «Подключить чат», значок облака в строке состояния) →
  // отказ одной фразой → без помощника: «Свой адрес» раскрыт → разрешение не дошло до этого компьютера
  async "50-cloud-one-button"(page) {
    const off = {
      enabled: false,
      state: "off",
      address: null,
      connector_url: null,
      action_url: null,
      detail: null,
      grants: 0,
      window_until: null,
      one_button: true,
      own_address: false,
      cloud_port: 8768,
    };
    const ready = "https://amemo.tail0c0ffee.ts.net";
    const steps = [
      ["1-off", off],
      ["2-starting", { ...off, enabled: true, state: "starting" }],
      [
        "3-sign-in",
        {
          ...off,
          enabled: true,
          state: "needs_sign_in",
          action_url: "https://login.tailscale.com/a/example",
        },
      ],
      [
        "4-approve",
        {
          ...off,
          enabled: true,
          state: "needs_approval",
          action_url: "https://login.tailscale.com/f/funnel",
        },
      ],
      [
        "5-checking",
        {
          ...off,
          enabled: true,
          state: "starting",
          address: ready,
          connector_url: `${ready}/mcp`,
          detail: "checking the address from the internet",
        },
      ],
      ["6-on", { ...off, enabled: true, state: "on", address: ready, connector_url: `${ready}/mcp` }],
      [
        "7-failed",
        { ...off, detail: "this tailnet does not allow public addresses: its admin must turn on Funnel" },
      ],
      ["8-no-helper", { ...off, one_button: false }],
      [
        "10-on-error",
        {
          ...off,
          enabled: true,
          state: "error",
          address: ready,
          connector_url: `${ready}/mcp`,
          detail: "the public address stopped working: amemo is trying again",
        },
      ],
      [
        "11-own-address-saved",
        {
          ...off,
          address: "https://amemo.example.org",
          connector_url: "https://amemo.example.org/mcp",
          own_address: true,
        },
      ],
      [
        "13-not-covered",
        {
          ...off,
          enabled: true,
          state: "needs_approval",
          action_url: "https://login.tailscale.com/f/funnel",
          detail: "the permission has not reached this computer: the Tailscale policy may not cover it",
        },
      ],
    ];
    const state = await connectionMocks(page, { cloud: off });
    for (const [name, cloud] of steps) {
      state.cloud = cloud;
      await openPlace(page, "apps");
      const block = page.locator(".cloud-set");
      await block.waitFor();
      await block.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await shot(page, `50-cloud-${name}`);
    }
    // the status bar while access is on: a cloud icon
    state.cloud = steps[5][1];
    await open(page, "/ui/");
    await page.locator(".sbar").waitFor();
    await page.waitForTimeout(400);
    await shot(page, "50-cloud-9-status-bar");
    // the status bar while the address is not ready yet: the same icon with the accent tone
    state.cloud = steps[2][1];
    await open(page, "/ui/");
    await page.locator(".sbar").waitFor();
    await page.waitForTimeout(400);
    await shot(page, "50-cloud-12-status-bar-waiting");
  },
  // 1. главная — пустое поле записи
  async "01-capture-empty"(page) {
    await open(page, "/ui/");
    await page.locator("textarea[data-home-input]").waitFor();
    await shot(page, "01-capture-empty");
  },
  // 2. ввод мысли: одна строка, затем шесть; высота поля по каждому нажатию
  async "02-capture-typing"(page) {
    await open(page, "/ui/");
    const field = page.locator("textarea[data-home-input]");
    await field.click();
    const samples = [];
    const start = await box(field);
    samples.push({ step: 0, key: null, line: 0, ...start });
    await typeMeasured(page, field, samples, lines[0], 1);
    await page.waitForTimeout(600);
    const oneLine = await shot(page, "02-capture-one-line");
    for (let i = 1; i < lines.length; i++) await typeMeasured(page, field, samples, `\n${lines[i]}`, i + 1);
    await page.waitForTimeout(600);
    await shot(page, "02-capture-six-lines");
    // up to twelve lines the field grows; past them it scrolls inside
    for (let i = 0; i < 8; i++) await typeMeasured(page, field, samples, `\nСтрока ${i + 7}`, i + 7);
    await page.waitForTimeout(600);
    const fourteen = await shot(page, "02-capture-fourteen-lines", {
      field: await field.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overflowY: getComputedStyle(el).overflowY,
        lineHeight: getComputedStyle(el).lineHeight,
      })),
    });
    sameWidth("02-capture-fourteen-lines", "mainWidth", oneLine.mainWidth, fourteen.mainWidth);
    const found = jumps(samples);
    textareaHeights = {
      viewport: device.viewport,
      start,
      end: samples.at(-1),
      heightChanges: found,
      monotonic: samples.every((x, i) => i === 0 || x.height >= samples[i - 1].height - 0.5),
      topMoved: samples.some((x) => Math.abs(x.y - start.y) > 0.5),
      samples,
    };
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(800);
  },
  "02-field-home": (page) => fieldScenes(page, "home"),
  "02-field-quick": (page) => fieldScenes(page, "quick"),
  "02-field-panel": (page) => fieldScenes(page, "panel"),
  // 3. быстрая запись: подсказки @, # и [[
  async "03-quick-suggestions"(page) {
    // в образце нет людей — @ отмечает датчики, чтобы список подсказок было что показать
    const quick = page.locator(".quick textarea");
    const list = page.locator(".quick [role=listbox].suggest");
    const cases = [
      ["03-quick-mention", "Проверить @"],
      ["03-quick-tag", "Иней на корпусе #"],
      ["03-quick-link", "См. [[Дат"],
    ];
    for (const [name, text] of cases) {
      await open(page, "/ui/?view=map", 800);
      await page.locator(".bar__write").click();
      await quick.waitFor();
      await quick.click();
      await page.keyboard.type(text, { delay: 40 });
      await list.locator("[role=option]").first().waitFor();
      await page.waitForTimeout(300);
      await shot(page, name, { options: await list.locator("[role=option]").count() });
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(600);
    }
  },
  // 4. карта памяти по умолчанию
  async "04-map"(page) {
    await open(page, "/ui/?view=map", 4500);
    await page.locator(".memory-map").waitFor();
    await shot(page, "04-map");
  },
  // 6. карта с открытыми фильтрами: под кнопкой, на телефоне — листом снизу
  async "06-map-filters"(page) {
    await open(page, "/ui/?view=map", 3000);
    const button = page.getByRole("button", { name: t("filters.title"), exact: true });
    await button.click();
    await mapFilters(page).waitFor();
    if (!phone) anchors.filters = anchor(await box(button), await box(page.locator(".uifilter__panel")));
    await shot(page, "06-map-filters");
  },
  // 6b. the tag field of the map filters: with nothing typed — the newest tags, then the frequent ones (a pool
  // larger than one list, a tag written once on top); typed — any tag by its start; a picked tag is a chip over
  // the map
  async "06b-map-filters-tags"(page) {
    const recent = [
      { tag: "новый-тег", count: 1 },
      { tag: "зима", count: 2 },
      { tag: "метрология", count: 3 },
    ];
    const frequent = [
      "метрология",
      "датчики",
      "мачта",
      "зима",
      "калибровка",
      "обход",
      "закупки",
      "отчёт",
    ].map((tag, i) => ({ tag, count: 40 - i * 4 }));
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/tags") && !url.searchParams.get("q"),
      (route) => {
        const order = new URL(route.request().url()).searchParams.get("order");
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(order === "recent" ? recent : frequent),
        });
      },
    );
    await open(page, "/ui/?view=map", 3000);
    await page.getByRole("button", { name: t("filters.title"), exact: true }).click();
    const panel = mapFilters(page);
    const field = panel.getByRole("combobox", { name: t("filters.tag") });
    await field.click();
    await panel.getByRole("option").first().waitFor();
    await shot(page, "06b-map-filters-tags", { options: await panel.getByRole("option").count() });
    await field.fill("мет");
    await panel.getByRole("option", { name: /#метрология/ }).click();
    await page.locator(".home__chosen .uifilter__chip").waitFor();
    await panel.press("Escape");
    await panel.waitFor({ state: "detached" });
    await mapRests(page);
    await shot(page, "06b-map-filters-tag-chosen");
  },
  // 7. карта во весь экран
  async "07-map-fullscreen"(page) {
    await open(page, "/ui/?view=map", 3000);
    await page.getByRole("button", { name: t("map.full"), exact: true }).click();
    await page.locator(".memory-map-window[data-full]").waitFor();
    await page.waitForTimeout(2000);
    anchors.fullscreen = await page.evaluate(() => {
      const shown = (sel) =>
        [...document.querySelectorAll(sel)].some((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
        });
      const map = document.querySelector(".memory-map")?.getBoundingClientRect();
      return {
        bar: shown(".bar"),
        sidebar: shown(".sidebar"),
        keeperStatus: shown(".keeper-status"),
        map: map && { x: map.x, y: map.y, width: map.width, height: map.height },
        viewport: { width: innerWidth, height: innerHeight },
      };
    });
    await shot(page, "07-map-fullscreen", anchors.fullscreen);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    anchors.fullscreen.afterEscape = await page.evaluate(
      () => !document.querySelector(".memory-map-window[data-full]"),
    );
  },
  // 7b. the card of a chosen record and the map around it
  async "07b-map-card"(page) {
    await open(page, "/ui/?view=map");
    await mapRests(page);
    await page.getByRole("application").press("ArrowRight");
    const card = page.locator(".mapcard");
    await card.waitFor();
    await idle(page);
    await mapRests(page);
    await shot(page, "07b-map-card", { card: await box(card) });
    await card.getByRole("button", { name: t("map.around") }).click();
    await page.locator(".memory-map__depth").waitFor();
    await idle(page);
    await mapRests(page);
    await shot(page, "07b-map-around");
  },
  // 7c. the map in 3D
  async "07c-map-3d"(page) {
    await open(page, "/ui/?view=map");
    await page.getByRole("button", { name: t("map.three"), exact: true }).click();
    await page.locator(".memory-map canvas[data-engine]").waitFor();
    await mapRests(page);
    await shot(page, "07c-map-3d");
  },
  // 7d. the map of a crystal without records
  async "07d-map-empty"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/graph"),
      routeJson({ ref: null, nodes: [], edges: [], truncated: false, total: 0 }),
    );
    await open(page, "/ui/?view=map");
    await page.locator(".home--empty").waitFor();
    await shot(page, "07d-map-empty");
  },
  // 8. поиск с выпадающим списком; якоря поля и списка
  async "08-search-dropdown"(page) {
    await open(page, "/ui/");
    const input = page.getByRole("combobox", { name: t("nav.search") });
    await input.click();
    await page.keyboard.type("влажности", { delay: 50 });
    const dropdown = page.locator(".palette:has([role=listbox])").last();
    await dropdown.locator("[role=option]").first().waitFor();
    await page.waitForTimeout(500);
    const i = await box(input);
    const wrap = await box(page.locator(".bar__search"));
    const d = await box(dropdown);
    anchors.search = {
      input: i,
      field: wrap,
      dropdown: d,
      gapBelowField: wrap && d ? Math.round((d.y - (wrap.y + wrap.height)) * 10) / 10 : null,
      leftDelta: wrap && d ? Math.round((d.x - wrap.x) * 10) / 10 : null,
      rightDelta: wrap && d ? Math.round((d.x + d.width - (wrap.x + wrap.width)) * 10) / 10 : null,
      widthDelta: wrap && d ? Math.round((d.width - wrap.width) * 10) / 10 : null,
      horizontalScroll: await dropdown.evaluate((el) => el.scrollWidth > el.clientWidth + 1),
      kinds: await dropdown.locator(".kind").allTextContents(),
      overflowsViewport: d ? d.x < 0 || d.x + d.width > device.viewport.width : null,
    };
    await shot(page, "08-search-dropdown");
  },
  // 9. страница записи (заметка человека)
  async "09-record-note"(page) {
    const ref = await find("Проверить крепление мачты");
    await open(page, `/ui/atom/${ref}`, 2500);
    await page.locator("main h1").first().waitFor();
    await shot(page, "09-record-note");
    // what an agent gets of the same record
    await open(page, `/ui/atom/${ref}?view=agent`);
    await page.locator(".agentview pre").waitFor();
    await shot(page, "09-record-agent");
  },
  // 10. левая колонка с длинным деревом папок, пролистанная
  async "10-nav-tree"(page) {
    await open(page, "/ui/records");
    if (phone) await openMenu(page);
    const closed = page.locator("#sidebar .ftoggle[aria-expanded=false]");
    await page.locator("#sidebar .ftoggle").first().waitFor();
    for (let i = 0; i < 80 && (await closed.count()); i++) {
      await closed.first().click();
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(500);
    const scroll = await page.evaluate(() => {
      const el = [
        document.querySelector("#sidebar .sidebar__content"),
        document.getElementById("sidebar"),
      ].find((e) => e && e.scrollHeight > e.clientHeight + 1);
      if (!el) return { scrollable: false };
      el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
      return {
        scrollable: true,
        element: el.className || el.id,
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    });
    await page.waitForTimeout(300);
    await shot(page, "10-nav-tree", {
      sidebarScroll: scroll,
      folders: await page.locator("#sidebar .ftoggle").count(),
      // a folder with nothing inside has no chevron; the tree never says «Пусто»
      withoutChevron: await page.locator("#sidebar span.ftoggle").count(),
      emptyWord: await page.locator("#sidebar .ftree").getByText("Пусто", { exact: true }).count(),
    });
    if (await page.locator("#sidebar .ftree").getByText("Пусто", { exact: true }).count())
      throw new Error("the folder tree says «Пусто»");
  },
  // 11. колонка свёрнута в полосу (только на компьютере)
  async "11-nav-rail"(page) {
    await open(page, "/ui/records");
    await page.locator(".sidebar__toggle").click();
    await page.locator("#sidebar[data-rail]").waitFor();
    await page.waitForTimeout(500);
    await shot(page, "11-nav-rail", { sidebarWidth: (await box(page.locator("#sidebar")))?.width });
  },
  // 12. настройки: каждое место, каждая страница за его строками и поиск по прежнему имени раздела
  async "12-settings"(page) {
    await open(page, "/ui/");
    await openSettings(page);
    // the window on a phone starts with the list of places
    if (phone) await shot(page, "12-settings-00-list");
    const ids = await page.locator(".setview__sec").evaluateAll((els) => els.map((x) => x.dataset.sec));
    if (!ids.length) throw new Error("нет мест настроек");
    const behind = async (nn) => {
      const rows = await page
        .locator(".setwin .setview__page [data-to]")
        .evaluateAll((els) => els.map((x) => x.dataset.to));
      for (const to of rows) {
        await page.locator(`.setwin [data-to="${to}"]`).click();
        await page.waitForTimeout(700);
        const extra = to === "general/keys" ? { hotkeys: await hotkeyMetrics(page) } : {};
        await shot(page, `12-settings-${nn}-${to.replaceAll("/", "-")}`, extra);
        await behind(nn);
        await page.locator(".setwin .setpage__back").click();
        await page.waitForTimeout(500);
      }
    };
    const up = page.locator(".setwin .setview__up");
    for (const [i, id] of ids.entries()) {
      const nn = String(i + 1).padStart(2, "0");
      if (await up.isVisible()) await up.click();
      await page.locator(`.setview__sec[data-sec="${id}"]`).click();
      await page.waitForTimeout(700);
      await shot(page, `12-settings-${nn}-${id}`);
      if (id === "storage") await storageShift(page);
      await behind(nn);
    }
    if (await up.isVisible()) await up.click();
    await page.locator(".setview__nav input[type=search]").fill("документы и поиск");
    await page.waitForTimeout(500);
    await shot(page, "12-settings-search");
  },
  // 13. «О кристалле»: каждая вкладка (или раскрываемый раздел); ширина документа и левый край до и после
  async "13-base"(page) {
    await open(page, "/ui/base", 1500);
    await page.locator("main h1").first().waitFor();
    const measure = () =>
      page.evaluate(() => {
        const se = document.scrollingElement ?? document.documentElement;
        const main = document.querySelector("main");
        const content = main?.firstElementChild;
        return {
          scrollWidth: se.scrollWidth,
          clientWidth: se.clientWidth,
          scrollHeight: se.scrollHeight,
          clientHeight: se.clientHeight,
          mainLeft: main?.getBoundingClientRect().left ?? null,
          mainClientWidth: main?.clientWidth ?? null,
          mainScrollHeight: main?.scrollHeight ?? null,
          contentLeft: content?.getBoundingClientRect().left ?? null,
          contentWidth: content?.getBoundingClientRect().width ?? null,
        };
      });
    await shot(page, "13-base-overview");
    const tabs = page.locator("main [role=tab]");
    const summaries = page.locator("main details > summary, main .uifold__trigger");
    const useTabs = (await tabs.count()) > 0;
    const toggles = useTabs ? tabs : summaries;
    const n = await toggles.count();
    if (!n) throw new Error("на странице «О кристалле» нет ни вкладок, ни раскрываемых разделов");
    for (let i = 0; i < n; i++) {
      const toggle = toggles.nth(i);
      const label = ((await toggle.textContent()) ?? "").trim();
      const before = await measure();
      await toggle.click();
      await idle(page);
      await page.waitForTimeout(1000);
      const after = await measure();
      layoutShift.push({
        control: useTabs ? "tab" : "details",
        label,
        before,
        after,
        mainLeftShift: (after.mainLeft ?? 0) - (before.mainLeft ?? 0),
        contentLeftShift: (after.contentLeft ?? 0) - (before.contentLeft ?? 0),
        clientWidthChange: after.clientWidth - before.clientWidth,
        horizontalOverflow: after.scrollWidth > after.clientWidth,
      });
      sameWidth(`13-base ${label}`, "mainClientWidth", before.mainClientWidth, after.mainClientWidth);
      sameWidth(`13-base ${label}`, "contentWidth", before.contentWidth, after.contentWidth);
      await shot(page, `13-base-${String(i + 1).padStart(2, "0")}-${useTabs ? "tab" : "details"}`, { label });
    }
  },
  // 14. панель Хранителя
  async "14-keeper-chat"(page) {
    await open(page, "/ui/");
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    await page.locator("#agent-chat-panel .agent-chat").waitFor();
    await idle(page);
    await page.waitForTimeout(1200);
    anchors.keeper = await page.evaluate(() => {
      const r = (sel) => {
        const b = document.querySelector(sel)?.getBoundingClientRect();
        return b && { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
      };
      return {
        panel: r("#agent-chat-panel"),
        main: r("main"),
        bar: r(".bar"),
        status: r(".keeper-status"),
        viewport: { width: innerWidth, height: innerHeight },
        position: getComputedStyle(document.getElementById("agent-chat-panel")).position,
      };
    });
    await shot(page, "14-keeper-chat");
  },
  // 14b. панель Каталиста по состояниям: пусто (первые вопросы), ответ пишется, ошибка, длинный ответ в Markdown
  // с плашками записей, пометками слов и следующими вопросами, список чатов, «Вопросы», нет модели. В CI модели нет,
  // поэтому /chat/* подменяются; остальное — настоящая служба.
  async "14b-catalyst"(page) {
    const json = (body, status = 200) => ({
      status,
      contentType: status === 200 ? "application/json" : "application/problem+json",
      body: JSON.stringify(body),
    });
    const agent = (slot, source) => ({
      slot,
      client: "claude-code",
      model: "claude-opus-5-5",
      effort: "high",
      connected: true,
      available: true,
      pictures: true,
      source,
      reason: null,
    });
    const state = {
      activity: { state: "idle", reason: null },
      enabled: false,
      paused: false,
      independent_review: false,
      agents: [agent("linker", "settings"), agent("reviewer", "keeper")],
    };
    const now = Date.now();
    const at = (h) => new Date(now - h * 3600_000).toISOString();
    const T = (n) => `0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`;
    let threads = [];
    // настоящие записи образца: их карточки читаются у службы
    const hits = await (
      await api.request.get(`${base}/api/v1/search?q=${encodeURIComponent("точка росы")}`)
    ).json();
    const real = hits.items
      .filter((h, i, all) => all.findIndex((x) => x.ref === h.ref) === i)
      .slice(0, 3)
      .map((h) => ({ ref: h.ref, revision: 1, label: h.label ?? h.ref, snippet: "" }));
    if (real.length < 2) throw new Error("образец: мало записей о точке росы");
    const long = {
      id: T(101),
      thread: T(1),
      task: "ask",
      created_at: at(1),
      question: "Что у меня записано о датчиках влажности?",
      answer: [
        "## Что я нашёл",
        "",
        "В кристалле две записи о **датчиках влажности** [1], [2]. Обе описывают подвал корпуса Б.",
        "",
        "- Датчик ставят на высоте 30 см от пола [1].",
        "- Проверку делают раз в месяц [2].",
        "- Связи между записями нет: обе — семя.",
        "",
        "### Что можно сделать",
        "",
        "1. Связать записи: вторая уточняет первую.",
        "2. Добавить источник — паспорт датчика.",
        "",
        "| Запись | Стадия |",
        "|---|---|",
        "| Монтаж датчика влажности | семя |",
        "| Проверка датчиков | семя |",
        "",
        "Выгрузить записи можно так: `amemo export --kind note`.",
      ].join("\n"),
      sources: real.slice(0, 2),
      statistics: null,
      grouping: null,
      followups: ["Как связать эти записи?", "Какие ещё записи о подвале?", "Что такое стадия роста?"],
    };
    const short = {
      ...long,
      id: T(100),
      created_at: at(1.1),
      question: "Привет",
      answer: "Здравствуйте. Что найти в ваших записях?",
      sources: [],
      followups: [],
    };
    // числа кристалла: ссылки, большая очередь проверки — ссылка на неё
    const stats = {
      ...long,
      id: T(103),
      task: "statistics",
      created_at: at(0.8),
      question: "Сколько у меня записей и связей?",
      answer: "Вас ждут 34 вопроса, больше половины — где источник говорит другое. Откройте проверку.",
      sources: [],
      statistics: {
        atoms: 1155,
        objects: 279,
        links: 749,
        review_open: 34,
        pending_proposals: 7,
        review_reasons: { semantic_doubt: 21, edit: 9 },
        review_oldest_days: 34,
      },
      followups: [],
    };
    // ответ о нескольких записях: записи — карточками, текст — только вывод
    const latest = {
      ...long,
      id: T(102),
      created_at: at(0.5),
      question: "Покажи последние записи о точке росы",
      answer: `Нашёл ${real.length} записи [1], [2]${real[2] ? ", [3]" : ""}. Две считают точку росы разными способами.`,
      sources: real,
      followups: ["Чем отличаются эти способы?"],
    };
    let hold = null;
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/agents"),
      (route) => route.fulfill(json(state)),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/starters"),
      (route) => route.fulfill(json({ starters: ["review", "unlinked", "group", "recent", "stats"] })),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/threads/linker"),
      (route) => route.fulfill(json({ threads })),
    );
    // the scene's chats exist only in this mock: the service would answer «no_thread» for their Catalyst requests,
    // a line a person does not meet (their chats are in the service)
    await page.route(
      (url) => url.pathname.includes("/api/v1/catalyst/dialogue/threads/"),
      (route) => route.fulfill(json({ items: [] })),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/conversations/linker"),
      async (route) => {
        if (route.request().method() === "POST") {
          await new Promise((resolve) => {
            hold = resolve;
          });
          return route.fulfill(
            json({ type: "about:blank", title: "x", status: 503, code: "timeout", detail: "timeout" }, 503),
          );
        }
        return route.fulfill(json({ thread: threads[0] ?? null, turns: [short, long, stats, latest] }));
      },
    );
    const panel = page.locator("#agent-chat-panel .agent-chat");
    const openPanel = async () => {
      await open(page, "/ui/");
      if (phone) await openMenu(page);
      await page.locator(".sidebar__keeper").click();
      await panel.waitFor();
      await idle(page);
      await page.waitForTimeout(600);
    };
    await openPanel();
    await panel.locator(".chat-chip").first().waitFor();
    await shot(page, "14b-catalyst-empty", { panel: await box(panel) });
    // ответ пишется: вопрос сразу в переписке, под ним — что Каталист делает
    state.activity = { state: "searching", reason: null };
    const field = panel.getByRole("textbox");
    await field.fill("Что у меня записано о датчиках влажности?");
    await field.press("Enter");
    await panel.locator(".chat-waiting").waitFor();
    await page.waitForTimeout(1800);
    await shot(page, "14b-catalyst-working");
    state.activity = { state: "idle", reason: null };
    hold?.();
    await panel.locator(".chat-error").waitFor();
    await shot(page, "14b-catalyst-error");
    // Только данные сцены. Два файла уйдут по нажатию, третий не помещается.
    await openPanel();
    await panel.locator(".chat-chip").first().waitFor();
    let upload = 0;
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/files"),
      (route) => {
        const image = ++upload === 2;
        return route.fulfill(
          json({
            id: T(500 + upload),
            kind: image ? "image" : "text",
            name: image ? "График.png" : "Замеры.txt",
            type: image ? "image/png" : "text/plain",
            size: 1024,
            pages: image ? 0 : 1,
          }),
        );
      },
    );
    await page.route("**/api/v1/chat/files/*", (route) => route.fulfill({ status: 204 }));
    const graph = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 96;
      const ctx = canvas.getContext("2d");
      const tokens = getComputedStyle(document.documentElement);
      ctx.fillStyle = tokens.getPropertyValue("--surface-secondary");
      ctx.fillRect(0, 0, 160, 96);
      ctx.fillStyle = tokens.getPropertyValue("--focus");
      [22, 38, 28, 54, 46, 70, 61].forEach((h, i) => ctx.fillRect(i * 20 + 12, 84 - h, 14, h));
      return canvas.toDataURL().split(",")[1];
    });
    const png = Buffer.from(graph, "base64");
    const large = Buffer.alloc(20 * 1024 * 1024 + 1);
    await panel.locator(".chat-compose input[type=file]").setInputFiles([
      { name: "Замеры.txt", mimeType: "text/plain", buffer: Buffer.from("12, 15, 11") },
      { name: "График.png", mimeType: "image/png", buffer: png },
      { name: "Архив.txt", mimeType: "text/plain", buffer: large },
    ]);
    await field.fill("Как менялась влажность?");
    await panel.locator(".chat-file img").waitFor();
    const refused = panel.locator('.chat-file[data-error="too_large"]');
    await refused.waitFor();
    await shot(page, "14b-catalyst-files", { phone, chips: await panel.locator(".chat-file").count() });
    await refused.locator("button").click();
    const posted = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/api/v1/chat/conversations/linker"),
    );
    await panel.locator(".field-row__send:not([aria-disabled])").click();
    await posted;
    await panel.locator(".chat-turn--pending .chat-file img").waitFor();
    await shot(page, "14b-catalyst-picture", { phone });
    hold?.();
    await panel.locator(".chat-error").waitFor();
    // сохранённые чаты и длинный ответ
    threads = [
      { id: T(1), title: "Что у меня записано о датчиках влажности?", created_at: at(2), updated_at: at(1) },
      { id: T(2), title: "Как сгруппировать мои недавние записи?", created_at: at(30), updated_at: at(26) },
      { id: T(3), title: "Сколько у меня записей и связей?", created_at: at(200), updated_at: at(190) },
    ];
    await openPanel();
    await panel.locator(".reccard__title").last().waitFor();
    await page.waitForTimeout(800);
    await shot(page, "14b-catalyst-cards", {
      cards: await panel.locator(".reccards").last().locator("li").count(),
    });
    await panel
      .locator(".chat-turn")
      .nth(1)
      .evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(300);
    await shot(page, "14b-catalyst-answer");
    await panel.locator(".chat-log").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(300);
    await shot(page, "14b-catalyst-answer-end", {
      followups: await panel.locator(".chat-chips .chat-chip").count(),
      table: await box(panel.locator(".chat-table").first()),
    });
    const term = panel.locator(".chat-term").first();
    await term.scrollIntoViewIfNeeded();
    await term.click();
    await panel.locator(".chat-termtip").waitFor();
    await shot(page, "14b-catalyst-term", { tip: await box(panel.locator(".chat-termtip")) });
    await page.keyboard.press("Escape");
    if (!phone) {
      const chip = panel.locator(".chat-prose a.chat-ref").first();
      await chip.scrollIntoViewIfNeeded();
      await chip.hover();
      await panel.locator(".chat-refpreview .reccard").waitFor();
      await page.waitForTimeout(500);
      await shot(page, "14b-catalyst-preview", { preview: await box(panel.locator(".chat-refpreview")) });
      await page.mouse.move(0, 0);
    }
    if (!phone) {
      await panel.locator(".chat-turn").last().hover();
      await page.waitForTimeout(300);
      await shot(page, "14b-catalyst-actions", { actions: await box(panel.locator(".chat-actions").last()) });
    }
    const counts = panel.locator(".keeper-counts").first();
    await counts.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "14b-catalyst-stats", { counts: await box(counts) });
    // запрошенный поиск связей: строка над полем, кнопка занята
    const synthetic = JSON.parse(
      readFileSync(join(here, "..", "src", "features", "maintenance", "synthetic.json"), "utf8"),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/maintenance"),
      // проход начат три минуты назад: время в строке — как у настоящего
      (route) =>
        route.fulfill(
          json({
            ...synthetic.running,
            runs: synthetic.running.runs.map((r) => ({
              ...r,
              started_at: new Date(Date.now() - 180_000).toISOString(),
            })),
          }),
        ),
    );
    await page.reload();
    await page.locator(".shell").waitFor();
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    await panel.locator(".chat-passline").waitFor();
    await page.waitForTimeout(600);
    await shot(page, "14b-catalyst-pass", { line: await box(panel.locator(".chat-passline")) });
    await panel.getByRole("button", { name: t("chat.threads") }).click();
    await panel.locator(".chat-threads").waitFor();
    await shot(page, "14b-catalyst-chats");
    await panel.getByRole("button", { name: t("chat.help") }).click();
    await panel.locator(".chat-faq .uifold__trigger").first().click();
    await shot(page, "14b-catalyst-questions");
    // нет модели: одно предложение и кнопка в настройки
    state.agents = state.agents.map((a) => ({
      ...a,
      connected: false,
      available: false,
      client: "",
      model: "",
    }));
    state.activity = { state: "disconnected", reason: null };
    await openPanel();
    await panel.locator(".chat-empty").waitFor();
    await shot(page, "14b-catalyst-disconnected");
  },
  // 15. узкое окно с открытым меню (только на телефоне)
  async "15-phone-menu"(page) {
    await open(page, "/ui/");
    await openMenu(page);
    await shot(page, "15-phone-menu");
  },
  // 16. область авторства — тот же список React Aria, что у кристаллов: в поиске и в подвале колонки
  // (значок справа в строке профиля, список вверх; выбор не «Все» — метка у заголовка библиотеки)
  async "16-author-scope"(page) {
    // the pill in the page, not the side panel's icon button of the same choice
    const pill = () =>
      page
        .locator("main")
        .getByRole("button", { name: new RegExp(t("search.scope")) })
        .first();
    const choose = async (button, name) => {
      await button.click();
      await page.locator(".crymenu").getByRole("option", { name, exact: true }).click();
    };
    // on the map it is one of the filters: a chip of the head
    await open(page, "/ui/?view=map&author=keeper");
    await page.locator(".home__chosen .uifilter__chip").waitFor();
    await mapRests(page);
    await shot(page, "16-scope-map-keeper");
    await open(page, `/ui/search?q=${encodeURIComponent("датчик")}`);
    await pill().waitFor();
    await pill().click();
    const options = await page.locator(".crymenu").getByRole("option").allTextContents();
    await shot(page, "16-scope-search-open", { options, select: await box(pill()) });
    await page.keyboard.press("Escape");
    await choose(pill(), t("search.scope_agents"));
    await idle(page);
    await page.waitForTimeout(600);
    await shot(page, "16-scope-search-agents", { select: await box(pill()) });
    // подвал колонки
    await open(page, "/ui/records");
    if (phone) await openMenu(page);
    const foot = page.getByRole("button", {
      name: `${t("library.whose").replace("{{who}}", t("search.scope_all"))}`,
    });
    await foot.waitFor();
    await foot.click();
    // inside the menu: the records page also holds native options, hidden
    await page.locator(".crymenu").getByRole("option").first().waitFor();
    await page.waitForTimeout(300);
    await shot(page, "16-scope-side-open", {
      button: await box(foot),
      menu: await box(page.locator(".crymenu")),
    });
    await page
      .locator(".crymenu")
      .getByRole("option", { name: t("search.scope_mine"), exact: true })
      .click();
    if (phone) {
      // the choice filters the open list and closes the menu over it
      await idle(page);
      await page.waitForTimeout(400);
      await openMenu(page);
    }
    const mark = page.locator("#sidebar .library__filter");
    await mark.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "16-scope-side-mine", { mark: await box(mark) });
    // свёрнутая колонка: фильтр над профилем, активный — с точкой
    if (!phone) {
      await page.locator(".sidebar__toggle").click();
      await page.locator("#sidebar[data-rail]").waitFor();
      await page.waitForTimeout(400);
      await shot(page, "16-scope-side-rail-mine");
      await page.locator(".sidebar__toggle").click();
      await page.waitForTimeout(400);
    }
    // назад ко «Все»: метка убирается
    await mark.click();
    await page.waitForTimeout(300);
  },
  // 17. Каталист по образцу Orca: «Агент и модель» (провайдер, модель с версией, усилие), «Проверка», провайдеры
  // с аккаунтами строками, поля ключа только после «Добавить аккаунт», память и фоновая работа. В CI клиентов нет,
  // поэтому список провайдеров и моделей подменяется (форма — по контракту AgentProviders/ProviderModels)
  async "17-keeper-accounts"(page) {
    await keeperMocks(page);
    await openKeeper(page);
    const body = page.locator(".setwin .setview__body");
    const overflow = () =>
      body.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    await shot(page, "17-keeper-top", { overflow: await overflow() });
    const claude = page.locator(".kprov").filter({ hasText: "Claude" }).first();
    await claude.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-provider-rows", { overflow: await overflow() });
    // подсказка у кнопки-значка «Удалить аккаунт»
    if (!phone) {
      const remove = claude.getByRole("button", { name: /Удалить аккаунт|Remove the account/ });
      await remove.hover();
      await page.locator(".icontip").waitFor();
      await shot(page, "17-keeper-remove-tip", { tip: await box(page.locator(".icontip")) });
      await page.mouse.move(0, 0);
    }
    await claude.getByRole("button", { name: t("keeper.add_account") }).click();
    await claude.locator(".kprov__add input").first().fill("Рабочий ключ");
    await claude.locator(".kprov__add input[type=password]").fill("sk-ant-review-0000");
    await page.waitForTimeout(300);
    const opened = await overflow();
    await shot(page, "17-keeper-add-key", {
      form: await box(claude.locator(".kprov__add")),
      overflow: opened,
    });
    sameWidth("17-keeper-add-key", "scrollWidth", opened.clientWidth, opened.scrollWidth);
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(400);
    await shot(page, "17-keeper-background", { overflow: await overflow() });
  },
  // 17b. значки провайдеров, открытый выбор провайдера, открытый список моделей (имя, версия, псевдонимы), усилие и
  // модель, которую служба не смогла запустить (выбор остаётся, рядом причина и «Повторить»)
  async "17-keeper-marks"(page) {
    await keeperMocks(page, { failPut: true });
    await openKeeper(page);
    await page.locator(".kprov").first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-provider-marks", {
      marks: await page.locator(".kprov .provmark").evaluateAll((els) =>
        els.map((el) => ({
          provider: el.getAttribute("data-provider"),
          w: el.clientWidth,
          h: el.clientHeight,
        })),
      ),
    });
    const picker = page.getByRole("button", { name: new RegExp(t("keeper.provider")) }).first();
    await picker.scrollIntoViewIfNeeded();
    await picker.click();
    await page.getByRole("option", { name: "Claude" }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-agent-select", { list: await box(page.locator(".agentsel__menu")) });
    await page.getByRole("option", { name: "Claude" }).click();
    const model = page.getByRole("button", { name: new RegExp(t("keeper.model")) }).first();
    await model.click();
    await page.getByRole("option", { name: /Opus 5\.5/ }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-model-list", { list: await box(page.locator(".modelsel__menu")) });
    await page.getByRole("option", { name: /Opus 5\.5/ }).click();
    const failed = page.locator(".keeper-set__fail");
    await failed.waitFor();
    // the pointer is left where the list was: no tooltip over the reason
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-model-failed", {
      chosen: await model.textContent(),
      failure: await box(failed),
    });
  },
  // 17c. усилие: модель сохранена, у неё есть уровни; поле «Усилие» под моделью и открытый список уровней
  async "17-keeper-effort"(page) {
    await keeperMocks(page, { linker: { client: "claude-code", model: "claude-opus-5-5", effort: "high" } });
    await openKeeper(page);
    // the app's select: a button named by its value and label, its levels in an open list
    const effort = page.getByRole("button", { name: new RegExp(`${t("keeper.effort")}$`) }).first();
    await effort.waitFor();
    await effort.scrollIntoViewIfNeeded();
    const value = (await effort.textContent()) ?? "";
    await effort.click();
    await page.getByRole("option").first().waitFor();
    await page.waitForTimeout(300);
    await shot(page, "17-keeper-effort", {
      value,
      options: await page.getByRole("option").allTextContents(),
      row: await box(page.locator(".kcard").first()),
    });
    await page.keyboard.press("Escape");
  },
  // 18. страница приглашения сервера команды (/ui/join): код во фрагменте, имя введено, вход, отказ. Служба образца —
  // не сервер команды, поэтому ответ POST /api/v1/join подменяется (форма ответа — по контракту TeamJoined/Problem)
  async "18-join"(page) {
    const code = "c2VjcmV0LWNvZGUtZm9yLXVpLXJldmlldy0wMTIzNDU2Nzg";
    const joined = {
      token: "amt_review-token-shown-once-0000000000000000000",
      token_id: "01938a4c-0000-7000-8000-000000000001",
      member: {
        uid: "01938a4c-1b2c-7d3e-8f40-5a6b7c8d9e0f",
        name: "Вера Петрова",
        agent: "person:member",
        role: "member",
      },
      crystal: { id: "01938a4c-0000-7000-8000-000000000003", name: "Метеостанция" },
    };
    let answer = "joined";
    const invalid = {
      type: "about:blank",
      title: "The invitation is not valid",
      status: 403,
      code: "invitation_invalid",
    };
    // страница сначала спрашивает предпросмотр: обычное приглашение (не устройства)
    await page.route("**/api/v1/join/preview", (route) =>
      answer === "joined"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              crystal: joined.crystal,
              role: "member",
              device: false,
              expires_at: "2099-12-31T00:00:00Z",
              format: "amem.sync/1",
            }),
          })
        : route.fulfill({
            status: 403,
            contentType: "application/problem+json",
            body: JSON.stringify(invalid),
          }),
    );
    await page.route("**/api/v1/join", (route) =>
      answer === "joined"
        ? route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(joined) })
        : route.fulfill({
            status: 403,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "The invitation is not valid",
              status: 403,
              code: "invitation_invalid",
            }),
          }),
    );
    const openJoin = async () => {
      await page.goto(`${base}/join#${code}`);
      await page.locator(".signin__box .title").waitFor();
    };
    await openJoin();
    // предпросмотр сразу: кристалл, роль, «Открыть в amemo» и «Войти здесь»
    await page.getByRole("button", { name: t("join.here") }).waitFor();
    await shot(page, "18-join-code", {
      url: page.url(),
      codeInUrl: page.url().includes(code),
      openApp: await page.getByRole("link", { name: t("join.open_app") }).getAttribute("href"),
    });
    await page.getByRole("button", { name: t("join.here") }).click();
    const name = page.getByLabel(t("join.name"));
    await name.fill("Вера Петрова");
    await shot(page, "18-join-name");
    await page.getByRole("button", { name: t("join.enter") }).click();
    await page.getByRole("link", { name: t("join.open") }).waitFor();
    await shot(page, "18-join-joined");
    answer = "refused";
    await page.evaluate(() => {
      try {
        localStorage.removeItem("amemo.token");
        sessionStorage.removeItem("amemo.token");
      } catch {
        // без хранилища — ничего
      }
    });
    await openJoin();
    await page.getByRole("alert").waitFor();
    await shot(page, "18-join-refused", { alert: await page.getByRole("alert").textContent() });
    // the server does not answer yet: a grey box after a moment, then no connection and «Повторить»
    let fail = () => {};
    await page.route("**/api/v1/join/preview", async (route) => {
      await new Promise((resolve) => {
        fail = () => resolve(undefined);
      });
      await route.abort();
    });
    await page.goto("about:blank");
    await page.goto(`${base}/join#${code}`);
    await page.waitForFunction(() => {
      const box = document.querySelector(".signin__box--wait");
      return !!box && getComputedStyle(box).opacity === "1";
    });
    await shot(page, "18-join-wait");
    fail();
    await page.getByRole("button", { name: t("region.retry") }).waitFor();
    await shot(page, "18-join-offline");
  },
  // 18b. доступ к облачному кристаллу потерян (ответ 401): экран входа и черновики, оставшиеся в этом браузере
  async "18-signin-drafts"(page) {
    await page.route("**/api/v1/**", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        body: JSON.stringify({ type: "about:blank", title: "Нужен вход", status: 401, code: "unauthorized" }),
      }),
    );
    await page.goto(`${base}/ui/`);
    const drafts = page.getByRole("region", { name: t("signin.drafts") });
    await drafts.waitFor();
    await page.waitForTimeout(600);
    await shot(page, "18-signin-drafts", {
      names: await drafts.locator(".signin__name").allTextContents(),
      box: await box(drafts),
    });
    // the red line under the field of a key that did not work
    await page.getByLabel(t("signin.token")).fill("wrong-key");
    await page.getByRole("button", { name: t("signin.enter"), exact: true }).click();
    await page.getByRole("alert").waitFor();
    await shot(page, "18-signin-wrong");
  },
  // 30. переключатель кристалла: поиск со всеми кристаллами, открытый список, один выбранный кристалл
  async "30-crystal-search"(page) {
    const made = await ensureCrystals(page);
    await open(page, `/ui/search?q=${encodeURIComponent("влажности")}`);
    await crystalSwitcher(page).waitFor();
    await shot(page, "30-crystal-search-all", { made });
    const trigger = await openCrystalMenu(page);
    anchors.crystalMenu = anchor(await box(trigger), await box(page.locator(".crymenu")));
    await shot(page, "30-crystal-search-menu", {
      options: await page.locator(".crymenu [role=option]").allTextContents(),
    });
    await page.locator(".crymenu [role=option]").filter({ hasText: "Obsidian" }).click();
    await idle(page);
    await page.waitForTimeout(600);
    // a choice made with the mouse leaves no focus ring on the trigger
    await shot(page, "30-crystal-search-one", {
      url: page.url(),
      triggerRing: await crystalSwitcher(page).evaluate((el) => {
        const cs = getComputedStyle(el);
        return { outline: cs.outlineStyle, boxShadow: cs.boxShadow };
      }),
    });
  },
  // 31. «Все записи» и главная со всеми кристаллами; выбор помнится между экранами
  async "31-crystal-records-home"(page) {
    await ensureCrystals(page);
    await open(page, "/ui/records");
    await page.locator(".record-filter").waitFor();
    // The title and both tools stay on one line. The chips live below and start out empty.
    const filterRow = await page
      .locator(".record-list > .page-head :is(h1, .record-filter, .record-list__choose)")
      .evaluateAll((els) => {
        if (els.length !== 3) throw new Error("the record list is missing its title or tools");
        const kids = els.map((c) => ({
          name: `${c.tagName.toLowerCase()}.${c.className}`,
          b: c.getBoundingClientRect(),
        }));
        const firstBottom = Math.min(...kids.map((k) => k.b.bottom));
        const below = kids.filter((k) => k.b.top >= firstBottom).map((k) => k.name);
        return { lines: below.length ? 2 : 1, below };
      });
    const filterLines = filterRow.lines;
    await shot(page, "31-crystal-records-all", { filterLines });
    if (!phone && filterLines > 1)
      throw new Error(
        `the records filter row wraps into ${filterLines} lines: ${filterRow.below.join(", ")}`,
      );
    await page.locator(".record-filter").click();
    await page.getByRole("option", { name: t("recordList.kind"), exact: true }).click();
    await page.locator(".record-filter__menu [role=option]").first().waitFor();
    await shot(page, "31-records-filter-kinds");
    await page.keyboard.press("Escape");
    if (!phone) {
      await page.locator(".record-list .rowgrid__open").first().press("Shift+F10");
      await page.getByRole("menuitem", { name: t("recordList.open") }).waitFor();
      await shot(page, "31-records-row-menu");
      await page.keyboard.press("Escape");
    }
    await open(page, "/ui/");
    await page.locator(".thought-suggestions .crysel__btn").waitFor();
    await shot(page, "31-crystal-home-all");
    await openCrystalMenu(page);
    await page.locator(".crymenu [role=option]").filter({ hasText: "Obsidian" }).click();
    await idle(page);
    await page.waitForTimeout(600);
    // where the note goes is chosen in the pill of the field alone: the list has not changed it
    await page.locator("textarea[data-home-input]").fill(lines[0]);
    const target = page.locator(".thought-composer .field-row .crystal-target");
    // the value alone: the hidden select beside it names every crystal
    if ((await target.locator(".crysel__value").textContent())?.includes("Obsidian"))
      throw new Error("кристалл, выбранный в списке, стал местом новой записи");
    await target.getByRole("button").click();
    await page.locator(".crymenu [role=option]").filter({ hasText: "Obsidian" }).click();
    await target.filter({ hasText: "Obsidian" }).waitFor();
    await shot(page, "31-crystal-home-one", {
      target: await box(target),
      cut: await target.locator(".crysel__value").evaluate((el) => el.scrollWidth > el.clientWidth),
    });
    await page.locator("textarea[data-home-input]").fill("");
    await open(page, "/ui/records");
    await shot(page, "31-crystal-records-remembered", {
      switcher: await page.locator(".record-filter__edit").first().textContent(),
    });
  },
  // 31b. «Все записи», когда не всё гладко: ответ ещё идёт; список не отвечает (500); нет службы — это видно по всей
  // программе; имя в 200 букв; человек, который может только читать
  async "31b-records-states"(page) {
    const list = (url) => url.pathname.endsWith("/api/v1/records");
    const retry = page.getByRole("button", { name: t("region.retry"), exact: true });
    await open(page, "/ui/records");
    let answer = () => {};
    const asked = new Promise((resolve) => {
      answer = () => resolve(undefined);
    });
    await page.route(list, async (route) => {
      await asked;
      await route.fulfill(problemJson(500, "internal"));
    });
    await page.reload();
    await page.locator(".record-list .rowgrid__wait").first().waitFor();
    await shot(page, "31b-records-loading");
    answer();
    await retry.first().waitFor();
    await shot(page, "31b-records-error", { text: await page.getByRole("alert").first().textContent() });
    await page.unroute(list);
    await page.route("**/api/v1/**", (route) => route.abort());
    await page.reload();
    await retry.first().waitFor();
    await idle(page);
    await shot(page, "31b-records-offline");
    await page.unroute("**/api/v1/**");
    const words = "Сравнение показаний двух датчиков влажности на мачте метеостанции ";
    const name = words.repeat(4).slice(0, 200);
    await page.route(list, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (body.items[0]) body.items[0].label = name;
      await route.fulfill({ response, json: body });
    });
    await open(page, "/ui/records");
    await page.locator(".record-list .rowgrid").getByText(name).waitFor();
    await shot(page, "31b-records-long-name");
    await page.unroute(list);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/session"),
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), can_write: false } });
      },
    );
    await open(page, "/ui/records");
    await page.locator(".record-list .rowgrid__open").first().waitFor();
    await shot(page, "31b-records-reader");
    // a chosen row: the bar offers only what one who reads may do
    await page.locator(".record-list__choose").click();
    const tick = page.locator(".record-list .rowgrid__chk").nth(1);
    await tick.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await tick.click({ force: true });
    await page.locator(".choicebar").waitFor();
    await shot(page, "31b-records-reader-chosen", { bar: await box(page.locator(".choicebar")) });
  },
  // 31c. служба обновилась, а страница открыта со старой версией: полоса с «Перезагрузить»
  async "31c-update-reload"(page) {
    let asked = 0;
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/updates"),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        // «ready» is asked again in five seconds: the second answer comes from the new version
        const next = asked++ ? { state: "idle", current: "0.1.0a99" } : { state: "ready" };
        await route.fulfill({ response, json: { ...body, latest: null, ...next } });
      },
    );
    await open(page, "/ui/records");
    await page.locator(".updbanner").waitFor();
    await shot(page, "31c-update-reload", { banner: await box(page.locator(".updbanner")) });
  },
  // 32. карта памяти: переключатель рядом с фильтрами
  async "32-crystal-map"(page) {
    await ensureCrystals(page);
    await open(page, "/ui/?view=map", 4500);
    await page.locator(".memory-map").waitFor();
    await shot(page, "32-crystal-map-all");
  },
  // 33. страница записи: свойство «Кристалл»
  async "33-crystal-record"(page) {
    await ensureCrystals(page);
    const ref = await find("Проверить крепление мачты");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.locator(".props .crylabel").waitFor();
    await shot(page, "33-crystal-record");
  },
  // 34. настройки «Кристаллы»: список, подсказка у «Влить», создание в строке, имя занято, подтверждение вливания
  async "34-crystal-settings"(page) {
    await ensureCrystals(page);
    await openStorage(page);
    const list = page.locator(".crylist").first();
    await list.waitFor();
    await page.waitForTimeout(400);
    await shot(page, "34-crystals-list");
    const obsidian = page.locator(".cryrow__item").filter({ hasText: "Obsidian" });
    if (!phone) {
      await obsidian.getByRole("button", { name: t("crystals.merge") }).hover();
      await page.locator(".icontip").waitFor();
      await shot(page, "34-crystals-merge-tip", { tip: await box(page.locator(".icontip")) });
      await page.mouse.move(0, 0);
    }
    await page.getByRole("button", { name: t("crystals.create") }).click();
    // the pointer leaves the row: an open tooltip would take the first Escape for itself
    await page.mouse.move(0, 0);
    const field = page.locator(".cryrow__field");
    await field.fill("Чтение");
    await shot(page, "34-crystals-create");
    await field.fill("obsidian");
    await page.locator(".cryrow__error").waitFor();
    await shot(page, "34-crystals-taken", { error: await box(page.locator(".cryrow__error")) });
    await field.press("Escape");
    await field.waitFor({ state: "detached" });
    await obsidian.getByRole("button", { name: t("crystals.rename") }).click();
    await page.mouse.move(0, 0);
    await page.locator(".cryrow__field").fill("Obsidian · заметки");
    await shot(page, "34-crystals-rename");
    await page.locator(".cryrow__field").press("Escape");
    await page.locator(".cryrow__field").waitFor({ state: "detached" });
    await obsidian.getByRole("button", { name: t("crystals.merge") }).click();
    await page.locator(".crymerge").waitFor();
    await page.waitForTimeout(300);
    await shot(page, "34-crystals-merge-dialog", { dialog: await box(page.locator(".crymerge")) });
    await page.getByRole("button", { name: t("crystals.cancel") }).click();
  },
  // 35. перенос в кристалл: меню «Ещё» записи и окно выбора; полоса выбранных в списке и окно для трёх записей
  async "35-crystal-move"(page) {
    await ensureCrystals(page);
    const ref = await find("Проверить крепление мачты");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("record.more") }).click();
    const item = page.getByRole("menuitem", { name: t("crystals.move_menu") });
    await item.waitFor();
    await rest(item);
    await shot(page, "35-move-menu");
    await item.click();
    await page.locator(".modal").waitFor();
    await page.locator(".uiradio").filter({ hasText: "Obsidian" }).click();
    await page.waitForTimeout(300);
    await shot(page, "35-move-dialog-one", { dialog: await box(page.locator(".modal")) });
    await page.keyboard.press("Escape");
    await open(page, "/ui/records");
    await page.locator(".record-list__choose").click();
    const boxes = page.locator(".record-list .rowgrid__chk");
    await boxes.first().waitFor();
    // флажок — в середину окна: у нижнего края его закрывает строка состояния, а у неё теперь есть кнопки
    for (const i of [1, 2, 3]) {
      await boxes.nth(i).evaluate((el) => el.scrollIntoView({ block: "center" }));
      await boxes.nth(i).click({ force: true });
    }
    const bar = page.locator(".choicebar");
    await bar.waitFor();
    await shot(page, "35-move-selbar", { bar: await box(bar) });
    // на телефоне то, что не вошло в полосу, стоит под «Ещё»
    const more = bar.getByRole("button", { name: t("record.more") });
    if (await more.count()) {
      await more.click();
      await page.getByRole("menu").waitFor();
      await page.waitForTimeout(300);
      await shot(page, "35-move-selbar-more");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "hidden" });
    }
    const deed = bar.getByRole("button", { name: t("recordList.move") });
    if (await deed.isVisible()) await deed.click();
    else {
      await more.click();
      await page.getByRole("menuitem", { name: t("recordList.move") }).click();
    }
    await page.locator(".modal").waitFor();
    await page.locator(".uiradio").filter({ hasText: "Манипулятор" }).click();
    await page.waitForTimeout(300);
    await shot(page, "35-move-dialog-many", { dialog: await box(page.locator(".modal")) });
    await page.keyboard.press("Escape");
  },
  // 36. переезд: выбор приложения и просмотр выгрузок Notion и Evernote по образцам tests/fixtures/notion-export и
  // tests/fixtures/evernote (папки по пути). Только просмотр: кристалл не создаётся.
  async "36-crystal-migration-sources"(page) {
    await ensureCrystals(page);
    await openStorage(page);
    await page.getByRole("button", { name: t("migrate.entry") }).click();
    const apps = page.getByRole("radiogroup", { name: t("migrate.app_label") });
    await apps.waitFor();
    await apps.locator(".uiradio", { hasText: "Notion" }).click();
    await page.waitForTimeout(300);
    await shot(page, "36-migration-choice", { apps: await box(apps) });
    const fixtures = join(here, "..", "..", "tests", "fixtures");
    await page.getByLabel(t("migrate.folder"), { exact: true }).fill(join(fixtures, "notion-export"));
    await page.getByRole("button", { name: t("migrate.folder_next") }).click();
    await page.getByLabel(t("migrate.name")).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "36-migration-preview-notion");
    await page
      .locator(".migr__source")
      .getByRole("button", { name: t("migrate.change") })
      .click();
    await apps.locator(".uiradio", { hasText: "Evernote" }).click();
    await page.getByLabel(t("migrate.folder"), { exact: true }).fill(join(fixtures, "evernote"));
    await page.getByRole("button", { name: t("migrate.folder_next") }).click();
    await page.getByLabel(t("migrate.name")).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "36-migration-preview-evernote");
    await page.locator(".migr__back").click();
    await page.locator(".migr").waitFor({ state: "detached" });
  },
  // 36. переезд из Obsidian (образец tests/fixtures/obsidian-vault): источник, пустая папка, просмотр, имя занято,
  // перенос, итог и непринятые заметки. Последняя сцена: она добавляет кристалл «Заметки Obsidian».
  async "36-crystal-migration"(page) {
    await ensureCrystals(page);
    await openStorage(page);
    await page.getByRole("button", { name: t("migrate.entry") }).click();
    await page.locator(".migr").waitFor();
    await page.waitForTimeout(300);
    await shot(page, "36-migration-source");
    const path = page.getByLabel(t("migrate.folder"), { exact: true });
    await page.getByRole("button", { name: t("migrate.folder_next") }).click();
    await page.locator(".migr .fielderr").waitFor();
    await shot(page, "36-migration-no-folder");
    await path.fill("/tmp/sample/state");
    await page.getByRole("button", { name: t("migrate.folder_next") }).click();
    await page.locator(".migr__empty").waitFor();
    await shot(page, "36-migration-empty");
    // a folder without notes offers only «Выбрать другую папку»; another failure keeps «Изменить»
    await page
      .getByRole("button", { name: new RegExp(`^(${t("migrate.other_folder")}|${t("migrate.change")})$`) })
      .click();
    await path.fill(join(here, "..", "..", "tests", "fixtures", "obsidian-vault"));
    await page.getByRole("button", { name: t("migrate.folder_next") }).click();
    const name = page.getByLabel(t("migrate.name"));
    await name.waitFor();
    await page.waitForTimeout(300);
    const foot = page.locator(".migr__foot");
    await shot(page, "36-migration-preview", { foot: await box(foot) });
    const details = page.getByRole("button", { name: t("migrate.details") });
    await details.click();
    await page.waitForTimeout(300);
    // the foot stays over the open list
    await shot(page, "36-migration-details", { foot: await box(foot) });
    await details.click();
    await name.fill("obsidian");
    await foot.locator("button[type=submit]").click();
    await page.locator(".migr .fielderr").waitFor();
    await shot(page, "36-migration-name-taken");
    await name.fill("Заметки Obsidian");
    await foot.locator("button[type=submit]").click();
    await page.locator(".migr__bar, .migr__done").first().waitFor();
    await shot(page, "36-migration-running");
    await page.locator(".migr__done").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(400);
    await shot(page, "36-migration-result");
    const rejected = page.locator(".migr .settings__row--page");
    if (await rejected.count()) {
      await rejected.click();
      await page.locator(".migr__rejected").waitFor();
      await shot(page, "36-migration-rejected");
    }
  },
  // 37. кнопка «Запомнить» в шапке: на «Все записи» и поверх открытых настроек (на главной её заменяет кнопка поля)
  async "37-capture-button"(page) {
    await open(page, "/ui/records");
    const write = page.locator(".bar .bar__write");
    await write.waitFor();
    await shot(page, "37-capture-button-records", { button: await box(write) });
    await openSettings(page);
    await shot(page, "37-capture-button-settings", {
      button: await box(write),
      visible: await write.isVisible(),
    });
  },
  // 38. Подпись текущей версии в свойствах и внизу записи, включая фактическую модель и усилие.
  async "38-author-mark"(page) {
    const ref = await find("Проверить крепление мачты");
    const credit = { writer: "model:keeper", role: "catalyst", observed_model: "Astra 6.3", effort: "xhigh" };
    await page.route(
      (url) =>
        url.pathname.endsWith(`/api/v1/records/${encodeURIComponent(ref)}`) &&
        !url.searchParams.has("revision"),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, agent: "model:claude-code", credit } });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}`, 2500);
    const signature = "Каталист · Astra 6.3 XHigh";
    const mark = page.locator(".props").getByText(signature, { exact: true });
    const foot = page.locator(".foot").getByText(signature);
    await mark.waitFor();
    await foot.waitFor();
    if (await page.locator(".props .provmark--inline, .foot .provmark--inline").count()) {
      throw new Error("Подпись версии раскрывает провайдера");
    }
    await shot(page, "38-author-mark", {
      mark: await box(mark),
      foot: await box(foot),
    });
  },
  // 41. очередь проверки владельца в сотни пунктов (tools/seed_review_queue.py): группы по причине, совет Каталиста,
  // «Принять уверенные» со списком и отменой, настройки Каталиста со служебной памятью и заметкой не по правилам
  async "41-review-queue"(page) {
    await open(page, "/ui/review", 2000);
    const head = page.locator(".qhead--reason").first();
    await head.waitFor();
    await shot(page, "41-review-by-reason", {
      head: await box(head),
      bar: await box(page.locator(".rbatchbar")),
      groups: await page.locator(".qhead--reason").count(),
    });
    const advised = page.locator('.qrow:has(.recchip[data-sure="true"])').first();
    await advised.click();
    await page.locator(".recpanel").waitFor();
    await shot(page, "41-review-advice", { chip: await box(page.locator(".qrow .recchip").first()) });
    // на телефоне открытый пункт закрывает список: групповое действие — со списка
    await open(page, "/ui/review", 1500);
    await page.locator(".rbatchbtn").first().click();
    const dialog = page.locator(".rbatch");
    await dialog.locator(".rbatch__list li").first().waitFor();
    await shot(page, "41-review-batch-confirm", {
      dialog: await box(dialog),
      listed: await dialog.locator(".rbatch__list li").count(),
    });
    await dialog.locator(".modal__foot .pillbtn").click();
    const done = page.locator(".rbatch-done");
    await done.waitFor();
    await page.waitForTimeout(800);
    await shot(page, "41-review-batch-undo", { done: await box(done) });
    await done.locator(".pillbtn").click();
    await page.waitForTimeout(800);
  },
  async "41-catalyst-settings"(page) {
    await keeperMocks(page);
    await openKeeper(page);
    const memory = page.locator(".kmem").first();
    await memory.waitFor();
    await memory.scrollIntoViewIfNeeded();
    await memory.locator(".uifold__trigger").first().click();
    await shot(page, "41-catalyst-settings", { memory: await box(memory) });
  },
  // 45. Каталист контуром (демо /ui/lab/crystal): выбранное состояние в 160, 128, 32, 20 и 16 px, сетка всех
  // состояний в 128, 32, 20 и 16 px (неподвижный кадр на t = 0,6 с) и полоса из шести кадров движения каждого
  // состояния (?strip=1)
  async "45-crystal"(page) {
    await crystalScene(page);
  },
  // 70. кристалл Каталиста в настоящем приложении: каждое состояние от своего источника (стадия хранителя, задания
  // Каталиста, диктовка, нет подключения), большой кристалл пустого чата и «не подключён», знак в шапке панели и
  // в строке состояния. Неподвижный кадр (amemo.effects.still); без WebGL — упрощённый вид, стекло снимает сцена 45
  async "70-crystal-states"(page) {
    await crystalStates(page);
  },
  // 40–46. командный кристалл. Служба образца — не участник команды: ответы маршрутов подключённого кристалла
  // подменяются (форма — по контракту: CrystalRemote, RemotePreview, CrystalSyncPlan, SyncRecordState,
  // PublishPreview, ReviewItemView, Team*)
  async "40-team-connect"(page) {
    await fakeTeam(page, { states: [] });
    await openStorage(page);
    await shot(page, "40-team-entry");
    await page.getByRole("button", { name: t("team.connect"), exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("team.connect_title") });
    await dialog.waitFor();
    await shot(page, "40-team-connect-empty");
    // одно поле «Ссылка»: вставленная ссылка проверяется сразу; http — отказ без запроса
    await dialog
      .getByLabel(t("team.link"))
      .fill("http://team.example.org/join#m3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9");
    await dialog.getByRole("alert").waitFor();
    await shot(page, "40-team-connect-not-https", { alert: await dialog.getByRole("alert").textContent() });
    await dialog
      .getByLabel(t("team.link"))
      .fill("https://team.example.org/join#m3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9");
    await dialog.getByLabel(t("team.name")).waitFor();
    await shot(page, "40-team-connect-seen");
    await dialog.getByLabel(t("team.name")).fill("Анна Новикова");
    await dialog.getByText(t("team.everywhere")).waitFor();
    await shot(page, "40-team-connect-everywhere");
    await dialog.getByRole("button", { name: t("team.connect_do"), exact: true }).click();
    // the window has another title from here on: «Кристалл «…» подключён»
    await page.getByRole("dialog").locator(".teamdlg__progress").waitFor();
    await shot(page, "40-team-connect-receiving");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: t("team.open_crystal") })
      .waitFor();
    await shot(page, "40-team-connect-received");
  },
  // 40. куда ещё ведёт ссылка: второй компьютер, сервер, созданный заново, прерванное подключение, кристалл, который
  // уже здесь, страница кристалла
  async "40-team-connect-ways"(page) {
    await fakeTeam(page, { states: [] });
    const crystal = { id: teamId(20), name: "Метеостанция" };
    let more = {};
    await page.route("**/api/v1/remotes/preview", (route) =>
      json(route, {
        url: TEAM_URL,
        crystal,
        role: "member",
        label: crystal.name,
        device: false,
        expires_at: "2026-12-21T10:00:00Z",
        name: "meteo",
        connected: false,
        detached: false,
        ...more,
      }),
    );
    await page.route("**/api/v1/remotes", (route) =>
      json(route, { type: "about:blank", title: "x", status: 409, code: "connect_unfinished" }, 409),
    );
    await page.route("**/api/v1/remotes/pair", (route) =>
      json(route, {
        name: "Анна",
        crystals: [
          { crystal: teamId(20), name: "Метеостанция", state: "connected" },
          { crystal: teamId(21), name: "Кухня", state: "waits" },
        ],
      }),
    );
    await page.route("**/api/v1/about/look", (route) =>
      json(route, {
        crystal,
        about: "Замеры и приборы станции на крыше.",
        topics: ["ветер", "влажность воздуха"],
        records: 410,
        link: `${TEAM_URL}/about#abc`,
        features: ["ask"],
      }),
    );
    await openStorage(page);
    const dialog = page.getByRole("dialog", { name: t("team.connect_title") });
    const press = (key) => dialog.getByRole("button", { name: t(key), exact: true });
    const follow = async (link) => {
      await page.getByRole("button", { name: t("team.connect"), exact: true }).click();
      await dialog.getByLabel(t("team.link")).fill(link);
    };
    const leave = async () => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    };
    const second = { v: 1, uid: "u", name: "Анна", crystals: [{}, {}] };
    await follow(`amemo-add:${Buffer.from(JSON.stringify(second)).toString("base64url")}`);
    await dialog.getByText(t("team.pair.found", { name: "Анна", count: 2 })).waitFor();
    await shot(page, "40-team-connect-pair");
    await press("team.connect_do").click();
    await dialog.getByText(t("team.pair.waits", { crystal: "Кухня" })).waitFor();
    await shot(page, "40-team-connect-pair-rows");
    await leave();
    const invite = `${TEAM_URL}/join#m3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9`;
    more = {
      rebuilt: { crystal: teamId(3), name: "Метеостанция", url: TEAM_URL, by: "address", matched: 27 },
    };
    await follow(invite);
    await dialog.getByRole("radiogroup").waitFor();
    await shot(page, "40-team-connect-rebuilt");
    await leave();
    more = {};
    await follow(invite);
    await dialog.getByLabel(t("team.name")).waitFor();
    await press("team.connect_do").click();
    await press("team.error.finish").waitFor();
    await shot(page, "40-team-connect-unfinished");
    await leave();
    more = { connected: true };
    await follow(invite);
    await press("team.open").waitFor();
    await shot(page, "40-team-connect-already");
    await leave();
    await follow(`${TEAM_URL}/about#abc`);
    await dialog.getByText("Замеры и приборы станции на крыше.").waitFor();
    await shot(page, "40-team-connect-page");
  },
  // 89. ссылка со страницы приглашения (#open=): до «Продолжить» запросов нет, видно только имя сервера
  async "89-connect"(page) {
    await fakeTeam(page, { states: [] });
    const link = "https://team.example.org/join#m3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9";
    let asked = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/remotes/preview")) asked++;
    });
    await open(page, `/ui/#open=${encodeURIComponent(link)}`);
    const dialog = page.getByRole("dialog", { name: t("team.connect_title") });
    await dialog.getByRole("button", { name: t("team.go_on") }).waitFor();
    await shot(page, "89-connect-offered", { asked, hashLeft: page.url().includes("#open=") });
    await dialog.getByRole("button", { name: t("team.go_on") }).click();
    await dialog.getByLabel(t("team.name")).waitFor();
    await shot(page, "89-connect-seen", { asked });
  },
  async "41-team-states"(page) {
    await fakeTeam(page, { states: STATES });
    await openStorage(page);
    await page.locator("[data-team-crystal]").first().waitFor();
    await shot(page, "41-team-list", {
      rows: await page.locator("[data-team-crystal]").count(),
      states: await page
        .locator(".teamstate")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-state"))),
    });
    if (!phone) {
      await page.locator("[data-team-crystal] .teamstate").nth(2).hover();
      await page.locator(".icontip").waitFor();
      await shot(page, "41-team-list-tip", { tip: await page.locator(".icontip").textContent() });
    }
    await page
      .locator("[data-team-crystal]")
      .first()
      .getByRole("button", { name: /Действия с кристаллом/ })
      .click();
    await page.getByRole("menuitem").first().waitFor();
    await shot(page, "41-team-menu");
    await page.keyboard.press("Escape");
    // G15: every connected row opens its crystal on the server
    const serverLinks = await page.getByRole("link", { name: t("team.open_server") }).count();
    if (serverLinks !== (await page.locator("[data-team-crystal]").count()))
      throw new Error(`«${t("team.open_server")}» is missing on some team rows: ${serverLinks}`);
    // G18: the crystal switcher marks each team crystal with the same state icon
    await page.keyboard.press("Escape");
    await open(page, "/ui/");
    await page.locator(".thought-suggestions .crysel__btn").waitFor();
    await openCrystalMenu(page);
    const states = await page
      .locator(".crymenu .crysel__state")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-state")));
    if (states.length !== STATES.length) throw new Error(`missing crystal states in the switcher: ${states}`);
    await shot(page, "41-team-switcher", { states });
  },
  async "42-team-leave"(page) {
    await fakeTeam(page, { states: [{ state: "pending", unsent: 3 }] });
    await page.route(
      (u) => /\/api\/v1\/crystals\/[^/]+\/sync$/.test(u.pathname),
      (route) => json(route, { name: "team", state: "pending" }),
    );
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: /Действия с кристаллом/ }).click();
    await page.getByRole("menuitem", { name: t("team.sync_off") }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(t("team.off_removed")).waitFor();
    await shot(page, "42-team-off-confirm");
    // the server took none of them
    await dialog.getByRole("button", { name: t("team.off_send") }).click();
    await dialog.getByRole("alert").waitFor();
    await shot(page, "42-team-off-not-sent");
    await dialog.getByRole("button", { name: t("team.cancel") }).click();
    await row.getByRole("button", { name: /Действия с кристаллом/ }).click();
    // own records go home first: a question of its own, then the one of disconnecting
    await page.getByRole("menuitem", { name: t("team.disconnect"), exact: true }).click();
    await dialog.getByText(t("team.off_removed")).waitFor();
    await shot(page, "42-team-home-first");
    await dialog.getByRole("button", { name: t("team.home_stay") }).click();
    await dialog.getByText(t("team.disconnect_own")).waitFor();
    await shot(page, "42-team-disconnect-confirm");
  },
  async "43-team-records"(page) {
    const ref = await find("Проверить крепление мачты");
    const other = await find("Погрешность влажности В-2");
    for (const [state, extra] of [
      ["rejected", {}],
      ["unsent", {}],
      ["diverged", {}],
      ["lost", {}],
      ["offline", { link: "offline" }],
    ]) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const rec = state === "offline" ? [] : [{ ref, state }];
      await fakeTeam(page, {
        states: [{ state: extra.link ?? "in_sync" }],
        records: rec,
        teamRefs: [ref, other],
      });
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
      await page.locator(".recsync").waitFor();
      await shot(page, `43-team-record-${state}`);
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await fakeTeam(page, {
      states: [{ state: "in_sync" }],
      records: [
        { ref, state: "rejected" },
        { ref: other, state: "unsent" },
      ],
      teamRefs: [ref, other],
    });
    await open(page, "/ui/records");
    await page.locator(".record-list .rowgrid__open").first().waitFor();
    const rows = await page.locator(".record-list .rowgrid__open").count();
    await shot(page, "43-team-records-list", { rows });
    // a value filled in on a record of a cloud crystal that takes no values: the line says who sees it. Nothing goes
    // to the service
    const sensor = await find("Датчик влажности В-2");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await fakeTeam(page, { states: [{ state: "in_sync", role: "member" }], teamRefs: [sensor] });
    await kindsMock(page, teamId(0), ["decision", "deviation", "question", "note"]);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/submit"),
      (route) => route.abort(),
    );
    await open(page, `/ui/atom/${encodeURIComponent(sensor)}?view=human`);
    await page
      .locator(".props-view")
      .getByRole("button", { name: t("card.need"), exact: true })
      .first()
      .click();
    const value = page.locator(".fillform input");
    await value.fill("-40");
    await value.press("Enter");
    const line = page.locator(".undo");
    await line.getByText(t("session.saved_own"), { exact: true }).waitFor();
    await shot(page, "43-team-record-value", { line: await box(line) });
    await line.getByRole("button", { name: t("write.undo") }).click();
    await line.waitFor({ state: "hidden" });
  },
  async "44-team-publish"(page) {
    const ref = await find("Погрешность влажности В-2");
    await fakeTeam(page, { states: [{ state: "in_sync" }], publish: true });
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("record.more") }).click();
    await page.getByRole("menuitem", { name: t("team.publish.menu") }).click();
    const dialog = page.getByRole("dialog", { name: t("team.publish.title") });
    const linked = dialog.getByRole("radio", { name: t("team.publish.with_few", { count: 2 }) });
    await linked.waitFor();
    await shot(page, "44-team-publish-chain");
    await dialog.getByRole("radio", { name: t("team.publish.hand") }).click({ force: true });
    const asked = page.waitForResponse((r) => r.url().endsWith("/publish/preview"));
    await dialog.locator(".teampub__pick").first().click();
    await asked;
    await dialog.getByText(t("team.publish.missing_one", { count: 1 })).waitFor();
    await shot(page, "44-team-publish-hand");
    // no answer about the choice: said, with «Повторить»
    await page.route(
      (u) => u.pathname.endsWith("/publish/preview"),
      (route) => route.fulfill(problemJson(503, "unreachable")),
      { times: 1 },
    );
    await dialog.locator(".teampub__pick").nth(1).click();
    await dialog.getByRole("alert").waitFor();
    await shot(page, "44-team-publish-hand-failed");
    await linked.click({ force: true });
    await dialog.getByRole("button", { name: `${t("team.publish.do")}…` }).click();
    await dialog.locator(".teamdlg__confirm").waitFor();
    await shot(page, "44-team-publish-confirm");
  },
  // 52. «Вести свою версию» записи облачного кристалла (replaces «Сделать личную копию»): пункт меню «Ещё», затем
  // открытая своя версия; ответ подменён ссылкой на настоящую запись образца
  async "52-versions-own"(page) {
    const ref = await find("Проверить крепление мачты");
    const copy = await find("Погрешность влажности В-2");
    await fakeTeam(page, { states: [{ state: "in_sync", role: "reader" }], teamRefs: [ref] });
    await fakeVersions(page, ref, {
      record: () => ({
        total: 1,
        other: null,
        dot: false,
        can: { update: false, merge: false, keep: false, send: false, own: true, compare: false },
        send_off: "reader",
      }),
    });
    await page.route(
      (url) => url.pathname.endsWith("/versions/own"),
      (route) =>
        json(route, {
          ref: copy,
          created: true,
          revision: 1,
          revision_id: VREV(31),
          changeset_id: null,
          answer: null,
          status: "verified",
        }),
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("record.more") }).click();
    const item = page.getByRole("menuitem", { name: t("version.menu_own") });
    await item.waitFor();
    await rest(item);
    await shot(page, "52-versions-own-menu");
    await item.click();
    await page.waitForURL((url) => url.pathname.includes(copy.slice(4)));
    // the own record opens with its editor
    await page.locator(".title--edit").first().waitFor();
    await page.waitForTimeout(400);
    await shot(page, "52-versions-own-open");
  },
  // 112. who edits (net-7): «Анна правит» on a cloud record, from the stream of the tab; the pencil, «Вместе» and
  // «Своя версия»
  async "112-live-strip"(page) {
    const ref = await find("Проверить крепление мачты");
    await fakeTeam(page, { states: [{ state: "in_sync", role: "member" }], teamRefs: [ref] });
    await fakeVersions(page, ref, {
      crystal: { id: teamId(0), name: NAMES[0] },
      record: () => ({
        total: 1,
        other: null,
        dot: false,
        can: { update: false, merge: false, keep: false, send: false, own: true, compare: false },
      }),
    });
    const record = ref.replace(/^atm:/, "");
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/live"),
      (route) => {
        if (route.request().method() !== "GET") return route.fulfill({ status: 204 });
        const crystals = new URL(route.request().url()).searchParams.getAll("crystal");
        const since = new Date(Date.now() - 4 * 60_000).toISOString();
        const people = [{ uid: "u-anna", name: "Анна Смирнова", since }];
        const events = [
          ["tab", { tab: "t1" }],
          ...crystals.map((crystal) => [
            "hello",
            {
              crystal,
              live: true,
              open: true,
              features: ["together"],
              you: { uid: "u-me", name: "Я" },
              editing: [{ record, people }],
            },
          ]),
        ];
        const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
        return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    const strip = page.locator(".livestrip").first();
    await strip.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "112-live-strip", { strip: await box(strip) });
  },
  // 113. the shared text (net-16): Борис asks, «Вместе», the room opens with his name in the line above the editor
  async "113-together"(page) {
    const { strip } = await sharedRoom(page);
    await shot(page, "113-together", { strip: await box(strip) });
  },
  // 114. «Не вошло: 1» · «Показать»: the value in the room, marked, and under it the one of a revision saved outside
  async "114-left-out"(page) {
    const value = { ru: "Проверить растяжки мачты" };
    const { strip } = await sharedRoom(page, {
      left: [{ field: "label", revision: 7, by: "u-vera", name: "Вера", value }],
    });
    await strip.getByRole("button", { name: t("live.show") }).click();
    await page.waitForTimeout(200);
    await shot(page, "114-left-out", { strip: await box(strip) });
  },
  // 115. «Доступ закрыт, текст у вас» · «Сохранить своей версией» · ⋯, no «Записать»: the next letter is refused (the
  // token revoked), the text stays on the screen
  async "115-access-ended"(page) {
    const { strip } = await sharedRoom(page, { revoked: true });
    await page.locator(".cm-content").first().click();
    await page.keyboard.type(" и ещё");
    await strip.getByText(t("live.closed")).waitFor();
    await page.waitForTimeout(200);
    await shot(page, "115-access-ended", { strip: await box(strip) });
  },
  // 116. a text typed over a stored record: the editor with its one button, the text in its place at once after the
  // pencil, then what is said of a text that waits: on its page, over the versions, in «Черновики» and in the lines
  // for one who is elsewhere. Nothing goes to the service
  async "116-typed-text"(page) {
    const ref = await find("Проверить крепление мачты");
    const at = (view) => `/ui/atom/${encodeURIComponent(ref)}?view=${view}`;
    const lay = await typedText(page, ref, true);
    const line = page.locator(".sessline");
    for (const [name, view, now, word] of [
      ["old", "human", null, "save"],
      ["refused", "human", { state: "refused", why: t("session.why.source") }, "fix"],
      ["changed", "human", { state: "apart" }, "compare"],
      ["failed", "human", { state: "ended" }, "again"],
      ["versions", "versions", { state: "apart" }, "compare"],
    ]) {
      if (view === "versions")
        await fakeVersions(page, ref, { record: stripVersions("apart_same"), graph: "one" });
      await lay(now);
      await open(page, at(view), 600);
      await line.getByRole("button", { name: t(`session.${word}`), exact: true }).waitFor();
      await shot(page, `116-typed-${name}`, { line: await box(line), text: await line.textContent() });
    }
    // the text taken back by «Отменить» lies there beside the one that waits
    await lay({ state: "refused", why: t("session.why.source") });
    await open(page, "/ui/drafts", 600);
    const rows = page.locator(".drafts .rowgrid__row");
    await rows.nth(1).waitFor();
    await shot(page, "116-typed-drafts", { rows: await rows.allTextContents() });
    // the row itself opens the text; what else can be done with it stands under ⋯
    await rows
      .first()
      .getByRole("button", { name: t("record.more"), exact: true })
      .click();
    await page.getByRole("menuitem", { name: t("session.copy") }).waitFor();
    await shot(page, "116-typed-drafts-menu");
    // a window was closed over the text, and the service did not take it: the red line leads to its record
    const issues = [{ code: "source_unresolved", severity: "violation", message: "", ref: "@a", path: "" }];
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/submit"),
      (route) => json(route, { title: "refused", status: 422, code: "check_rejected", issues }, 422),
    );
    await lay({ state: "ended" });
    await open(page, "/ui/records", 600);
    await page.locator(".undo-failed").waitFor();
    await shot(page, "116-typed-lost", { text: await page.locator(".undo-failed").textContent() });
    // the first start after 0.1.0a19
    await lay(null);
    await page.evaluate(() => localStorage.removeItem("amemo.session.found"));
    await open(page, "/ui/records", 600);
    await page.getByText(t("session.found", { n: 1 })).waitFor();
    await shot(page, "116-typed-found");
  },
  // 117. the same over a record of a cloud crystal: the text waits for a press before others see it, for the server,
  // or goes into a record of one's own where one may not write any more
  async "117-typed-cloud"(page) {
    const ref = await find("Проверить крепление мачты");
    const lay = await typedText(page, ref);
    const line = page.locator(".sessline");
    // what goes out meets the own service, which has no connection to the server of the crystal
    const away = { type: "about:blank", title: "x", status: 409, code: "needs_connection" };
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/submit"),
      (route) => json(route, away, 409),
    );
    for (const [name, link, now, word] of [
      ["held", "in_sync", { state: "held" }, "send"],
      ["offline", "offline", { state: "ended" }, "again"],
      ["closed", "revoked", { state: "held" }, "own"],
    ]) {
      await fakeTeam(page, { states: [{ state: link }], teamRefs: [ref] });
      await lay({ ...now, crystal: teamId(0) }); // typed there, not before it was published
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 600);
      await line.getByRole("button", { name: t(`session.${word}`), exact: true }).waitFor();
      await shot(page, `117-typed-${name}`, { line: await box(line), text: await line.textContent() });
    }
  },
  // 53. audit «cloud»: «не принято: N» on the row, «Переименовать» in its menu with the inline field, the status bar
  // before the first exchange, and a refused move: «Не перенесено: нет связи · Повторить»
  async "53-cloud-actions"(page) {
    const ref = await find("Проверить крепление мачты");
    await fakeTeam(page, { states: [{ state: "in_sync", rejected: 2 }, { state: "waiting" }] });
    await openStorage(page);
    await page.locator(".teamrow__rejected").first().waitFor();
    await shot(page, "53-cloud-rejected", {
      rejected: await page.locator(".teamrow__rejected").first().textContent(),
    });
    await page
      .locator("[data-team-crystal]")
      .first()
      .getByRole("button", { name: /Действия с кристаллом/ })
      .click();
    const rename = page.getByRole("menuitem", { name: t("crystals.rename") });
    await rename.waitFor();
    await shot(page, "53-cloud-menu");
    await rename.click();
    await page.locator(".cryrow__field").waitFor();
    await shot(page, "53-cloud-rename");
    await page.keyboard.press("Escape");
    await page.route(
      (url) => url.pathname.endsWith("/folder"),
      (route) =>
        json(
          route,
          { type: "about:blank", title: "x", status: 409, code: "needs_connection", detail: "no connection" },
          409,
        ),
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("record.more") }).click();
    await page.getByRole("menuitem", { name: t("folders.move_to") }).click();
    await page.locator(".uiradio").first().click();
    await page
      .locator(".modal")
      .getByRole("button", { name: t("folders.move_to") })
      .click();
    await page.locator(".undo-failed").waitFor();
    await shot(page, "53-cloud-move-refused", { text: await page.locator(".undo-failed").textContent() });
  },
  // 45. a diverged record of the exchange: «Сравнить» opens the screen «Версии» (the old history path while the
  // service answers 501 for versions)
  async "45-team-divergence"(page) {
    const ref = await find("Проверить крепление мачты");
    await fakeTeam(page, {
      states: [{ state: "in_sync" }],
      records: [{ ref, state: "diverged", item: DIVERGE_ITEM }],
      teamRefs: [ref],
      diverge: ref,
    });
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("team.record.compare") }).click();
    await page.locator(".versions").waitFor();
    await page.waitForTimeout(600);
    await shot(page, "45-team-divergence-versions");
  },
  // 60. the strip of a record in every state that asks something, then the line after «Оставить мою»
  async "60-versions-strip"(page) {
    const ref = await find("Проверить крепление мачты");
    const st = { record: stripVersions("newer") };
    await fakeVersions(page, ref, st);
    const states = [
      ["newer", {}],
      ["apart_clean", {}],
      ["apart_same", {}],
      ["mine_newer", {}],
      ["suggested_other", {}],
      ["suggested_mine", { who: { name: null, others: false } }],
      ["retired", { status: "superseded", into: { ref, label: "Проверить крепление мачты" } }],
      ["unknown", {}],
      ["mine_newer", { connection: "offline" }],
    ];
    for (const [state, over] of states) {
      st.record = stripVersions(state, over);
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 600);
      await page.locator(".vstrip").waitFor();
      await shot(page, `60-versions-strip-${state}${over.connection ? "-offline" : ""}`);
    }
    st.record = stripVersions("newer");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 600);
    await page
      .locator(".vstrip")
      .getByRole("button", { name: t("versions.strip.keep") })
      .click();
    await page.locator(".vstrip__done").waitFor();
    await shot(page, "60-versions-strip-kept");
    st.fail = "needs_connection";
    st.record = stripVersions("newer");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 600);
    await page
      .locator(".vstrip")
      .getByRole("button", { name: t("versions.strip.update") })
      .click();
    await page.locator(".vstrip [role=alert]").waitFor();
    await shot(page, "60-versions-strip-error");
  },
  // 61. the screen «Версии»: one line, a fork, a merge, three branches, a folded run, two servers
  async "61-versions-graph"(page) {
    const ref = await find("Проверить крепление мачты");
    const st = { record: stripVersions("apart_same"), graph: "one" };
    await fakeVersions(page, ref, st);
    for (const kind of ["one", "fork", "merge", "three", "folded", "servers"]) {
      st.graph = kind;
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions`, 600);
      await page.locator(".vlist .vrow").first().waitFor();
      await shot(page, `61-versions-graph-${kind}`);
    }
    // «ещё N» opens the folded run in place
    st.graph = "folded";
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions`, 600);
    await page.locator(".vrow--fold").first().click();
    await page.waitForTimeout(300);
    await shot(page, "61-versions-graph-folded-open");
  },
  // 62. the difference of a dot (on a phone the second step), the same text, a failed comparison
  async "62-versions-compare"(page) {
    const ref = await find("Проверить крепление мачты");
    const st = { record: stripVersions("apart_same"), graph: "fork" };
    await fakeVersions(page, ref, st);
    const at = (id) => `/ui/atom/${encodeURIComponent(ref)}?view=versions&at=${id}`;
    await open(page, at(VREV(13)), 600);
    await page.locator(".vpane .diff").waitFor();
    await shot(page, "62-versions-compare");
    await page
      .locator(".diff__fold")
      .first()
      .click()
      .catch(() => {});
    await shot(page, "62-versions-compare-unfolded");
    st.same = true;
    await open(page, at(VREV(2)), 600);
    await page.locator(".vpane__h").waitFor();
    await shot(page, "62-versions-compare-same");
    st.same = false;
    st.compareFails = true;
    await open(page, at(VREV(12)), 600);
    await page.locator(".vpane .region-state, .vpane [role=alert]").first().waitFor();
    await shot(page, "62-versions-compare-error");
  },
  // 63. the merge step in the same pane: places to choose, then all chosen
  async "63-versions-merge"(page) {
    const ref = await find("Проверить крепление мачты");
    await fakeVersions(page, ref, { record: stripVersions("apart_same"), graph: "fork" });
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions&at=${VREV(13)}&step=merge`, 600);
    const step = page.locator(".vmerge");
    await step.waitFor();
    await shot(page, "63-versions-merge");
    const groups = step.getByRole("radiogroup");
    await groups.nth(0).getByRole("radio").nth(2).click({ force: true });
    await groups.nth(1).getByRole("radio").nth(0).click({ force: true });
    await page.waitForTimeout(300);
    await shot(page, "63-versions-merge-chosen");
    // no common text proven: the comparison of the cloud head offers «Взять», «Объединить» and «Это разные»,
    // and the merge asks in every place
    const unproven = { record: stripVersions("unknown"), graph: "unproven", noBase: true };
    await fakeVersions(page, ref, unproven);
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions&at=${VREV(13)}`, 600);
    await page.locator(".vpane__acts").first().waitFor();
    await shot(page, "63-versions-unproven-compare");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions&at=${VREV(13)}&step=merge`, 600);
    await page.locator(".vmerge").waitFor();
    await shot(page, "63-versions-unproven-merge");
  },
  // 64. sending my version: what goes, new tags, files, a mention of a personal record; then a reader's refusal
  async "64-versions-send"(page) {
    const ref = await find("Проверить крепление мачты");
    const st = { record: stripVersions("mine_newer"), graph: "fork" };
    await fakeVersions(page, ref, st);
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 600);
    await page
      .locator(".vstrip")
      .getByRole("button", { name: t("versions.strip.send") })
      .click();
    const dialog = page.getByRole("dialog", { name: t("versions.send.title") });
    await dialog.locator(".diff").waitFor();
    await shot(page, "64-versions-send");
    await page.keyboard.press("Escape");
    st.blocked = "reader";
    await page
      .locator(".vstrip")
      .getByRole("button", { name: t("versions.strip.send") })
      .click();
    await dialog.getByText(t("versions.send.blocked.reader")).waitFor();
    await shot(page, "64-versions-send-reader");
    // places both changed: «Сначала объедините.» with «Объединить»
    await page.keyboard.press("Escape");
    st.blocked = "places_open";
    await page
      .locator(".vstrip")
      .getByRole("button", { name: t("versions.strip.send") })
      .click();
    await dialog.getByText(t("versions.send.blocked.places_open")).waitFor();
    await shot(page, "64-versions-send-places");
  },
  // 65. the summary of a cloud crystal against my records: one line in its row, then the rows, then a bulk run
  async "65-versions-summary"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "member" }] });
    let running = null;
    let doneN = 0;
    await page.route(
      (u) => u.pathname.endsWith(`/api/v1/crystals/${V_LAB.id}/versions`),
      (route) => {
        if (route.request().method() === "POST") {
          running = "update";
          doneN = 6;
          return json(
            route,
            {
              action: "update",
              state: "running",
              done: 0,
              skipped: 0,
              total: 20,
              changeset_id: null,
              pairing: null,
            },
            202,
          );
        }
        return json(route, {
          crystal: V_LAB,
          running,
          done: doneN,
          total: 812,
          shared: 412,
          counts: { same: 380, newer: 20, mine_newer: 3, sets_only: 7, look: 5, kept: 2, equal: 1 },
          stamp: "stamp-1",
          synced_at: V_AT(1),
          later: false,
          // the run is read from the summary: the running one, its total fixed at the click
          last: running
            ? {
                action: "update",
                state: "running",
                done: doneN,
                skipped: 0,
                total: 20,
                changeset_id: null,
                pairing: null,
              }
            : null,
          exposes: { chats: [], catalyst: false },
        });
      },
    );
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.locator(".vsum").waitFor();
    await shot(page, "65-versions-summary-line");
    await row.getByRole("button", { name: t("versions.summary.open") }).click();
    await row.locator(".vsum__rows").waitFor();
    await shot(page, "65-versions-summary");
    await row.locator('[data-row="newer"]').getByRole("button").click();
    await row.locator(".vsum__run").waitFor();
    await shot(page, "65-versions-summary-running");
  },
  // 66. one way to show an author: a person, her agent (the «агент» bubble), a model alone and the Catalyst side by side
  async "66-authors"(page) {
    const at = (h) => new Date(Date.now() - h * 3600_000).toISOString();
    const anna = { uid: "0193b7c2-0000-7000-8000-00000000a001", name: "Анна" };
    const ev = (id, agent, person, h, rel) => ({
      id: `0193b7c2-0000-7000-8000-0000000ae${id}`,
      type: "link_created",
      at: at(h),
      ref: "atm:0193b7c2-0000-7000-8000-0000000000b1",
      label: "Датчик влажности В-2",
      agent,
      ...(person ? { person } : {}),
      rel,
    });
    await page.route(
      (u) => u.pathname.endsWith("/api/v1/changes"),
      (route) =>
        json(route, {
          ref: null,
          since: null,
          until: null,
          events: [
            ev("001", "person:anna", anna, 1, "about"),
            ev("002", "model:claude-code", anna, 2, "see_also"),
            ev("003", "model:extractor", null, 3, "part_of"),
            ev("004", "model:keeper", null, 4, "supports"),
          ],
        }),
    );
    await open(page, "/ui/changes?since=ever", 800);
    await page.locator(".ev").first().waitFor();
    await shot(page, "66-authors-changes");
    if (!phone) {
      const bubble = page.locator(".author__ai").first();
      await bubble.hover().catch(() => {});
      await shot(page, "66-authors-tooltip");
    }
    // the versions list: Анна's own revision and one her agent wrote with a known model
    const ref = await find("Проверить крепление мачты");
    await fakeVersions(page, ref, {
      graph: "fork",
      who: {
        name: "Анна",
        others: false,
        agent: "model:claude-code",
        observed_model: "claude-opus-5-6",
        effort: "xhigh",
      },
    });
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions`, 600);
    await page.locator(".vrow").first().waitFor();
    await shot(page, "66-authors-versions");
  },
  async "46-team-section"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }] });
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    await page.locator(".teamsec").getByText(t("team.section.log")).waitFor();
    await page.waitForTimeout(500);
    await shot(page, "46-team-section");
    await page
      .locator(".teamsec")
      .getByRole("button", { name: t("team.section.invite"), exact: true })
      .click();
    await page.locator(".teammade").first().waitFor();
    await page.locator(".teammade").first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "46-team-invite-made");
    await page
      .locator(".teamsec")
      .getByRole("button", { name: t("team.section.remove") })
      .first()
      .click();
    await page.getByRole("alertdialog").waitFor();
    await shot(page, "46-team-remove-confirm");
  },
  async "47-team-member"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "member" }] });
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    await page
      .locator(".teamsec")
      .getByRole("button", { name: t("team.section.computers_there") })
      .waitFor();
    await page.waitForTimeout(400);
    await shot(page, "47-team-member-devices");
  },
  // 48. страница самого сервера команды: вход по токену, Каталиста и диктовки нет, в настройках — «Команда»
  async "48-team-server"(page) {
    await fakeTeam(page, { states: [] });
    await page.route(
      (u) => u.pathname === "/api/v1/session",
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const off = [
          "catalyst",
          "maintenance",
          "drafts",
          "speech",
          "link_review",
          "link_withdraw",
          "split",
          "molecules",
          "kind_override",
          "enrichment",
          "remotes",
          "sync",
          "publish",
        ];
        return route.fulfill({
          response,
          json: {
            ...body,
            owner: false,
            local: false,
            role: "admin",
            off,
            person: { uid: ME_UID, name: "Анна Смирнова" },
          },
        });
      },
    );
    await open(page, "/ui/");
    await shot(page, "48-team-server-home");
    await openPlace(page, "team");
    await page.locator(".teamsec").getByText(t("team.section.log")).waitFor();
    await page.waitForTimeout(500);
    await shot(page, "48-team-server-settings", {
      sections: await page.locator(".setview__sec").allTextContents(),
    });
  },
  // 90. «Кто приглашает»: «Приглашают: все», «приглашение: Борис» у каждого, «Токен для агента» показан один раз
  async "90-team-invites"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }], passOn: true, chain: true });
    await page.route(
      (u) => /\/api\/v1\/crystals\/[^/]+\/team\/tokens$/.test(u.pathname),
      (route) =>
        route.request().method() === "POST"
          ? json(
              route,
              {
                token: "amt_Q2xhdWRlLXRva2VuLXNob3duLW9uY2UtZm9yLXJldmlldw",
                token_id: "0193b7c2-0000-7000-8000-00000000d009",
                name: "Claude",
                device: "Agent · Claude",
              },
              201,
            )
          : route.fallback(),
    );
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    await page
      .locator(".teamsec")
      .getByRole("button", { name: new RegExp(`${t("team.section.who_invites")}$`) })
      .waitFor();
    await page.waitForTimeout(500);
    await shot(page, "90-team-invites");
    await page
      .locator(".teamsec")
      .getByRole("button", { name: new RegExp(t("team.section.ai_token")) })
      .click();
    await page.getByRole("option", { name: "Claude" }).click();
    await page.locator(".teammade").first().waitFor();
    await page.locator(".teammade").first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "90-team-ai-token");
  },
  // 91. «Исключить Бориса?» с галочкой «Вошли за 7 дней: 2» и именами под ней
  async "91-team-remove"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }], passOn: true, chain: true });
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    await page
      .locator(".teamsec")
      .getByRole("button", { name: new RegExp(`${t("team.section.who_invites")}$`) })
      .waitFor();
    await page
      .locator(".teamsec")
      .getByRole("button", { name: t("team.section.remove"), exact: true })
      .first()
      .click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await dialog.getByText(t("team.section.chain").replace("{{count}}", "2")).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "91-team-remove", { text: await dialog.textContent() });
  },
  // 40. строка состояния (как у Orca): Каталист, расход лимитов провайдеров, справа обмен кристалла команды, записи на
  // проверке, обновление и перенос заметок. В CI клиентов и сервера команды нет: ответы служб подменяются по
  // контракту. Замер: строка одной высоты, пустая и полная, и main над ней не сдвигается (layout-shift.json).
  async "40-status-bar"(page) {
    const json = (body, status = 200, type = "application/json") => ({
      status,
      contentType: type,
      body: JSON.stringify(body),
    });
    const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
    let mode = "empty";
    const agents = (state) => ({
      activity: { state, reason: null },
      enabled: true,
      paused: false,
      independent_review: false,
      agents: [
        {
          slot: "linker",
          connected: true,
          client: "claude-code",
          model: "claude-opus-5-5",
          source: "keeper",
          available: true,
          reason: null,
        },
      ],
    });
    const usage = {
      providers: [
        {
          provider: "openai",
          name: "OpenAI",
          client: "codex",
          state: "ok",
          read_at: at(0),
          windows: [
            { kind: "week", percent: 44, resets_at: at(4 * 1440 + 13 * 60 + 1), minutes: 10080, scope: null },
          ],
        },
        {
          provider: "claude",
          name: "Claude",
          client: "claude-code",
          state: "ok",
          read_at: at(0),
          windows: [
            { kind: "session", percent: 2, resets_at: at(211), minutes: 300, scope: null },
            { kind: "week", percent: 33, resets_at: at(6 * 1440 + 1), minutes: 10080, scope: null },
            { kind: "model", percent: 33, resets_at: at(6 * 1440 + 1), minutes: null, scope: "Fable" },
          ],
        },
      ],
    };
    const remote = (state, extra = {}) => ({
      name: "team",
      url: "https://team.example",
      role: "member",
      sync: true,
      state,
      error: null,
      unsent: 0,
      rejected: 0,
      diverged: 0,
      parked: 0,
      parked_reasons: [],
      incomplete: [],
      lost: 0,
      synced_at: at(-5),
      ...extra,
    });
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/agents"),
      (route) =>
        mode === "error"
          ? route.fulfill(
              json(
                { type: "about:blank", title: "Internal Server Error", status: 500, code: "internal" },
                500,
                "application/problem+json",
              ),
            )
          : route.fulfill(json(agents(mode === "full" ? "organizing" : "idle"))),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/usage"),
      (route) => route.fulfill(json(mode === "empty" ? { providers: [] } : usage)),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/crystals"),
      async (route) => {
        if (route.request().method() !== "GET" || mode === "empty") return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        const crystals = body.crystals.map((c, i) =>
          i === 0
            ? c
            : {
                ...c,
                remote:
                  mode === "error"
                    ? remote("revoked")
                    : mode === "verify"
                      ? remote("offline", { unsent: 3 })
                      : remote("in_sync", { unsent: 4, synced_at: at(-1) }),
              },
        );
        if (crystals.length < 2)
          crystals.push({
            id: "01938a4c-0000-7000-8000-0000000000c9",
            name: "Метеостанция",
            main: false,
            atoms: 12,
            created_at: at(-1440),
            remote:
              mode === "error"
                ? remote("revoked")
                : mode === "verify"
                  ? remote("offline", { unsent: 3 })
                  : remote("in_sync", { unsent: 4 }),
          });
        await route.fulfill({ response, json: { ...body, crystals } });
      },
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/updates"),
      async (route) => {
        if (route.request().method() !== "GET" || mode === "empty") return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          response,
          json:
            mode === "error"
              ? { ...body, state: "failed", latest: null }
              : { ...body, state: "available", latest: { version: "0.1.0a16", url: null } },
        });
      },
    );
    // идущий обход Каталиста: служба отвечает state running и запуск связывания (строка — «Ищет связи»)
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/maintenance"),
      async (route) => {
        if (route.request().method() !== "GET" || (mode !== "full" && mode !== "verify"))
          return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        const run = {
          id: "01938a4c-0000-7000-8000-0000000000e1",
          role: mode === "verify" ? "verifier" : "linker",
          client: "claude-code",
          requested_model: "claude-opus-5-5",
          observed_model: null,
          model_source: "unknown",
          evidence_sha256: null,
          flags: [],
          state: "running",
          reason: null,
          label: "Linker run in progress.",
          started_at: at(-1),
          finished_at: null,
        };
        await route.fulfill({ response, json: { ...body, state: "running", runs: [run, ...body.runs] } });
      },
    );
    // the verify stage of the pass: the verifier answers its batch (G6: named in words, with its progress)
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/maintenance/progress"),
      (route) =>
        mode === "verify"
          ? route.fulfill(
              json({
                running: true,
                run: { id: "01938a4c-0000-7000-8000-0000000000e1", role: "verifier", started_at: at(-1) },
                phase: "verifying",
                total: 25,
                seen: 7,
                recent: [],
                events: [],
                proposed: { links: 0, groups: 0, other: 0, verdicts: 0 },
                last: null,
              }),
            )
          : route.continue(),
    );
    const RUN = "01938a4c-0000-7000-8000-0000000000f1";
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/migrations/${RUN}`),
      (route) =>
        route.fulfill(
          json({
            id: RUN,
            source: "obsidian",
            state: "running",
            crystal: { id: "01938a4c-0000-7000-8000-0000000000c8", name: "Заметки Obsidian" },
            progress: { phase: "notes", done: 84, total: 212 },
            started_at: at(-2),
          }),
        ),
    );
    const measure = () =>
      page.evaluate(() => {
        const r = (el) => el?.getBoundingClientRect();
        const bar = r(document.querySelector(".keeper-status"));
        const main = r(document.querySelector("main"));
        return { barHeight: bar?.height, barTop: bar?.top, mainHeight: main?.height, mainWidth: main?.width };
      });
    const crop = async (name) => {
      const b = await box(page.locator(".keeper-status"));
      if (!b) throw new Error("нет строки состояния");
      const file = `${name}-${theme}-${viewportName}.png`;
      await page.screenshot({
        path: join(out, file),
        clip: { x: 0, y: b.y - 1, width: device.viewport.width, height: b.height + 2 },
      });
      counter++;
      console.log(file);
    };
    await open(page, "/ui/");
    await page.locator(".sbar__catalyst").waitFor();
    const empty = await measure();
    await shot(page, "40-status-bar-empty", { bar: empty });
    await crop("40-status-bar-empty-crop");

    mode = "full";
    await page.addInitScript(
      ([key, id]) => localStorage.setItem(key, JSON.stringify({ id, picked: { source: "obsidian" } })),
      ["amemo.migration", RUN],
    );
    await open(page, "/ui/");
    if (!phone) await page.locator(".sbar__usage").waitFor();
    await page.locator(".sbar__right .sbar__item").first().waitFor();
    await page.waitForTimeout(500);
    const full = await measure();
    sameWidth("40-status-bar", "bar height", empty.barHeight, full.barHeight);
    sameWidth("40-status-bar", "main height", empty.mainHeight, full.mainHeight);
    sameWidth("40-status-bar", "main width", empty.mainWidth, full.mainWidth);
    layoutShift.push({ step: "40-status-bar", empty, full });
    await shot(page, "40-status-bar-full", { bar: full });
    await crop("40-status-bar-full-crop");
    if (!phone) {
      await page.mouse.move(10, 10);
      await page.locator(".sbar__usage .sbar__item").nth(1).hover();
      await page.locator(".icontip").waitFor();
      await shot(page, "40-status-bar-usage-tip", { tip: await box(page.locator(".icontip")) });
      await page.mouse.move(0, 0);
    }
    await page.locator(".sbar__catalyst").focus();
    await page.keyboard.press("Tab");
    await page.waitForTimeout(600);
    await crop("40-status-bar-focus-crop");

    // the verify stage and a team crystal without a connection that still has records to send (G6, G17)
    mode = "verify";
    await open(page, "/ui/");
    await page
      .locator(".sbar__catalyst")
      .getByText(/Сверяет записи|Checking records/)
      .waitFor();
    await page.waitForTimeout(400);
    const verifyLabel = await page.locator(".sbar__catalyst").getAttribute("aria-label");
    const teamLabel = await page
      .locator(".sbar__right .sbar__item")
      .filter({ has: page.locator(".sbar__count") })
      .first()
      .getAttribute("aria-label")
      .catch(() => null);
    await shot(page, "40-status-bar-verify", { bar: await measure(), verifyLabel, teamLabel });
    await crop("40-status-bar-verify-crop");
    if (/statusbar\./.test(verifyLabel ?? "")) throw new Error(`a raw key in the status bar: ${verifyLabel}`);

    mode = "error";
    await open(page, "/ui/");
    await page.locator('.sbar__catalyst[data-tone="danger"]').waitFor();
    await page.waitForTimeout(400);
    await shot(page, "40-status-bar-error", { bar: await measure() });
    await crop("40-status-bar-error-crop");
  },
  // 39. черновики в библиотеке: строка «Черновики» под «Все записи», список, пустой список; карточка записи на главной
  // одной высоты с черновиками и без. Черновики браузера кладутся в localStorage, как их пишет поле записи;
  // мысль, оставленная службой на устройстве (held/), добавляется к ответу GET /drafts — в образце её нет.
  // 41. проекты: репозиторий просит писать записи агентов в кристалл — ждёт подтверждения человека в настройках;
  // пункт строки состояния ведёт туда же. Список подменён (запросы ставит хук агента)
  async "41-projects"(page) {
    const { crystals } = await (await page.request.get(`${base}/api/v1/crystals`)).json();
    const crystal = crystals[0];
    const projects = [
      {
        root: "/home/anna/projects/manipulator",
        crystal: crystal.id,
        crystal_name: crystal.name,
        state: "pending",
        requested_at: new Date().toISOString(),
        decided_at: null,
      },
      {
        root: "\\\\wsl.localhost\\Ubuntu\\home\\anna\\site",
        crystal: crystal.id,
        crystal_name: crystal.name,
        state: "trusted",
        requested_at: new Date(Date.now() - 86_400_000).toISOString(),
        decided_at: new Date(Date.now() - 86_000_000).toISOString(),
      },
    ];
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/projects"),
      (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects }) }),
    );
    await open(page, "/ui/");
    await page.waitForTimeout(600);
    await shot(page, "41-projects-statusbar");
    await openStorage(page);
    const block = page.locator(".crystals-set__projects");
    await block.waitFor();
    await block.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, "41-projects", { block: await box(block) });
  },
  async "39-drafts"(page) {
    const card = page.locator(".thought-composer");
    await open(page, "/ui/");
    await card.waitFor();
    const before = await box(card);
    const scope = await page.evaluate(async () => {
      const s = await (await fetch("/api/v1/session")).json();
      return JSON.stringify([s.base, s.agent]);
    });
    const day = 86_400_000;
    const drafts = [
      ["Проверить В-2 после ночи с инеем\nСравнить с психрометром", {}, 2 * 3_600_000],
      ["Обсудить обогрев корпуса", { delivery: "unconfirmed" }, day],
      ["Код щита <private>4821</private> на площадке", {}, 3 * day],
    ];
    await page.evaluate(
      ([list, sc]) => {
        list.forEach(([text, extra, ago], i) => {
          const id = `${"d".repeat(31)}${i}`;
          const updated = new Date(Date.now() - ago).toISOString();
          localStorage.setItem(
            `amemo.capture:${id}`,
            JSON.stringify({ id, text, about: null, homeScope: sc, lang: "ru", updated, ...extra }),
          );
        });
      },
      [drafts, scope],
    );
    const deviceList = (url) => url.pathname.endsWith("/api/v1/drafts");
    const at = new Date(Date.now() - 5 * day).toISOString();
    const held = {
      v: 1,
      id: "e".repeat(32),
      text: "Ставим мачту на 2 м",
      slot: "ru",
      about: null,
      updated: at,
      file: `held/${"e".repeat(32)}.0a1b2c3d.json`,
      state: "conflict",
      held: { reason: "conflict", at },
    };
    await page.route(deviceList, routeJson({ drafts: [held] }));
    await open(page, "/ui/");
    await card.waitFor();
    const after = await box(card);
    // the capture card keeps one height whether or not drafts exist
    if (Math.abs((after?.height ?? 0) - (before?.height ?? 0)) > 0.5)
      layoutFailures.push({ step: "39-drafts-home", what: "captureHeight", before, after });
    layoutShift.push({ control: "drafts-capture-card", before, after });
    if (phone) {
      await openMenu(page);
      await page.locator("#sidebar .library__drafts").waitFor();
      await shot(page, "39-drafts-menu");
    } else {
      await page.locator("#sidebar .library__drafts").waitFor();
      await shot(page, "39-drafts-home", { card: after });
    }
    await open(page, "/ui/drafts");
    const rows = page.locator(".drafts .rowgrid__row");
    await rows.first().waitFor();
    const failed = rows.nth(1);
    const reason = failed.locator(".rowgrid__need");
    await reason.waitFor();
    if (await reason.evaluate((el) => el.scrollWidth > el.clientWidth + 1))
      throw new Error("the draft reason is cut off");
    await shot(page, "39-drafts-list", { rows: await rows.count() });
    const bar = page.locator(".drafts .choicebar");
    const row = failed.locator(".rowgrid__open");
    if (phone) {
      await row.dispatchEvent("pointerdown", { pointerType: "touch" });
      await bar.waitFor();
      await row.dispatchEvent("pointerup", { pointerType: "touch" });
    } else await failed.locator(".rowgrid__chk").check();
    await bar.getByRole("button", { name: t("capture.save"), exact: true }).waitFor();
    await shot(page, "39-drafts-selected");
    if (phone) await deed(page, t("drafts.delete"));
    else {
      await failed.locator(".rowgrid__chk").uncheck();
      await row.press("Shift+F10");
      await page.getByRole("menuitem", { name: t("drafts.again") }).waitFor();
      await shot(page, "39-drafts-row-menu");
      await page.getByRole("menuitem", { name: t("drafts.delete") }).click();
    }
    await page.getByRole("dialog", { name: t("drafts.ask_one").split("{{")[0].trim() }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "39-drafts-delete");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: t("crystals.cancel") })
      .click();
    await page.unroute(deviceList);
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage))
        if (k.startsWith("amemo.capture:")) localStorage.removeItem(k);
    });
    await open(page, "/ui/drafts");
    await page.locator(".drafts .region-msg").waitFor();
    await shot(page, "39-drafts-empty", {
      entry: await page.locator("#sidebar .library__drafts").count(),
    });
  },
  // 40. библиотека с тремя кристаллами: кристаллы — верхний уровень дерева, папки внутри; выбор автора над деревом
  // меняет счётчики; узел «Каталист» — под деревом (в образце заметок Каталиста нет — узла нет). Дерево с одним
  // кристаллом снимает 10-nav-tree: до сцен 30-… кристалл в образце один.
  async "40-library-crystals"(page) {
    await ensureCrystals(page);
    await open(page, "/ui/records");
    if (phone) await openMenu(page);
    const branch = page.locator("#sidebar .crystal-branch");
    await branch.first().waitFor();
    await page.getByRole("button", { name: "Раскрыть «Obsidian»", exact: true }).click();
    await page.waitForTimeout(600);
    await shot(page, "40-library-crystals", { crystals: await branch.count() });
    await page
      .locator("#sidebar")
      .getByRole("button", { name: t("library.whose").replace("{{who}}", t("search.scope_all")) })
      .click();
    await page.getByRole("option", { name: t("search.scope_agents"), exact: true }).click();
    await idle(page);
    await page.waitForTimeout(600);
    if (phone) await openMenu(page); // the choice filters the open list and closes the menu over it
    await shot(page, "40-library-crystals-agents");
    // the next scenes start from «Все»
    await page.locator("#sidebar .library__filter").click();
  },
  // 45. дубликаты (спецификация 2026-12-15-amemo-duplicates-design; образец — шаг «Duplicates» в ui-review.yml):
  // пара в очереди проверки и окно объединения из неё
  async "45-review-duplicate"(page) {
    const r = await api.request.get(`${base}/api/v1/review/items?reason=duplicate&state=queued`);
    const item = (await r.json()).find((i) => (i.label ?? "").startsWith("Пальчиковский"));
    if (!item) throw new Error("образец: нет пункта «дубликат» с Пальчиковским");
    await open(page, `/ui/review/${item.id}`);
    await page.locator(".dpair").waitFor();
    await shot(page, "45-review-duplicate", { pair: await box(page.locator(".dpair")) });
    await page.getByRole("button", { name: t("dup.merge") }).click();
    await page.locator(".modal input.fld").first().waitFor();
    await page.waitForTimeout(400);
    await shot(page, "45-merge-dialog-from-review", { dialog: await box(page.locator(".modal")) });
    await page.keyboard.press("Escape");
  },
  // 46. «Объединить с…» в меню «Ещё» записи: пункт меню, выбор записи того же вида, объединённый текст
  async "46-record-merge"(page) {
    const ref = await find("Пальчиковский");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("record.more") }).click();
    const item = page.getByRole("menuitem", { name: t("merge.menu") });
    await item.waitFor();
    await rest(item);
    await shot(page, "46-merge-menu");
    await item.click();
    const field = page.getByRole("searchbox", { name: t("merge.find") });
    await field.waitFor();
    await field.fill("Пальчиковский");
    await page.locator(".merge__hit").first().waitFor();
    await shot(page, "46-merge-picker", { dialog: await box(page.locator(".modal")) });
    await page.locator(".merge__hit").first().click();
    await page.locator(".uiradios").waitFor();
    await page.waitForTimeout(400);
    await shot(page, "46-merge-dialog", { dialog: await box(page.locator(".modal")) });
    await page.keyboard.press("Escape");
  },
  // 47. полоса объединения: у остающейся записи («Объединено» и «Отменить») и у заменённой
  async "47-merged-bar"(page) {
    const ref = await find("Ветров А.С.");
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    const bar = page.locator(".mergebar").first();
    await bar.waitFor();
    await rest(bar.getByRole("button", { name: t("merge.undo") }));
    await shot(page, "47-merged-bar-survivor", { bar: await box(bar) });
    await bar.getByRole("link").click();
    await page.locator(".mergebar").first().waitFor();
    await page.waitForTimeout(600);
    await shot(page, "47-merged-bar-retired", { bar: await box(page.locator(".mergebar").first()) });
  },
  // 49. явные пары одной группой над очередью: список и действие «Объединить N пар»
  async "49-clear-pairs"(page) {
    await open(page, "/ui/review");
    const group = page.locator(".clearpairs");
    await group.waitFor();
    await group.getByRole("button", { name: t("dup.clear_show") }).click();
    await page.waitForTimeout(300);
    await shot(page, "49-clear-pairs", { group: await box(group) });
  },
  // 50. «Настройки → Теги» (спецификация 2026-12-21-amemo-tag-management-design): список, поиск, «такого тега нет»,
  // правка в строке, неподходящее имя, окно объединения, итог со строками причин, пустой список, подсказка значка.
  async "50-tag-settings"(page) {
    await tagMocks(page, () => TAG_LIST);
    await openPlace(page, "atoms/tags");
    const region = page.locator(".setwin").getByRole("region", { name: t("tags.title"), exact: true });
    const rows = region.getByRole("list", { name: t("tags.title") });
    await rows.getByRole("listitem").first().waitFor();
    await page.waitForTimeout(400);
    await shot(page, "50-tags-list", { list: await box(rows) });
    const search = region.getByRole("searchbox", { name: t("tags.search") });
    await search.fill("зим");
    await shot(page, "50-tags-search", { search: await box(search) });
    await search.fill("нет-такого");
    await region.getByText(t("tags.no_match")).waitFor();
    await shot(page, "50-tags-no-match");
    await search.fill("");
    const rename = region.getByRole("button", { name: t("tags.rename").replace("{{tag}}", "yfxer") });
    if (!phone) {
      const list = region.getByRole("button", { name: `${t("refs.do.list")}: #yfxer`, exact: true });
      // the tip from the keyboard, as in scene 31: a key press, then the focus on the icon of the list
      // the tip can close again while the list settles: focus once more until it holds still for the shot
      const tip = page.locator(".icontip");
      let place = null;
      for (let i = 0; i < 4 && !place; i++) {
        await page.keyboard.press("Shift");
        await list.blur();
        await list.focus();
        place = await tip
          .waitFor({ timeout: 3000 })
          .then(() => tip.boundingBox({ timeout: 2000 }))
          .catch(() => null);
      }
      if (!place) throw new Error("the tip of the list did not stay open");
      await shot(page, "50-tags-tip", {
        tip: {
          x: Math.round(place.x * 10) / 10,
          y: Math.round(place.y * 10) / 10,
          width: place.width,
          height: place.height,
        },
      });
    }
    await rename.click();
    // the pointer leaves the row: the tip of the cross in it would cover the error line
    await page.mouse.move(0, 0);
    await page.locator(".icontip").waitFor({ state: "detached" });
    const field = region.getByRole("textbox");
    await shot(page, "50-tags-rename", { field: await box(field) });
    await field.fill("два слова");
    await region.getByRole("alert").waitFor();
    await shot(page, "50-tags-invalid", { field: await box(field) });
    await field.fill("Научка");
    await field.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "50-tags-merge-dialog", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("tags.merge_do") }).click();
    const status = region.getByRole("status");
    await status.waitFor();
    // the list read again after the merge: #yfxer keeps the 3 records that were not changed
    await rows
      .getByRole("listitem")
      .filter({ hasText: "#yfxer" })
      .filter({ hasText: t("records.count_few").replace("{{count}}", "3") })
      .waitFor();
    await page.waitForTimeout(300);
    await shot(page, "50-tags-result", { status: await box(status) });
    await page.close();
    const empty = await newPage();
    await tagMocks(empty, () => []);
    await openPlace(empty, "atoms/tags");
    await empty.getByText(t("tags.empty")).waitFor();
    await shot(empty, "50-tags-empty");
    await empty.context().close();
  },
  // 48. похожие записи под полем записи при создании человека
  async "48-capture-same-name"(page) {
    await open(page, "/ui/new?kind=person");
    const title = page.getByRole("textbox", { name: t("edit.title") });
    await title.waitFor();
    await title.fill("В.В. Пальчиковский");
    await page.locator(".samename").waitFor();
    await shot(page, "48-capture-same-name", { hint: await box(page.locator(".samename")) });
  },
  // 50. «Найти дубликаты» в строке заголовка очереди: значок, затем итог обхода (пара Лебедева из образца)
  async "50-duplicate-scan"(page) {
    await open(page, "/ui/review");
    const button = page.getByRole("button", { name: t("dup.scan") });
    await button.waitFor();
    await rest(button);
    await page.waitForTimeout(300);
    await shot(page, "50-duplicate-scan-button", { row: await box(page.locator(".review__top")) });
    await button.click();
    const status = page.locator(".dupscan__text");
    await status.waitFor();
    await page.waitForFunction(() => !document.querySelector(".dupscan button[disabled]"));
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(400);
    await shot(page, "50-duplicate-scan-result", { text: await status.textContent() });
  },

  // 51. Каталист в чате на «найди дубликаты» (G19): ответ и пары карточками с «Объединить» и «Разные»;
  // модели в CI нет — ответ подменён, записи пар настоящие (Пальчиковский и Лебедев из образца)
  async "51-catalyst-duplicates"(page) {
    const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    const agent = (slot, source) => ({
      slot,
      client: "claude-code",
      model: "claude-opus-5-5",
      effort: "high",
      connected: true,
      available: true,
      source,
      reason: null,
    });
    const state = {
      activity: { state: "idle", reason: null },
      enabled: false,
      paused: false,
      independent_review: false,
      agents: [agent("linker", "settings"), agent("reviewer", "keeper")],
    };
    const refs = async (q) => {
      const r = await api.request.get(`${base}/api/v1/search?q=${encodeURIComponent(q)}`);
      const hits = (await r.json()).items.filter((x) => (x.label ?? "").startsWith(q));
      const unique = hits
        .filter((h, i, all) => all.findIndex((x) => x.ref === h.ref) === i)
        .map((h) => h.ref);
      if (unique.length < 2) throw new Error(`образец: нет двух записей «${q}»`);
      return unique.slice(0, 2).sort();
    };
    const side = (ref, label) => ({ ref, revision: 1, label, kind: "person" });
    const [p1, p2] = await refs("Пальчиковский");
    const queue = await (
      await api.request.get(`${base}/api/v1/review/items?reason=duplicate&state=queued`)
    ).json();
    const queued = queue.find((i) => (i.label ?? "").startsWith("Пальчиковский"));
    const [l1, l2] = await refs("Лебедев");
    const thread = "0193b7c2-5e1a-7d40-9f2e-000000000051";
    const turn = {
      id: "0193b7c2-5e1a-7d40-9f2e-000000000151",
      thread,
      task: "ask",
      created_at: new Date().toISOString(),
      question: "Найди дубликаты",
      answer:
        "Нашёл две пары: обе — люди с одинаковым названием. Объедините их или отметьте, что это разные.",
      sources: [],
      followups: [],
      duplicates: [
        // пара из очереди проверки: те же два дела, что в «Новом»
        {
          a: side(p1, "Пальчиковский В.В."),
          b: side(p2, "Пальчиковский В.В."),
          rule: "same_name",
          item: queued?.id ?? null,
          clear: true,
          state: "open",
          claim: null,
        },
        {
          a: side(l1, "Лебедев К.Н."),
          b: side(l2, "Лебедев К.Н."),
          rule: "same_name",
          item: null,
          clear: false,
          state: "different",
          claim: null,
        },
        // длинное название документа переносится внутри панели (C22)
        {
          a: {
            ...side(
              l1,
              "СП 20.13330.2016 Нагрузки и воздействия. Актуализированная редакция СНиП 2.01.07-85*",
            ),
            kind: "document",
          },
          b: {
            ...side(
              l2,
              "СП 20.13330.2016 Нагрузки и воздействия. Актуализированная редакция СНиП 2.01.07-85*",
            ),
            kind: "document",
          },
          rule: "same_name",
          item: null,
          clear: false,
          state: "open",
          claim: { agent: "model:claude", reason: "Разные редакции: 2016 и 2011 годов." },
        },
      ],
    };
    const threads = [
      { id: thread, title: "Найди дубликаты", created_at: turn.created_at, updated_at: turn.created_at },
    ];
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/agents"),
      (route) => route.fulfill(json(state)),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/threads/linker"),
      (route) => route.fulfill(json({ threads })),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/chat/conversations/linker"),
      (route) => route.fulfill(json({ thread: threads[0], turns: [turn] })),
    );
    // разговор с заданиями Каталиста у этого чата пуст: служба образца такого чата не знает
    await page.route(
      (url) => url.pathname.includes("/api/v1/catalyst/dialogue/threads/"),
      (route) => route.fulfill(json({ items: [] })),
    );
    const panel = page.locator("#agent-chat-panel .agent-chat");
    await open(page, "/ui/");
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    await panel.waitFor();
    const list = panel.locator(".chatdups");
    await list.waitFor();
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(600);
    await shot(page, "51-catalyst-duplicates", { pairs: await list.locator("li").count() });
    await list
      .getByRole("button", { name: t("dup.merge") })
      .first()
      .click();
    await page.locator(".uiradios").waitFor();
    await page.waitForTimeout(400);
    await shot(page, "51-catalyst-duplicates-merge", { dialog: await box(page.locator(".modal")) });
    await page.keyboard.press("Escape");
  },

  // 53. «Документы» в настройках (G25): папка документов, распознавание сканов; «Поиск по смыслу» — в «Общих». У
  // службы образца папка и поиск заданы окружением (AMEMO_DOCS, AMEMO_BACKEND=none) — первый снимок так и подписан;
  // второй — те же строки, когда окружение их не задаёт (ответ подменён)
  async "53-documents-settings"(page) {
    const section = async () => {
      await openPlace(page, "documents");
      await page.getByRole("textbox", { name: t("docset.docs") }).waitFor();
      await page.waitForTimeout(400);
    };
    await section();
    await shot(page, "53-documents-settings-env");
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/settings/documents"),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            docs: { path: "C:\\Users\\anna\\Documents\\Метеостанция", exists: true, locked: false },
            search: {
              semantic: "used",
              reason: null,
              on: true,
              locked: false,
              state: "works",
              why: null,
              missing: null,
            },
            ocr: {
              mode: "auto",
              languages: ["rus", "eng", "deu"],
              choices: ["rus", "eng", "deu", "fra", "ita", "spa"],
              installed: ["deu", "eng", "rus"],
              working: ["rus", "eng", "deu"],
              locked: false,
            },
            config: "C:\\Users\\anna\\.config\\amemo\\amemo.toml",
          }),
        }),
    );
    await section();
    await shot(page, "53-documents-settings");
    // the field of chips with its list open: the chosen languages are not in it
    await page.getByRole("combobox", { name: t("docset.ocr_langs") }).click();
    await page.getByRole("listbox", { name: t("docset.ocr_langs") }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "53-documents-languages");
    // the model of semantic search is missing: «Скачать» with its size, then the bar while it downloads (G25b)
    const total = 250 * 1048576;
    const download = { state: "idle", bytes: 0, total, error: null };
    const missing = (d) => ({
      docs: { path: "C:\\Users\\anna\\Documents\\Метеостанция", exists: true, locked: false },
      search: {
        semantic: "unavailable",
        reason: "model_missing",
        on: true,
        locked: false,
        state: "unavailable",
        why: "no_model",
        missing: null,
        download: d,
      },
      ocr: {
        mode: "auto",
        languages: ["rus", "eng"],
        choices: ["rus", "eng"],
        installed: ["eng", "rus"],
        working: ["rus", "eng"],
        locked: false,
      },
      config: "C:\\Users\\anna\\.config\\amemo\\amemo.toml",
    });
    let fetching = false;
    const json = (body, status = 200) => ({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
    // a later route wins over the earlier one of this scene (Playwright runs the newest handler first)
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/settings/documents"),
      (route) =>
        route.fulfill(
          json(missing(fetching ? { ...download, state: "downloading", bytes: total * 0.48 } : download)),
        ),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/settings/documents/model"),
      (route) => {
        fetching = true;
        return route.fulfill(json(missing({ ...download, state: "downloading", bytes: total * 0.48 }), 202));
      },
    );
    await openPlace(page, "semantic");
    await page.getByRole("button", { name: t("docset.model_download") }).waitFor();
    await shot(page, "53-documents-model-missing");
    await page.getByRole("button", { name: t("docset.model_download") }).click();
    await page.getByRole("progressbar", { name: t("docset.model") }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "53-documents-model-downloading");
  },
  // 48. the full editor names what @ marks: the kind chosen in Settings, a person by default (as the quick capture)
  async "48-editor-mention"(page) {
    await open(page, "/ui/new");
    await page.getByRole("textbox", { name: t("edit.title") }).waitFor();
    // the names of kinds come with the vocabulary, a moment after the editor
    const hint = page.locator(".cm-placeholder").first();
    const named = await hint
      .filter({ hasText: /@ — человек|@ person/ })
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    const placeholder = await hint.textContent().catch(() => null);
    await shot(page, "48-editor-mention", { placeholder });
    if (!named) throw new Error(`the editor placeholder does not name the @ kind: ${placeholder}`);
  },

  // 41–43. эффекты: сцена диктовки, волна сохранения, Каталист думает — при «Эффекты: все» и «выключены»
  // (диктовка — ещё и при «спокойных»).
  // amemo.effects.still=1 держит каждый эффект одним неподвижным кадром, чтобы снимок не зависел от времени.
  ...fxScenes("all"),
  "41-fx-dictation-calm": fxScenes("calm")["41-fx-dictation-calm"],
  ...fxScenes("off"),

  // 70–77. Каталист (спецификация 2026-12-21-amemo-catalyst-design): подсказка команд в чате, исследование, отказ
  // с текстом на языке интерфейса, конструктор команды, отчёт проверки, пределы задач и куда идут записи, личная
  // память, настройки браузера, мастер онтологии. Модели в CI нет: ответы Каталиста подставлены, остальное — служба.
  async "70-catalyst-commands"(page) {
    const panel = await catalystChat(page);
    const field = panel.getByRole("textbox").last();
    await field.fill("/");
    const hints = panel.getByRole("list", { name: t("dialogue.commands.title") });
    await hints.waitFor();
    await shot(page, "70-catalyst-commands", { hints: await box(hints) });
    await field.fill("/re");
    await page.waitForTimeout(200);
    await shot(page, "70-catalyst-commands-prefix", { hints: await box(hints) });
  },
  // 71. поиск в сети: карточка со словами, которые уйдут, — «Дополнительно» с пределом в кнопке — после нажатия
  // 72. отказ стоит под полем, которое его поправит
  async "71-catalyst-research"(page) {
    const topic = "обогрев датчика осадков зимой";
    const items = [];
    const panel = await catalystChat(page, { items });
    const answer = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/research/offers"),
      (route) => {
        const asked = route.request().postDataJSON();
        const offer = { id: QUESTION_THREAD, fingerprint: "f1", status: "offered" };
        return route.fulfill(answer({ ...offer, sources: [], documents: [], ...asked }));
      },
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/research/decisions"),
      (route) => {
        const { job } = dialogueJob(7, "running", [dialogueStep(1, "researcher", "running", null)], null);
        items.push({ message: topic, job });
        return route.fulfill(answer({ id: job.id, thread: QUESTION_THREAD, state: "queued", version: 1 }));
      },
    );
    const field = panel.getByRole("textbox").last();
    const card = panel.getByRole("region", { name: t("dialogue.commands.research") });
    await field.fill("/research ");
    await card.getByRole("button", { name: t("research.find") }).click();
    const alert = card.getByRole("alert");
    await alert.waitFor();
    await shot(page, "72-catalyst-refusal", { alert: await box(alert) });
    await field.fill(`/research ${topic}`);
    await alert.waitFor({ state: "detached" });
    await shot(page, "71-catalyst-research", { card: await box(card) });
    await card.getByRole("button", { name: t("research.more") }).click();
    await card.getByLabel(t("research.cost")).fill("0.5");
    const find = card.getByRole("button", { name: new RegExp(`^${t("research.find")}, .*0[,.]50`) });
    await find.waitFor();
    await find.scrollIntoViewIfNeeded();
    await shot(page, "71-catalyst-research-more", { card: await box(card) });
    await find.click();
    const turn = panel.locator(".chat-turn").last();
    await turn.waitFor();
    await card.waitFor({ state: "detached" });
    await shot(page, "71-catalyst-research-started", { turn: await box(turn) });
  },
  // 73. «/team» открывает «Каталист › Команда»: поведение, один специалист, история и сравнение двух версий
  async "73-catalyst-team"(page) {
    const answer = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    const at = (hours) => Math.round(Date.now() / 1000) - hours * 3600;
    const history = [
      { commit: "b".repeat(40), summary: "Select work style", action: "select", at: at(2) },
      { commit: "a".repeat(40), summary: "Save specialist", action: "role", at: at(26) },
    ];
    // the settings of the real service with two saved versions in their history
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/team"),
      async (route) => route.fulfill(answer({ ...(await (await route.fetch()).json()), history })),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/team/compare"),
      (route) => route.fulfill(answer(TEAM_DIFF)),
    );
    const panel = await catalystChat(page);
    const field = panel.getByRole("textbox").last();
    await field.fill("/team");
    await field.press("Enter");
    const builder = page.locator(".setwin .team-builder");
    await builder.getByRole("tab").first().waitFor();
    await idle(page);
    await shot(page, "73-catalyst-team", { builder: await box(builder) });
    await builder.getByRole("tab", { name: t("teamBuilder.tab_role") }).click();
    await builder.getByRole("button", { name: new RegExp(`${t("teamBuilder.specialist")}$`) }).click();
    await page.locator('[role="option"]:has([data-value="reviewer"])').click();
    await builder.getByText(t("teamBuilder.purpose_reviewer")).waitFor();
    await shot(page, "73-catalyst-team-role", { builder: await box(builder) });
    // the versions: one row per entry, two of them compared
    await builder.getByRole("tab", { name: t("teamBuilder.tab_git") }).click();
    await builder.getByRole("button", { name: t("teamBuilder.history") }).click();
    const rows = builder.locator(".team-history__row");
    await rows.last().waitFor();
    for (const row of await rows.all()) await row.locator("label").click();
    await builder.getByRole("button", { name: t("teamBuilder.compare"), exact: true }).click();
    const changes = builder.locator(".team-compare");
    await changes.waitFor();
    await changes.scrollIntoViewIfNeeded();
    await shot(page, "73-catalyst-team-git", { changes: await box(changes) });
  },
  async "74-catalyst-revision"(page) {
    const panel = await catalystChat(page, { reports: true });
    const report = await openReport(panel, REPORT.id);
    await shot(page, "74-catalyst-revision", { report: await box(report) });
    // «Подробнее»: способ, счётчики и сравнение с прошлой проверкой
    await report.getByRole("button", { name: t("dialogue.revision_details") }).click();
    await report.getByRole("button", { name: new RegExp(`${t("dialogue.revision_compare")}$`) }).click();
    await page.locator(`[role="option"]:has([data-value="${REPORT_BEFORE.id}"])`).click();
    const change = report.getByText(`${t("dialogue.revision_new")} · `);
    await change.waitFor();
    await change.scrollIntoViewIfNeeded();
    await shot(page, "74-catalyst-revision-compare", { report: await box(report) });
    // удаление спрашивает
    await report.getByRole("button", { name: t("dialogue.revision_delete") }).click();
    const remove = report.getByRole("button", { name: t("dialogue.revision_delete_confirm") });
    await remove.waitFor();
    await remove.scrollIntoViewIfNeeded();
    await shot(page, "74-catalyst-revision-delete", { button: await box(remove) });
  },
  async "75-catalyst-resources"(page) {
    await keeperMocks(page);
    let settings = { ...CATALYST_SETTINGS };
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/settings"),
      async (route) => {
        if (route.request().method() === "PUT") settings = { ...settings, ...route.request().postDataJSON() };
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(settings),
        });
      },
    );
    await openKeeper(page);
    const resources = page.locator("section", { has: page.locator("#job-resources") }).last();
    await resources.scrollIntoViewIfNeeded();
    await resources.getByRole("switch").waitFor();
    await shot(page, "75-catalyst-resources", { card: await box(resources) });
    await resources.getByRole("switch").click();
    await page.waitForTimeout(300);
    await shot(page, "75-catalyst-resources-off", { card: await box(resources) });
    // the rarely changed limits wait under «Подробнее»
    await resources.getByRole("button", { name: t("keeper.resource_more") }).click();
    await page.waitForTimeout(300);
    await shot(page, "75-catalyst-resources-more", { card: await box(resources) });
    // куда идут записи: три назначения настоящей службы
    const places = page.locator("section", { has: page.locator("#catalyst-destinations") }).last();
    await places.locator('[aria-haspopup="listbox"]').first().waitFor();
    await places.scrollIntoViewIfNeeded();
    await shot(page, "75-catalyst-destinations", { card: await box(places) });
    // 77. настройки браузера исследования
    const browserCard = page
      .locator(".kcard")
      .filter({ hasText: t("research.browser") })
      .first();
    await browserCard.scrollIntoViewIfNeeded();
    await shot(page, "77-catalyst-browser", { card: await box(browserCard) });
  },
  async "76-catalyst-memory"(page) {
    await keeperMocks(page);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/memory") && url.search === "",
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MEMORY) })
          : route.continue(),
    );
    await openKeeper(page);
    const memory = page.locator(".uifold.kmem").first();
    await memory.waitFor();
    await memory.scrollIntoViewIfNeeded();
    await memory.locator(".uifold__trigger").first().click();
    await page.waitForTimeout(300);
    await shot(page, "76-catalyst-memory", { memory: await box(memory) });
  },
  async "78-ontology-wizard"(page) {
    await openStorage(page);
    await page
      .locator(".cryrow__item")
      .first()
      .getByRole("button", { name: t("ontology.add") })
      .click();
    const wizard = page.getByRole("region", { name: t("ontology.title") });
    await wizard.getByRole("radio", { name: t("ontology.library") }).waitFor();
    await shot(page, "78-ontology-wizard");
    await wizard.getByRole("button", { name: t("ontology.advanced") }).click();
    await wizard.getByText(t("ontology.import"), { exact: true }).click();
    await wizard.getByRole("button", { name: t("ontology.file") }).waitFor();
    await wizard.getByText(t("ontology.question")).scrollIntoViewIfNeeded();
    await shot(page, "78-ontology-wizard-more");
  },
  // 79b. /ontology словами: предложение онтолога — превью мастера в карточке с одной кнопкой; ответ, который не похож
  // на схему, — «Не получилось» и «Изменить описание».
  async "79b-ontologist-proposal"(page) {
    const crystal = "0193b7c2-0000-7000-8000-00000000c001";
    const step = (n, result) => ({
      ...dialogueStep(n, "ontologist", "completed", null),
      result,
    });
    const preview = {
      preview: "0193b7c2-0000-7000-8000-00000000c002",
      generation: 2,
      digest: "a".repeat(64),
      records: 14,
      links: 6,
      move: 0,
      source: {},
      definitions: {
        concepts: [
          { scheme: "kind", code: "sample", label: { ru: "Образец", en: "Sample" } },
          { scheme: "rel", code: "made_of", label: { ru: "сделан из", en: "made of" } },
        ],
        templates: [],
      },
      diff: { added: ["concept.kind.sample", "concept.rel.made_of"], removed: [], changed: [] },
      conflicts: [],
    };
    const proposal = {
      message: "/ontology Образцы для опытов с клеем",
      job: { ...dialogueJob(5, "completed", [step(1, { crystal, preview })], null).job },
    };
    const invalid = {
      message: "/ontology Что-нибудь про клей",
      job: { ...dialogueJob(6, "completed", [step(2, { crystal, invalid: true })], null).job },
    };
    const panel = await catalystChat(page, { items: [proposal, invalid] });
    const card = panel.locator(".cat-ontology");
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(page, "79b-ontologist-proposal", {
      card: await box(card),
      apply: await card.getByRole("button", { name: t("ontology.apply") }).count(),
    });
    // не получилось: слова запроса возвращаются в поле
    const edit = panel.getByRole("button", { name: t("dialogue.ontology_edit") });
    await edit.scrollIntoViewIfNeeded();
    await shot(page, "79b-ontologist-invalid", { button: await box(edit) });
  },
  // 79. Один вопрос на задачу «ключ API или подождать»: по каждой причине, ожидание подписки со временем следующей
  // попытки, повторённая попытка под «Подробнее», вопрос без ответа и причина, по которой проверка остановилась.
  async "79-catalyst-question"(page) {
    for (const reason of SWITCH_REASONS) {
      const panel = await catalystChat(page, { items: [questionItem(reason)] });
      const question = panel.locator(".resource-decision");
      await question.waitFor();
      await question.scrollIntoViewIfNeeded();
      await shot(page, `79-catalyst-question-${reason.replaceAll("_", "-")}`, {
        question: await box(question),
      });
    }
    // the wait in its forms: the subscription today, tomorrow, after the job's deadline; a retry of its own;
    // amemo's own runs of the day; a job the service holds, and one with no model to go on with
    for (const [name, item] of WAITS()) {
      const waiting = await catalystChat(page, { items: [item] });
      const wait = waiting.locator(".resource-decision");
      await wait.waitFor();
      await wait.scrollIntoViewIfNeeded();
      await shot(page, `79-catalyst-${name}`, { question: await box(wait) });
    }
    // an answer whose step went to another connection: said under «Подробнее»; then a question without an answer
    const done = await catalystChat(page, { items: [answeredItem(HEIGHTS)] });
    await done.locator(".cat-finding").waitFor();
    await done.getByRole("button", { name: t("dialogue.revision_details") }).click();
    const made = done.locator(".cat-more").getByText(t("dialogue.attempt_replaced"));
    await made.waitFor();
    await made.scrollIntoViewIfNeeded();
    await shot(page, "79-catalyst-replaced", { line: await box(made) });
    const silent = await catalystChat(page, { items: [answeredItem()] });
    const retry = silent.getByRole("button", { name: t("chat.retry_send") });
    await retry.waitFor();
    await shot(page, "79-catalyst-no-answer", { button: await box(retry) });
    const panel = await catalystChat(page, { reports: true, stopped: true });
    const report = await openReport(panel, REPORT_STOPPED.id);
    await shot(page, "79-catalyst-revision-stopped", { report: await box(report) });
    // a revision that waits for the subscription says so, not «Ожидает бюджета»
    const waits = await catalystChat(page, { reports: true, waiting: true });
    const waitingReport = await openReport(waits, REPORT_WAITING.id);
    if (((await waitingReport.textContent()) ?? "").includes(t("dialogue.states.waiting_budget")))
      throw new Error("проверка, которая ждёт подписку, говорит «Ожидает бюджета»");
    await shot(page, "79-catalyst-revision-waiting", { report: await box(waitingReport) });
    // Settings: several waiting jobs, each block says which job it is
    await keeperMocks(page);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/settings"),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(CATALYST_SETTINGS),
        }),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/jobs"),
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ jobs: SETTINGS_JOBS() }),
            })
          : route.continue(),
    );
    await openKeeper(page);
    const listed = page.locator(".resource-decision").first();
    await listed.waitFor();
    const section = page.locator("section", { has: page.locator("#job-decisions") }).last();
    await listed.scrollIntoViewIfNeeded();
    await shot(page, "79-catalyst-settings-jobs", { card: await box(section) });
  },

  // 80. Каталист отвечает тем, что предлагает: «что нового» карточками и пустой ответ одной строкой; предложение
  // записи — имя кристалла, связи по названиям с галочками, выбор «заметка или вопрос»; ответ одной модели по файлу,
  // прочитанному не целиком, с «Проверить и сохранить»; вопрос перед долгой проверкой.
  async "80-catalyst-offer"(page) {
    const hits = await (
      await api.request.get(`${base}/api/v1/search?q=${encodeURIComponent("точка росы")}`)
    ).json();
    const real = hits.items
      .filter((h, i, all) => all.findIndex((x) => x.ref === h.ref) === i)
      .slice(0, 2)
      .map((h) => ({ ref: h.ref, revision: 1, label: h.label ?? h.ref }));
    if (real.length < 2) throw new Error("образец: мало записей о точке росы");
    const day = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
    const turn = (n, question, answer, sources) => ({
      id: `0193b7c2-0000-7000-8000-00000000f4${n}0`,
      thread: QUESTION_THREAD,
      task: "ask",
      created_at: day(0.01 * n),
      question,
      answer,
      sources,
      statistics: null,
      grouping: null,
      followups: [],
    });
    const turns = [
      turn(
        1,
        "Что нового по теме точки росы?",
        "Две новости о точке росы: одна новая запись и один закрытый вопрос.",
        [
          { ...real[0], snippet: `${t("dialogue.record_kinds.note")} · Борис Ким · ${day(1).slice(0, 10)}` },
          { ...real[1], snippet: `Вопрос закрыт · Вера Петрова · ${day(2).slice(0, 10)}` },
        ],
      ),
      turn(2, "Что нового по теме мачты?", "Нового нет.", []),
    ];
    const atom = real[0].ref.slice(4);
    const source = {
      atom,
      crystal: "0193b7c2-0000-7000-8000-0000000000c1",
      number: 1,
      field: "body",
      language: "ru",
      start: 0,
      end: 18,
      quote: "Точка росы зависит",
    };
    const finding = {
      kind: "hypothesis",
      claim: "Точку росы считают по температуре и влажности воздуха.",
      status: "supported",
      alternative: "",
      limitations: "",
      action: "",
      evidence: [source],
      unverified: false,
    };
    const completed = (step) => ({ ...step, result: { findings: [finding] } });
    const offerItem = dialogueJob(4, "completed", [
      completed(dialogueStep(1, "dialectician", "completed", null)),
      completed(dialogueStep(1, "reviewer", "completed", null)),
    ]);
    const answer = {
      ...dialogueStep(1, "catalyst", "completed", null),
      step: "answer",
      result: { findings: [finding], read: [{ name: "Паспорт датчика.pdf", pages: 12, total: 80 }] },
    };
    const answerItem = {
      message: "Что в паспорте о точке росы?",
      job: {
        id: "0193b7c2-0000-7000-8000-00000000f150",
        state: "completed",
        version: 2,
        steps: [answer],
        proposal: null,
      },
    };
    let kind = "note";
    await page.route(
      (url) => /\/api\/v1\/catalyst\/dialogue\/[^/]+\/proposal$/.test(url.pathname),
      (route) => {
        const body = route.request().postDataJSON();
        kind = body.kind ?? kind;
        const kept = body.links ?? real.map((r) => r.ref);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "0193b7c2-0000-7000-8000-00000000f401",
            fingerprint: `fp-${kind}-${kept.length}`,
            before: "",
            after: finding.claim,
            destination: "0193b7c2-0000-7000-8000-0000000000c2",
            destination_name: "От агентов",
            dependencies: kept,
            links: real.map((r) => ({ ref: r.ref, title: r.label, kept: kept.includes(r.ref) })),
            kinds: ["note", "question"],
            record_kind: kind,
          }),
        });
      },
    );
    const panel = await catalystChat(page, { items: [offerItem, answerItem], turns });
    const cards = panel.locator(".reccards").first();
    await cards.locator(".reccard__title").first().waitFor();
    await cards.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, "80-catalyst-news", { cards: await box(cards) });
    const none = panel.locator(".chat-turn").filter({ hasText: "Нового нет." }).last();
    await none.scrollIntoViewIfNeeded();
    await shot(page, "80-catalyst-news-none", { turn: await box(none) });
    // the line of pages read of a file read in part
    const read = panel.getByText(
      t("dialogue.pages_read").replace("{{read}}", "12").replace("{{total}}", "80"),
    );
    await read.waitFor();
    await read.scrollIntoViewIfNeeded();
    await shot(page, "80-catalyst-pages-read", { line: await box(read) });
    // the offer of a reviewed finding
    const card = panel.locator(".cat-finding").first();
    await card.locator(".uifold__trigger").first().click();
    await card.getByRole("button", { name: t("dialogue.create") }).click();
    const offer = card.locator(".cat-finding__offer");
    await offer.getByText("От агентов").waitFor();
    await offer.scrollIntoViewIfNeeded();
    await shot(page, "80-catalyst-offer", { offer: await box(offer) });
    await offer.getByText(real[1].label).click();
    await page.waitForTimeout(400);
    await offer.getByRole("button", { name: new RegExp(t("dialogue.record_kind")) }).click();
    await page.getByRole("option", { name: t("dialogue.record_kinds.question") }).click();
    await page.waitForTimeout(400);
    await shot(page, "80-catalyst-offer-question", { offer: await box(offer) });
    // a deep revision of an ordinary crystal: more runs than a day holds, said in days
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/revision/preview"),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            crystal_names: ["Образец"],
            report: "0193b7c2-0000-7000-8000-00000000f501",
            scope: { crystals: ["0193b7c2-0000-7000-8000-0000000000c1"] },
            atoms: 25,
            mode: "incremental",
            max_calls: 175,
            max_cost: 0,
            days: 6,
          }),
        }),
    );
    const field = panel.getByRole("textbox").last();
    await field.fill("/deep_revision");
    await field.press("Enter");
    const ask = panel.getByRole("region", { name: t("dialogue.revision_ask", { name: "Образец" }) });
    await ask.waitFor();
    await ask.scrollIntoViewIfNeeded();
    await shot(page, "80-catalyst-revision-days", { card: await box(ask) });
    await ask.getByRole("button", { name: t("chat.cancel") }).click();
    // a record chosen by [[ is a chip with its title, never its id (the service answers the mention list)
    await field.fill("Что пишут о [[точка");
    const choice = panel.locator("button.chat-chip").first();
    await choice.waitFor();
    await choice.click();
    const chips = panel.getByRole("region", { name: t("dialogue.context") });
    await chips.locator("li").first().waitFor();
    const chip = await chips.locator("li").first().textContent();
    if (/[0-9a-f]{8}-[0-9a-f]{4}-/.test(chip ?? "")) throw new Error(`id in a chip: ${chip}`);
    // one pick is one chip, and a chip is one line however long its title (it ends in an ellipsis)
    const items = chips.locator("li.chat-chip");
    if ((await items.count()) !== 1) throw new Error(`one pick, ${await items.count()} chips`);
    const height = (await items.first().boundingBox())?.height ?? 0;
    if (height > 48) throw new Error(`a chip of ${height}px: more than one line`);
    await shot(page, "80-catalyst-chips", { chips: await box(chips) });
  },

  // 60–69. работа команды (спецификация 2026-12-14-amemo-team-screens-design): «Новое» с событиями всех видов,
  // пустое и без связи; форма отклонения пустая, с ошибкой и заполненная; страница отклонения; заменённая запись
  // с цепочкой; закрытый вопрос; виды записей у администратора, у участника и подтверждение выключения.
  async "60-news-events"(page) {
    await newsMocks(page, { events: NEWS_EVENTS });
    await open(page, "/ui/news");
    await page.locator(".tw-news__row").first().waitFor();
    await shot(page, "60-news-events");
    if (phone) {
      await openMenu(page);
      await shot(page, "60-news-sidebar");
    }
  },
  async "61-news-empty"(page) {
    await newsMocks(page, { events: [], mark: "2026-12-14T17:20:00+00:00" });
    await open(page, "/ui/news");
    await page.locator(".tw-news__empty").waitFor();
    await shot(page, "61-news-empty");
  },
  async "62-news-offline"(page) {
    await newsMocks(page, { events: NEWS_EVENTS.slice(0, 3), offline: true });
    await open(page, "/ui/news");
    await page.locator(".tw-band--warn").waitFor();
    await shot(page, "62-news-offline");
  },
  async "63-deviation-empty"(page) {
    await open(page, "/ui/new?kind=deviation");
    await page.locator(".tw-form").waitFor();
    await shot(page, "63-deviation-empty");
  },
  async "64-deviation-error"(page) {
    await open(page, "/ui/new?kind=deviation");
    await page.getByRole("button", { name: t("teamwork.deviation.was_text") }).click();
    await page.getByLabel(t("teamwork.deviation.was"), { exact: true }).fill("Мачта 2 м по проекту");
    await page
      .getByLabel(t("teamwork.deviation.failed"), { exact: true })
      .fill("Грунт на площадке не держит анкер мачты.");
    // the bar on top has a button of the same name: a new thought
    await page
      .locator(".tw-form")
      .getByRole("button", { name: t("teamwork.deviation.save") })
      .click();
    await page.getByText(t("teamwork.deviation.missing.decided")).waitFor();
    await shot(page, "64-deviation-error");
  },
  async "65-deviation-filled"(page) {
    const was = await find("Ставим мачту");
    await open(page, `/ui/new?kind=deviation&was=${encodeURIComponent(was)}`);
    await page.locator(".tw-form__chip").first().waitFor();
    await page
      .getByLabel(t("teamwork.deviation.failed"), { exact: true })
      .fill("Грунт на площадке не держит анкер мачты: пробное вытягивание дало 40 % от расчёта.");
    await page
      .getByLabel(t("teamwork.deviation.decided"), { exact: true })
      .fill("Поставили мачту на 1,5 м на бетонном основании. Датчик ветра перенесли на крышу павильона.");
    await shot(page, "65-deviation-filled");
  },
  // a deviation from a file: the button on the file page, «Было» is the document
  async "65-deviation-from-file"(page) {
    await open(page, "/ui/");
    const id = await page.evaluate(async () => {
      const r = await fetch("/api/v1/objects?limit=1");
      const j = await r.json();
      return String(j.items[0].id).replace(/^obj:/, "");
    });
    await open(page, `/ui/object/${id}`);
    await page.getByRole("button", { name: t("teamwork.deviation.menu") }).click();
    await page.locator(".tw-form__chip").first().waitFor();
    await shot(page, "65-deviation-from-file");
  },
  async "66-deviation-page"(page) {
    await open(page, "/ui/");
    const made = await teamWorkRecords(page);
    await open(page, `/ui/atom/${encodeURIComponent(made.deviation)}`);
    await page.locator(".prose > h2").nth(1).waitFor();
    await shot(page, "66-deviation-page");
  },
  async "67-superseded-chain"(page) {
    await open(page, "/ui/");
    const made = await teamWorkRecords(page);
    await open(page, `/ui/atom/${encodeURIComponent(made.original)}`);
    await page.locator(".tw-band--warn").waitFor();
    await page.locator(".tw-chain").waitFor();
    await shot(page, "67-superseded");
    await page.locator(".tw-chain").scrollIntoViewIfNeeded();
    await shot(page, "67-superseded-chain");
  },
  async "68-question-closed"(page) {
    await open(page, "/ui/");
    const made = await teamWorkRecords(page);
    await open(page, `/ui/atom/${encodeURIComponent(made.question)}`);
    await page.locator(".tw-state").waitFor();
    await shot(page, "68-question-closed");
  },
  // the decision page: a text as every other one, its date among the properties
  async "68-decision-page"(page) {
    await open(page, "/ui/");
    const made = await teamWorkRecords(page);
    await open(page, `/ui/atom/${encodeURIComponent(made.answer)}`);
    await page.locator(".prose p").first().waitFor();
    await shot(page, "68-decision-page", {
      props: await page.locator(".props .k").allTextContents(),
    });
  },
  // an open question: «Ответить» with its two ways, and the picker of a decision
  async "68-question-open"(page) {
    await open(page, "/ui/");
    const question = await openQuestion(page);
    await open(page, `/ui/atom/${encodeURIComponent(question)}`);
    await page.locator(".tw-state[data-state=open]").waitFor();
    await shot(page, "68-question-open");
    await page.getByRole("button", { name: t("teamwork.answer.menu") }).click();
    await page.getByRole("menuitem", { name: t("teamwork.answer.new") }).waitFor();
    await shot(page, "68-question-answer-menu");
    await page.getByRole("menuitem", { name: t("teamwork.answer.pick") }).click();
    const dialog = page.getByRole("dialog", { name: t("teamwork.answer.which") });
    await dialog.waitFor();
    await dialog.getByRole("combobox").fill("Мачту");
    await dialog.getByRole("option").first().waitFor();
    await shot(page, "68-question-answer-pick");
  },
  // «Новое решение»: the form of a decision with the link «отвечает на» already set
  async "68-decision-for-question"(page) {
    await open(page, "/ui/");
    const question = await openQuestion(page);
    await open(page, `/ui/new?kind=decision&answers=${encodeURIComponent(question)}`);
    await page.locator(".prop .pill").first().waitFor();
    await shot(page, "68-decision-for-question");
  },
  // one text with everything Markdown gives, read and then edited: the same sizes, edges and colours in both
  async "68-text-look"(page) {
    const ref = await find("Проверить крепление мачты");
    await page.route(
      (u) => decodeURIComponent(u.pathname).endsWith(`/records/${ref}`),
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const view = await (await route.fetch()).json();
        return json(route, { ...view, payload: { ...view.payload, body: { ru: MARKED_TEXT } } });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}`);
    await page.locator(".prose table").waitFor();
    await shot(page, "68-text-look");
    await page.locator(".prose pre").scrollIntoViewIfNeeded();
    await shot(page, "68-text-look-end");
    await page.locator("details.callout > summary").click();
    await page.locator(".prose .task").last().scrollIntoViewIfNeeded();
    await shot(page, "68-text-look-callouts");
    await page.keyboard.press("ControlOrMeta+e");
    const code = page.locator(".cm--edit .cm-lp-pre").last();
    await code.waitFor();
    await shot(page, "68-text-look-editor");
    await code.scrollIntoViewIfNeeded();
    await shot(page, "68-text-look-editor-end");
    await page.locator(".cm--edit .cm-lp-co-head").last().scrollIntoViewIfNeeded();
    await shot(page, "68-text-look-editor-callouts");
  },
  // Only this scene gives the note a style. The side panel is folded so there is room for the wide column.
  async "68-text-style"(page) {
    const ref = await find("Проверить крепление мачты");
    const style = { font: "mono", size: "small", width: "wide" };
    await page.route(
      (u) => u.pathname === "/api/v1/templates",
      async (route) => {
        const forms = await (await route.fetch()).json();
        return json(
          route,
          forms.map((x) => (x.code === "note" ? { ...x, style } : x)),
        );
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}`);
    const read = page.locator('.prose[data-width="wide"]');
    await read.waitFor();
    const before = await box(read);
    await shot(page, "68-text-style", { text: before });
    await page.keyboard.press("ControlOrMeta+e");
    const edit = page.locator('.cm--edit[data-width="wide"]');
    await edit.waitFor();
    const after = await box(edit);
    sameWidth("68-text-style", "text", before?.width, after?.width);
    await shot(page, "68-text-style-editor", { text: after });
  },
  // pictures of a text by their address: the rows that wait, the whole address in each, and one that is never asked;
  // after a press the picture with its words under it, and one that did not open. No site is asked: the scene answers
  // for the service
  async "68-text-pictures"(page) {
    await page.setContent(
      '<svg width="340" height="190" style="display:block"><path fill="#e8efe3" d="M0 0h340v190H0z"/>' +
        '<path fill="#c4cebe" d="M24 24h110v64H24zM196 40h120v120H196z"/>' +
        '<circle cx="96" cy="136" r="9" fill="#b4642c"/>' +
        '<path fill="none" stroke="#78846f" stroke-width="5" d="M0 108h340M164 0v190"/></svg>',
    );
    const plan = await page.locator("svg").screenshot();
    const here = new Set();
    await page.route(
      (u) => u.pathname.endsWith("/api/v1/pictures"),
      (route) => {
        const { urls, load } = route.request().postDataJSON();
        const items = urls.map((url) => {
          if (load && !/gone|^http:/.test(url)) here.add(url);
          if (here.has(url)) return { url, state: "here", src: "/api/v1/pictures/plan" };
          return { url, state: load || url.startsWith("http:") ? "failed" : "ask", src: null };
        });
        return json(route, { items });
      },
    );
    await page.route(
      (u) => u.pathname.endsWith("/api/v1/pictures/plan"),
      (route) => route.fulfill({ status: 200, contentType: "image/png", body: plan }),
    );
    const ref = await find("Проверить крепление мачты");
    const address = "https://example.org/планы/площадка.png?q=мачта%20у%20павильона&n=ключ%20от%20склада";
    const body = [
      "Мачту ставим у павильона, подъезд с востока.",
      `![План площадки с местом мачты](${address})`,
      "![](https://gone.example/photo.jpg)",
      "![Прежний план](http://example.org/old.png)",
      "Основание проверить до монтажа.",
    ].join("\n\n");
    await page.route(
      (u) => decodeURIComponent(u.pathname).endsWith(`/records/${ref}`),
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const view = await (await route.fetch()).json();
        return json(route, { ...view, payload: { ...view.payload, body: { ru: body } } });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}`);
    await page.locator(".pic__row").nth(1).waitFor();
    await shot(page, "68-text-pictures");
    const places = await page.locator(".pic").all();
    for (const place of places.slice(0, 2)) await place.getByRole("button").click();
    await page.locator('.pic[data-state="here"]').waitFor();
    await page.locator('.pic[data-state="failed"]').nth(1).waitFor();
    await page.waitForTimeout(400);
    await shot(page, "68-text-pictures-shown");
  },
  // «Поправить оформление»: its line in «⋯» of a record with a crooked layout, then the tidied text with «Отменить»
  async "68-text-tidy"(page) {
    const ref = await find("Проверить крепление мачты");
    const crooked = "Осмотр мачты:\n• хомуты\n• растяжки\n## Замеры\nНатяжение  3,2 кН -- в норме.";
    await page.route(
      (u) => decodeURIComponent(u.pathname).endsWith(`/records/${ref}`),
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const view = await (await route.fetch()).json();
        return json(route, { ...view, payload: { ...view.payload, body: { ru: crooked } } });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}`);
    await page.locator(".prose p").first().waitFor();
    await page.getByRole("button", { name: t("record.more") }).click();
    const item = page.getByRole("menuitem", { name: t("record.tidy") });
    await item.waitFor();
    await item.hover();
    await shot(page, "68-text-tidy-menu");
    await item.click();
    await page.locator(".prose li").first().waitFor();
    await shot(page, "68-text-tidy");
    await page.locator(".undo button").click(); // nothing is written
  },
  // the same text away from the page of a record: a record of a foreign crystal and a Markdown file, each opened first
  async "68-text-outside"(page) {
    const crystal = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
    const wire = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c";
    await page.route(
      (u) => u.pathname.endsWith(`/far/records/${wire}`),
      (route) =>
        json(route, {
          crystal: { id: crystal, name: "Кампус" },
          wire,
          page: { payload: { kind: "note", label: { ru: "Осмотр мачты" }, body: { ru: MARKED_TEXT } } },
          state: "fresh",
          kept: true,
          opened_at: null,
          own: null,
        }),
    );
    await open(page, `/ui/far/${crystal}/${wire}`);
    await page.locator(".prose table").waitFor();
    await shot(page, "68-text-far");
    const file = await page.evaluate(async () => {
      const r = await fetch("/api/v1/objects?limit=1");
      return String((await r.json()).items[0].id).replace(/^obj:/, "");
    });
    await page.route(
      (u) => u.pathname.endsWith(`/objects/${file}`),
      async (route) => {
        const view = await (await route.fetch()).json();
        const md = { original_name: "Осмотр мачты.md", media_type: "text/markdown" };
        return json(route, { ...view, ...md, pages: null, sheets: null, cited_by: [] });
      },
    );
    await page.route(
      (u) => u.pathname.includes(`/objects/${file}/versions/`) && u.pathname.endsWith("/text"),
      (route) => json(route, { pages: [`# Осмотр мачты\n\n${MARKED_TEXT}`] }),
    );
    await open(page, `/ui/object/${file}`);
    await page.locator(".mdfile table").waitFor();
    await page.locator(".mdfile").scrollIntoViewIfNeeded();
    await shot(page, "68-text-file");
  },
  async "69-kinds-admin"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }] });
    await kindsMock(page, teamId(0), ["decision", "deviation", "question", "note"]);
    await openKinds(page, NAMES[0]);
    await shot(page, "69-kinds-admin");
    // вид с записями: подтверждение; «Отмена» — список не меняется
    await page.getByRole("switch", { name: /^Решение:/ }).click({ force: true });
    await page.getByRole("alertdialog").waitFor();
    await shot(page, "69-kinds-confirm");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("teamwork.kinds.cancel") })
      .click();
  },
  async "69-kinds-member"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync" }] });
    await kindsMock(page, teamId(0), ["decision", "deviation", "question", "note"]);
    await openKinds(page, NAMES[0]);
    await shot(page, "69-kinds-member");
  },
  async "69-kinds-personal"(page) {
    await openKinds(page, null);
    await shot(page, "69-kinds-personal");
  },
  // 70. «Имя» в профиле пишет имя человека в службу (PATCH /identity): им подписана история его записи; в конце
  // сцены имя возвращается прежним, чтобы другие сцены видели образец как есть
  async "70-profile-name"(page) {
    await openPlace(page, "profile");
    const field = page
      .locator(".setwin")
      .getByRole("textbox", { name: t("settings.displayName"), exact: true });
    await field.waitFor();
    const before = await field.inputValue();
    await field.fill("Анна Белова");
    await field.press("Enter");
    await page.locator(".setwin .setvalue").getByText("Анна Белова").waitFor();
    await shot(page, "70-profile-name");
    // a record of the person: «Записал» and the line under it show the new name
    const { items } = await (await page.request.get(`${base}/api/v1/records?author=mine&limit=1`)).json();
    if (items?.[0]) {
      await open(page, `/ui/atom/${encodeURIComponent(items[0].ref)}`, 2000);
      const line = page.locator(".props").getByText("Анна Белова").first();
      await line.waitFor();
      await shot(page, "70-profile-name-record", { line: await box(line) });
      await openPlace(page, "profile");
    }
    await field.fill(before);
    await field.press("Enter");
    await page.locator(".setwin .setvalue").getByText(before).waitFor();
  },
  // 75. импорт в выбранный кристалл (POST /bundles/import с crystal): заметка Markdown, выбор кристалла, пробный
  // импорт и итог с именем кристалла
  async "75-bundle-import-crystal"(page) {
    const made = await ensureCrystals(page);
    const target = Object.keys(made)[0];
    const note = join(mkdtempSync(join(tmpdir(), "amemo-import-")), "Обход мачты.md");
    writeFileSync(note, "# Обход мачты\n\nРастяжки подтянуты после ветра, крепления целы.\n");
    await openStorage(page);
    // «Импорт и экспорт» opens under one line of the crystals section
    await page.getByRole("button", { name: t("settings.s_bundles") }).click();
    await page.getByRole("tab", { name: t("bundles.tab_import") }).click();
    const flow = page.locator(".bimport");
    await flow.locator("input[type=file]").setInputFiles(note);
    // the app's select: a button named «<value> <label>», its entries in the .crymenu list
    const select = flow.getByRole("button", { name: new RegExp(`${t("bundles.crystal")}$`) });
    await select.waitFor();
    await select.click();
    await page.locator(".crymenu").getByRole("option", { name: target, exact: true }).click();
    await select.scrollIntoViewIfNeeded();
    await shot(page, "75-bundle-import-crystal", { flow: await box(flow) });
    await flow.getByRole("button", { name: t("bundles.dry") }).click();
    await flow.getByRole("button", { name: t("bundles.import") }).click();
    const done = flow.locator(".bdone");
    await done.waitFor();
    await done.scrollIntoViewIfNeeded();
    await shot(page, "75-bundle-import-done", { done: await box(done) });
  },
  // 74. снова в существующий кристалл (сцена 36 перенесла образец в «Заметки Obsidian»): копия папки с одной
  // изменённой, одной удалённой и одной новой заметкой — просмотр «Что изменится», затем итог с пропавшими
  async "74-migration-again"(page) {
    // the same vault folder as scene 36 (its source is the folder name), with one changed, one gone and one new note
    const vault = join(mkdtempSync(join(tmpdir(), "amemo-vault-")), "obsidian-vault");
    cpSync(join(here, "..", "..", "tests", "fixtures", "obsidian-vault"), vault, { recursive: true });
    writeFileSync(join(vault, "Входящие", "Идея.md"), "# Идея\n\nДругой текст идеи.\n");
    rmSync(join(vault, "Справочник.md"));
    writeFileSync(join(vault, "Новое.md"), "# Новое\n\nЗаметка после первого переноса.\n");
    // a note edited in amemo since the import is shown as the service would list it (the sample has none)
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/migrations/inspect"),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (body.into) {
          body.into.edited = 1;
          body.into.edited_list = ["Проекты/Кампус/Снег.md"];
        }
        await route.fulfill({ response, json: body });
      },
    );
    await openStorage(page);
    await page.getByRole("button", { name: t("migrate.entry") }).click();
    const path = page.getByLabel(t("migrate.folder"), { exact: true });
    await path.fill(vault);
    await path.press("Enter");
    await page.getByLabel(t("migrate.name")).waitFor();
    // «В существующий» takes the crystal that already holds this vault (scene 36 moved it into «Заметки Obsidian»)
    // the row is what a person presses; React Aria's hidden input lies under it
    await page.locator(".migr__foot .uiradio", { hasText: t("migrate.target_into") }).click();
    const changes = page.getByRole("region", { name: t("migrate.into_title") });
    await changes.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "74-migration-into-preview", { changes: await box(changes) });
    await page.locator(".migr__foot > button").click();
    await page.locator(".migr__done").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(400);
    await shot(page, "74-migration-into-result");
  },
  // 73. «Проекты»: привязать папку к кристаллу из настроек (POST /projects/bind), другая привязка — только явно,
  // отвязать (POST /projects/unbind). Папка — временный репозиторий на машине службы: .amemo.toml пишется туда
  async "73-projects-bind"(page) {
    const folder = mkdtempSync(join(tmpdir(), "amemo-project-"));
    mkdirSync(join(folder, ".git"));
    const made = await ensureCrystals(page);
    await openStorage(page);
    const block = page.locator(".crystals-set__projects");
    await block.waitFor();
    await block.getByRole("button", { name: t("crystals.project_bind") }).click();
    const form = block.getByRole("form", { name: t("crystals.project_bind") });
    await form.waitFor();
    await form.scrollIntoViewIfNeeded();
    await shot(page, "73-projects-bind-form", { form: await box(form) });
    await form.getByRole("textbox", { name: t("crystals.project_folder") }).fill(folder);
    const [first, second] = Object.values(made);
    await form.getByRole("button", { name: new RegExp(`${t("crystals.project_crystal")}$`) }).click();
    await page.locator(`.crymenu [role="option"]:has([data-value="${first.id}"])`).click();
    await form.getByRole("button", { name: t("crystals.project_bind_do") }).click();
    const row = block.locator(".cryrow__item", { hasText: folder });
    await row.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "73-projects-bound", { block: await box(block) });
    await block.getByRole("button", { name: t("crystals.project_bind") }).click();
    await form.getByRole("textbox", { name: t("crystals.project_folder") }).fill(folder);
    await form.getByRole("button", { name: new RegExp(`${t("crystals.project_crystal")}$`) }).click();
    await page.locator(`.crymenu [role="option"]:has([data-value="${second.id}"])`).click();
    await form.getByRole("button", { name: t("crystals.project_bind_do") }).click();
    await form.locator(".projbind__confirm").waitFor();
    await shot(page, "73-projects-bind-replace", { form: await box(form) });
    await form.getByRole("button", { name: t("crystals.project_cancel") }).click();
    await row.getByRole("button", { name: t("crystals.project_unbind") }).click();
    await row.getByText(t("crystals.project_unbind_confirm")).waitFor();
    await shot(page, "73-projects-unbind-confirm", { row: await box(row) });
    await row
      .getByRole("alert")
      .getByRole("button", { name: t("crystals.project_unbind") })
      .click();
    await block.getByText(t("crystals.project_unbound")).waitFor();
    await shot(page, "73-projects-unbound", { block: await box(block) });
  },
  // 72. переезд в приложении для компьютера: рядом с путём — системное окно выбора папки (pick_folder). Окна здесь
  // нет, поэтому __TAURI__ подменяется: «окно» сразу отвечает папкой образца, и перенос показывает просмотр
  async "72-migration-folder-dialog"(page) {
    const vault = join(here, "..", "..", "tests", "fixtures", "obsidian-vault");
    await page.addInitScript((folder) => {
      window.__TAURI__ = {
        core: { invoke: async (cmd) => (cmd === "pick_folder" ? folder : null) },
      };
    }, vault);
    await ensureCrystals(page);
    await openStorage(page);
    await page.getByRole("button", { name: t("migrate.entry") }).click();
    const browse = page.getByRole("button", { name: t("migrate.folder_pick") });
    await browse.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "72-migration-folder-dialog", { row: await box(page.locator(".migr__pick")) });
    await browse.click();
    await page.getByLabel(t("migrate.name")).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "72-migration-folder-picked");
    await page.locator(".migr__back").click();
  },
  // 105–106. «Люди» (net-4): раздел настроек со своей строкой и «Знакомы», страница человека по нажатию на строку
  async "105-people"(page) {
    await openPlace(page, "profile/people");
    const win = page.locator(".setwin");
    const people = win.locator(".people");
    await people.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "105-people", { list: await box(people) });
    await people.locator(".people__row").last().click();
    await page.locator(".people__page").waitFor();
    await page.waitForTimeout(300);
    await shot(page, "106-person");
  },
  // 107. Pass Card (net-12, net-13): «Показать Pass Card» в окне подключения — выключен, включён — сама карточка;
  // ответ сервера подменён (RemotePreview с people), карточка своя, из сцены 00
  async "107-people-connect-card"(page) {
    await fakeTeam(page, { states: [] });
    await page.route("**/api/v1/remotes/preview", (route) =>
      json(route, {
        url: TEAM_URL,
        crystal: { id: teamId(20), name: "Метеостанция" },
        role: "member",
        label: "Метеостанция",
        device: false,
        expires_at: "2026-12-21T10:00:00Z",
        name: "meteo",
        connected: false,
        detached: false,
        people: true,
      }),
    );
    await openStorage(page);
    await page.getByRole("button", { name: t("team.connect"), exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("team.connect_title") });
    await dialog
      .getByLabel(t("team.link"))
      .fill("https://team.example.org/join#m3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9");
    const sw = dialog.getByRole("switch", { name: t("people.card.switch") });
    await sw.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "107-people-connect-card", { dialog: await box(dialog) });
    await sw.click();
    const card = dialog.locator(".pcard");
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "107-people-connect-card-on", { dialog: await box(dialog), card: await box(card) });
  },
  // 108. Чужая Pass Card (a20): малые портреты в «Людях» и страница человека с его карточкой, лицо и оборот; карточку
  // даёт только сервер команды, поэтому оба ответа подменены
  async "108-person-card"(page) {
    const who = "0193b7c2-0000-7000-8000-00000000b001";
    const id = "Zk3vQ8mX1rT5yB7nC2dF9gH4jL6pS0wEaUoIiKtRqMx";
    const row = (n, name, portrait) => ({
      who: n ? `0193b7c2-0000-7000-8000-00000000b00${n + 1}` : who,
      portrait,
      name,
      num: null,
      label: null,
      met: [{ crystal: "Метеостанция", host: null }],
      removed: false,
      also: [],
    });
    const boris = row(0, "Борис Крылов", id);
    await page.route(
      (u) => u.pathname === "/api/v1/people",
      async (route) => {
        const got = await route.fetch();
        const body = await got.json();
        const met = [boris, row(1, "Вера Соколова", `${id.slice(5)}${id.slice(0, 5)}`), row(2, "Глеб", null)];
        return route.fulfill({ response: got, json: { ...body, met, met_count: met.length } });
      },
    );
    notTimed.add(`/api/v1/people/${who}`);
    await page.route(
      (u) => u.pathname === `/api/v1/people/${who}`,
      (route) =>
        json(route, {
          ...boris,
          me: false,
          ids: [{ id, now: true, by: "Метеостанция" }],
          like: null,
          same_id: null,
          signed: { n: 40, all: 52 },
          card: {
            id,
            name: boris.name,
            about: "Монтаж мачт. Проверяю крепления после ветра.",
            site: "krylov.example.org",
            link: "boris@example.org",
            at: "2026-12-24",
            gone: false,
            by: null,
            sig: id.repeat(78).slice(0, 3312),
            verified: true,
          },
          claim: null,
          claims: 0,
        }),
    );
    await openPlace(page, "profile/people");
    const people = page.locator(".setwin .people");
    await people.getByRole("button", { name: /Борис Крылов/ }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, "108-people-portraits", { list: await box(people) });
    await people.getByRole("button", { name: /Борис Крылов/ }).click();
    const card = page.locator(".people__page .pcard");
    await card.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "108-person-card", { card: await box(card) });
    await card.getByRole("button", { name: t("pcard.back"), exact: true }).click();
    await page.waitForTimeout(400);
    await shot(page, "108-person-card-back");
  },
  // 109. Команда облачного кристалла, администратор: «Чужие Pass Card: 1 240» с переключателем
  async "109-team-outside-cards"(page) {
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }], passOn: true, chain: true });
    let brought = true;
    await page.route(
      (u) => /\/api\/v1\/crystals\/[^/]+\/team\/people$/.test(u.pathname),
      (route) => {
        if (route.request().method() === "PUT") brought = route.request().postDataJSON().brought;
        return json(route, { brought, count: 1240 });
      },
    );
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    const sw = page.locator(".teamsec").getByRole("switch", { name: /^Чужие Pass Card: / });
    await sw.waitFor();
    await sw.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "109-team-outside-cards", { checked: await sw.isChecked() });
  },
  // 118. The change of the owner (a20): «Назначить владельцем» with the id and the password, with an id only the
  // server vouches for, then «О кристалле» of the former owner and of the new one; the answers are faked, nothing
  // is signed
  async "118-owner-hand-over"(page) {
    const boris = { uid: "0193b7c2-0000-7000-8000-00000000a002", name: "Борис Ким" };
    const id = "H3YBM9knk9qkKm9egAPZB5VOVkOIUKTp4TvakOiGW7w";
    const crystal = { id: teamId(0), name: NAMES[0] };
    const about = `/api/v1/crystals/${crystal.id}/about`;
    let to = { to: id };
    let change = { owner: { uid: ME_UID, name: "Анна Смирнова" } };
    await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }] });
    await page.route(
      (u) => u.pathname === `/api/v1/crystals/${crystal.id}/team/members`,
      (route) =>
        json(route, {
          members: [{ uid: ME_UID, name: "Анна Смирнова" }, boris].map((one) => ({
            ...one,
            agent: `person:${one.uid.slice(-4)}`,
            role: "admin",
            joined_at: "2026-12-05T10:00:00Z",
            invited_by: null,
            removed_at: null,
            removed_by: null,
            tokens: 1,
          })),
        }),
    );
    await page.route(
      (u) => u.pathname === "/api/v1/identity",
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const got = await route.fetch();
        const body = await got.json();
        return route.fulfill({ response: got, json: { ...body, key: { ...body.key, state: "locked" } } });
      },
    );
    await page.route(
      (u) => u.pathname === about || u.pathname.startsWith(`${about}/`),
      (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === `${about}/links`) return json(route, []);
        if (pathname === `${about}/owner`) return json(route, to);
        return json(route, {
          crystal,
          about: "Наблюдения за ветром и осадками на площадке у реки.",
          chosen: [],
          topics: [],
          records: 410,
          neighbours: [],
          hash: "0123456789abcdef",
          role: "admin",
          url: TEAM_URL,
          kept: true,
          fetched_at: "2026-12-21T10:00:00Z",
          ...change,
        });
      },
    );
    await openStorage(page);
    const row = page.locator("[data-team-crystal]").first();
    await row.waitFor();
    await row.getByRole("button", { name: t("team.team_open") }).click();
    const appoint = page.locator(".teamsec").getByRole("button", { name: t("about.make_owner") });
    const dialog = page.getByRole("alertdialog", { name: t("about.make_owner") });
    for (const [scene, answer] of [
      ["118-owner-hand-over", to],
      ["118-owner-new-id", { to: null, new: id }],
    ]) {
      to = answer;
      await appoint.click();
      await dialog.waitFor();
      await page.waitForTimeout(300);
      await shot(page, scene, { dialog: await box(dialog) });
      await dialog.getByRole("button", { name: t("team.cancel") }).click();
      await dialog.waitFor({ state: "detached" });
    }
    const former = { uid: ME_UID, name: "Анна Смирнова", able: true };
    change = { owner: { ...boris, id }, handover: { ...former, mine: true, to: id } };
    await open(page, `/ui/crystal/${crystal.id}`);
    await page.getByRole("heading", { name: t("about.handover") }).waitFor();
    await shot(page, "118-owner-sign-later");
    change = { owner: { ...boris, id }, handover: { ...former, mine: false, to: null } };
    await open(page, `/ui/crystal/${crystal.id}`);
    await page.getByText(t("about.handover_ask", { name: former.name })).waitFor();
    await shot(page, "118-owner-signs-elsewhere");
  },
  // 119–121. Права агентов (a20): «Каталист › Кристаллы» с исключениями, открытое меню выбранного кристалла, «Вернуть»
  // в строке ушедшего к своей группе, строка памяти, которой некуда писать; окно прав программы и окно «Агенты»
  // кристалла; сорок кристаллов с поиском; сообщение обновления в «Новом»
  async "119-rights-crystals"(page) {
    await fakeRights(page, [
      ["Метеоплощадка", "own"],
      ["Работа", "own"],
      ["Дневник", "own", { mode: "deny" }],
      ["Заметки Каталиста", "own", { mode: "read", memory: true }],
      ["Стройка", "cloud"],
      ["Наука", "cloud", { server: "deny" }],
    ]);
    await openPlace(page, "keeper/crystals");
    const body = page.locator(".setwin .setview__body");
    await body.getByText(t("rights.server_deny")).waitFor();
    await shot(page, "119-rights-crystals", { page: await box(body) });
    await body.getByRole("button", { name: new RegExp(`${t("rights.another")}$`) }).click();
    await page.getByRole("option", { name: "Работа", exact: true }).click();
    await page.getByRole("option", { name: t("rights.deny"), exact: true }).waitFor();
    await shot(page, "119-rights-pick", { list: await box(page.locator(".uisel__menu").last()) });
    await page.keyboard.press("Escape");
    await body.getByRole("button", { name: /Дневник$/ }).click();
    await page.getByRole("option", { name: t("rights.service"), exact: true }).click();
    const back = body.getByRole("button", { name: `${t("rights.undo")}: Дневник` });
    await back.waitFor();
    await shot(page, "119-rights-back", { back: await box(back) });
    await openKeeper(page);
    const memory = page.getByText(t("rights.nowhere"));
    await memory.scrollIntoViewIfNeeded();
    await shot(page, "119-rights-memory", { line: await box(memory) });
  },
  async "119-rights-windows"(page) {
    await connectionMocks(page);
    await fakeRights(page, SOME_CRYSTALS, "claude-code");
    await fakeAgents(page);
    await openPlace(page, "apps");
    const more = page.getByRole("button", { name: `${t("record.more")}: Claude Code`, exact: true });
    await more.click();
    await page.getByRole("menuitem", { name: t("settings.s_storage"), exact: true }).click();
    const name = t("rights.title", { name: "Claude Code" });
    const rights = page.getByRole("dialog", { name, exact: true });
    await rights.getByText(t("rights.apart")).first().waitFor();
    await page.waitForTimeout(300);
    await shot(page, "119-rights-app", { dialog: await box(rights) });
    await rights.getByRole("button", { name: t("rights.done"), exact: true }).click();
    await rights.waitFor({ state: "detached" });
    await openStorage(page);
    const row = page.locator(".cryrow__item").first();
    await row.getByRole("button", { name: t("rights.agents"), exact: true }).click();
    const agents = page.getByRole("dialog", { name: new RegExp(`^${t("rights.agents")} · `) });
    await agents.getByText(t("rights.others")).first().waitFor();
    await page.waitForTimeout(300);
    await shot(page, "119-rights-agents", { dialog: await box(agents) });
  },
  async "120-rights-many"(page) {
    await fakeRights(
      page,
      Array.from({ length: 40 }, (_, i) => [`Проект ${i + 1}`, "own", i < 10 ? { mode: "deny" } : {}]),
    );
    await openPlace(page, "keeper/crystals");
    await page.getByRole("searchbox", { name: t("rights.find") }).waitFor();
    await shot(page, "120-rights-many");
  },
  async "121-rights-notice"(page) {
    await newsMocks(page, { events: NEWS_EVENTS.slice(0, 2) });
    await page.route(
      (u) => u.pathname === "/api/v1/rights/notice",
      (route) => json(route, { due: true }),
    );
    await open(page, "/ui/news");
    const notice = page.locator(".rights-notice");
    await notice.waitFor();
    await page.locator(".tw-news__row").first().waitFor();
    await shot(page, "121-rights-notice", { notice: await box(notice) });
  },
  // 84. Своя Pass Card в «Профиле» (a20): лицо, оборот и окно «Изменить» с новым словом: печать бледная, рисунок тот же.
  // Окно закрыто «Отменой»: слово ждёт в черновике, подпись прежняя
  async "84-pass-card"(page) {
    await openPlace(page, "profile");
    const win = page.locator(".setwin");
    const card = win.locator(".people__own .pcard[data-signed]");
    await card.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "84-pass-card", { card: await box(card) });
    await card.getByRole("button", { name: t("pcard.back"), exact: true }).click();
    await page.waitForTimeout(400);
    await shot(page, "84-pass-card-back");
    await win.getByRole("button", { name: t("people.card.edit"), exact: true }).click();
    const edit = page.getByRole("dialog", { name: t("people.card.title"), exact: true });
    await edit.getByRole("textbox", { name: t("pcard.about"), exact: true }).fill("Метеоролог");
    await page.waitForTimeout(400);
    await shot(page, "84-pass-card-edit", { dialog: await box(edit) });
    await edit.getByRole("button", { name: t("people.card.cancel"), exact: true }).click();
    await edit.waitFor({ state: "detached" });
  },
  // 80–83. «Личный ключ» (net-5): строка с ключом (его сделала подпись в сцене 00), окно «Сохранить ключ» (окно системы
  // подменено: файл «пишется» в никуда), «12 слов» с проверкой и «Ввести ключ» до «Подключить» — ничего не записано.
  // Ключ делается, только если его нет; пароль у всех один
  async "80-key-profile"(page) {
    await withDoor(page);
    await openPlace(page, "profile");
    const win = page.locator(".setwin");
    const row = win.locator(".settings__row", { hasText: t("identity.key") });
    await row.waitFor();
    const make = row.getByRole("button", { name: t("identity.make"), exact: true });
    if (await make.isVisible()) {
      await make.click();
      await make.waitFor({ state: "detached", timeout: 60_000 });
    }
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, "80-key-profile", { row: await box(row) });
  },
  async "81-key-save"(page) {
    await withDoor(page);
    await page.addInitScript(() => {
      window.showSaveFilePicker = async () => ({ createWritable: async () => new WritableStream() });
    });
    await openPlace(page, "profile");
    const win = page.locator(".setwin");
    const row = win.locator(".settings__row", { hasText: t("identity.key") });
    await row.getByRole("button", { name: t("identity.save"), exact: true }).click();
    const dialog = page.locator(".modal__in"); // the window «Настройки» under it is a dialog too
    await dialog.waitFor();
    const fields = dialog.locator('input[type="password"]');
    if ((await fields.count()) === 2) {
      await fields.nth(0).fill("липа-Кедр");
      await dialog.getByText(t("identity.short_few").replace("{{count}}", "3")).waitFor();
      await shot(page, "81-key-save-short", { dialog: await box(dialog) });
      await fields.nth(0).fill(KEY_PASSWORD);
      await fields.nth(1).fill(KEY_PASSWORD);
    }
    await page.waitForTimeout(300);
    await shot(page, "81-key-save", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("identity.save"), exact: true }).click();
    await dialog.waitFor({ state: "detached", timeout: 60_000 });
    await row.getByText(/^Сохранён /).waitFor();
    await shot(page, "81-key-save-done", { row: await box(row) });
  },
  async "82-key-words"(page) {
    await withDoor(page);
    await openPlace(page, "profile");
    const row = page.locator(".setwin .settings__row", { hasText: t("identity.key") });
    await row.getByRole("button", { name: t("identity.menu"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("identity.words"), exact: true }).click();
    const dialog = page.locator(".modal__in");
    await dialog.getByLabel(t("identity.password"), { exact: true }).fill(KEY_PASSWORD);
    await dialog.getByRole("button", { name: t("identity.next"), exact: true }).click();
    await dialog.getByText(t("identity.words_write")).waitFor({ timeout: 60_000 });
    await shot(page, "82-key-words", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("identity.next"), exact: true }).click();
    await dialog.locator("input").first().waitFor();
    await shot(page, "82-key-words-check", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("identity.cancel"), exact: true }).click();
  },
  async "83-key-enter"(page) {
    await withDoor(page);
    await openPlace(page, "profile");
    const row = page.locator(".setwin .settings__row", { hasText: t("identity.key") });
    await row.getByRole("button", { name: t("identity.menu"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("identity.enter_other"), exact: true }).click();
    const dialog = page.locator(".modal__in");
    await dialog.waitFor();
    await page.waitForTimeout(300);
    await shot(page, "83-key-enter", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("identity.words"), exact: true }).click();
    const field = dialog.getByRole("textbox", { name: t("identity.words"), exact: true });
    await field.fill(`${"abandon ".repeat(11)}about`);
    await field.blur();
    await dialog.getByRole("status").waitFor();
    await shot(page, "83-key-enter-found", { dialog: await box(dialog) });
    await dialog.getByRole("button", { name: t("identity.cancel"), exact: true }).click();
  },
  // 41. сцена диктовки с постоянной громкостью: тишина, тихий голос, громкий — тяга к ядру видна на одном кадре
  ...Object.fromEntries(
    Object.keys(VOICE).map((name) => [
      `41-fx-dictation-voice-${name}`,
      async (page) => {
        await fxSpeech(page);
        await open(page, "/ui/");
        const field = page.locator(".thought-composer");
        await field.waitFor();
        // the scene grows over what is below the card as an overlay: nothing below may move
        const below = field.locator("xpath=following-sibling::*[1]");
        await fxSteady(`41-fx-dictation-voice-${name}`, below, async () => {
          await page.getByRole("button", { name: t("speech.idle") }).click();
          await page.locator(".fx-scene__canvas").waitFor();
          await page.waitForTimeout(900);
        });
        // the loud take waits for the line of what has been said so far under the ring
        if (name === "loud") await page.locator(".fx-scene__text").filter({ hasText: /\S/ }).waitFor();
        const scene = page.locator(".fx-scene");
        const grown = await box(scene);
        if (!grown || grown.height < 190) throw new Error(`сцена диктовки ниже 200 px: ${grown?.height}`);
        await shot(page, `41-fx-dictation-voice-${name}`, {
          state: await page.locator(".fx-voice").getAttribute("data-state"),
          card: await box(field),
          scene: grown,
          ring: await box(page.locator(".fx-scene__ring")),
          mic: await box(page.locator(".dictation__mic")),
          line: await box(page.locator(".fx-scene__text")),
        });
        // the scene alone, larger, to judge the pull and the microphone's clear zone
        await clipShot(page, scene, `41-fx-dictation-voice-${name}-card-${theme}-${viewportName}.png`);
      },
    ]),
  ),
  // last: a crystal with the built-in «Исследование» (its own kinds, in Russian, and the picker of its link)
  async "99-lab-kinds"(page) {
    await open(page, "/ui/");
    await labCrystal(page);
    await openKinds(page, LAB);
    await shot(page, "99-lab-kinds");
  },
  async "99-lab-experiment-form"(page) {
    await open(page, "/ui/");
    const lab = await labCrystal(page);
    await open(page, `/ui/new?kind=experiment&crystal=${lab}`);
    await page.locator(".prop").filter({ hasText: "проверяет" }).waitFor();
    await shot(page, "99-lab-experiment-form");
  },
  // «Проект» joins the crystal's kinds: the preview adds, it removes nothing
  async "99-lab-wizard-join"(page) {
    await open(page, "/ui/");
    await labCrystal(page);
    await openStorage(page);
    const row = page.locator(".cryrow__item").filter({ hasText: LAB });
    await row.getByRole("button", { name: t("ontology.add") }).click();
    const wizard = page.getByRole("region", { name: t("ontology.title") });
    await wizard.waitFor();
    await wizard.getByText(t("ontology.project"), { exact: true }).click();
    await wizard.getByRole("button", { name: t("ontology.preview") }).click();
    await wizard.getByRole("button", { name: t("ontology.apply") }).waitFor();
    await wizard.scrollIntoViewIfNeeded();
    await shot(page, "99-lab-wizard-join");
  },
  // net-8: the bare page a stranger opens by a crystal link (/about#<code>), without sign-in; then a closed link
  async "99-about-link"(page) {
    const code = "YWJvdXQtbGluay1mb3ItdWktcmV2aWV3LTAxMjM0NTY3";
    let open = true;
    await page.route("**/api/v1/about/look", (route) =>
      open
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              crystal: { id: "01938a4c-0000-7000-8000-000000000003", name: "Метеостанция" },
              about: "Наблюдения за ветром и осадками на площадке у реки, приборы и их поверка.",
              topics: ["ветер", "осадки", "поверка приборов"],
              records: 410,
              moved: null,
              features: ["ask"],
              key_sets: [],
            }),
          })
        : route.fulfill(problemJson(404, "not_found")),
    );
    await page.goto(`${base}/about#${code}`);
    await page.locator(".signin__box .title").waitFor();
    await page.waitForTimeout(400);
    await shot(page, "99-about-link", { codeInUrl: page.url().includes(code) });
    const ask = page.getByRole("button", { name: t("team.ask.here"), exact: true });
    await ask.click();
    await page.getByLabel(t("team.ask.name")).fill("Вера Петрова");
    await shot(page, "99-about-link-ask");
    open = false;
    // the page takes the code from the address at once: open it anew, as a second visitor would
    await page.goto("about:blank");
    await page.goto(`${base}/about#${code}`);
    await page.getByRole("alert").waitFor();
    await shot(page, "99-about-link-closed");
    await page.unroute("**/api/v1/about/look");
  },
};

const problemJson = (status, code) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ type: "about:blank", title: code, status, code, detail: code.replaceAll("_", " ") }),
});
const CATALYST_CHOICES = [
  { id: "signin", client: "claude-code", model: "claude-opus-5-5", effort: "high" },
  {
    id: "0193b7c2-0000-7000-8000-00000000c001",
    client: "claude-api",
    model: "claude-sonnet-5-5",
    effort: "low",
  },
];
// пределы задач: свой Claude Code и ключ API Claude, таблица цен устарела (предупреждение, не отказ)
const CATALYST_SETTINGS = {
  usage: [
    {
      role: "dialectician",
      attempts: 4,
      completed: 3,
      failed: 1,
      refused: 0,
      cost: 0,
      cost_ceiling: 0,
      tokens: null,
      calls: 4,
      accepted_fraction: 0.5,
    },
    {
      role: "reviewer",
      attempts: 3,
      completed: 3,
      failed: 0,
      refused: 0,
      cost: 0,
      cost_ceiling: 0,
      tokens: null,
      calls: 3,
      accepted_fraction: null,
    },
  ],
  parallel: 2,
  cost: 500,
  tokens: 200000,
  calls: 20,
  runs: 40,
  enabled: true,
  chat_reserve: 0,
  mode: "balanced",
  currency: "USD",
  order: ["claude-code", "codex", "opencode", "claude-api", "codex-api"],
  roles: {},
  choices: { dialectician: CATALYST_CHOICES, reviewer: CATALYST_CHOICES },
  tariff: { version: "standard-2026-12-21", checked: "2026-12-21", review_by: "2027-03-21", stale: true },
};
const REPORT_JOB = {
  id: "0193b7c2-0000-7000-8000-00000000d002",
  state: "completed",
  version: 4,
  steps: [],
  proposal: null,
};
const REPORT = {
  id: "0193b7c2-0000-7000-8000-00000000d001",
  created: new Date(Date.now() - 3 * 3600_000).toISOString(),
  finished: new Date(Date.now() - 2.5 * 3600_000).toISOString(),
  mode: "full",
  state: "completed",
  coverage: {
    atoms: 214,
    structural: 214,
    model: 212,
    reused: 0,
    skipped: 2,
    pending: 0,
    uncertain: 3,
    completed_checks: 412,
  },
  skip_reasons: { input_limit: 1, source_unavailable: 1 },
};
const REPORT_FULL = {
  ...REPORT,
  method: "structural+models",
  job: REPORT_JOB,
  findings: [
    {
      topic: "t1",
      kind: "contradiction",
      claim: "Высота мачты в двух записях разная: 2 м и 1,5 м.",
      status: "needs_context",
      alternative: "Мачту переставили после ветра.",
      limitations: "Две записи, без акта.",
      action: "compare_revisions",
      evidence: [],
      unverified: true,
      primary_count: 0,
      edges: [],
      documents: [],
    },
    {
      topic: "t2",
      kind: "gap",
      claim: "У датчика осадков нет записи об обогреве зимой.",
      status: "open",
      alternative: "Обогрев не нужен при штатном корпусе.",
      limitations: "Паспорт датчика не загружен.",
      action: "research",
      evidence: [],
      unverified: false,
      primary_count: 1,
      edges: [],
      documents: [],
    },
  ],
};
const REPORT_BEFORE = {
  ...REPORT,
  id: "0193b7c2-0000-7000-8000-00000000d007",
  created: new Date(Date.now() - 50 * 3600_000).toISOString(),
  finished: new Date(Date.now() - 49 * 3600_000).toISOString(),
};
const REPORT_STOPPED = {
  ...REPORT_FULL,
  id: "0193b7c2-0000-7000-8000-00000000d003",
  state: "partial",
  coverage: { ...REPORT.coverage, model: 21, pending: 191 },
  stopped: "provider_limit",
  job: { ...REPORT_JOB, id: "0193b7c2-0000-7000-8000-00000000d004", state: "partial" },
};
const QUESTION_THREAD = "0193b7c2-0000-7000-8000-00000000f000";
const SWITCH_REASONS = [
  "provider_limit",
  "provider_refused",
  "provider_failed",
  "provider_timeout",
  "runs_limit",
  "independent_review",
];
/** A moment counted from now: minutes ahead, or a day ahead at a given hour. */
const ahead = (minutes) => Math.floor((Date.now() + minutes * 60_000) / 1000);
const dayAt = (days, hour) => {
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(hour, 0, 0, 0);
  return Math.floor(at.getTime() / 1000);
};
const REPORT_WAITING = {
  ...REPORT_FULL,
  id: "0193b7c2-0000-7000-8000-00000000d005",
  state: "waiting_budget",
  waiting: "subscription",
  cause: "provider_limit",
  coverage: { ...REPORT.coverage, model: 21, pending: 191 },
  job: {
    ...REPORT_JOB,
    id: "0193b7c2-0000-7000-8000-00000000d006",
    state: "waiting_budget",
    proposal: {
      id: "0193b7c2-0000-7000-8000-00000000f309",
      step: "reviewer",
      switch: "provider_limit",
      clients: ["codex-api"],
      cost: 28,
      waiting: "subscription",
      retry: ahead(90),
    },
  },
};
/** Шаг задачи в истории чата: отказ подписки, ответ ключа API или Claude Code. */
/** Two versions of the team compared: a changed specialist and another style. */
const TEAM_DIFF = {
  changes: [
    {
      section: "roles",
      id: "researcher",
      change: "changed",
      previous: null,
      fields: [
        { field: "name", before: "Researcher", after: "Field researcher" },
        { field: "sources", before: ["selection"], after: ["selection", "document"] },
      ],
    },
    {
      section: "preferences",
      id: "style",
      change: "changed",
      previous: null,
      fields: [{ field: "style", before: "scholar", after: "curator" }],
    },
  ],
};
const dialogueStep = (n, role, state, reason, client = "claude-code") => ({
  step: role,
  attempt_id: `0193b7c2-0000-7000-8000-00000000f${role === "reviewer" ? 2 : 1}0${n}`,
  attempt: n,
  role,
  label: role,
  state,
  result: state === "completed" ? { findings: [] } : null,
  reason,
  connection: {
    id: client === "claude-code" ? "signin" : "0193b7c2-0000-7000-8000-00000000a11a",
    client,
    model: client === "claude-code" ? "claude-opus-5-5" : "gpt-5.4-mini-2026-03-17",
    effort: null,
  },
  observed_model: null,
  usage: { cost: 0, tokens: null, calls: client === "claude-code" ? 0 : 1 },
});
const dialogueJob = (n, state, steps, proposal) => ({
  message: "Сравни две позиции о высоте мачты.",
  job: { id: `0193b7c2-0000-7000-8000-00000000f1${n}0`, state, version: 3, steps, proposal },
});
const questionItem = (reason) =>
  dialogueJob(1, "waiting_user", [dialogueStep(1, "dialectician", "failed", reason)], {
    id: "0193b7c2-0000-7000-8000-00000000f301",
    step: "dialectician",
    switch: reason,
    clients: ["codex-api"],
    cost: 28,
  });
const waitingItem = (extra = {}, reason = "provider_limit", clients = ["codex-api"]) =>
  dialogueJob(2, "waiting_budget", [dialogueStep(1, "dialectician", "failed", reason)], {
    id: "0193b7c2-0000-7000-8000-00000000f302",
    step: "dialectician",
    switch: reason,
    clients,
    cost: clients.length ? 28 : null,
    waiting: "subscription",
    retry: ahead(90),
    ...extra,
  });
/** A job the service holds itself: what it read changed. */
const heldItem = () => {
  const { message, job } = dialogueJob(2, "paused", [], null);
  return { message, job: { ...job, held: "input_changed" } };
};
const WAITS = () => [
  ["waiting", waitingItem()],
  ["waiting-tomorrow", waitingItem({ retry: dayAt(1, 9) })],
  ["waiting-late", waitingItem({ retry: dayAt(3, 9), late: true })],
  ["retry", waitingItem({ waiting: "retry", retry: ahead(3) }, "provider_failed", [])],
  ["runs", waitingItem({}, "runs_limit")],
  ["waiting-signin", waitingItem({}, "provider_refused")],
  ["held", heldItem()],
  ["blocked", dialogueJob(2, "waiting_user", [], null)],
];
const SETTINGS_JOBS = () => [
  {
    ...waitingItem().job,
    intent: "compare",
    created: ahead(-40),
    message: "Сравни две позиции о высоте мачты.",
  },
  {
    ...REPORT_WAITING.job,
    steps: [],
    intent: "deep_revision",
    message: "/deep_revision",
    created: ahead(-300),
  },
];
const HEIGHTS = {
  kind: "contradiction",
  claim: "Высота мачты в двух записях разная: 2 м и 1,5 м.",
  status: "needs_context",
  alternative: "Мачту переставили после ветра.",
  limitations: "",
  action: "",
  evidence: [],
  unverified: false,
};
/** A finished question whose first step went to another connection, with these findings. */
const answeredItem = (...findings) =>
  dialogueJob(
    3,
    "completed",
    [
      dialogueStep(1, "dialectician", "failed", "provider_limit"),
      dialogueStep(2, "dialectician", "completed", null, "codex-api"),
      { ...dialogueStep(1, "reviewer", "completed", null, "codex-api"), result: { findings } },
    ],
    null,
  );
const MEMORY = {
  profile: true,
  epoch: 2,
  legacy: [],
  items: [
    {
      ref: "atm:0193b7c2-0000-7000-8000-00000000e101",
      revision: 1,
      label: "Отвечать коротко, по-русски",
      note: "Владелец просит отвечать коротко и по-русски.",
      purpose: "agreement",
      partition: "linker",
      sources: [],
    },
    {
      ref: "atm:0193b7c2-0000-7000-8000-00000000e102",
      revision: 2,
      label: "Ведёт метеоплощадку",
      note: "Владелец ведёт любительскую метеоплощадку.",
      purpose: "profile",
      partition: "linker",
      sources: [],
    },
  ],
};

/** Панель Каталиста с доступным Claude Code (в CI клиента нет: /chat/* подменены). reports — «Проверки»
 * с отчётом и прошлой проверкой. Возвращает панель. */
async function catalystChat(
  page,
  { reports = false, stopped = false, waiting = false, items = null, turns = [] } = {},
) {
  const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  const agent = (slot, source) => ({
    slot,
    client: "claude-code",
    model: "claude-opus-5-5",
    effort: "high",
    connected: true,
    available: true,
    source,
    reason: null,
  });
  const state = {
    activity: { state: "idle", reason: null },
    enabled: false,
    paused: false,
    independent_review: false,
    agents: [agent("linker", "settings"), agent("reviewer", "keeper")],
  };
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/agents"),
    (route) => route.fulfill(json(state)),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/starters"),
    (route) => route.fulfill(json({ starters: ["review", "recent", "stats"] })),
  );
  // items — история Каталиста в одной беседе (задачи с вопросом, ожиданием, повторённой попыткой)
  const now = new Date().toISOString();
  // turns — ответы чата в той же беседе (новости карточками)
  const own = !!items || turns.length > 0;
  const threads = own ? [{ id: QUESTION_THREAD, title: "Каталист", created_at: now, updated_at: now }] : [];
  // a later route wins over an earlier one: called again on the same page, the new history is shown
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/threads/linker"),
    (route) => route.fulfill(json({ threads })),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/conversations/linker"),
    (route) => route.fulfill(json({ thread: own ? QUESTION_THREAD : null, turns })),
  );
  if (own) {
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/catalyst/dialogue/threads/${QUESTION_THREAD}`),
      (route) => route.fulfill(json({ items: items ?? [] })),
    );
  }
  if (reports) {
    const shown = stopped ? REPORT_STOPPED : waiting ? REPORT_WAITING : REPORT_FULL;
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/catalyst/reports"),
      (route) => route.fulfill(json({ reports: [shown, REPORT_BEFORE] })),
    );
    // сравнение с прошлой проверкой: первая находка новая, вторая сохранилась
    const comparison = shown.findings.map((finding, i) => ({
      topic: finding.topic,
      finding,
      change: i ? "persistent" : "new",
    }));
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/catalyst/reports/${shown.id}`),
      (route) =>
        route.fulfill(json(route.request().url().includes("against=") ? { ...shown, comparison } : shown)),
    );
  }
  await open(page, "/ui/");
  if (phone) await openMenu(page);
  await page.locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel .agent-chat");
  await panel.waitFor();
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(600);
  return panel;
}

/** Отчёт проверки из «Чаты» → «Проверки». */
async function openReport(panel, id) {
  await panel.getByRole("button", { name: t("chat.threads") }).click();
  await panel.getByRole("button", { name: t("dialogue.revision_history"), exact: true }).click();
  await panel.locator(`[data-report="${id}"]`).click();
  const report = panel.locator(".cat-report");
  await report.waitFor();
  await report.scrollIntoViewIfNeeded();
  return report;
}

const NEWS_BY = { uid: "0193b7c2-0000-7000-8000-00000000b001", name: "Борис Ким", agent: "person:boris" };
const NEWS_MODEL = {
  uid: "0193b7c2-0000-7000-8000-00000000b002",
  name: "Вера Петрова",
  agent: "model:claude-code",
};
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const NEWS_EVENTS = [
  {
    event: "divergence",
    kind: "decision",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0001",
    label: "Утеплитель павильона — минвата 150 мм",
    by: NEWS_BY,
    at: ago(5),
    related: null,
  },
  {
    event: "created",
    kind: "deviation",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0002",
    label: "Мачту поставили на 1,5 м на бетонном основании",
    by: NEWS_BY,
    at: ago(30),
    related: { ref: "atm:0193b7c2-0000-7000-8000-0000000e0003", label: "Ставим мачту на 2 м" },
  },
  {
    event: "created",
    kind: "decision",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0004",
    label: "Датчик ветра — на крыше павильона, 10 м над землёй",
    by: NEWS_MODEL,
    at: ago(90),
    related: null,
  },
  {
    event: "question_closed",
    kind: "question",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0005",
    label: "Как часто снимать показания зимой?",
    by: NEWS_BY,
    at: ago(60 * 26),
    related: { ref: "atm:0193b7c2-0000-7000-8000-0000000e0006", label: "Зимой — раз в 30 минут" },
  },
  {
    event: "created",
    kind: "question",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0007",
    label:
      "Нужен ли обогрев датчика осадков при морозе ниже −25 °C и сильном ветре с позёмкой у самой мачты?",
    by: NEWS_BY,
    at: ago(60 * 27),
    related: null,
  },
  {
    event: "superseded",
    kind: "decision",
    ref: "atm:0193b7c2-0000-7000-8000-0000000e0003",
    label: "Ставим мачту на 2 м",
    by: NEWS_BY,
    at: ago(60 * 50),
    related: {
      ref: "atm:0193b7c2-0000-7000-8000-0000000e0002",
      label: "Мачту поставили на 1,5 м на бетонном основании",
    },
  },
];

/** Свои и облачные кристаллы, один не как все: для окна входа и для окна программы. */
const SOME_CRYSTALS = [
  ["Метеоплощадка", "own"],
  ["Работа", "own"],
  ["Дневник", "own", { mode: "deny" }],
  ["Стройка", "cloud"],
  ["Наука", "cloud"],
];

/** Права агента who, как их отдаёт GET /api/v1/rights. Строка: имя, свой или облачный, отличия (mode — выбран по
 * имени). */
function rightsPage(rows, who = "catalyst") {
  const rights = { version: 0, who, own: { mode: "service" }, cloud: { mode: "read" } };
  const crystals = rows.map(([name, sort, more = {}], i) => {
    const mode = more.mode ?? rights[sort].mode;
    return {
      id: `0193b7c2-0000-7000-8000-00000000d${String(i).padStart(3, "0")}`,
      name,
      sort,
      mode,
      named: !!more.mode,
      folder: null,
      server: "service",
      effective: more.server === "deny" ? "deny" : mode,
      memory: false,
      ...more,
    };
  });
  return { ...rights, crystals };
}

/** «Кристаллы» агента (GET и PUT /api/v1/rights): ответ и сохранение подменены, в базе ничего не меняется. */
async function fakeRights(page, rows, who) {
  const rights = rightsPage(rows, who);
  await page.route(
    (u) => u.pathname === "/api/v1/rights",
    (route) => {
      if (route.request().method() === "PUT") {
        const { crystal, sort, mode } = route.request().postDataJSON();
        rights.version++;
        if (sort) rights[sort] = { mode };
        for (const c of rights.crystals)
          if (c.id === crystal || (c.sort === sort && !c.named))
            Object.assign(c, { mode, effective: mode, named: c.id === crystal });
      }
      return json(route, rights);
    },
  );
}

/** Агенты образца: программа, приложение, которое вошло (сцена 40), и ключ — у «Приложений» и у строки кристалла. */
async function fakeAgents(page) {
  const since = "2026-12-20T10:00:00Z";
  const agents = [
    { who: "catalyst", kind: "catalyst", name: null, since: null, seen: 5, writes: 3 },
    { who: "claude-code", kind: "program", name: "Claude Code", since: null, seen: 4, writes: 2 },
    {
      who: "grant:01900000-0000-7000-8000-0000000000dd",
      kind: "site",
      name: "ChatGPT",
      since,
      seen: 1,
      writes: 0,
    },
    {
      who: "grant:01900000-0000-7000-8000-0000000000de",
      kind: "key",
      name: "Cursor",
      since,
      seen: 5,
      writes: 3,
    },
    { who: "*", kind: "other", name: null, since: null, seen: 5, writes: 3 },
  ];
  await page.route(
    (u) => u.pathname === "/api/v1/rights/agents",
    (route) => json(route, { version: 0, total: 5, own: 3, agents }),
  );
  await page.route(
    (u) => u.pathname.startsWith("/api/v1/rights/crystals/"),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      const right = (a) => (a.kind === "site" ? "read" : a.kind === "program" ? "deny" : "service");
      return json(route, {
        version: 0,
        crystal: { id, name: "Метеоплощадка", sort: "own", server: "service" },
        agents: agents.map(({ seen: _seen, writes: _writes, ...a }) => ({
          ...a,
          mode: right(a),
          effective: right(a),
        })),
      });
    },
  );
}

/** «Новое» без сервера команды: ответы news и read подставлены, счётчик колонки — из них. */
async function newsMocks(page, { events, offline = false, mark = null }) {
  // события — у основного кристалла; у остальных «Нового» нет
  let main = null;
  await page.route(
    (u) => u.pathname === "/api/v1/crystals",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const real = await (await route.fetch()).json();
      main = real.crystals.find((c) => c.main)?.id ?? null;
      real.crystals = real.crystals.map((c) => ({ ...c, unread: c.main ? events.length : 0 }));
      return json(route, real);
    },
  );
  await page.route(
    (u) => /^\/api\/v1\/crystals\/[^/]+\/news$/.test(u.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/")[4];
      const mine = id === main ? events : [];
      return json(route, {
        crystal: id,
        all: false,
        topic: null,
        unread: mine.length,
        unread_all: mine.length,
        events: mine,
        cursor: offline ? "" : "42",
        mark,
        ...(offline ? { offline: true, fetched_at: ago(95) } : {}),
      });
    },
  );
  await page.route(
    (u) => /^\/api\/v1\/crystals\/[^/]+\/read$/.test(u.pathname),
    (route) => json(route, { crystal: "x", mark: "42" }),
  );
}

/** Решение, отклонение, которое его заменяет, и закрытый вопрос — настоящие записи образца, один раз за прогон. */
let teamWorkMade = null;
async function teamWorkRecords(page) {
  if (teamWorkMade) return teamWorkMade;
  const submit = (body) =>
    page.evaluate(async (b) => {
      const r = await fetch("/api/v1/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(b),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(JSON.stringify(j).slice(0, 400));
      return j.records.map((x) => x.ref ?? `atm:${x.record_id}`);
    }, body);
  const text = (ru) => ({ ru });
  const atom = (payload) => ({ target: "atom", record_id: null, payload: { basis: "author", ...payload } });
  const [original] = await submit({
    proposals: [
      atom({
        ref: "@d",
        kind: "decision",
        label: text("Анкер мачты — М10 в грунт"),
        summary_plain: text("Мачту крепим анкерами М10 прямо в грунт."),
        body: text("Мачту крепим четырьмя анкерами М10 прямо в грунт площадки."),
      }),
    ],
    links: [],
  });
  const [deviation] = await submit({
    proposals: [
      atom({
        ref: "@x",
        kind: "deviation",
        label: text("Анкер М10 заменили бетонным основанием"),
        summary_plain: text("Грунт не держит анкер М10."),
        body: text("Пробное вытягивание дало 40 % от расчёта: грунт площадки не держит анкер М10."),
        description: text("Залили бетонное основание 600 × 600 мм и крепим мачту к закладной."),
        about: [original],
      }),
    ],
    links: [{ rel: "supersedes", src: "@x", dst: original }],
  });
  const [question, answer] = await submit({
    proposals: [
      atom({
        ref: "@q",
        kind: "question",
        label: text("Сколько сохнет основание мачты?"),
        summary_plain: text("Когда можно ставить мачту на новое основание."),
      }),
      atom({
        ref: "@a",
        kind: "decision",
        label: text("Мачту ставим через 7 дней после заливки"),
        summary_plain: text("Бетон набирает 70 % прочности за 7 дней."),
        body: text("Ставим мачту на основание через 7 дней после заливки, не раньше."),
        valid_from: "2026-12-20",
      }),
    ],
    links: [{ rel: "answers", src: "@a", dst: "@q" }],
  });
  teamWorkMade = { original, deviation, question, answer };
  return teamWorkMade;
}

async function kindsMock(page, crystal, allowed) {
  // the made-up cloud crystal has no ontology on this service: its kinds are those of the main crystal
  await page.route(
    (u) => u.pathname === "/api/v1/vocab/kind" && u.searchParams.get("crystal") === crystal,
    async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.delete("crystal");
      await route.fulfill({ response: await route.fetch({ url: url.toString() }) });
    },
  );
  await page.route(
    (u) => u.pathname === `/api/v1/crystals/${crystal}/kinds`,
    (route) =>
      json(route, {
        crystal,
        restricted: true,
        stored: false,
        allowed,
        personal: ["person"],
        team: true,
        changed_at: null,
        upgraded_at: null,
        defaults: { allowed: ["decision", "deviation", "question", "note"], personal: ["person"] },
        counts: { decision: 14, deviation: 3, question: 6, note: 41 },
      }),
  );
}

/** The text of scene 68-text-look: every block and mark a record can have. */
const MARKED_TEXT = `## Что проверить

Мачта стоит на трёх растяжках.
Верхний хомут **заменён**, нижний _старый_; марка троса — \`ТК-6\`.

- растяжки
  - натяжение
  - коуши
- хомуты и [паспорт мачты](https://example.org/mast)

### Замеры

| Растяжка | Натяжение, кН | Норма, кН |
| --- | --- | --- |
| северная | 1,8 | 2,0 |
| южная | 2,1 | [[Норма натяжения|2,0]] |

> После бури натяжение проверяют заново.

1. ослабить талреп
2. снять показание

\`\`\`
растяжка;натяжение
северная;1,8
\`\`\`

> [!warning] Ветер
> Выше 15 м/с на мачту не поднимаются.

> [!note]- Как меряли
> Динамометр ставят на 200 мм выше талрепа.
>
> > [!tip]
> > Показание читают через минуту.

- [x] северная растяжка
- [ ] ==южная== растяжка: [[Норма натяжения|по норме]]`;

/** Настройки → «Кристаллы» → значок «Виды записей» у кристалла name (null — у первого). */
/** One open question of its own (no answer yet), made once per run. */
let questionMade = null;
async function openQuestion(page) {
  if (questionMade) return questionMade;
  questionMade = await page.evaluate(async () => {
    const r = await fetch("/api/v1/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        proposals: [
          {
            target: "atom",
            record_id: null,
            payload: {
              ref: "@q",
              basis: "author",
              kind: "question",
              label: { ru: "Нужен ли навес над датчиком осадков?" },
              summary_plain: { ru: "Снег забивает воронку датчика." },
            },
          },
        ],
        links: [],
      }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(JSON.stringify(j).slice(0, 400));
    return j.records[0].ref;
  });
  return questionMade;
}

/** The crystal «Лаборатория» with the built-in «Исследование», made once per run. */
const LAB = "Лаборатория";
let labMade = null;
async function labCrystal(page) {
  if (labMade) return labMade;
  labMade = await page.evaluate(async () => {
    const call = async (path, body) => {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j).slice(0, 300)}`);
      return j;
    };
    const { id } = await call("/api/v1/crystals", { name: "Лаборатория" });
    const root = `/api/v1/crystals/${id}/ontology`;
    const { preview } = await call(`${root}/preview`, { builtin: "research" });
    await call(`${root}/apply`, { preview });
    await call("/api/v1/submit", {
      proposals: [
        {
          target: "atom",
          record_id: null,
          payload: {
            ref: "@h",
            basis: "author",
            kind: "hypothesis",
            label: { ru: "Навес снижает ошибку датчика зимой" },
            summary_plain: { ru: "Навес снижает ошибку датчика зимой." },
          },
        },
      ],
      links: [],
      crystal: id,
    });
    return id;
  });
  return labMade;
}

async function openKinds(page, name) {
  await openStorage(page);
  const row = name
    ? page.locator(".cryrow__item").filter({ hasText: name })
    : page.locator(".cryrow__item").first();
  await row.getByRole("button", { name: t("teamwork.kinds.button") }).click();
  await page.locator(".tw-kinds").waitFor();
  await page.waitForTimeout(400);
}

/** Снимок по рамке элемента, без ожидания «устойчивости»: неподвижный кадр кристалла стоит, а проверка Playwright
 * на телефоне иногда так и не дожидается его. */
async function clipShot(page, locator, file) {
  await locator.scrollIntoViewIfNeeded();
  const b = await locator.boundingBox();
  if (!b) throw new Error(`нет рамки для ${file}`);
  await page.screenshot({ path: join(out, file), clip: b });
}

/** Сцена 45: демо-страница Каталиста. */
async function crystalScene(page) {
  const states = ["idle", "listening", "thinking", "answering", "done", "attention", "error", "sleeping"];
  for (const state of states) {
    await open(page, `/ui/lab/crystal?state=${state}&t=0.6`, 300);
    const spot = page.getByTestId("crystal-spot");
    await spot.waitFor();
    await page.waitForTimeout(200);
    await clipShot(page, spot, `45-crystal-spot-${state}-${theme}-${viewportName}.png`);
    console.log(`45-crystal-spot-${state}`);
    if (state === "idle") {
      // обход на кристалле: снимок хода 34 из 120, плашки на точках пути — до сетки
      await clipShot(page, page.getByTestId("crystal-pass"), `45-crystal-pass-${theme}-${viewportName}.png`);
      console.log("45-crystal-pass");
      // сетка выше окна: на время снимка окно вытягивается, чтобы все восемь строк были в 100 %
      const size = page.viewportSize();
      await page.setViewportSize({ width: size.width, height: 2100 });
      await page.waitForTimeout(300);
      await page.getByTestId("crystal-grid").screenshot({
        path: join(out, `45-crystal-grid-${theme}-${viewportName}.png`),
        animations: "disabled",
      });
      await page.setViewportSize(size);
      console.log("45-crystal-grid");
    }
    // шесть кадров движения состояния одной полосой
    await open(page, `/ui/lab/crystal?state=${state}&strip=1`, 300);
    const strip = page.getByTestId("crystal-strip");
    await strip.waitFor();
    await page.waitForTimeout(200);
    await clipShot(page, strip, `45-crystal-strip-${state}-${theme}-${viewportName}.png`);
    console.log(`45-crystal-strip-${state}`);
  }
}

// Микрофон без устройства: тон 220 Гц через Web Audio; __fxGain — его громкость (0 — тишина, «слушает»)
const FAKE_MIC = () => {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.frequency.value = 220;
    osc.connect(gain);
    const dest = ctx.createMediaStreamDestination();
    gain.connect(dest);
    osc.start();
    window.__fxGain = gain;
    return dest.stream;
  };
};
const routeJson = (body) => (route) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function fieldScenes(page, kind) {
  await fxSpeech(page);
  if (kind === "panel") await fxCatalyst(page);
  else {
    await page.route(/\/api\/v1\/drafts\/[a-f0-9]{32}/, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({ status: 204 })
        : routeJson({ id: "sample", saved: "device", updated: new Date().toISOString() })(route),
    );
    // Снимок во время отправки, без записи в базу образца.
    await page.route("**/api/v1/submit", () => {});
  }
  await open(page, kind === "quick" ? "/ui/records" : "/ui/");
  if (kind === "quick") await page.locator(".bar__write").click();
  if (kind === "panel") {
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
  }
  const cards = {
    home: ".thought-composer",
    quick: ".quick .field-card",
    panel: "#agent-chat-panel .chat-compose",
  };
  const card = page.locator(cards[kind]);
  const input = card.locator("textarea");
  const mic = card.locator(".dictation__mic");
  const ready = card.locator(".field-row__send:not([aria-disabled])");
  const take = async (state) =>
    shot(page, `02-field-${kind}-${state}`, { row: await box(card.locator(".field-row")) });
  await mic.waitFor();
  await card.locator(".field-row__send[aria-disabled=true]").waitFor();
  await take("empty");
  await input.fill(lines[0]);
  await ready.waitFor();
  await take("typed");
  if (kind !== "panel") {
    await card.locator('input[type="file"]').setInputFiles({
      name: "sample.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(lines[0]),
    });
    const file = card.locator(".capture-file-row");
    await file.waitFor();
    await take("file");
    await file.locator(":scope > button").click();
    await file.waitFor({ state: "detached" });
  }
  await mic.click();
  await card.locator(".dictation__mic[aria-pressed=true]").waitFor();
  await card.locator(".fx-scene__canvas").waitFor();
  await take("listening");
  await mic.click();
  await card.locator(".fx-scene").waitFor({ state: "detached" });
  await ready.click();
  await card.locator(".field-row__wheel").waitFor();
  await take("sending");
}

async function fxSpeech(page) {
  await page.addInitScript(FAKE_MIC);
  // в CI модели распознавания нет: настройки — как с моделью
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/speech"),
    routeJson({
      model: "Systran/faster-whisper-tiny",
      language: "auto",
      runtime: true,
      downloading: null,
      download: null,
      failure: null,
      models: [
        {
          id: "Systran/faster-whisper-tiny",
          label: "Whisper Tiny",
          name: null,
          installed: true,
          size_mb: 78,
        },
      ],
    }),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/speech/warm"),
    routeJson({ model: "Systran/faster-whisper-tiny" }),
  );
  // what has been said so far comes back quickly; once `hang` is set, the final one never answers («обрабатывает»)
  const control = { hang: false };
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/speech/transcribe"),
    async (route) => {
      if (control.hang) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
      await routeJson({ text: lines[0], language: "ru" })(route);
    },
  );
  return control;
}

async function fxCatalyst(page) {
  // the chat needs the crystal's owner; the sample's session says so, this only makes sure of it
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/session"),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), owner: true } });
    },
  );
  const agent = {
    slot: "linker",
    connected: true,
    client: "claude-code",
    model: "opus",
    source: "settings",
    available: true,
    reason: null,
  };
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/agents"),
    routeJson({
      enabled: true,
      paused: false,
      independent_review: false,
      activity: { state: "idle", reason: null },
      agents: [agent, { ...agent, slot: "reviewer", connected: false, available: false }],
    }),
  );
  await page.route(
    (url) => url.pathname.includes("/api/v1/chat/conversations/"),
    (route) =>
      route.request().method() === "POST"
        ? undefined // ответа нет: Каталист думает
        : routeJson({
            thread: null,
            turns: [
              {
                id: "01938a4c-0000-7000-8000-0000000000f1",
                task: "ask",
                thread: "01938a4c-0000-7000-8000-0000000000f0",
                followups: [],
                created_at: new Date().toISOString(),
                question: "Что нового про датчик В-2?",
                answer: "Иней на корпусе В-2 искажает влажность ночью; разница с психрометром до 6 %.",
                sources: [],
                statistics: null,
                grouping: null,
              },
            ],
          })(route),
  );
}

/** Сцена 70: подмены /chat/* и /catalyst/jobs по контракту (ChatAgents, CatalystJob); остальное — настоящая служба. */
async function crystalStates(page) {
  await fxSpeech(page);
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/session"),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), owner: true } });
    },
  );
  const agent = {
    slot: "linker",
    connected: true,
    client: "claude-code",
    model: "opus",
    effort: null,
    source: "settings",
    available: true,
    reason: null,
  };
  const waiting = {
    ...questionItem("provider_limit").job,
    id: "01938a4c-0000-7000-8000-0000000000e1",
    intent: "compare",
    created: ahead(-5),
    message: "Сравни две позиции о высоте мачты.",
  };
  // что сейчас отвечает служба: стадия хранителя, подключён ли он, задания
  const s = { activity: "idle", connected: true, jobs: [], running: [], model: null };
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/chat/agents"),
    (route) =>
      routeJson({
        enabled: true,
        paused: false,
        independent_review: false,
        activity: { state: s.connected ? s.activity : "disconnected", reason: null },
        agents: s.connected
          ? [s.model ? { ...agent, client: "opencode", model: s.model } : agent]
          : [{ ...agent, connected: false, available: false, reason: "agent_not_connected" }],
      })(route),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/catalyst/jobs"),
    (route) => routeJson({ jobs: s.jobs, active: s.running.length, running: s.running })(route),
  );
  // a job that left the running list is read by its id: it completed
  await page.route(
    (url) => /\/api\/v1\/catalyst\/jobs\/[0-9a-f-]+$/.test(url.pathname),
    (route) =>
      routeJson({
        id: route.request().url().split("/").pop(),
        version: 3,
        state: "completed",
        proposal: null,
        steps: [],
      })(route),
  );
  await page.route((url) => url.pathname.endsWith("/api/v1/chat/threads/linker"), routeJson({ threads: [] }));
  await page.route((url) => url.pathname.endsWith("/api/v1/chat/starters"), routeJson({ starters: [] }));
  await page.route(
    (url) => url.pathname.includes("/api/v1/chat/conversations/"),
    routeJson({ thread: null, turns: [] }),
  );
  const hero = (state) => page.locator(`#agent-chat-panel .chat-hero .cr[data-state="${state}"]`);
  const openPanel = async () => {
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    await page.locator("#agent-chat-panel").waitFor();
  };
  const take = async (state) => {
    await hero(state).waitFor({ timeout: 20_000 });
    // the panel title never touches the first tool (phone: «Каталист» against the pencil)
    const gap = await page.evaluate(() => {
      const title = document.querySelector("#agent-chat-panel .chat-header h2");
      const tool = document.querySelector("#agent-chat-panel .chat-header__tools > *");
      if (!title || !tool) return null;
      const range = document.createRange();
      range.selectNodeContents(title);
      const text = range.getBoundingClientRect();
      const box = tool.getBoundingClientRect();
      // the tool on the same line as the title
      if (box.top >= text.bottom || box.bottom <= text.top) return Number.POSITIVE_INFINITY;
      return box.left - text.right;
    });
    if (gap != null && gap < 4)
      throw new Error(`заголовок панели касается кнопки: зазор ${gap.toFixed(1)} px`);
    // at the default panel width (400 px on the desktop) the tools stay in one row, even with a long model name
    const rows = await page.evaluate(() => {
      const tools = [...document.querySelectorAll("#agent-chat-panel .chat-header__tools > *")]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .sort((a, b) => a.top - b.top);
      let n = 0;
      let bottom = -1;
      for (const r of tools) {
        if (r.top >= bottom - 1) n += 1;
        bottom = Math.max(bottom, r.bottom);
      }
      return n;
    });
    if (!phone && rows > 1)
      throw new Error(`кнопки шапки панели в ${rows} ряда при ширине панели по умолчанию`);
    // the status bar's mark at scale 1 (desktop): a real 16 px, two eyes, readable when asleep
    if (!phone)
      await clipShot(
        page,
        page.locator(".sbar__catalyst"),
        `70-crystal-${state}-bar-${theme}-${viewportName}.png`,
      );
    await shot(page, `70-crystal-${state}`, {
      state,
      head: await page
        .locator("#agent-chat-panel .fx-avatar .cr")
        .first()
        .getAttribute("data-state")
        .catch(() => null),
      statusbar: await page
        .locator(".sbar__catalyst .cr")
        .getAttribute("data-state", { timeout: 1000 })
        .catch(() => null),
    });
  };
  const fresh = async (patch, state) => {
    Object.assign(s, { activity: "idle", connected: true, jobs: [], running: [], model: null }, patch);
    await open(page, "/ui/", 600);
    await openPanel();
    await take(state);
  };
  await fresh({}, "idle");
  // a long OpenCode model name: the model line ellipsizes, the header tools keep one row
  await fresh({ activity: "answering", model: "openrouter/anthropic/claude-sonnet-4.5" }, "answering");
  await fresh({ jobs: [waiting] }, "attention");
  await fresh({ activity: "error" }, "error");
  await fresh({ connected: false }, "sleeping");
  // задание идёт — «думает»; закончилось — одна вспышка «готово» (1,2 с), снимок сразу
  await fresh({ running: ["01938a4c-0000-7000-8000-0000000000e2"] }, "thinking");
  // «готово» only after a completed job (a failed or cancelled one ends without the flash)
  s.running = [];
  await take("done");
  // диктовка в поле записи: кристалл слушает; панель открывается поверх, запись идёт
  Object.assign(s, { activity: "idle", connected: true, jobs: [], running: [], model: null });
  await open(page, "/ui/", 600);
  await page.getByRole("button", { name: t("speech.idle") }).click();
  await page.getByRole("button", { name: t("speech.recording") }).waitFor();
  await openPanel();
  await take("listening");
}

// место поля записи до и после появления эффекта: эффект не сдвигает разметку
async function fxSteady(step, locator, act, keys = ["x", "y", "width", "height"]) {
  const before = await box(locator);
  await act();
  const after = await box(locator);
  for (const k of keys) {
    if (before && after && Math.abs(before[k] - after[k]) > 0.5) {
      layoutFailures.push({ step, what: `${k} of the capture field`, before: before[k], after: after[k] });
      console.error(`сдвиг разметки: ${step}: ${k} ${before[k]} → ${after[k]}`);
    }
  }
}

function fxScenes(level) {
  return {
    async [`41-fx-dictation-${level}`](page) {
      const speech = await fxSpeech(page);
      await open(page, "/ui/");
      const field = page.locator(".thought-composer");
      await field.waitFor();
      await fxSteady(`41-fx-dictation-${level}`, field, async () => {
        await page.getByRole("button", { name: t("speech.idle") }).click();
        await page.getByRole("button", { name: t("speech.recording") }).waitFor();
        await page.waitForTimeout(900);
      });
      await shot(page, `41-fx-dictation-${level}-listening`);
      await page.evaluate(() => {
        window.__fxGain.gain.value = 0.5;
      });
      // the line under the ring: the recording so far is transcribed every few seconds
      await page.waitForTimeout(4200);
      await shot(page, `41-fx-dictation-${level}-speaking`, {
        state: await page.locator(".fx-voice").getAttribute("data-state"),
        drawn: await page.locator(".fx-voice").getAttribute("data-fx"),
      });
      speech.hang = true;
      await page.getByRole("button", { name: t("speech.recording") }).click();
      await page.getByText(t("speech.status_transcribing")).waitFor();
      await page.waitForTimeout(700);
      await shot(page, `41-fx-dictation-${level}-processing`);
    },
    async [`42-fx-save-${level}`](page) {
      await open(page, "/ui/");
      const input = page.locator("textarea[data-home-input]");
      await input.click();
      await page.keyboard.type(lines[0]);
      const field = page.locator(".thought-composer");
      await fxSteady(
        `42-fx-save-${level}`,
        field,
        async () => {
          await page.locator(".thought-composer .field-row__send").click();
          await page.locator(".capture-receipt").waitFor();
          await page.waitForTimeout(900);
        },
        // the field may get shorter once it is empty; it must not move
        ["x", "y", "width"],
      );
      await shot(page, `42-fx-save-${level}`, {
        wave: await page.locator("main > canvas").count(),
      });
      // the next thought types at once, wave or not
      await page.keyboard.type("Следующая");
      if ((await input.inputValue()) !== "Следующая")
        throw new Error("поле не принимает ввод после сохранения");
    },
    async [`43-fx-catalyst-${level}`](page) {
      await fxCatalyst(page);
      await open(page, "/ui/");
      if (phone) await openMenu(page);
      await page.locator(".sidebar__keeper").click();
      await page.locator("#agent-chat-panel .chat-compose textarea").waitFor();
      await page.waitForTimeout(900);
      await page.locator("#agent-chat-panel .chat-compose textarea").fill("Что с мачтой после ветра?");
      await page.locator("#agent-chat-panel .field-row__send").click();
      await page.locator("#agent-chat-panel .fx-reply--waiting").waitFor();
      await page.waitForTimeout(1200);
      await shot(page, `43-fx-catalyst-${level}`, {
        thinking: await page.locator(".fx-thinking").getAttribute("data-fx"),
      });
    },
  };
}

const ONLY = { "11-nav-rail": "desktop", "15-phone-menu": "phone" };
const FX = (level) => ({ "amemo.effects": level, "amemo.effects.still": "1" });
const STORAGE = {
  "02-field-home": FX("all"),
  "02-field-quick": FX("all"),
  "02-field-panel": FX("all"),
  "03-quick-suggestions": { "amemo.capture.mention-kind": "sensor" },
  "18-signin-drafts": {
    "amemo.capture:0000000000000000000000000000r001": JSON.stringify({
      id: "0000000000000000000000000000r001",
      text: "Проверить крепление датчика на мачте\nпосле ветра",
      about: null,
      updated: "2026-12-20T10:00:00Z",
    }),
    "amemo.draft:new:none": JSON.stringify({
      kind: "note",
      label: "Замер у мачты после бури",
      body: "Ветер 18 м/с.",
    }),
    "amemo.draft:edit:atm:0193b7c2-5e1a-7d40-9f2e-00000000001e": JSON.stringify({
      kind: "note",
      label: "Очень длинное название черновика про сравнение датчиков влажности зимой и летом",
      body: "Текст.",
    }),
    "amemo.draft:new:ent:0193b7c2-5e1a-7d40-9f2e-000000000003": JSON.stringify({
      kind: "note",
      label: "",
      body: "Без заголовка.",
    }),
  },
  ...Object.fromEntries(
    ["all", "off"].flatMap((level) =>
      ["41-fx-dictation", "42-fx-save", "43-fx-catalyst"].map((scene) => [`${scene}-${level}`, FX(level)]),
    ),
  ),
  "41-fx-dictation-calm": FX("calm"),
  "68-text-style": { "amemo.side": JSON.stringify({ collapsed: true }) },
  "70-crystal-states": FX("all"),
  ...Object.fromEntries(
    Object.entries(VOICE).map(([name, v]) => [
      `41-fx-dictation-voice-${name}`,
      { ...FX("all"), "amemo.effects.still.voice": v },
    ]),
  ),
};

// crystals that are not here, requests for access, computers and keys, after the others (crystal-scenes.mjs)
Object.assign(
  scenes,
  crystalScenes({
    base,
    t,
    open,
    openPlace,
    openStorage,
    shot,
    json,
    problemJson,
    find,
    fakeTeam,
    remoteOf,
    teamId,
    names: NAMES,
    me: ME_UID,
  }),
);
Object.assign(STORAGE, crystalStorage);

// the scenes of the literature parts, after the others (literature-scenes/index.mjs)
const literature = await literatureScenes({
  base,
  t,
  open,
  openPlace,
  shot,
  phone,
  theme,
  viewport: viewportName,
  find,
  deed,
  // the cloud crystal of the team fakes (lit-32: the summary of a cloud crystal in its row of Settings)
  team: { fake: fakeTeam, storage: openStorage, json, crystal: V_LAB },
});
Object.assign(scenes, literature.scenes);
Object.assign(ONLY, literature.only);
Object.assign(STORAGE, literature.storage);
// the windows and cards of records that had no picture (window-scenes.mjs)
const windows = windowScenes({
  t,
  open,
  openMenu,
  shot,
  box,
  find,
  json,
  phone,
  team: { fake: fakeTeam, crystal: { id: teamId(0), name: NAMES[0] }, url: TEAM_URL, me: ME_UID },
});
for (const name of Object.keys(windows))
  if (name in scenes) throw new Error(`the scene «${name}» is there twice`);
Object.assign(scenes, windows);

// tools/ui-review-parts.mjs runs the scenes in parts: REVIEW_LIST=<file> writes the names of the scenes there and
// stops; REVIEW_SCENES=a,b runs only these (in their order here) and writes to ran.json the names it ran and the
// names of all the scenes as the loop found them (a block that adds scenes after the list is then seen)
if (process.env.REVIEW_LIST) {
  writeFileSync(process.env.REVIEW_LIST, JSON.stringify(Object.keys(scenes)));
  await browser.close();
  process.exit(0);
}
const only = process.env.REVIEW_SCENES ? new Set(process.env.REVIEW_SCENES.split(",")) : null;
const ran = [];
const known = Object.keys(scenes);
for (const [name, scene] of Object.entries(scenes)) {
  if (only && !only.has(name)) continue;
  ran.push(name);
  if (ONLY[name] && ONLY[name] !== viewportName) {
    report.skipped.push({ scene: name, reason: `only ${ONLY[name]}` });
    continue;
  }
  // the notice «amemo больше не копирует файлы.» shows once: every other scene starts after it was closed
  const notice = name.startsWith("lit01-update-notice") ? {} : { "amemo.remember.docs-notice": "1" };
  const page = await newPage({ ...notice, ...STORAGE[name] });
  try {
    await scene(page);
  } catch (e) {
    await page.screenshot({ path: join(out, `failed-${name}.png`) }).catch(() => {});
    console.error(`сцена ${name}: ${e.message}`);
    report.failed.push({ scene: name, error: String(e.message).split("\n")[0] });
  }
  await page.context().close();
}
await browser.close();

const write = (file, data) => writeFileSync(join(out, file), `${JSON.stringify(data, null, 2)}\n`);
report.shots = counter;
report.slow = Object.fromEntries(slow);
write("scenes.json", report);
write("requests.json", [...gets].filter((g) => !notTimed.has(g)).sort());
write("backgrounds.json", { theme, viewport: viewportName, scenes: backgrounds });
write("anchors.json", { theme, viewport: viewportName, size: device.viewport, ...anchors });
write("layout-shift.json", {
  theme,
  viewport: viewportName,
  size: device.viewport,
  steps: layoutShift,
  failures: layoutFailures,
});
if (textareaHeights) write("textarea-heights.json", { theme, viewport: viewportName, ...textareaHeights });
if (only) write("ran.json", { ran, known });
if (report.failed.length) {
  console.error(`не вышли сцены: ${report.failed.map((f) => f.scene).join(", ")}`);
  process.exitCode = 1;
}
if (slow.size) {
  console.error(`без ответа дольше 4 с: ${JSON.stringify(report.slow)}`);
  process.exitCode = 1;
}
if (layoutFailures.length) {
  console.error(
    `ширина содержимого изменилась: ${layoutFailures.map((f) => `${f.step} ${f.what}`).join(", ")}`,
  );
  process.exitCode = 1;
}
