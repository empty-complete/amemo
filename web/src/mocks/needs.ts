// «Новое» (GET /needs) and what Catalyst did (GET /catalyst/done) on the invented story of a cable car.
// needsMock.show: the name of a question — that one alone; usual — nothing to answer; crowded — groups and
// more than fits; offline — a cloud crystal without its server; crystal — a cloud crystal that did not come;
// failed — the base does not answer. A new question is one entry of CASES: the type asks for it.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { autobackupMock } from "./autobackup";
import { problem } from "./documents";
import { teamWorkMock } from "./teamWork";

type S = components["schemas"];
type Need = S["Need"];
type Value = S["NeedValue"];
type DoneRow = S["CatalystDoneRow"];
export type DoneGroup = S["CatalystDone"]["days"][number]["groups"][number]["group"];
export type NeedKind = keyof S["NeedValues"];
export type NeedsState = NeedKind | "usual" | "crowded" | "offline" | "crystal" | "failed";

const id = (n: number) => `0194a3c0-0000-7000-8000-${String(n).padStart(12, "0")}`;
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const person = (name: string, n: number) => ({ uid: id(n), name, agent: null, client: null });
const program = (client: string, agent: string | null) => ({ uid: null, name: null, agent, client });
const record = (title: string, n: number) => ({ ref: `atm:${id(n)}`, title });
const measure = (amount: number, unit: string): Value => ({
  amount,
  unit,
  lower_bound: null,
  upper_bound: null,
  value_text: null,
});
const measured = (before: number, after: number, unit: string) => ({
  fields: [],
  value: { before: measure(before, unit), after: measure(after, unit) },
});
const place = (page: number, quote: string): S["NeedPlace"] => ({
  object: `obj:${id(700)}`,
  version: 1,
  page,
  quote,
  title: "Паспорт канатной дороги",
});

const MAIN = { id: id(900), name: "Основной" };
const WORK = { id: id(901), name: "Работа" };
const BUILD = { id: id(902), name: "Стройка" };
const IRINA = person("Ирина Волкова", 801);
const ANNA = person("Анна Белова", 802);
const TIMUR = person("Тимур Ким", 803);
const CLAUDE = program("Claude Code", "model:claude-code");
const CODEX = program("Codex", "model:codex");

type Sample<K extends NeedKind> = Partial<Pick<Need, "who" | "crystal" | "refs" | "place" | "n">> & {
  values: NonNullable<S["NeedValues"][K]>;
  /** The question of the server of «Стройка», brought by the exchange. */
  cloud?: true;
};

