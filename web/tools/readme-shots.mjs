// Снимки экрана для README (docs/assets/readme/<язык>/<экран>-{light,dark}.png) — с настоящей службы на образце.
// Английские — с образца tools/seed_sample_en.py (README.md), русские — с tools/seed_sample.py (README.ru.md).
// Запуск из web/: node tools/readme-shots.mjs <адрес службы> <en|ru>  (по умолчанию http://127.0.0.1:8770 en)
// Только образцы: ни реальных баз, ни путей, ни имён людей и компаний.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const base = (process.argv[2] ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const lang = process.argv[3] ?? "en";
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "assets", "readme", lang);

// что снимать на каждом образце: подписи записей, по которым их находит поиск
const SAMPLES = {
  en: {
    fact: "TH-20 humidity accuracy",
    review: "WS-4 anemometer starts only",
    card: "WS-100 automatic weather station",
    map: () => "/ui/?view=map",
  },
  ru: {
    fact: "Погрешность влажности В-2",
    review: "",
    card: "Датчик влажности В-2",
    map: (card) => `/ui/?view=map&center=${encodeURIComponent(card)}`,
  },
};
const sample = SAMPLES[lang];
if (!sample) throw new Error(`нет образца для языка ${lang}: ${Object.keys(SAMPLES).join(", ")}`);

const browser = await chromium.launch();
const ctx0 = await browser.newContext();
const api = async (path) => (await ctx0.request.get(`${base}/api/v1${path}`)).json();
const find = async (q) => {
  const hit = (await api(`/search?q=${encodeURIComponent(q)}`)).items.find((x) => x.label.startsWith(q));
  if (!hit) throw new Error(`образец: нет записи «${q}»`);
  return hit.ref;
};
const fact = await find(sample.fact);
const card = await find(sample.card);
const items = await api("/review/items?state=queued");
const item = items.find((x) => (x.label ?? "").startsWith(sample.review)) ?? items[0];
// чей это пункт, решает служба, а не причина: пункт сравнения стоит во второй вкладке
const compared = (await api("/review/queue?who=model&limit=500")).items;
const reviewTab = compared.some((x) => x.id === item.id) ? "?who=model" : "";

// «О кристалле» облачного кристалла: в образце нет сервера, поэтому ответ GET /crystals/{id}/about подставлен
const ABOUT_WORDS =
  {
    en: {
      name: "Weather network",
      about: "Field notes and readings of the weather stations of the network.",
      owner: "Station keeper",
      topics: [
        ["stations", 42],
        ["sensors", 31],
        ["calibration", 12],
        ["manuals", 7],
      ],
      neighbour: ["Coastal stations", "Readings of the coastal stations.", ["wind", "tides"], 120],
    },
    ru: {
      name: "Сеть метеостанций",
      about: "Заметки и показания метеостанций сети.",
      owner: "Смотритель станции",
      topics: [
        ["станции", 42],
        ["датчики", 31],
        ["поверка", 12],
        ["руководства", 7],
      ],
      neighbour: ["Прибрежные станции", "Показания прибрежных станций.", ["ветер", "приливы"], 120],
    },
  }[lang] ?? null;
const ABOUT = ABOUT_WORDS && {
  crystal: { id: "0190f2a4-7c1e-7b3a-9d10-5e2b8c4a6f01", name: ABOUT_WORDS.name },
  about: ABOUT_WORDS.about,
  topics: ABOUT_WORDS.topics.map(([name, n]) => ({ name, tag: name, n })),
  records: 92,
  owner: { uid: "0190f2a4-7c1e-7b3a-9d10-5e2b8c4a6f02", name: ABOUT_WORDS.owner },
  neighbours: [
    {
      id: "0190f2a4-7c1e-7b3a-9d10-5e2b8c4a6f03",
      crystal: "0190f2a4-7c1e-7b3a-9d10-5e2b8c4a6f04",
      url: "https://crystals.example.org",
      link: "https://crystals.example.org/about#sample",
      name: ABOUT_WORDS.neighbour[0],
      about: ABOUT_WORDS.neighbour[1],
      topics: ABOUT_WORDS.neighbour[2],
      records: ABOUT_WORDS.neighbour[3],
    },
  ],
  role: "member",
  url: "https://crystals.example.org",
  kept: true,
  fetched_at: new Date().toISOString(),
};
const aboutRoute = (page) =>
  page.route(`**/api/v1/crystals/${ABOUT.crystal.id}/about*`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ABOUT) }),
  );

