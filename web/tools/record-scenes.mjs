// Scenes of tools/ui-review.mjs for the page of a record in all it may hold, read and written in the same places
// (src/features/record, src/features/write): a thing with many values and links, the same thing empty, a title of
// 200 letters, a value with a quote that does not match, a decision, a deviation, a method, the states in which
// a record is not written, a long text, a new record, and what the grey line says of writing with somebody (the rest
// of its words: scenes 112-117 of ui-review.mjs). The records are invented and the base has none of them: the
// scene answers for the service, and what a press would write is stopped. The ids are hand-made
// (…-0000-7000-8000-…): tools/time_requests.py takes no 404 for them as a fault. The numbers are 180 to 191 and 196 to
// 200; between them are the panel beside a record and its versions (beside-scenes.mjs).
import besideScenes from "./beside-scenes.mjs";

const made = (n) => `0193b7c2-0000-7000-8000-0000000f5${String(n).padStart(3, "0")}`;
const atom = (n) => `atm:${made(n)}`;
const at = (day) => `2026-12-${String(day).padStart(2, "0")}T09:30:00Z`;
const ru = (text) => ({ ru: text });
/** The record of the sample whose crystal and author the invented ones have. */
const NOTE = "Проверить крепление мачты";

const WAY = "Канатная дорога на Чайную гору";
const ABOUT_WAY = [
  "Маятниковая дорога с двумя кабинами поднимает людей от набережной к смотровой площадке. Кабины ходят " +
    "навстречу друг другу: пока одна у нижней станции, другая у верхней.",
  "Зимой дорогу закрывают при ветре выше 15 м/с. Канаты осматривают каждое утро до первого рейса.",
].join("\n\n");
/** The values of the thing: 24, so five stand at once and the rest under «Ещё 19». */
const VALUES = [
  ["Длина трассы", { amount: 1860, unit: "m" }],
  ["Перепад высот", { amount: 412, unit: "m" }],
  ["Скорость в пролёте", { amount: 7, unit: "m/s" }],
  ["Скорость у станции", { value_text: "не более 0,5 м/с" }],
  ["Наибольший ветер", { amount: 15, unit: "m/s" }],
  ...Array.from({ length: 19 }, (_, i) => [
    `Высота опоры ${i + 1}`,
    { amount: 18 + ((i * 7) % 23), unit: "m" },
  ]),
].map(([label, value], i) => ({
  property: `made_${i + 1}`,
  label,
  state: "known",
  value,
  atoms: [atom(700 + i)],
}));
/** What no record says yet: these are filled in place. */
const BLANKS = [
  { property: "made_slope", label: "Наибольший уклон", state: "missing", default: { unit: "%" } },
  { property: "made_doors", label: "Ширина дверей", state: "asked", default: { unit: "mm" } },
];

let links = 0;
const link = (rel, direction, other) => {
  links += 1;
  return {
    id: made(900 - links),
    rel,
    direction,
    other: { tags: [], status: "auto_verified", ...other },
    agent: "person:owner",
    created_at: at(20 - (links % 12)),
    review_class: "manual",
  };
};
/** 40 links of three relations; «обслуживает» is a word of this crystal alone. */
const LINKS = [
  ...Array.from({ length: 16 }, (_, i) => ({
    ref: atom(100 + i),
    label: `Опора ${i + 1}`,
    kind: "artifact",
    tags: i % 2 ? ["опоры"] : ["опоры", "осмотр"],
  })),
  { ref: atom(116), label: "Привод нижней станции", kind: "artifact" },
  { ref: atom(117), label: "Несущий канат", kind: "artifact", tags: ["канат"] },
]
  .map((x) => link("part_of", "in", x))
  .concat(
    Array.from({ length: 12 }, (_, i) =>
      link("see_also", "out", {
        ref: atom(130 + i),
        label: `Замер натяжения каната, участок ${i + 1}`,
        kind: "fact",
        tags: ["канат"],
        value: { amount: 118 + i, unit: "kN" },
      }),
    ),
    Array.from({ length: 10 }, (_, i) =>
      link("serves", "in", { ref: atom(150 + i), label: `Смена бригады ${i + 1}`, kind: "note" }),
    ),
  );
const RELS = [
  { code: "serves", label: ru("обслуживает"), inverse_label: ru("кто обслуживает"), builtin: false },
];