const CASES: { [K in NeedKind]: Sample<K> } = {
  signin: {
    who: program("Claude", null),
    values: { id: id(1), host: "claude.ai", approved: false, until: ago(-0.07), unverified: true },
  },
  login: { who: program("Claude Code", null), values: { id: "claude-code" } },
  paid: {
    values: {
      id: id(3),
      version: 4,
      proposal: id(103),
      reason: "usage_limit",
      text: "Сравнение опор",
      clients: ["anthropic"],
      cost: 40,
    },
  },
  backup: { values: { reason: "away", name: null, last: ago(45) } },
  ask: {
    cloud: true,
    who: { uid: null, name: "Тимур Ким", agent: null, client: null },
    values: {
      note: "Монтирую опоры, нужны ваши расчёты.",
      known: null,
      known_name: null,
      records: null,
      proven: null,
      person_id: null,
      accepted_id: null,
    },
  },
  accepted: { crystal: BUILD, values: { id: id(5), role: "member" } },
  new_id: {
    cloud: true,
    who: IRINA,
    values: { id: "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0", computer: "Рабочий", stolen: false },
  },
  mine: { values: { id: "q3ZbW0y8n1sTtLr5uXc7VdKfPj2MhGa9eRoUiYk4NwE", computer: "Ноутбук" } },
  made_on: { values: { id: id(8), computer: "Рабочий" } },
  folder: { crystal: WORK, values: { folder: "cable-car", path: "D:\\Работа\\cable-car" } },
  file: {
    who: CLAUDE,
    values: { file: "Паспорт канатной дороги.pdf", path: "D:\\Загрузки\\Паспорт канатной дороги.pdf" },
  },
  key: { values: {} },
  refuted: {
    crystal: MAIN,
    refs: [record("Высота опоры", 201)],
    place: place(3, "высота опоры 4 от плиты до башмака составляет 14 м"),
    values: { value: measure(12, "m"), says: measure(14, "m"), claim: null },
  },
  two_values: {
    crystal: MAIN,
    refs: [record("Ветер для остановки", 202), record("Когда останавливать кабины", 203)],
    values: {
      property: { code: "wind_speed", label: "Скорость ветра" },
      sides: [
        {
          ...record("Ветер для остановки", 202),
          at: ago(900),
          place: place(12, "при порывах более 12 м/с движение прекращают"),
          value: measure(12, "m/s"),
        },
        {
          ...record("Когда останавливать кабины", 203),
          at: ago(220),
          place: null,
          value: measure(15, "m/s"),
        },
      ],
    },
  },
  edit: {
    crystal: MAIN,
    who: CODEX,
    refs: [record("Канатная дорога на Чайную гору", 204)],
    values: measured(186, 188, "m"),
  },
  deviation: {
    cloud: true,
    who: TIMUR,
    refs: [record("Опоры 5 и 6 из бетона", 205), record("Стальные опоры", 206)],
    values: { text: "На склоне сталь не поднять: дорогу для крана размыло." },
  },
  versions: {
    cloud: true,
    who: ANNA,
    refs: [record("Как снимать людей с кабины", 207)],
    values: { mine: ago(74), theirs: ago(26), version: id(117) },
  },
  // the row of one record; the file itself is imported()
  import: {
    crystal: MAIN,
    refs: [record("Высота опоры", 201)],
    values: { file: "campus.amemo", ...measured(12, 14, "m") },
  },
  rule: {
    crystal: MAIN,
    who: CLAUDE,
    refs: [record("Закрыть дорогу в феврале", 209)],
    values: { kind: { code: "object_decision", label: "Решение объекта" } },
  },
  refused: {
    crystal: BUILD,
    refs: [record("Смета ремонта", 210), record("Договор на ремонт", 211)],
    n: 2,
    values: { reason: "у вида «Смета» нет поля «Подрядчик»" },
  },
  answered: {
    cloud: true,
    who: TIMUR,
    refs: [record("Кто делает расчёт?", 212), record("Расчёт опоры 4 делаю я", 213)],
    values: { text: "Возьму я, пришлю к пятнице." },
  },
  tidy: { n: 12, values: {} },
  declined: { cloud: true, who: IRINA, refs: [record("Порядок утреннего пуска", 214)], values: {} },
};
export const NEED_KINDS = Object.keys(CASES) as NeedKind[];

/** Questions that are answered by the calls of their own places. */
const ELSEWHERE: NeedKind[] = [
  "signin",
  "login",
  "paid",
  "backup",
  "accepted",
  "mine",
  "made_on",
  "key",
  "refused",
  "answered",
  "declined",
  "tidy",
];

function need(kind: NeedKind, n = 0, title?: string): Need {
  const { cloud, values, refs = [], ...rest } = CASES[kind];
  const at = NEED_KINDS.indexOf(kind);
  return {
    key: `${cloud ? `cloud.${id(950)}.` : ""}${kind}:${id(1_000 * (at + 1) + n)}`,
    kind,
    at: ago(at + n + 1),
    who: null,
    crystal: cloud ? BUILD : null,
    refs: title ? [record(title, 1_000 * (at + 1) + n), ...refs.slice(1)] : refs,
    place: null,
    n: 1,
    late: false,
    items: [],
    ...rest,
    values,
  };
}

/** An edit of the text alone. */
const TEXT: NonNullable<S["NeedValues"]["edit"]> = { fields: ["body"], value: null };

const group = (items: Need[]): Need => ({
  ...(items[0] ?? need("file")),
  key: `${items[0]?.kind}:g:cab1e`,
  refs: items.slice(0, 3).flatMap((i) => i.refs.slice(0, 1)),
  values: {},
  place: null,
  n: items.length,
  items,
});

/** A file that changes records is one row with its records, however few. */
function imported(): Need {
  const rows: [string, NonNullable<S["NeedValues"]["edit"]>][] = [
    ["Высота опоры", measured(12, 14, "m")],
    ["Стальные опоры", TEXT],
    ["Диаметр каната", { ...measured(42, 48, "mm"), fields: ["tags"] }],
  ];
  const file = "campus.amemo";
  const items = rows.map(([title, change], n) => ({
    ...need("import", n, title),
    values: { file, ...change },
  }));
  return { ...group(items), values: { file } };
}

