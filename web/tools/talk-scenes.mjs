// Scenes of tools/ui-review.mjs for the talk with Catalyst (src/features/talk): every state a person can meet
// there. No model runs and the base stays as it is: the scene is the chat of the service, and the records an
// answer leads to are those of the sample. The ids are hand-made (…-0000-7000-8000-…): tools/time_requests.py
// takes no 404 for them as a fault. The numbers begin at 210.
import { emptyHome } from "./frame-scenes.mjs";

const made = (n) => `0193b7c2-0000-7000-8000-0000000f51${String(n).padStart(2, "0")}`;
const TALK = made(1);
const CHAT = "/api/v1/chat/conversations/linker";
const DAY = 24 * 60;
const FIELD = ".chat-compose textarea";
const SEND = ".field-row__send:not([aria-disabled])";
/** So many minutes ago. */
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

export const only = { "219-talk-widths": "desktop" };

const agent = (slot, on) => ({
  slot,
  client: on ? "claude-code" : "",
  model: on ? "claude-opus-5-5" : "",
  effort: null,
  connected: on,
  available: on,
  pictures: on,
  source: "settings",
  reason: on ? null : "agent_not_connected",
});
const named = (id, title, minutes) => ({
  id,
  title,
  created_at: ago(minutes + 60),
  updated_at: ago(minutes),
});
const exchange = (id, minutes, question, answer, more = {}) => ({
  id,
  thread: TALK,
  task: "ask",
  created_at: ago(minutes),
  answered_at: ago(minutes),
  question,
  answer,
  sources: [],
  statistics: null,
  grouping: null,
  offer: null,
  followups: [],
  theme: null,
  ...more,
});
/** A question that has no answer. */
const lonely = (id, minutes, question, state, reason = null) => ({
  id,
  thread: TALK,
  task: "ask",
  client: "claude-code",
  created_at: ago(minutes),
  question,
  state,
  stage: null,
  reason,
});
const offer = (n, how, title, text, more = {}) => ({
  id: made(n),
  how,
  title,
  text,
  links: [],
  crystal: null,
  folder: null,
  record: null,
  state: "offered",
  ...more,
});

/** An answer higher than the panel, by whole pieces as he writes it. */
const PIECES = [
  "Зимой датчику мешает иней, и порядок такой.",
  "1. Каждое утро сравнивать влажность с психрометром: разница больше 5 % значит иней на корпусе.",
  "2. Корпус протирать сухой тканью, не водой: вода замёрзнет в щели у разъёма.",
  "3. После ветра сильнее 15 м/с проверять растяжки мачты и крепление кронштейна.",
  "4. Раз в месяц сверять часы регистратора: зимой батарея садится, и часы отстают.",
  "5. Показания в часы инея не удалять, а отмечать: по ним видно, когда нужен обогрев.",
  "Обогрев корпуса снимает первые два дела, но берёт 6 Вт и требует провода от павильона.",
  "Если провода нет, хватит второго датчика рядом: оба редко обмерзают в один час.",
  "Записи прошлой зимы говорят то же: из девяти выпавших дней восемь были с инеем.",
];