/** 200 records name the thing. */
const KINDS = [
  { kind: "note", count: 96, tags: ["осмотр", "ветер"], word: "Обход дороги" },
  { kind: "fact", count: 44, tags: ["канат"], word: "Показание датчика ветра" },
  { kind: "decision", count: 28, tags: [], word: "Порядок закрытия дороги" },
  { kind: "question", count: 20, tags: [], word: "Нужен ли обогрев кабины" },
  { kind: "method", count: 12, tags: [], word: "Осмотр каната" },
];
const place = (kind) => KINDS.findIndex((x) => x.kind === kind);
const mention = ({ kind, word }, i) => ({
  ref: `atm:0193b7c2-0000-7000-8000-0000000e${String(place(kind) * 100 + i).padStart(4, "0")}`,
  target: "atom",
  label: i % 9 === 4 ? `${word} № ${i + 1}, опора ${(i % 16) + 1}` : `${word} № ${i + 1}`,
  kind_or_class: kind,
  status: "auto_verified",
  tags: [],
  recorded_at: at(27 - (Math.floor(i / 8) % 26)),
  agent: "person:owner",
});

const TABLE = `Дорогу закрывают по показанию датчика на верхней опоре, а не на станции: внизу ветер слабее.

| Ветер, м/с | Что делают |
| --- | --- |
| до 10 | дорога работает |
| 10–15 | скорость снижают до 3 м/с |
| выше 15 | кабины ведут к станциям и закрывают дорогу |

> [!warning] Люди в пролёте
> Сначала кабины доводят до станций и только потом останавливают привод.

Решение принимает сменный мастер. Запись о закрытии идёт в журнал дороги.`;
const STEPS = `Осматривают вдвоём, до первого рейса.

1. Поставить кабины у станций и снять питание привода.
2. Пройти канат на малой скорости, лупа 5×.
3. Считать оборванные проволоки на длине шести диаметров.

![Место осмотра у нижней станции](https://example.org/канат/осмотр.png)

- [x] лупа и ветошь
- [ ] запись в журнале`;
const SAG = `Чем сильнее натянут канат, тем меньше прогиб: при 120 кН он 3,4 м, при 200 кН – 2,1 м.

\`\`\`html run
<title>Прогиб каната от натяжения</title>
<style>
  body { margin: 16px }
  svg { display: block; width: 100%; height: 220px }
</style>
<label>Натяжение <input id="pull" type="range" min="80" max="200" value="120"> <b id="kn"></b> кН</label>
<p>Прогиб в середине пролёта: <b id="sag"></b> м</p>
<svg viewBox="0 0 600 220" preserveAspectRatio="none">
  <path id="rope" fill="none" stroke="currentColor" stroke-width="2" />
</svg>
<script>
  const show = () => {
    const metres = 412 / pull.value;
    kn.textContent = pull.value;
    sag.textContent = metres.toFixed(1).replace(".", ",");
    rope.setAttribute("d", \`M0 20 Q300 \${20 + metres * 70} 600 20\`);
  };
  pull.oninput = show;
  show();
</script>
\`\`\`

Прогиб больше 4 м на этом пролёте не допускают.`;
const LONG = Array.from(
  { length: 300 },
  (_, i) => `Рейс ${i + 1}. Кабина прошла ${(i % 16) + 1}-ю опору без остановки, качания нет.`,
).join("\n\n");
const TITLE = [
  "Почему при порывистом ветре с востока кабину у верхней опоры качает сильнее, чем показывает датчик на",
  "нижней станции, и на сколько минут раньше из-за этого надо закрывать дорогу для посадки людей",
].join(" ");