const screens = [
  ["map", sample.map(card), 4500],
  // рядом с записью — страница её источника с подсвеченной цитатой
  ["record", `/ui/atom/${fact}`, 3000, (page) => page.locator(".rec__from .golink").first().click()],
  ["review", `/ui/review/${item.id}${reviewTab}`, 3000],
  ["card", `/ui/atom/${card}`, 3000],
  // кристаллы в настройках: список, «Подключить кристалл», переезд из других приложений, проекты
  ["crystals", "/ui/settings", 2000, (page) => page.locator('button[data-sec="storage"]').click()],
  // «Документы»: документы образца, два выбраны, чтобы были видны «Список» и «Экспорт»
  [
    "documents",
    "/ui/documents",
    2500,
    async (page) => {
      const rows = page.locator(".docs-row input[type=checkbox]");
      for (let i = 0; i < Math.min(2, await rows.count()); i++) await rows.nth(i).check({ force: true });
    },
  ],
  // страница облачного кристалла «О кристалле»: в образце нет сервера, ответ службы подставлен (вымышленные данные)
  ["crystal-page", `/ui/crystal/${ABOUT.crystal.id}`, 2000, null, (page) => aboutRoute(page)],
];

// сессия агента (tools/readme_agent_session.py): настоящие вызовы MCP, нарисованные как окно терминала
const transcriptPath = process.env.AGENT_TRANSCRIPT;
const transcript =
  transcriptPath && existsSync(transcriptPath) ? JSON.parse(readFileSync(transcriptPath, "utf8")) : null;

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const text = (v) =>
  typeof v === "string" ? v : v && typeof v === "object" ? (v.en ?? v.ru ?? Object.values(v)[0]) : "";
const WORDS = {
  en: {
    hits: (n) => `${n} ${n === 1 ? "hit" : "hits"}`,
    retrieval: "retrieval",
    value: "value",
    at: "at",
    summary: "summary",
    source: "source",
    page: "page",
    version: "version",
    review: "review",
    helpful: "marked as helpful",
    nothing: "nothing",
    session: "agent session · MCP server: amemo mcp",
    verdict: { ok: "quote found", fuzzy: "quote close", not_found: "quote not found" },
  },
  ru: {
    hits: (n) => `найдено: ${n}`,
    retrieval: "выдача",
    value: "значение",
    at: "при",
    summary: "суть",
    source: "источник",
    page: "стр.",
    version: "версия",
    review: "проверка",
    helpful: "отмечено как полезное",
    nothing: "ничего",
    session: "сессия агента · MCP-сервер: amemo mcp",
    verdict: { ok: "цитата найдена", fuzzy: "цитата приблизительно", not_found: "цитата не найдена" },
  },
};
const W = WORDS[lang] ?? WORDS.en;
const short = (ref) => (ref && ref.length > 20 ? `${ref.slice(0, 12)}…${ref.slice(-4)}` : ref);
const status = (s) => `<span class="st ${esc(s)}">${esc(String(s).replace("_", " "))}</span>`;
const args = (a) =>
  Object.entries(a)
    .map(
      ([k, v]) =>
        `<span class="k">${esc(k)}</span>=<span class="v">${esc(JSON.stringify(Array.isArray(v) ? v.map(short) : k === "retrieval_id" ? short(v) : v))}</span>`,
    )
    .join(", ");