/** Two records that say different things about one value. */
function pair(title: string, values: number[], unit: string, n: number): Need {
  const sides = values.map((value, i) => ({
    ...record(i ? `${title} по расчёту` : title, 401 + 2 * n + i),
    at: ago(900 - 600 * i),
    place: null,
    value: measure(value, unit),
  }));
  const refs = sides.map(({ ref, title }) => ({ ref, title }));
  const property = { code: `value_${n}`, label: title };
  return { ...need("two_values", n), refs, values: { property, sides } };
}

function crowd(): Need[] {
  const edits = [
    "Канатная дорога на Чайную гору",
    "Как менять ролики на опоре",
    "Порядок утреннего пуска",
    "Мороз для остановки",
    "Договор на ремонт",
    "Осмотр опор",
  ];
  const files = ["Акт испытаний.pdf", "Смета ремонта.xlsx", "Журнал осмотров.pdf", "Схема трассы.dwg"];
  return [
    need("signin"),
    group(files.map((file, n) => ({ ...need("file", n), values: { file, path: `D:\\Загрузки\\${file}` } }))),
    need("refuted"),
    {
      ...need("refuted", 1, "Уход за кабинами"),
      place: place(33, "кабины моет щёточная установка нижней станции"),
      values: { value: null, says: null, claim: "Кабины моют вручную раз в неделю." },
    },
    pair("Ветер для остановки", [12, 15], "m/s", 0),
    pair("Длина пролёта", [186, 188], "m", 1),
    pair("Масса кабины", [2.8, 3.1], "t", 2),
    group(edits.map((title, n) => ({ ...need("edit", n, title), ...(n ? { values: TEXT } : {}) }))),
    need("deviation"),
    {
      ...need("deviation", 1),
      refs: [record("Пуск на неделю позже", 217), record("Пуск первого июня", 218)],
      values: { text: "Кабины приедут только седьмого." },
    },
    ...["Как снимать людей с кабины", "Ветер на опоре 5", "Смена длится двенадцать часов"].map((t, n) =>
      need("versions", n, t),
    ),
    imported(),
    need("answered"),
    need("declined"),
  ];
}

// --- what Catalyst did ---

const DONE: Record<DoneGroup, (Partial<DoneRow> & { refs: DoneRow["refs"] })[]> = {
  compared: [
    { refs: [record("Опор на трассе девять", 301)], quote: "девять опор, из них четыре на склоне" },
    { refs: [record("Подъём занимает шесть минут", 302)], quote: "время подъёма 6 минут" },
    { refs: [record("Запасной привод дизельный", 303)], quote: "резервный дизельный привод" },
    { refs: [record("Ролики меняют парами", 304)], quote: "замена роликов производится попарно" },
  ],
  no_proof: [
    { refs: [record("Канат растягивается за лето", 305)] },
    { refs: [record("Ролики шумят на морозе", 306)] },
  ],
  linked: [
    {
      refs: [record("Опора 4", 307), record("Канатная дорога на Чайную гору", 204)],
      rel: { code: "part_of", label: "Часть" },
    },
    {
      refs: [record("Ветер для остановки", 202), record("Как снимать людей с кабины", 207)],
      rel: { code: "refines", label: "Уточняет" },
    },
  ],
  merged: [{ refs: [record("Опора 4", 307), record("Опора № 4", 308)] }],
  typos: [{ refs: [record("Канатная дорога на Чайную гору", 204)], before: "дрога", after: "дорога" }],
  tidied: [{ refs: [record("Порядок осмотра дороги весной", 309)] }],
};
/** Days back → how many things of each group. */
const WORKED: [number, Partial<Record<DoneGroup, number>>][] = [
  [0, { compared: 41, no_proof: 12, linked: 8, merged: 3, typos: 2, tidied: 1 }],
  [1, { compared: 2, linked: 1 }],
  [3, { compared: 9, no_proof: 4 }],
];

const day = (back: number) => ago(24 * back).slice(0, 10);
type Thing = { day: string; group: DoneGroup; row: DoneRow };
const worked = (): Thing[] =>
  WORKED.flatMap(([back, groups]) =>
    (Object.keys(DONE) as DoneGroup[]).flatMap((name) =>
      Array.from({ length: groups[name] ?? 0 }, (_, n) => {
        const samples = DONE[name];
        const row = samples[n % samples.length];
        return {
          day: day(back),
          group: name,
          row: {
            key: `${name}:${id(back * 1_000 + n)}`,
            at: ago(24 * back),
            quote: null,
            rel: null,
            before: null,
            after: null,
            refs: [],
            ...row,
          },
        };
      }),
    ),
  );

