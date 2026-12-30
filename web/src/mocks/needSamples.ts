// Invented data shared by the browser mock and the screenshot tools. Only type imports here.
import type { components } from "../api/schema";

type S = components["schemas"];
type Need = S["Need"];
type Value = S["NeedValue"];
export type NeedKind = keyof S["NeedValues"];
export const SCENES = [
  "usual",
  "crowded",
  "offline",
  "crystal",
  "failed",
  "three",
  "long",
  "many",
  "known",
  "documents",
  "double",
  "doubles",
] as const;
export type NeedsState = NeedKind | (typeof SCENES)[number];

export const id = (n: number) => `0194a3c0-0000-7000-8000-${String(n).padStart(12, "0")}`;
export const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const person = (name: string, n: number) => ({ uid: id(n), name, agent: null, client: null });
const program = (client: string, agent: string | null) => ({ uid: null, name: null, agent, client });
export const record = (title: string, n: number) => ({ ref: `atm:${id(n)}`, title });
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
export const BUILD = { id: id(902), name: "Стройка" };
export const IRINA = person("Ирина Волкова", 801);
export const ANNA = person("Анна Белова", 802);
export const TIMUR = person("Тимур Ким", 803);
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
      reason: "provider_limit",
      retry: null,
      text: "Сравнение опор",
      clients: ["claude-api"],
      cost: 40,
      total_cost: 80,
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
    values: { kind: { code: "object_decision", label: "Решение по проекту" } },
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

/** Catalyst offers one text for two records: the second one stands in refs too. */
const doubled = (n: number, title: string, other = title): Need => {
  const row = need("edit", 10 + n, title);
  return {
    ...row,
    who: { uid: null, name: null, agent: "model:amemo-catalyst", client: null },
    refs: [...row.refs, record(other, 411 + n)],
    values: { ...TEXT, fields: ["body", "sources"] },
  };
};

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

export function samples(state: NeedsState): Need[] {
  switch (state) {
    case "usual":
    case "failed":
    case "crystal":
      return [];
    case "crowded":
      return crowd();
    case "three":
      return [need("refuted"), need("edit"), need("tidy")];
    case "long":
      return [need("edit", 0, "Расстояние от первой опоры до верхней станции по проекту канатной дороги")];
    case "known":
      return [
        {
          ...need("ask"),
          values: {
            known: "author",
            known_name: "Тимур Ким",
            note: null,
            proven: false,
            records: 11,
            person_id: "q3ZbW0y8n1sTtLr5uXc7VdKfPj2MhGa9eRoUiYk4NwE",
            accepted_id: "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0",
          },
        },
      ];
    case "documents": {
      const row = need("two_values");
      const data = row.values as NonNullable<S["NeedValues"]["two_values"]>;
      const sides = data.sides.map((s, i) => ({
        ...s,
        place: {
          ...place(i + 1, i ? "остановка при 15 м/с" : "до 12 м/с"),
          title: i ? "Памятка" : "Приказ",
          object: "obj:" + id(700 + i),
        },
      }));
      return [{ ...row, values: { ...data, sides } }];
    }
    case "double":
      return [doubled(0, "Опора 4", "Опора № 4"), doubled(1, "Уход за кабинами")];
    case "doubles":
      return [
        group([
          doubled(0, "Опора 4", "Опора № 4"),
          doubled(1, "Уход за кабинами"),
          doubled(2, "Расстояние от первой опоры до верхней станции по проекту дороги", "Длина трассы"),
          doubled(3, "Мороз для остановки", "Остановка в мороз"),
        ]),
      ];
    case "many":
      return [pair("Ветер для остановки", [12, 15, 18], "m/s", 0)];
    case "offline":
      return [need("versions")];
    case "import":
      return [imported()];
    default:
      return [need(state)];
  }
}

// --- what Catalyst did ---

type DoneRow = S["CatalystDoneRow"];
export type DoneGroup = S["CatalystDone"]["days"][number]["groups"][number]["group"];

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
export const worked = (counts = WORKED): Thing[] =>
  counts.flatMap(([back, groups]) =>
    (Object.keys(DONE) as DoneGroup[]).flatMap((name) =>
      Array.from({ length: groups[name] ?? 0 }, (_, n) => {
        const known = DONE[name];
        const row = known[n % known.length];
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

/** What Catalyst only compared changed nothing and is not in the number of his line. */
export const QUIET: DoneGroup[] = ["compared", "no_proof"];

/** GET /catalyst/done of these things: all days, or one group of a day. */
export function workedView(told: Thing[], url: URL): S["CatalystDone"] {
  const [when, name] = [url.searchParams.get("day"), url.searchParams.get("group")];
  const things = told.filter((t) => !name || (t.day === when && t.group === name));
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