function agentHtml(t, theme) {
  const blocks = t.calls.map(({ tool, args: a, result: r }) => {
    let body = "";
    if (tool === "amemo_search") {
      body = `<div class="res">${W.hits(r.items.length)} · ${W.retrieval} ${esc(short(r.retrieval_id))}</div>${r.items
        .map(
          (i) =>
            `<div class="row"><span class="ref">${esc(short(i.ref))}</span><span class="lab">${esc(i.label)}</span><span class="meta">${esc(i.kind)} · ${status(i.status)}</span></div>`,
        )
        .join("")}`;
    } else if (tool === "amemo_get") {
      body = r.records
        .map((v) => {
          const p = v.payload ?? {};
          const val = p.content?.values?.[0];
          const q = val?.qualifiers?.[0];
          const value = val
            ? `<div class="row"><span class="k2">${W.value}</span><span>${esc(val.value_text ?? val.amount ?? `${val.lower_bound}…${val.upper_bound}`)} ${esc(val.unit)}${q ? ` <span class="muted">${W.at} ${esc(String(q.property).replaceAll("_", " "))} ${esc(q.lower_bound)}–${esc(q.upper_bound)} ${esc(q.unit)}</span>` : ""}</span></div>`
            : "";
          const sources = (v.sources ?? [])
            .map((s) => {
              const page = (s.selectors ?? []).find((x) => x.type === "page");
              return `<div class="row"><span class="k2">${W.source}</span><span>${esc(s.object_name ?? s.object)}${page ? ` · ${W.page} ${esc(page.label ?? page.value)}` : ""} · ${W.version} ${esc(s.object_version)} · <span class="ok">${esc(W.verdict[s.verdict] ?? String(s.verdict ?? "").replace("_", " "))}</span></span></div>${s.quote ? `<div class="row"><span class="k2"></span><mark>“${esc(s.quote)}”</mark></div>` : ""}`;
            })
            .join("");
          const open = (v.open_items ?? []).map((i) => `${esc(i.reason)} ${esc(i.state)}`).join(", ");
          return `<div class="res"><b>${esc(text(p.label))}</b> <span class="meta">${esc(p.kind)} · ${status(v.status)}</span></div>${value}<div class="row"><span class="k2">${W.summary}</span><span>${esc(text(p.summary_plain))}</span></div>${sources}${open ? `<div class="row"><span class="k2">${W.review}</span><span>${open}</span></div>` : ""}`;
        })
        .join("");
    } else if (tool === "amemo_helpful") {
      body = `<div class="res">${W.helpful}: ${(r.marked ?? []).map((m) => esc(short(m))).join(", ") || W.nothing}</div>`;
    } else {
      body = `<div class="res">${esc(JSON.stringify(r))}</div>`;
    }
    const dot = { amemo_search: "src", amemo_get: "obj", amemo_helpful: "work" }[tool] ?? "src";
    return `<div class="call"><div class="head"><i class="dot ${dot}"></i><b>${esc(tool)}</b>(${args(a)})</div><div class="body">${body}</div></div>`;
  });
  const dark = theme === "dark";
  return `<!doctype html><meta charset="utf-8"><style>
:root{--paper:${dark ? "#08090c" : "#f4f6f8"};--win:${dark ? "#0b0d11" : "#ffffff"};--ink:${dark ? "#e6e8ec" : "#181b20"};
--muted:${dark ? "#8b93a1" : "#656970"};--line:${dark ? "#ffffff14" : "#e0e1e4"};--mark:${dark ? "#635418" : "#f7e59f"};
--src:${dark ? "#3987e5" : "#2a78d6"};--work:${dark ? "#d95926" : "#eb6834"};--obj:${dark ? "#199e70" : "#1baf7a"};
--ok:${dark ? "#5fc183" : "#0a7e3a"};--warn:${dark ? "#e0a64a" : "#a46400"}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--paper);color:var(--ink)}
body{display:flex;align-items:center;justify-content:center;font:19px/1.6 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace}
.win{width:1440px;min-height:520px;background:var(--win);border:1px solid var(--line);border-radius:16px;overflow:hidden;
box-shadow:0 18px 50px rgb(0 0 0 / ${dark ? "0.45" : "0.12"})}
.bar{height:46px;display:flex;align-items:center;gap:9px;padding:0 18px;border-bottom:1px solid var(--line);color:var(--muted);font-size:14px}
.bar i{width:12px;height:12px;border-radius:50%;display:inline-block}.bar .t{margin:0 auto;transform:translateX(-30px)}
main{padding:26px 34px}.prompt{font-weight:600;margin-bottom:22px}.prompt span{color:var(--muted);margin-right:10px}
.call{margin-bottom:18px}.head b{font-weight:700}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:12px}
.dot.src{background:var(--src)}.dot.obj{background:var(--obj)}.dot.work{background:var(--work)}
.k{color:var(--muted)}.v{color:var(--src)}.body{border-left:2px solid var(--line);margin:6px 0 0 4px;padding-left:20px}
.res{margin:2px 0}.row{display:flex;gap:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ref{color:var(--muted);min-width:205px}
.lab{flex:1;overflow:hidden;text-overflow:ellipsis}.meta,.muted{color:var(--muted)}.k2{color:var(--muted);min-width:80px}
.st{font-weight:600}.st.verified,.st.auto_verified{color:var(--ok)}.st.needs_review,.st.draft{color:var(--warn)}
.ok{color:var(--ok)}mark{background:var(--mark);color:inherit;padding:0 4px;border-radius:3px}
</style><div class="win"><div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span class="t">${W.session}</span></div>
<main><div class="prompt"><span>›</span>${esc(t.prompt)}</div>${blocks.join("")}</main></div>`;
}