const fresh = () => ({
  state: "usual" as NeedsState,
  rows: [] as Need[],
  /** questions answered, put off or read, and things taken back from Catalyst */
  gone: new Set<string>(),
  /** answers that can be taken back, and the rows each of them still holds */
  answers: new Map<string, Set<string>>(),
  /** an answer comes too late: somebody was faster (already), or the question is another one by now */
  refuse: null as "already" | "changed" | null,
  /** so many things changed since: «Вернуть» leaves them as they are */
  moved: 0,
  done: worked(),
  doneSeen: false,
  made: 1,
});

export const needsMock = {
  ...fresh(),
  reset() {
    Object.assign(needsMock, fresh());
  },
  show(state: NeedsState) {
    needsMock.reset();
    needsMock.state = state;
    if (state === "backup") autobackupMock.show("away");
    if (state === "crowded") needsMock.rows = crowd();
    else if (state === "offline") needsMock.rows = [need("versions")];
    else if (state === "import") needsMock.rows = [imported()];
    else if (state in CASES) needsMock.rows = [need(state as NeedKind)];
    // what the line «Стройка 2 новых» opens
    teamWorkMock.state.news.set(BUILD.id, {
      offline: state === "offline",
      events: [
        { ...record("Снег задержит монтаж на неделю", 215), kind: "decision", by: TIMUR },
        { ...record("Кто везёт бетон?", 216), kind: "question", by: ANNA },
      ].map(({ title, ref, kind, by: { uid, name, agent } }, n) => ({
        event: "created",
        kind,
        ref,
        label: title,
        by: { uid, name, agent },
        at: ago(5 + n),
      })),
    });
  },
};

const APART = ["refuted", "two_values"];
const ABOUT = [...APART, "edit", "deviation", "versions", "import", "rule"];

function shown(): Need[] {
  let apart = 0;
  let cloud = 0;
  const left = (row: Need) =>
    !needsMock.gone.has(row.key) &&
    (row.kind !== "backup" || (autobackupMock.view.on && autobackupMock.view.state !== "idle"));
  return needsMock.rows
    .filter(left)
    .flatMap((row) => {
      if (row.items.length === 0) return [row];
      const items = row.items.filter(left);
      const least = row.kind === "import" ? 1 : 4;
      return items.length < least ? items : [{ ...row, items, n: items.length }];
    })
    .map((row) => {
      const two = APART.includes(row.kind);
      const there = row.key.startsWith("cloud.") && ABOUT.includes(row.kind);
      const late = (two && apart >= 3) || (there && cloud >= 3);
      if (!late) {
        apart += Number(two);
        cloud += Number(there);
      }
      return { ...row, late };
    });
}

/** What Catalyst only compared changed nothing and is not in the number of his line. */
const QUIET: DoneGroup[] = ["compared", "no_proof"];
const told = () => needsMock.done.filter((t) => !needsMock.gone.has(t.row.key));

function view(): S["Needs"] {
  const items = shown();
  const things = told().filter((t) => !QUIET.includes(t.group)).length;
  const { state } = needsMock;
  const unread = teamWorkMock.state.news.get(BUILD.id)?.events.length ?? 0;
  return {
    count: items.filter((row) => !row.late).length,
    items,
    crystals: state === "crystal" ? [] : [{ ...BUILD, unread, offline: state === "offline" }],
    failed: state === "crystal" ? [BUILD] : [],
    done: { fresh: needsMock.doneSeen ? 0 : things, any: things > 0 },
  };
}

function doneView(url: URL): S["CatalystDone"] {
  const [when, name] = [url.searchParams.get("day"), url.searchParams.get("group")];
  const things = told().filter((t) => !name || (t.day === when && t.group === name));
  return {
    days: [...new Set(things.map((t) => t.day))].map((d) => {
      const found = things.filter((t) => t.day === d);
      const groups = [...new Set(found.map((t) => t.group))].map((g) => {
        const rows = found.filter((t) => t.group === g).map((t) => t.row);
        return { group: g, n: rows.length, rows: name || found.length <= 5 ? rows : null };
      });
      return { day: d, groups: groups.sort((a, b) => b.n - a.n) };
    }),
  };
}

const down = () => (needsMock.state === "failed" ? problem(503, "db_unavailable") : undefined);
const none = () => new HttpResponse(null, { status: 204 });
const asked = (key: unknown) =>
  shown()
    .flatMap((row) => [row, ...row.items])
    .find((row) => row.key === key);