export default ({ t, open, openMenu, shot, box, find, json, phone }) => {
  /** The service of the chat: `now` is what it knows, and the scene changes it as it goes. */
  const service = async (page, now) => {
    const on = (path, answer) => page.route((url) => url.pathname === path, answer);
    if (now.bare) await emptyHome(page, json);
    await on("/api/v1/chat/agents", (route) =>
      json(route, {
        activity: now.activity ?? { state: now.off ? "disconnected" : "idle", reason: null },
        asking: now.asking ?? null,
        enabled: false,
        paused: false,
        independent_review: false,
        agents: [agent("linker", !now.off), agent("reviewer", false)],
      }),
    );
    if (now.off) await on("/api/v1/chat/providers", (route) => json(route, { providers: [] }));
    await on("/api/v1/chat/starters", (route) =>
      json(route, { starters: now.bare ? ["kinds"] : ["news", "recent", "stats"] }),
    );
    await on("/api/v1/chat/usage", (route) => json(route, { providers: now.limits ?? [] }));
    await on("/api/v1/chat/threads/linker", (route) => json(route, { threads: now.talks }));
    await on(CHAT, async (route) => {
      if (route.request().method() === "POST") {
        const [body, status] = await now.answered;
        return body ? json(route, body, status) : route.abort();
      }
      const thread = now.talks[0] ?? null;
      return json(route, { thread, turns: now.turns, unanswered: now.unanswered ?? [] });
    });
    await on(`${CHAT}/stop`, (route) => {
      now.answer({ type: "about:blank", title: "Conflict", status: 409, code: "stopped" }, 409);
      return json(route, { stopped: true });
    });
    await page.route(/\/chat\/conversations\/linker\/turns\/[^/]+\/events$/, (route) =>
      now.growing
        ? json(route, now.growing)
        : json(route, { type: "about:blank", title: "Not Found", status: 404, code: "not_found" }, 404),
    );
    // a card is written, put away and taken back here, and the base knows nothing of it
    await page.route(/\/chat\/conversations\/linker\/turns\/[^/]+\/note$/, async (route) => {
      const request = route.request();
      const id = new URL(request.url()).pathname.split("/").at(-2);
      const turn = now.turns.find((one) => one.id === id);
      const body = request.postDataJSON();
      if (request.method() === "PATCH") {
        turn.offer = { ...turn.offer, state: body.left ? "left" : "offered", record: null };
        return json(route, turn);
      }
      await now.writes;
      // the service has gone away: nothing is written
      if (now.gone) return route.abort();
      turn.offer = {
        ...(turn.offer ?? offer(90, "answer")),
        title: body.title,
        text: body.text,
        folder: body.folder ?? null,
        record: `atm:${made(91)}`,
        state: "written",
      };
      return json(route, turn);
    });
    await page.route(
      (url) => url.pathname.startsWith("/api/v1/catalyst/dialogue/threads/"),
      (route) => json(route, { items: [] }),
    );
  };
  /** The panel beside a record or over the first page, with this talk in it. */
  const talk = async (page, now) => {
    now.talks ??= [named(TALK, now.name ?? "Датчик В-2", 5)];
    now.turns ??= [];
    await service(page, now);
    await open(page, now.record ? `/ui/atom/${encodeURIComponent(now.record)}` : "/ui/");
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    const panel = page.locator("#agent-chat-panel .talk");
    await panel.locator(".him").waitFor();
    await page.waitForTimeout(400);
    return panel;
  };
  const framing = async (page, panel, scene) => {
    const head = panel.locator(".talk__top");
    const check = async (name) => {
      await head
        .locator('.brand[aria-hidden="true"]')
        .filter({ hasText: /^catalyst$/ })
        .waitFor();
      const figures = await panel.locator("[data-catalyst]").count();
      if (figures !== 1 || (await head.locator("[data-catalyst]").count()))
        throw new Error("expected one figure below the conversation header");
      if (/модель|claude|opus|gpt/i.test(await head.innerText())) throw new Error("model in the header");
      await shot(page, name, { head: await box(head), him: await box(panel.locator(".him")) });
    };
    await check(scene);
    if (phone) return;
    const size = page.viewportSize();
    await page.setViewportSize({ width: 1024, height: 768 });
    await check(`${scene}-1024`);
    await page.setViewportSize(size);
  };
  /** A question goes and waits: `reply` lets its answer come. */
  const ask = async (page, panel, now, words) => {
    const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith(CHAT));
    now.answered = new Promise((done) => {
      now.answer = (body, status) => done([body, status]);
    });
    await panel.locator(FIELD).fill(words);
    await panel.locator(SEND).click();
    now.asked = (await posted).postDataJSON();
  };
  const reply = (now, answer, more) => {
    const turn = exchange(now.asked.client_key, 0, now.asked.message, answer, more);
    now.turns.push(turn);
    now.answer(turn);
  };
  /** A press on the grey arrow: nothing goes, and a line says why. */
  const refused = async (panel) => {
    await panel.locator(".field-row__send").click({ force: true });
    await panel.locator(".talk__why").waitFor();
  };
  const press = (within, name) => within.getByRole("button", { name, exact: true }).click();
  const card = (panel) => panel.getByRole("region", { name: t("talk.note.new"), exact: true }).last();
  const says = (panel, words) => panel.getByText(words).last().waitFor();

  /** Records of the sample and a talk about them. */
  const sample = async () => {
    const names = [
      "Датчик влажности В-2",
      "Точка росы по формуле Магнуса",
      "Проверить крепление мачты после ветра",
    ];
    const read = await Promise.all(
      names.map(async (label) => ({ ref: await find(label), revision: 1, label, snippet: "" })),
    );
    const [sensor, dew, mast] = read;
    const link = (record, words) => `[[${record.ref}|${words}]]`;
    const turns = [
      exchange(
        made(11),
        DAY + 60,
        "Как В-2 вёл себя зимой?",
        `Ночью ${link(sensor, "датчик В-2")} показывал 99–100 %, психрометр в те же часы — около 88 %.`,
        { theme: "Датчик В-2", sources: [sensor, dew] },
      ),
      exchange(
        made(12),
        40,
        "А как считают точку росы?",
        `По ${link(dew, "формуле Магнуса")}: из температуры и влажности воздуха.`,
        { theme: "Точка росы", sources: [dew] },
      ),
      exchange(
        made(13),
        5,
        "Что проверить после ветра?",
        `Две вещи:\n\n- ${link(mast, "крепление мачты")} и растяжки;\n- самый сильный порыв за день.`,
        { theme: "Мачта после ветра", sources: [mast] },
      ),
    ];
    return { sensor, dew, mast, link, turns };
  };

  return {
    // 210. nothing was asked in any talk; then the same on a base without records
    async "210-talk-empty"(page) {
      const panel = await talk(page, { talks: [] });
      await panel.locator(".asks__one").nth(2).waitFor();
      await shot(page, "210-talk-first", { head: await box(panel.locator(".talk__top")) });
      const bare = await talk(page, { talks: [], bare: true });
      await bare.getByRole("textbox", { name: t("talk.thought"), exact: true }).waitFor();
      await framing(page, bare, "210-talk-bare");
    },

    // 211. an ordinary talk: the hint of an icon, the menu of a bubble, an answer written down by one press,
    // the list of talks, a new name
    async "211-talk-usual"(page) {
      const { turns, sensor } = await sample();
      const talks = [
        named(TALK, "Датчик В-2", 5),
        named(made(2), "Мачта и растяжки", DAY + 90),
        named(made(3), "Как часто снимать показания зимой и кто это делает, пока нет дежурного", 9 * DAY),
      ];
      const panel = await talk(page, { talks, turns, record: sensor.ref });
      await framing(page, panel, "211-talk-usual");
      const copy = panel.locator(".him__act").first();
      if (!phone) {
        await copy.hover();
        await page.getByRole("tooltip").first().waitFor();
        await shot(page, "211-talk-hint");
      }
      const answer = panel.locator(".tmsg:not([data-mine]) .tbub").nth(1);
      await answer.click({ button: "right" });
      const menu = page.getByRole("menu", { name: t("talk.actions"), exact: true });
      await menu.waitFor();
      await shot(page, "211-talk-menu", { menu: await box(menu) });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await press(panel.locator(".him"), t("talk.note.yes"));
      await panel.locator(".him__done").waitFor();
      await shot(page, "211-talk-wrote");
      await panel.locator(".talk__name").click();
      const list = page.getByRole("menu", { name: t("talk.talks"), exact: true });
      await list.waitFor();
      await shot(page, "211-talk-talks", { list: await box(list) });
      await list.getByRole("menuitem", { name: t("talk.rename"), exact: true }).click();
      const field = panel.locator(".talk__rename");
      await field.waitFor();
      await shot(page, "211-talk-rename", { field: await box(field) });
    },

    // 212. an answer that grows never moves the list; then a question that is stopped before the first word
    async "212-talk-answer"(page) {
      const { turns } = await sample();
      const now = { turns, growing: { stage: "working", text: "" } };
      const panel = await talk(page, now);
      await ask(page, panel, now, "Как ухаживать за В-2 зимой?");
      await says(panel, t("talk.think"));
      await panel.locator(".tbub__hand").waitFor();
      await shot(page, "212-talk-think");
      const log = panel.locator(".talk__log");
      const stood = await log.evaluate((el) => el.scrollTop);
      now.growing = { stage: "answering", text: PIECES.slice(0, 2).join("\n\n") };
      await says(panel, "разница больше 5 %");
      await panel.locator(".tbub__hand").waitFor({ state: "detached" });
      await shot(page, "212-talk-grow");
      const text = PIECES.join("\n\n");
      now.growing = { stage: "answering", text };
      await says(panel, "восемь были с инеем");
      await panel.locator(".talk__down").waitFor();
      await shot(page, "212-talk-grown");
      reply(now, text, {
        theme: "Зимний уход",
        followups: ["Сколько стоит обогрев?", "Когда мы ставили второй датчик?"],
      });
      await panel.locator(".him__act").first().waitFor();
      await panel.locator(".asks__one").nth(1).waitFor();
      const stands = await log.evaluate((el) => el.scrollTop);
      if (Math.abs(stands - stood) > 1)
        throw new Error(`the answer has moved the list: ${stood} → ${stands}`);
      await panel.locator(".talk__down").click();
      await shot(page, "212-talk-ready");
      now.growing = null;
      await ask(page, panel, now, "Сколько стоит обогрев?");
      await press(panel, t("talk.stop"));
      await says(panel, t("talk.stopped"));
      await shot(page, "212-talk-stopped");
    },

    // 213. where no answer came: an older question and an answer cut short, a failure, a question that did
    // not leave, a limit
    async "213-talk-not"(page) {
      const { turns } = await sample();
      const cut = { ...turns[2], cut: true };
      const older = lonely(made(21), 30, "Кто ставил мачту?", "failed", "timeout");
      const left = await talk(page, { turns: [turns[1], cut], unanswered: [older] });
      await says(left, t("talk.no_answer"));
      await shot(page, "213-talk-left");
      const now = { turns, unanswered: [lonely(made(22), 1, "Кто ставил мачту?", "failed", "timeout")] };
      const panel = await talk(page, now);
      await panel.locator(".him__bad").waitFor();
      await shot(page, "213-talk-failed", { him: await box(panel.locator(".him")) });
      await ask(page, panel, now, "Когда ставили мачту?");
      now.answer(null);
      await says(panel, t("talk.not_sent"));
      await shot(page, "213-talk-unsent");
      const claude = {
        provider: "claude",
        name: "Claude",
        client: "claude-code",
        state: "ok",
        read_at: ago(0),
        windows: [
          { kind: "session", percent: 100, resets_at: ago(-95), minutes: 300, scope: null },
          { kind: "week", percent: 41, resets_at: ago(-4 * DAY), minutes: 10080, scope: null },
        ],
      };
      const limited = await talk(page, {
        turns,
        activity: { state: "error", reason: "usage_limit", thread: TALK },
        unanswered: [lonely(made(23), 1, "Кто ставил мачту?", "failed", "usage_limit")],
        limits: [claude],
      });
      await limited.getByRole("button", { name: t("talk.account"), exact: true }).waitFor();
      await limited.locator(FIELD).fill("А кто проверял её осенью?");
      await refused(limited);
      await shot(page, "213-talk-limit", { why: await box(limited.locator(".talk__why")) });
    },

    // 214. nobody is connected: an empty talk, and one that can still be read
    async "214-talk-off"(page) {
      const empty = await talk(page, { talks: [], off: true });
      await empty.getByText(t("talk.off"), { exact: true }).waitFor();
      await shot(page, "214-talk-off");
      const { turns } = await sample();
      const panel = await talk(page, { turns, off: true });
      await panel.locator(".talk__foot .talk__off").waitFor();
      await shot(page, "214-talk-off-read");
    },

    // 215. a thought written at once, one that waits on its card, its place, a service that is gone, the
    // writing, the record, and the two ways a card ends without one
    async "215-talk-note"(page) {
      const { turns, sensor, dew, link } = await sample();
      const now = { turns: turns.slice(1) };
      const panel = await talk(page, now);
      const said = "Запасной трос смазать до мая.";
      await ask(page, panel, now, `Запиши: ${said}`);
      reply(now, said, {
        offer: offer(81, "said", "Запасной трос смазать до мая", said, {
          record: `atm:${made(92)}`,
          state: "written",
        }),
      });
      await card(panel).locator(".tnote__ok").waitFor();
      await shot(page, "215-talk-said", { card: await box(card(panel)) });
      await ask(page, panel, now, "Зафиксируй про иней");
      const text = [
        `Иней на корпусе завышает влажность: ${link(sensor, "В-2")} показывает 99–100 % при настоящих 88 %.`,
        "- утром сравнивать с психрометром;\n- разница больше 5 % — протереть корпус.",
      ].join("\n\n");
      reply(now, "Собрал в одну мысль.", {
        offer: offer(82, "folded", "Иней завышает влажность", text, {
          links: [{ ref: dew.ref, label: dew.label }],
        }),
      });
      const note = card(panel);
      await note.getByRole("button", { name: t("talk.note.yes"), exact: true }).waitFor();
      await page.waitForTimeout(300);
      await shot(page, "215-talk-card", { card: await box(note) });
      await note.locator("button.tnote__place").click();
      const places = page.getByRole("dialog", { name: t("talk.note.where"), exact: true });
      await places.getByRole("treegrid").waitFor();
      await shot(page, "215-talk-place", { places: await box(places) });
      await page.keyboard.press("Escape");
      await places.waitFor({ state: "detached" });
      now.gone = true;
      await press(note, t("talk.note.yes"));
      await note.getByRole("alert").waitFor();
      await shot(page, "215-talk-nowrite");
      now.gone = false;
      let done = () => {};
      now.writes = new Promise((go) => {
        done = go;
      });
      await press(note, t("talk.note.yes"));
      await panel.locator(".tnote[aria-busy=true]").waitFor();
      await page.waitForTimeout(400);
      await shot(page, "215-talk-writing");
      done();
      await note.locator(".tnote__ok").waitFor();
      await shot(page, "215-talk-written");
      // the record goes, the card is open again, and is put away for good
      await press(note, t("talk.note.undo"));
      await press(note, t("talk.note.no"));
      await says(panel, t("talk.note.left"));
      const [first] = now.turns.filter((turn) => turn.offer?.how === "said");
      first.offer = { ...first.offer, state: "gone" };
      const again = await talk(page, now);
      await says(again, t("talk.note.gone"));
      await shot(page, "215-talk-left");
    },

    // 216. a long talk: the map of its themes, their names, a cut answer, numbers in a table, fifty talks
    async "216-talk-long"(page) {
      const { turns, link, mast } = await sample();
      const [old, dew, wind] = turns;
      const table = [
        "| Прибор | Последняя проверка |",
        "|---|---|",
        `| ${link(mast, "Мачта").replace("|", "\\|")} | 12 ноября |`,
        "| Регистратор | 3 декабря |",
      ].join("\n");
      const counts = { atoms: 1155, objects: 279, links: 749, review_open: 34, pending_proposals: 7 };
      const talks = Array.from({ length: 50 }, (_, i) =>
        named(i ? made(40 + i) : TALK, i ? `Разговор о записях, ${51 - i}` : "Датчик В-2", 5 + i * 700),
      );
      const panel = await talk(page, {
        talks,
        turns: [
          old,
          exchange(made(31), DAY + 20, "Как ухаживать за В-2 зимой?", PIECES.join("\n\n"), {
            theme: "Зимний уход",
          }),
          dew,
          exchange(made(32), 30, "Что и когда проверяли?", table, { theme: "Проверки", sources: [mast] }),
          exchange(made(33), 20, "Сколько всего записей?", "Вас ждут 34 вопроса. Они в «Новом».", {
            theme: "Числа",
            task: "statistics",
            statistics: counts,
          }),
          wind,
        ],
      });
      const map = panel.locator(".tmap");
      await map.waitFor();
      await shot(page, "216-talk-long", { map: await box(map) });
      if (phone) await map.locator(".tmap__strip").tap();
      else await map.locator(".tmap__strip").hover();
      const name = map.getByRole("button", { name: "Зимний уход", exact: true });
      await name.waitFor();
      await shot(page, "216-talk-map", { names: await box(map.locator(".tmap__names")) });
      await name.click();
      await page.mouse.move(0, 0);
      await panel.locator(".tbub__on").first().waitFor();
      await shot(page, "216-talk-theme");
      await panel.locator(".talk__name").click();
      const list = page.getByRole("menu", { name: t("talk.talks"), exact: true });
      await list.waitFor();
      await list.evaluate((menu) => {
        const edge = menu.querySelector(".fmenu__line").getBoundingClientRect().top;
        for (const row of menu.querySelectorAll('[role="menuitemradio"]')) {
          const { top, bottom } = row.getBoundingClientRect();
          if (top < edge - 1 && bottom > edge + 1) throw new Error("a talk runs under Rename");
        }
      });
      await shot(page, "216-talk-talks", { list: await box(list) });
    },

    // 217. files: what is left of them in an older question, pages that were not read, a hidden answer; files
    // in the field with one that cannot go, and a picture on its way
    async "217-talk-files"(page) {
      const { turns } = await sample();
      const file = (n, name, kind, more = {}) => ({
        id: made(60 + n),
        kind,
        name,
        type: kind === "image" ? "image/png" : "application/pdf",
        size: 1024,
        pages: kind === "image" ? 0 : 80,
        ...more,
      });
      const hidden = { ...turns[1], answer: "", sources: [], withheld: true };
      const picture = exchange(made(34), 20, "Что на графике?", "Влажность за сутки, пик в пять утра.", {
        files: [file(1, "График.png", "image")],
      });
      const pages = exchange(made(35), 10, "Что в паспорте о морозе?", "Работает до −40 °C, ниже врёт.", {
        files: [file(2, "Паспорт датчика.pdf", "text", { read: 12, total: 80 })],
      });
      const now = { turns: [hidden, picture, pages] };
      const panel = await talk(page, now);
      await says(panel, t("talk.lost_picture"));
      await shot(page, "217-talk-kept");
      let sent = 0;
      await page.route(
        (url) => url.pathname === "/api/v1/chat/files",
        (route) => {
          sent += 1;
          // the picture goes with its question, the text at once
          const [name, kind, type] =
            sent === 1 ? ["Замеры.txt", "text", "text/plain"] : ["Ветер.png", "image", "image/png"];
          return json(route, file(sent + 2, name, kind, { type, pages: kind === "image" ? 0 : 1 }), 201);
        },
      );
      await page.route(/\/api\/v1\/chat\/files\/[^/]+$/, (route) => route.fulfill({ status: 204 }));
      const drawing = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 288;
        const ctx = canvas.getContext("2d");
        const tokens = getComputedStyle(document.documentElement);
        ctx.fillStyle = tokens.getPropertyValue("--surface-secondary");
        ctx.fillRect(0, 0, 480, 288);
        ctx.fillStyle = tokens.getPropertyValue("--focus");
        for (const [i, h] of [66, 114, 84, 162, 138, 210, 183].entries())
          ctx.fillRect(i * 60 + 36, 252 - h, 42, h);
        return canvas.toDataURL().split(",")[1];
      });
      await panel.locator(".chat-compose input[type=file]").setInputFiles([
        { name: "Замеры.txt", mimeType: "text/plain", buffer: Buffer.from("12, 15, 11") },
        { name: "Ветер.png", mimeType: "image/png", buffer: Buffer.from(drawing, "base64") },
        { name: "Архив.txt", mimeType: "text/plain", buffer: Buffer.alloc(20 * 1024 * 1024 + 1) },
      ]);
      await panel.locator(".tfile[data-bad]").waitFor();
      await panel.locator(".tfile__pic").waitFor();
      await panel.locator(".tfile[aria-busy]").first().waitFor({ state: "detached" });
      await shot(page, "217-talk-files", { files: await box(panel.locator(".tfiles")) });
      await ask(page, panel, now, "Когда был самый сильный ветер?");
      await panel.locator(".tbub__pic").waitFor();
      await shot(page, "217-talk-picture");
    },

    // 218. the field says why nothing goes: he is busy, too many letters; the names of records after «[[»
    async "218-talk-field"(page) {
      const { turns } = await sample();
      // asked in another window, for twelve seconds already
      const asked = lonely(made(24), 0.2, "Кто ставил мачту?", "working");
      const panel = await talk(page, { turns, unanswered: [asked], asking: asked });
      await panel.getByText(t("talk.think")).waitFor();
      const field = panel.locator(FIELD);
      const why = panel.locator(".talk__why");
      await field.fill("А когда её проверяли?");
      await refused(panel);
      if (phone) {
        const stop = await box(why.getByRole("button", { name: t("talk.stop"), exact: true }));
        const send = await box(panel.locator(".field-row__send"));
        if (stop.width < 44 || stop.height < 44 || stop.y + stop.height > send.y)
          throw new Error("Stop needs a separate touch target above Send");
        const form = await box(panel.locator(".chat-compose"));
        const mine = await box(panel.locator(".tmsg[data-mine] .tbub").last());
        if (Math.abs(form.x + form.width - mine.x - mine.width) > 1)
          throw new Error("the field and the last question have different right edges");
      }
      await shot(page, "218-talk-busy", { why: await box(why) });
      const free = await talk(page, { turns });
      const words = "Собери всё о мачте и ветре за прошлую зиму. ".repeat(98);
      await free.locator(FIELD).fill(words);
      await free.locator(".talk__why[data-bad]").waitFor();
      await shot(page, "218-talk-over");
      await free.locator(FIELD).fill("");
      await free.locator(FIELD).pressSequentially("Что пишут о [[точка");
      const names = free.getByRole("option").first();
      await names.waitFor();
      await shot(page, "218-talk-names", { first: await box(names) });
    },

    // 219. the panel beside a narrower page and over it; folded while he works, and the sign of his answer
    async "219-talk-widths"(page) {
      const { turns } = await sample();
      const now = { turns, growing: { stage: "searching", text: "" } };
      const panel = await talk(page, now);
      for (const width of [1024, 820]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(400);
        await shot(page, `219-talk-${width}`, { panel: await box(panel) });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await ask(page, panel, now, "Кто ставил мачту?");
      await says(panel, t("talk.search"));
      await panel.locator('.talk__top [aria-controls="agent-chat-panel"]').click();
      await page.locator(".leaf__panel").waitFor();
      await shot(page, "219-talk-folded");
      reply(now, "Мачту ставили в октябре, вдвоём.", { theme: "Мачта после ветра" });
      await page.locator('.sidebar__keeper [data-dot="new"]').waitFor();
      await shot(page, "219-talk-waits");
    },
  };
};