export default ({ base, t, open, shot, box, find, json, phone, versionRows, versions, team }) => {
  /** An address of the service under a record: the page asks /records/atm%3A<id>, the colon comes encoded. */
  const under = (url, ref, tail = "") => decodeURIComponent(url.pathname) === `/api/v1/records/${ref}${tail}`;

  /** The page of an invented record, as `now` holds it: a scene changes `now` between its pictures. */
  const serve = async (page, ref, now) => {
    const note = await find(now.like ?? NOTE);
    /** An earlier version by its number (now.texts) is the record with the text of that one, on its line (of). */
    const record = async (route, of) => {
      if (route.request().method() !== "GET") return route.fallback();
      if (now.fails) return json(route, { code: "internal", title: "internal", status: 500 }, 500);
      if (now.gone) return json(route, { code: "not_found", title: "not found", status: 404 }, 404);
      const real = await route.fetch({ url: `${base}/api/v1/records/${encodeURIComponent(note)}` });
      const view = await real.json();
      for (const key of ["versions", "version_count", "merge", "catalyst", "marks", "about", "ancestors"])
        delete view[key];
      const own = typeof now.view === "function" ? now.view(view) : now.view;
      const revision = Number(new URL(route.request().url()).searchParams.get("revision"));
      const version = revision && now.texts && { revision, payload: now.texts(of, revision) };
      return json(route, {
        ...view,
        ref,
        revision: 1,
        revision_id: made(1),
        status: "auto_verified",
        review_state: "none",
        recorded_at: at(10),
        folder: "Канатная дорога",
        sources: [],
        attachments: [],
        open_items: [],
        payload: now.payload,
        ...own,
        ...(version || {}),
      });
    };
    await page.route(
      (url) => under(url, ref),
      (route) => record(route, "mine"),
    );
    if (now.texts)
      await page.route(
        (url) => url.searchParams.has("revision") && !!versions.place(url),
        (route) => record(route, versions.place(new URL(route.request().url()))),
      );
    const answer = (match, body) =>
      page.route(match, (route) =>
        route.request().method() === "GET" ? json(route, body(route)) : route.fallback(),
      );
    await answer(
      (url) => under(url, ref, "/links"),
      () => now.links ?? [],
    );
    await answer(
      (url) => under(url, ref, "/properties"),
      () => ({
        format: "amem.card/2",
        record: { ref, label: now.payload.label.ru, kind: now.payload.kind },
        fields: now.fields ?? [],
        extra: [],
        summary: {},
      }),
    );
    await answer(
      (url) => under(url, ref, "/derived"),
      () => ({
        ref,
        revision: 1,
        text: "",
        can_edit: false,
        as_parent: [],
        as_child: null,
        molecules: [],
        labels: {},
      }),
    );
    await answer(
      (url) => under(url, ref, "/history"),
      () => ({ ref, events: [] }),
    );
    await answer(
      (url) => url.pathname === "/api/v1/similar" && url.searchParams.get("ref") === ref,
      () => ({ items: [] }),
    );
    // the records that name it: how many of each kind, then the rows of an open line, 50 at a time
    await answer(
      (url) => url.pathname === "/api/v1/records" && url.searchParams.get("about") === ref,
      (route) => {
        const asked = new URL(route.request().url()).searchParams;
        const kinds = now.kinds ?? [];
        const of = asked.getAll("kind");
        if (!of.length)
          return {
            items: kinds.slice(0, 1).flatMap((x) => [0, 1, 2, 3, 4].map((i) => mention(x, i))),
            next_cursor: null,
            kinds: kinds.map(({ kind, count, tags }) => ({ kind, count, tags })),
          };
        const rows = kinds
          .filter((x) => of.includes(x.kind))
          .flatMap((x) => Array.from({ length: x.count }, (_, i) => mention(x, i)))
          .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
        const from = Number(asked.get("cursor") ?? 0);
        return { items: rows.slice(from, from + 50), next_cursor: rows[from + 50] ? `${from + 50}` : null };
      },
    );
    await page.route(
      (url) => url.pathname === "/api/v1/vocab/rel",
      async (route) => {
        // the words of the base: a cloud crystal of the fakes is not in it
        const url = new URL(route.request().url());
        url.searchParams.delete("crystal");
        const known = await (await route.fetch({ url: url.toString() })).json();
        return json(route, [...known, ...RELS]);
      },
    );
    // nothing that is typed here goes into the base
    await page.route(
      (url) => url.pathname === "/api/v1/submit",
      (route) => route.abort(),
    );
  };
  const show = async (page, ref, settle = 600) => {
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, settle);
    await page.locator("#rec-title").waitFor();
  };
  const press = (within, name) => within.getByRole("button", { name, exact: true }).click();
  /** The writing of the open page: every field stands, and «Готово». */
  const write = async (page) => {
    await press(page, t("page.edit"));
    await page.locator(".rec__done").waitFor();
    await page.locator(".rec__page:not([data-turn]) .title--edit").waitFor();
    await page.waitForTimeout(400);
  };
  const done = (page) => box(page.locator(".rec__done"));
  /** «Готово», or «Сохранить у себя» in its place, is inside the window, however far the text is scrolled. */
  const inWindow = async (page, scene) => {
    const it = await page.locator(".rec__done").boundingBox();
    const { width, height } = page.viewportSize();
    if (!it || it.y < 0 || it.x < 0 || it.y + it.height > height || it.x + it.width > width)
      throw new Error(`${scene}: «Готово» is out of the window ${width} × ${height}: ${JSON.stringify(it)}`);
    return it;
  };
  /** Read, then written: two pictures, the same record. */
  const both = async (page, ref, now, scene, there) => {
    await serve(page, ref, now);
    await show(page, ref);
    await page.locator(there).first().waitFor();
    await shot(page, scene);
    await write(page);
    await shot(page, `${scene}-edit`, { done: await done(page) });
  };
  /** The records of the panel are made and answered as these are. */
  const kit = { made, atom, ru, link, serve, show, write, WAY, ABOUT_WAY, LINKS, KINDS };
  const line = (page, word) => page.locator("section.line").filter({ hasText: word }).first();
  const unfold = (at) => at.locator("h2 > button").click();

  return {
    // 180. a thing: its text from the description, five values and «Ещё 19», the lines of its links; then a line
    // open, and one of 96 rows with its field
    async "180-record-thing"(page) {
      const ref = atom(2);
      await serve(page, ref, {
        payload: {
          kind: "artifact",
          label: ru(WAY),
          description: ru(ABOUT_WAY),
          aliases: ["Чайная канатка", "КД «Чайная»"],
          codes: ["КД-7"],
          tags: ["канат", "ремонт"],
        },
        view: { version_count: 3 },
        fields: [...VALUES, ...BLANKS],
        links: LINKS,
        kinds: KINDS,
      });
      await show(page, ref);
      await line(page, t("page.kinds.note")).waitFor();
      await shot(page, "180-record-thing", {
        lines: await page.locator("section.line h2").allTextContents(),
      });
      const parts = line(page, t("page.rel_in.part_of"));
      await unfold(parts);
      await parts.locator(".rowgrid__row").nth(7).waitFor();
      await parts.scrollIntoViewIfNeeded();
      await shot(page, "180-record-thing-parts", { rows: await parts.locator(".rowgrid__row").count() });
      await unfold(parts);
      const notes = line(page, t("page.kinds.note"));
      await unfold(notes);
      await notes.locator(".rowgrid__row").nth(7).waitFor();
      await notes.getByRole("textbox", { name: t("page.find"), exact: true }).fill("опора 1");
      await notes.locator("mark").first().waitFor();
      await notes.scrollIntoViewIfNeeded();
      await shot(page, "180-record-thing-find", { found: await notes.locator(".line__n").textContent() });
    },

    // 181. the same thing in writing: every field in its place, an empty value filled under «Все поля», a link struck
    // and one added; after «Готово» the page says all of it at once
    async "181-record-thing-edit"(page) {
      const ref = atom(2);
      await serve(page, ref, {
        payload: {
          kind: "artifact",
          label: ru(WAY),
          description: ru(ABOUT_WAY),
          aliases: ["Чайная канатка"],
          codes: ["КД-7"],
          tags: ["канат", "ремонт"],
        },
        fields: [...VALUES.slice(0, 3), ...BLANKS],
        links: LINKS.slice(18, 21),
      });
      await show(page, ref);
      await page.locator(".facts__row--links").first().waitFor();
      await write(page);
      await shot(page, "181-record-thing-edit", { done: await done(page) });
      await press(page, t("page.all_fields"));
      const slope = page.getByRole("textbox", { name: "Наибольший уклон", exact: true });
      await slope.fill("24 %");
      await slope.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, "181-record-all-fields", { slope: await box(slope) });
      const all = page.locator(".links");
      await all.locator("button.tie").first().click();
      await all.locator(".links__add").click();
      const field = page.getByRole("searchbox", { name: t("page.find_record") });
      await field.fill("мачт");
      const hit = page.locator(".stepmenu__in").getByRole("menuitem", { name: /мачт/i }).first();
      await hit.waitFor();
      await shot(page, "181-record-link-add", { menu: await box(page.locator(".stepmenu")) });
      await hit.click();
      await all.locator("dd").nth(3).waitFor();
      await page.waitForTimeout(900);
      await all.scrollIntoViewIfNeeded();
      await shot(page, "181-record-links-edit", {
        gone: await all.locator("del").allTextContents(),
        rows: await all.locator("dd").count(),
      });
      await page.locator(".rec__done").click();
      await page.locator(".undo").getByText(t("session.saved"), { exact: true }).waitFor();
      await page.locator(".facts__row").filter({ hasText: "Наибольший уклон" }).waitFor();
      await shot(page, "181-record-thing-saved");
    },

    // 182. the same thing with nothing in it: «Добавить текст» stands where the text begins and opens the writing
    async "182-record-empty"(page) {
      const ref = atom(3);
      await serve(page, ref, { payload: { kind: "artifact", label: ru(WAY) } });
      await show(page, ref);
      const add = page.locator(".rec__add");
      await add.waitFor();
      await shot(page, "182-record-empty", { add: await box(add) });
      await add.click();
      await page.locator(".rec__page:not([data-turn]) .title--edit").waitFor();
      await page.waitForTimeout(400);
      await shot(page, "182-record-empty-edit", { done: await done(page) });
    },

    // 183. a title of 200 letters: nothing is cut, and it breaks at the same words in reading and in writing
    async "183-record-title"(page) {
      const ref = atom(4);
      const body = "Наблюдали три недели подряд, замеры по часам лежат в журнале дороги.";
      await serve(page, ref, { payload: { kind: "question", label: ru(TITLE), body: ru(body) } });
      await show(page, ref);
      const read = await box(page.locator("#rec-title"));
      await shot(page, "183-record-title", { title: read });
      await write(page);
      const edit = await box(page.locator(".title--edit"));
      await shot(page, "183-record-title-edit", { title: edit });
      if (Math.abs(read.height - edit.height) > 1)
        throw new Error(`the title breaks anew in writing: ${read.height} → ${edit.height}`);
    },

    // 184. a value with its condition, a quote that does not match and its place beside; then the same in writing,
    // where the source is a field and every line stands where it was; then a document that says otherwise, with its
    // words under the mark
    async "184-record-value"(page) {
      const ref = atom(5);
      const quote = "У станции скорость кабины не должна превышать 0,5 м/с на последних пятнадцати метрах.";
      const near = "У станции скорость кабины не должна превышать 0,6 м/с на последних двадцати метрах.";
      const payload = {
        kind: "fact",
        label: ru("Скорость кабины у станции"),
        body: ru("Быстрее кабину не ведут: люди выходят на ходу."),
        content: {
          values: [
            {
              property: "made_speed",
              label: ru("Наибольшая скорость"),
              value_text: "0,5 м/с",
              qualifiers: [{ property: "made_place", value_text: "на последних 15 метрах" }],
            },
          ],
        },
      };
      let doubt = { anchor: near, verdict: "fuzzy" };
      await page.route(
        (url) => /\/api\/v1\/objects\/[^/]+\/versions\/\d+\/text$/.test(url.pathname),
        (route) => route.fulfill({ json: { pages: [near] } }),
      );
      await serve(page, ref, {
        // The text of the invented file contains the proposed replacement.
        like: "Ниже −40 °C показания Т-1",
        payload,
        view: (real) => ({
          payload: { ...payload, sources: real.payload.sources?.slice(0, 1).map((s) => ({ ...s, quote })) },
          sources: real.sources.slice(0, 1).map((s) => ({
            ...s,
            object_name: "Правила.txt",
            media_type: "text/plain",
            quote,
            ...doubt,
          })),
        }),
      });
      await show(page, ref);
      const bad = page.locator(".rec__bad").first();
      await bad.waitFor();
      /** How far from the value its condition, the quote and the source stand. */
      const stand = async () => {
        const parts = [".rec__value", ".rec__condition", ".rec__quote", ".rec__from > .golink, .srcfld__go"];
        const [value, says, words, from] = await Promise.all(parts.map((x) => box(page.locator(x).first())));
        return [says.x - value.x, words.y - value.y, from.y + from.height / 2 - value.y];
      };
      const read = await stand();
      await shot(page, "184-record-value", { bad: await box(bad) });
      await bad.click();
      await page.locator(".beside .srcpage mark.q").first().waitFor();
      await page.locator(".beside .srcpage").getByText(t("page.quote_take")).waitFor();
      await shot(page, "184-record-value-quote");
      await page.keyboard.press("Escape");
      await page.locator(".beside").waitFor({ state: "detached" });
      await write(page);
      const typed = await stand();
      await shot(page, "184-record-value-edit", { done: await done(page) });
      if (read.some((at, i) => Math.abs(at - typed[i]) > 2))
        throw new Error(`the lines of a value move in writing: ${read} → ${typed}`);
      doubt = { verdict: "ok", refuted: near };
      await show(page, ref);
      const says = page.locator(".rec__says");
      await says.locator(".infotip__btn").click();
      const words = says.locator(".infotip__text");
      await words.waitFor();
      await shot(page, "184-record-value-other", { says: await box(says), words: await box(words) });
    },

    // 185. a decision with a table and a callout, and the day it is in force from
    async "185-record-decision"(page) {
      const label = ru("Дорогу закрываем при ветре выше 15 м/с");
      const payload = { kind: "decision", label, body: ru(TABLE), valid_from: "2026-12-01", tags: ["ветер"] };
      await both(page, atom(6), { payload }, "185-record-decision", ".prose table");
    },

    // 186. a deviation: two named texts, one page
    async "186-record-deviation"(page) {
      const payload = {
        kind: "deviation",
        label: ru("Опору 9 поставили на 4 м восточнее"),
        body: ru("На месте опоры по проекту вода стоит на глубине 0,6 м, котлован осыпается."),
        description: ru("Опору перенесли на скальный выступ. Пролёт стал длиннее на 4 м, провис проверен."),
      };
      await both(page, atom(7), { payload }, "186-record-deviation", ".prose > h2");
    },

    // 187. a method with steps, a list to tick and a picture that is not asked for by itself
    async "187-record-method"(page) {
      const payload = { kind: "method", label: ru("Утренний осмотр каната"), body: ru(STEPS) };
      // the base has no such record, and no site is asked: the picture waits for a press
      await page.route(
        (url) => url.pathname === "/api/v1/pictures",
        (route) => {
          const { urls } = route.request().postDataJSON();
          return json(route, { items: urls.map((url) => ({ url, state: "ask", src: null })) });
        },
      );
      await both(page, atom(8), { payload }, "187-record-method", ".pic__row");
    },

    // 187. a page with scripts in a text: its row, and the frame a press opens under it. The service gives the page as
    // it does to everybody; only the browser is said to be one that keeps it from the network. A phone has the
    // code, closed
    async "187-record-html"(page) {
      const ref = atom(19);
      await page.addInitScript((mobile) => {
        const brands = [{ brand: "Chromium", version: "152" }];
        Object.defineProperty(navigator, "userAgentData", { value: { mobile, brands } });
      }, phone);
      await serve(page, ref, { payload: { kind: "fact", label: ru("Прогиб каната"), body: ru(SAG) } });
      await show(page, ref);
      await page.locator(phone ? ".run__more button" : ".run__row").waitFor();
      await shot(page, "187-record-html");
      if (phone) return;
      await press(page, t("text.run"));
      await page.frameLocator(".run__frame").getByText("Прогиб в середине пролёта: 3,4 м").waitFor();
      await page.waitForTimeout(400);
      await shot(page, "187-record-html-open", { frame: await box(page.locator(".run__frame")) });
    },

    // 188. a bad signature under an update of amemo: the grey line names who wrote and what is wrong; the versions
    // say it at the version, and the update stands in «Другие изменения»
    async "188-record-signature"(page) {
      const ref = atom(9);
      const person = { uid: made(31), name: "Анна" };
      await versions.fake(page, ref, { graph: "service", record: versions.same });
      await serve(page, ref, {
        payload: {
          kind: "note",
          label: ru("Связь на трассе"),
          body: ru("Рация слышна до опоры 11, дальше связи нет."),
        },
        view: {
          revision: 3,
          revision_id: versions.id(3),
          version_count: 2,
          agent: "model:amemo-migration",
          credit: { writer: "model:amemo-migration", person },
          check: { mark: "unconfirmed", why: "bad", date: null },
          versions: versions.same(),
        },
      });
      await show(page, ref);
      await page.locator(".meta__need").getByText(t("page.signature")).waitFor();
      await shot(page, "188-record-signature", { said: await page.locator(".rec__meta").textContent() });
      await page.locator(".meta__need .golink").click();
      await versionRows(page);
      await page.waitForTimeout(400);
      await shot(page, "188-record-signature-versions");
    },

    // 189. the records nobody writes in just now: put away, joined with another one, read only, without a connection,
    // and one that did not open
    async "189-record-states"(page) {
      const payload = {
        kind: "note",
        label: ru("Связь на трассе"),
        body: ru("Рация слышна до опоры 11, дальше связи нет. Ретранслятор стоит на крыше верхней станции."),
      };
      const away = { payload, view: { status: "deprecated", away_at: at(20) } };
      await serve(page, atom(10), away);
      await show(page, atom(10));
      await page
        .locator(".meta__need")
        .getByRole("button", { name: t("page.bring"), exact: true })
        .waitFor();
      await shot(page, "189-record-away");
      const into = {
        id: made(40),
        ref: atom(12),
        label: "Радиосвязь дороги",
        auto: false,
        at: at(21),
        agent: "person:owner",
        undoable: true,
      };
      await serve(page, atom(11), { payload, view: { status: "deprecated", merge: { into, merged: [] } } });
      await show(page, atom(11));
      await page.locator(".meta__need").getByRole("link").waitFor();
      await shot(page, "189-record-joined");
      for (const [state, role, word] of [
        ["in_sync", "reader", t("page.read_only")],
        ["offline", "member", t("page.retry")],
      ]) {
        await team.fake(page, { states: [{ state, role }] });
        await serve(page, atom(13), { payload, view: { crystal: team.crystal } });
        await show(page, atom(13));
        await page.locator(".rec__meta").getByText(word, { exact: true }).waitFor();
        await shot(page, `189-record-${role === "reader" ? "readonly" : "offline"}`, {
          said: await page.locator(".rec__meta").textContent(),
          tools: await page.locator(".rec__tools button").count(),
        });
      }
      await serve(page, atom(14), { payload, fails: true });
      // Open it from a list so its name has already been read.
      await page.route(
        (url) => url.pathname.endsWith("/api/v1/records"),
        async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          if (body.items[0]) Object.assign(body.items[0], { ref: atom(14), label: payload.label.ru });
          await route.fulfill({ response, json: body });
        },
      );
      await open(page, "/ui/records");
      const rows = page.locator(".record-list .rowgrid");
      await rows.getByText(payload.label.ru, { exact: true }).first().click();
      await page.locator("main").getByText(t("page.text_failed")).waitFor();
      await page.getByRole("heading", { name: payload.label.ru, level: 1 }).waitFor();
      await shot(page, "189-record-failed");
    },

    // 190. a text of 600 lines, the caret at its end: «Готово» is in the window, also in a narrow one; on a phone also
    // over its keyboard
    async "190-record-long"(page) {
      const payload = { kind: "note", label: ru("Журнал пробных рейсов"), body: ru(LONG) };
      await serve(page, atom(15), { payload });
      await show(page, atom(15));
      await write(page);
      await page.locator(".cm--edit .cm-content").press("ControlOrMeta+End");
      await page.waitForTimeout(600);
      await shot(page, "190-record-long-edit", { done: await inWindow(page, "190-record-long-edit") });
      if (!phone) {
        await page.setViewportSize({ width: 1024, height: 768 });
        await page.waitForTimeout(600);
        await shot(page, "190-record-narrow-edit", { done: await inWindow(page, "190-record-narrow-edit") });
        return;
      }
      await page.setViewportSize({ width: 390, height: 430 });
      await page.waitForTimeout(600);
      await shot(page, "190-record-keyboard", { done: await inWindow(page, "190-record-keyboard") });
    },

    // 191. a new record: written and read on the same page, with the same «Готово» and the same «Отменить»
    async "191-record-new"(page) {
      await page.route(
        (url) => url.pathname === "/api/v1/submit",
        (route) => route.abort(),
      );
      await open(page, "/ui/new?kind=note", 600);
      await page.getByRole("textbox", { name: t("edit.title") }).fill("Связь на трассе");
      await page.locator(".cm--edit .cm-content").click();
      await page.keyboard.type("Рация слышна до опоры 11, дальше связи нет.");
      await shot(page, "191-record-new-edit", { done: await inWindow(page, "191-record-new-edit") });
      await page.keyboard.press("ControlOrMeta+e");
      await page.getByRole("heading", { level: 1, name: "Связь на трассе" }).waitFor();
      const toast = page.locator(".undo");
      await toast.getByText(t("session.saved"), { exact: true }).waitFor();
      await shot(page, "191-record-new-saved");
      await toast.getByRole("button", { name: t("write.undo") }).click();
      await page.locator(".title--edit").waitFor();
      await page.waitForTimeout(400);
      await shot(page, "191-record-new-undone");
    },
    ...besideScenes({ base, t, shot, box, json, phone, open, versionRows, versions, page: kit }),

    // 196. a record that is not there any more when its page is opened anew: the text typed over it stands on the page
    // with the reason, and goes home by one press
    async "196-record-gone"(page) {
      const ref = atom(18);
      const now = {
        payload: {
          kind: "note",
          label: ru("Связь на трассе"),
          body: ru("Рация слышна до опоры 11, дальше связи нет."),
        },
        view: { crystal: team.crystal },
      };
      await team.fake(page, { states: [{ state: "in_sync", role: "member" }] });
      await serve(page, ref, now);
      await team.editors(page, ref, { people: [], events: [], refuses: null });
      await show(page, ref);
      await write(page);
      await page.getByRole("textbox", { name: t("edit.title") }).fill("Связь на трассе и у опор");
      await page.keyboard.press("Escape");
      await page.locator(".title--edit").waitFor({ state: "detached" });
      now.gone = true;
      await show(page, ref);
      const line = page.locator(".rec__meta .sessline");
      await line.getByText(t("session.lost"), { exact: true }).waitFor();
      const own = page.locator(".rec__done").filter({ hasText: t("session.own") });
      await shot(page, "196-record-gone", { line: await box(line), own: await box(own) });
    },

    // 197. 600 lines with somebody: once the title has gone, the bar says the question, who writes there too, and that
    // one may write there no more; on a phone also over its keyboard
    async "197-line-far"(page) {
      const ref = atom(16);
      const payload = { kind: "note", label: ru("Журнал пробных рейсов"), body: ru(LONG) };
      await serve(page, ref, { payload, view: { crystal: team.crystal } });
      const name = "Борис Петров";
      const far = async (scene, words) => {
        await page.locator(".cm-content").first().press("ControlOrMeta+End");
        const said = page.locator(".rec__state .sessline");
        await said.getByText(words, { exact: true }).waitFor();
        await page.waitForTimeout(400);
        await shot(page, scene, { said: await box(said), done: await inWindow(page, scene) });
      };
      const { room } = await team.room(page, {
        of: { ref, payload },
        asked: () => far("197-line-ask-far", t("live.ask", { name })),
      });
      await far("197-line-with-far", t("live.with", { names: name }));
      if (phone) await page.setViewportSize({ width: 390, height: 430 });
      await team.lost(page, room, { status: 401, code: "revoked" });
      await far(phone ? "197-line-closed-keyboard" : "197-line-closed-far", t("session.closed"));
    },

    // 198. one asks to write together: «Писать вместе» at the name, «Ждём ответа», the one who has gone, a yes to a
    // room that is full, a no
    async "198-line-ask"(page) {
      const ref = atom(17);
      const payload = {
        kind: "note",
        label: ru("Связь на трассе"),
        body: ru("Рация слышна до опоры 11, дальше связи нет."),
      };
      const name = "Анна Смирнова";
      const anna = { uid: "u-anna", name, since: at(14) };
      const now = { people: [anna], events: [], refuses: null };
      await team.fake(page, { states: [{ state: "in_sync", role: "member" }] });
      await serve(page, ref, { payload, view: { crystal: team.crystal } });
      await team.editors(page, ref, now);
      const line = page.locator(".rec__meta .sessline");
      const says = async (state, words) => {
        await line.getByText(words, { exact: true }).waitFor();
        await page.waitForTimeout(200);
        await shot(page, `198-line-${state}`, { line: await box(line) });
      };
      await show(page, ref);
      await write(page);
      await says("too", t("live.too", { name }));
      await press(line, t("live.together"));
      await says("waiting", t("live.waiting", { name }));
      now.people = [];
      await says("nobody", t("live.gone", { name }));
      now.people = [anna];
      await press(line, t("live.together"));
      now.events.push(["answer", { yes: true, room: "room-1", key: "key-1", from: { name } }]);
      await says("agreed", t("live.with", { names: name }));
      now.refuses = { status: 409, code: "room_full" };
      await line.getByText(t("live.alone"), { exact: true }).waitFor();
      await line.locator(".infotip__btn").click();
      await line.locator(".infotip__text").waitFor();
      await says("alone", t("live.alone"));
      await show(page, ref);
      await write(page);
      await press(line, t("live.together"));
      now.events.push(["answer", { yes: false, from: { name } }]);
      await says("apart", t("live.apart", { name }));
    },

    // 199. what comes in the shared text, one word at a time: two variants, an edit of another, the text made anew,
    // «Записано», a piece that does not go in, and no network
    async "199-line-news"(page) {
      const { line, room } = await team.room(page);
      const says = async (state, words) => {
        await line.getByText(words).first().waitFor({ timeout: 45_000 });
        await shot(page, `199-line-${state}`, { line: await box(line) });
      };
      const next = { version: 1, revision: 2, base_id: "revision-2", places: [] };
      room.events.push(["room.revision", { ...next, by: { uid: "u-me", name: "Я" }, variants: 2 }]);
      await says("variants", t("live.variants", { count: 2 }));
      room.events.push(["room.revision", { ...next, by: { uid: "u-vera", name: "Вера" } }]);
      await says("edit", t("live.with", { names: "Борис Петров" }));
      room.events.push(["room.open", { ...room.opening, origin: "origin-2", moved: true }]);
      await says("rebuilt", t("live.with", { names: "Борис Петров" }));
      const by = "Борис Петров";
      room.events.push(["room.saved", { revision: 3, version: 1, base_id: "revision-3", by }]);
      await says("saved", /^Записано: Борис Петров, /);
      const text = page.locator(".cm-content").first();
      await text.press("ControlOrMeta+End");
      await page.keyboard.type(" <private>");
      await line.getByText(t("live.not_in"), { exact: true }).waitFor();
      await line.locator(".infotip__btn").click();
      await line.locator(".infotip__text").waitFor();
      await says("not-in", t("live.not_in"));
      room.refuses = { status: 503, code: "unavailable" };
      await text.press("ControlOrMeta+End");
      await page.keyboard.type(" и ещё");
      await says("offline", t("session.offline"));
    },

    // 200. a new record for a crystal that takes nothing of this person any more: its text stands whole, and goes home
    // by one press
    async "200-record-new-lost"(page) {
      await page.route(
        (url) => url.pathname === "/api/v1/submit",
        (route) => route.abort(),
      );
      await open(page, "/ui/new?kind=note", 600);
      await page.getByRole("textbox", { name: t("edit.title") }).fill("Связь на трассе");
      await page.locator(".cm--edit .cm-content").click();
      await page.keyboard.type("Рация слышна до опоры 11, дальше связи нет.");
      await page.keyboard.press("Escape");
      await page.locator(".title--edit").waitFor({ state: "detached" });
      // laid before the page starts: the one that is left writes its own state as it goes
      await page.addInitScript((crystal) => {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith("amemo.draft:new:")) continue;
          const { session, ...draft } = JSON.parse(localStorage.getItem(key));
          const { sent, silent, ...its } = { ...session, crystal, state: "held" };
          localStorage.setItem(key, JSON.stringify({ ...draft, session: its }));
        }
      }, team.crystal.id);
      await team.fake(page, { states: [{ state: "revoked" }] });
      // each new record has a draft of its own: the address without it begins another
      const { searchParams } = new URL(page.url());
      await open(page, `/ui/new?kind=note&draft=${searchParams.get("draft")}`, 600);
      const line = page.locator(".rec__meta .sessline");
      await line.getByText(t("session.lost"), { exact: true }).waitFor();
      const own = page.locator(".rec__done").filter({ hasText: t("session.own") });
      await shot(page, "200-record-new-lost", { line: await box(line), own: await box(own) });
    },
  };
};