const singly = (rows: Need[]) => rows.flatMap((row) => (row.items.length ? row.items : [row]));
const settled = () => problem(409, "already", { who: null, answer: null });

/** What «Вернуть» leaves as it is. */
const changed = (things: { key: string; refs: { ref: string }[] }[]): S["NeedUndone"]["skipped"] =>
  things
    .slice(0, needsMock.moved)
    .map(({ key, refs }) => ({ key, ref: refs[0]?.ref ?? null, code: "changed_since" }));

export const handlersNeeds = [
  http.get("*/api/v1/needs", () => down() ?? HttpResponse.json(view())),
  http.post("*/api/v1/needs/answers/:id/undo", async ({ params, request }) => {
    const { key } = JSON.parse((await request.text()) || "{}") as { key?: string };
    const held = needsMock.answers.get(String(params.id));
    const rows = [...singly(needsMock.rows), ...needsMock.done.map((t) => t.row)];
    const things = rows.filter((row) => held?.has(row.key) && (!key || row.key === key));
    if (!held || things.length === 0) return problem(409, "already_undone");
    const skipped = changed(things);
    if (skipped.length === things.length) return problem(409, "changed_since", { skipped });
    for (const row of things.slice(skipped.length)) {
      held.delete(row.key);
      needsMock.gone.delete(row.key);
    }
    return HttpResponse.json({ undone: things.length - skipped.length, skipped });
  }),
  http.post("*/api/v1/needs/:key", async ({ params, request }) => {
    const row = asked(params.key);
    const { answer } = (await request.json()) as { answer: string };
    if (needsMock.refuse === "changed") return problem(409, "changed");
    if (needsMock.refuse === "already") return problem(409, "already", { who: IRINA, answer: "right" });
    if (!row) return settled();
    // «not me» is answered here, «confirm» in the profile
    const refusing = row.kind === "made_on" && answer === "left";
    if (ELSEWHERE.includes(row.kind as NeedKind) && !refusing) return problem(400, "bad_request");
    if (needsMock.state === "offline" && row.key.startsWith("cloud."))
      return problem(409, "needs_connection");
    const keys = singly([row]).map((one) => one.key);
    for (const key of keys) needsMock.gone.add(key);
    if (row.kind === "new_id") return HttpResponse.json({ undo: null });
    const undo = id(5_000 + needsMock.made++);
    needsMock.answers.set(undo, new Set(keys));
    return HttpResponse.json({ undo });
  }),
  http.post("*/api/v1/needs/:key/later", ({ params }) => {
    const row = asked(params.key);
    if (!row) return settled();
    if (["signin", "backup", "tidy"].includes(row.kind)) return problem(400, "bad_request");
    needsMock.gone.add(row.key);
    return HttpResponse.json({ until: ago(-24 * (row.kind === "key" ? 30 : 7)) });
  }),
  http.delete("*/api/v1/needs/:key/later", ({ params }) => {
    needsMock.gone.delete(String(params.key));
    return none();
  }),
  http.post("*/api/v1/needs/:key/seen", ({ params }) => {
    needsMock.gone.add(String(params.key));
    return none();
  }),
  http.get("*/api/v1/catalyst/done", ({ request }) => {
    return down() ?? HttpResponse.json(doneView(new URL(request.url)));
  }),
  http.post("*/api/v1/catalyst/done/seen", () => {
    needsMock.doneSeen = true;
    return none();
  }),
  http.post("*/api/v1/catalyst/done/undo", async ({ request }) => {
    const body = (await request.json()) as { key?: string; day?: string; group?: string };
    const chosen = told().filter((t) =>
      body.key ? t.row.key === body.key : t.day === body.day && t.group === body.group,
    );
    if (chosen.length === 0) return problem(409, "already_undone");
    const skipped = changed(chosen.map((t) => t.row));
    const back = chosen.slice(skipped.length);
    for (const { row } of back) needsMock.gone.add(row.key);
    // a verdict has no way back: its question is on the page anew
    const keys = back.filter((t) => !QUIET.includes(t.group)).map((t) => t.row.key);
    const undo = keys.length > 0 ? id(5_000 + needsMock.made++) : null;
    if (undo) needsMock.answers.set(undo, new Set(keys));
    return HttpResponse.json({ undone: back.length, skipped, undo });
  }),
];