mkdirSync(out, { recursive: true });
if (transcript) {
  for (const theme of ["light", "dark"]) {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, colorScheme: theme });
    const page = await ctx.newPage();
    await page.setContent(agentHtml(transcript, theme));
    await page.waitForTimeout(300);
    const file = join(out, `agent-${theme}.png`);
    await page.screenshot({ path: file });
    console.log(file);
    await ctx.close();
  }
}
for (const theme of ["light", "dark"]) {
  const ctx = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    colorScheme: theme,
    locale: lang,
  });
  await ctx.addInitScript(
    ([l, t]) => {
      localStorage.setItem("amemo.locale", l);
      localStorage.setItem("amemo.theme", t);
      localStorage.setItem("amemo.remember.docs-notice", "1"); // the one-time lit-1 notice is not a README picture
      localStorage.setItem("amemo.motion", "still"); // the finished state, never the middle of a movement
    },
    [lang, theme],
  );
  const page = await ctx.newPage();
  // The first step «Ваша Pass Card» is marked as passed in the state folder (readme-shots.yml).
  // On a fresh service the connection wizard opens by itself: a modal, and the page under it is inert (the click
  // on «Хранилище» waited for it in vain). README pictures show the program after it: mark it seen without steps,
  // as its gate does when there is nothing to offer (ui-review.mjs presses through it instead, scene 00 shoots it).
  // the call goes from the page, as the app makes it: GET /api/v1/session from its own page grants the person's cookie
  await page.goto(`${base}/ui/`);
  const seen = await page.evaluate(async () => {
    await fetch("/api/v1/session", { credentials: "same-origin" });
    const r = await fetch("/api/v1/connections/wizard", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ steps: {} }),
    });
    return { ok: r.ok, status: r.status, text: r.ok ? "" : await r.text() };
  });
  if (!seen.ok) throw new Error(`connection wizard: ${seen.status} ${seen.text}`);
  for (const [name, path, settle, open, before] of screens) {
    if (before) await before(page);
    await page.goto(base + path);
    await page.waitForLoadState("networkidle");
    // a dialog that opened by itself would lie over the picture and make the page under it inert
    const over = page.locator(".modal-overlay");
    if (await over.count())
      throw new Error(`${name}: a dialog over the page: ${(await over.first().innerText()).slice(0, 120)}`);
    if (open) {
      await open(page);
      await page.waitForLoadState("networkidle");
    }
    await page.waitForTimeout(settle);
    // панели с прокруткой (пункт проверки сам листает к цитате) — к началу, чтобы был виден заголовок;
    // страница PDF остаётся на цитате: подсветка и есть то, что показывает картинка
    await page.evaluate(() => {
      for (const e of document.querySelectorAll("*"))
        if (e.scrollTop && !e.closest(".pdf__doc")) e.scrollTop = 0;
    });
    await page.waitForTimeout(300);
    const file = join(out, `${name}-${theme}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
  await ctx.close();
}
await browser.close();
