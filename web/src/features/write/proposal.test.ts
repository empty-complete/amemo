import recs from "../../mocks/fixtures/records-b.json";
import templates from "../../mocks/fixtures/templates.json";
import { draftText } from "./drafts";
import {
  type Draft,
  emptyDraft,
  type FieldValue,
  fieldsForKind,
  fromPayload,
  issuesToFields,
  saysNothingNew,
  storedBodies,
  type Template,
  toProposal,
  typedSlots,
  upgraded,
  withKind,
  withSummary,
} from "./proposal";

const T = (code: string) => (templates as Template[]).find((t) => t.code === code);
const E3 = "ent:0193b7c2-5e1a-7d40-9f2e-000000000003";

test.each([
  ["Новая", "Старая.\n\nЕщё абзац", "Ещё абзац"],
  ["Новая", "Старая", "Старая"],
  ["Старая", "Старая\n\nЕщё абзац", "Старая\n\nЕщё абзац"],
  ["Новая", "Другое\n\nЕщё абзац", "Другое\n\nЕщё абзац"],
])("переименование в «%s»: %s", (label, body, expected) => {
  const base = { label: { ru: "Старая" }, kind: "note", body: { ru: body, en: "Other" } };
  const draft = { ...fromPayload(base, T("note"), "atom", "ru"), label };
  const { proposal } = toProposal(draft, T("note"), { base, lang: "ru" });
  expect(proposal.payload.body).toEqual({ ru: expected, en: "Other" });
});

test("the short text that only repeated the title goes with it, in the edited language alone", () => {
  const label = { ru: "Мачта", en: "Mast" };
  const base = { kind: "note", label, summary_plain: { ru: "Мачта.", en: "Mast" }, body: { ru: "Отвес" } };
  const opened = fromPayload(base, T("note"), "atom", "ru");
  const gist = (d: Draft, over: Record<string, unknown> = base) =>
    toProposal(d, T("note"), { recordId: "atm:x", base: over, lang: "ru" }).proposal.payload.summary_plain;
  expect(gist({ ...opened, label: "Мачта М-2" })).toEqual({ ru: "Мачта М-2", en: "Mast" });
  // a draft of an older amemo does not say that it repeated
  expect(gist({ ...opened, label: "Мачта М-2", echo: undefined })).toEqual({ ru: "Мачта М-2", en: "Mast" });
  expect(gist({ ...opened, body: "Отвес 2°" })).toEqual(base.summary_plain);
  // one typed by hand stays, and so does one with words of its own
  expect(gist({ ...opened, label: "Мачта М-2", summary: "Держит антенну" })).toMatchObject({
    ru: "Держит антенну",
  });
  const own = { ...base, summary_plain: { ru: "Держит антенну" } };
  const typed = { ...fromPayload(own, T("note"), "atom", "ru"), label: "Мачта М-2" };
  expect(gist(typed, own)).toEqual(own.summary_plain);
  expect(draftText(JSON.stringify({ ...opened, label: "Мачта М-2" })).text).toBe("# Мачта М-2\n\nОтвес");
});

test("заметка: заголовок, тело, о чём, слово автора", () => {
  const d = { ...emptyDraft("note"), label: "Проверить мачту", body: "после ветра", values: { about: [E3] } };
  const { proposal } = toProposal(d, T("note"));
  expect(proposal).toEqual({
    target: "atom",
    record_id: null,
    payload: {
      kind: "note",
      ref: "@n0",
      label: { ru: "Проверить мачту" },
      body: { ru: "после ветра" },
      about: [E3],
      basis: "author",
    },
  });
});

test("параметр: величина по пути content.values с единицей шаблона", () => {
  const d = {
    ...emptyDraft("sensor_reading"),
    label: "Влажность 87 %",
    values: { about: [E3], relative_humidity: { amount: 87 }, valid_from: "2026-11-07" },
  };
  const p = toProposal(d, T("sensor_reading")).proposal.payload;
  expect(p.content).toEqual({ values: [{ property: "relative_humidity", amount: 87, unit: "%" }] });
  expect(p.valid_from).toBe("2026-11-07");
  expect(p.body).toBeUndefined();
});

test("ссылка со словами и с частью даёт связь по названию, ссылка по адресу — нет", () => {
  const body = "[[Мачта|верх]], [[Опора#Расчёт]], | [[Рея\\|низ]] | [[atm:0193|С-1]] |";
  const refs = new Map([
    ["Мачта", "atm:1"],
    ["Опора#Расчёт", "atm:2"],
    ["Рея", "atm:3"],
    ["atm:0193", "atm:4"],
  ]);
  const d = { ...emptyDraft("note"), label: "Трос", body };
  const { links } = toProposal(d, T("note"), { resolve: (to) => refs.get(to) });
  expect(links.map((x) => x.dst)).toEqual(["atm:1", "atm:2", "atm:3"]);
});

test("ревизия: record_id, своё свойство в qualifiers, неизвестные поля тела сохраняются", () => {
  const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
  const base = recs[A3 as keyof typeof recs].payload as Record<string, unknown>;
  const d = fromPayload(base, T("parameter"), "atom");
  expect(d.extra).toContainEqual({ property: "maturity", label: "Зрелость", value: "🌱 росток" });
  d.label = "Погрешность В-2: ±2 % (уточнено)";
  const { proposal, links } = toProposal(d, T("parameter"), {
    recordId: A3,
    base,
    resolve: (l) => (l === "Точка росы" ? "atm:14" : undefined),
  });
  expect(proposal.record_id).toBe(A3.slice(4));
  expect(proposal.base_revision).toBeUndefined(); // черновик без ревизии — правка поверх любой текущей
  expect(
    toProposal({ ...d, revision: 3 }, T("parameter"), { recordId: A3, base }).proposal.base_revision,
  ).toBe(3);
  expect(toProposal({ ...d, revision: 3 }, T("parameter")).proposal.base_revision).toBeUndefined(); // новая запись
  expect(proposal.payload.confidence).toBe(0.82);
  expect(proposal.payload.qualifiers).toContainEqual({
    property: "maturity",
    label: { ru: "Зрелость" },
    value_text: "🌱 росток",
  });
  expect(links).toEqual([{ src: A3, dst: "atm:14", rel: "see_also" }]);
});

test("an own property taken away goes, and one with an amount stays as it is stored", () => {
  const amount = { property: "height", label: { ru: "Высота" }, amount: 12, unit: "m" };
  const text = { property: "maturity", label: { ru: "Зрелость" }, value_text: "росток" };
  const base = { kind: "note", label: { ru: "Мачта" }, qualifiers: [amount, text] };
  const d = fromPayload(base, T("note"), "atom");
  const save = (x: typeof d) => toProposal(x, T("note"), { recordId: "atm:1", base }).proposal.payload;
  expect(save(d).qualifiers).toEqual([amount, text]);
  const removed = { ...d, extra: d.extra.filter((x) => x.property !== "maturity"), removed: ["maturity"] };
  expect(save(removed).qualifiers).toEqual([amount]);
  const tree = { property: "maturity", label: "Зрелость", value: "дерево" };
  const again = { ...removed, extra: [...removed.extra, tree] };
  expect(save(again).qualifiers).toEqual([amount, { ...text, value_text: "дерево" }]);
});

test("each of several values of one property stays as it is stored", () => {
  const height = (over: object) => ({ property: "height", label: { ru: "Высота" }, ...over });
  const all = [
    height({ amount: 12, unit: "m" }),
    height({ amount: 15, unit: "m" }),
    height({ value_text: "II" }),
  ];
  const base = { kind: "note", label: { ru: "Мачта" }, qualifiers: all };
  const d = fromPayload(base, T("note"), "atom");
  const save = (x: typeof d) => toProposal(x, T("note"), { recordId: "atm:1", base }).proposal.payload;
  expect(save({ ...d, label: "Мачта 2" }).qualifiers).toEqual(all);
  expect(save({ ...d, extra: d.extra.slice(1), removed: ["height"] }).qualifiers).toEqual(all.slice(1));
  const added = { property: "height", label: "Высота", value: "" };
  expect(save({ ...d, extra: [...d.extra, added] }).qualifiers).toEqual(all);
});

test("two values of one parameter: a new title keeps both, a new value replaces the shown one", () => {
  const load = (amount: number) => ({ property: "load", amount, unit: "kN" });
  const base = { kind: "parameter", label: { ru: "Нагрузка" }, content: { values: [load(5), load(4)] } };
  const d = fromPayload(base, T("parameter"), "atom");
  const save = (x: typeof d) => toProposal(x, T("parameter"), { recordId: "atm:1", base }).proposal.payload;
  expect(save({ ...d, label: "Нагрузка 2" }).content).toEqual(base.content);
  const values = (value: FieldValue) => save({ ...d, values: { ...d.values, value } }).content;
  expect(values(load(6))).toEqual({ values: [load(6), load(4)] });
  expect(values({ property: "load" })).toEqual({ values: [load(4)] });
  expect(values(null)).toBeUndefined(); // a merged text has none
});

test("a value named as another quantity takes the place of the shown one, never of one the form did not show", () => {
  const value = (property: string, amount: number) => ({ property, amount, unit: "kN" });
  const save = (values: object[], typed: FieldValue, was = "parameter") => {
    const base = { kind: was, label: { ru: "Нагрузка" }, content: { values } };
    const d = fromPayload(base, T("parameter"), "atom");
    const next = { ...d, kind: "parameter", values: { ...d.values, value: typed } };
    return toProposal(next, T("parameter"), { recordId: "atm:1", base }).proposal.payload.content;
  };
  const [load, mass] = [value("load", 5), value("mass", 3)];
  expect(save([load], value("mass", 5))).toEqual({ values: [value("mass", 5)] });
  expect(save([load, mass], value("mass", 5))).toEqual({ values: [value("mass", 5), mass] });
  expect(save([load, mass], { property: "mass" })).toEqual({ values: [mass] });
  // the kind changed here: the form was empty and showed nothing of the stored values
  expect(save([mass], load, "sensor_reading")).toEqual({ values: [mass, load] });
});

test("the same for a text field of an own kind, an amount in its place, and a draft of 0.1.0a18", () => {
  const form = [{ key: "status", path: "qualifiers[property=status]", type: "text" }];
  const t = { ...T("note"), form } as unknown as Template;
  const status = (over: object) => ({ property: "status", label: { ru: "Статус" }, ...over });
  const save = (qualifiers: object[], over: Partial<Draft>, by = t) => {
    const base = { kind: "note", label: { ru: "Мачта" }, qualifiers };
    const d = { ...fromPayload(base, by, "atom"), ...over };
    return toProposal(d, by, { recordId: "atm:1", base }).proposal.payload.qualifiers;
  };
  const [two, amount] = [[status({ value_text: "а" }), status({ value_text: "б" })], [status({ amount: 3 })]];
  expect(save(two, { label: "Мачта 2" })).toEqual(two);
  expect(save(two, { values: { status: "в" } })).toEqual([status({ value_text: "в" }), two[1]]);
  expect(save(amount, { label: "Мачта 2" })).toEqual(amount);
  const row = { property: "status", label: "Статус", value: "" };
  const amounts = [...amount, status({ amount: 5 })];
  expect(save(amounts, { extra: [row, row] }, T("note"))).toEqual(amounts);
});

test("× on a row takes nothing from the field of the kind that names the same property", () => {
  const form = [{ key: "maturity", path: "qualifiers[property=maturity]", type: "text" }];
  const t = { ...T("note"), form } as unknown as Template;
  const d = { ...emptyDraft(), label: "Мачта", values: { maturity: "дерево" } };
  const want = [{ property: "maturity", value_text: "дерево" }];
  const row = { property: "maturity", label: "Зрелость", value: "росток" };
  expect(toProposal({ ...d, removed: ["maturity"] }, t).proposal.payload.qualifiers).toEqual(want);
  expect(toProposal({ ...d, extra: [row] }, t).proposal.payload.qualifiers).toEqual(want);
});

test("a merged text over the stored one: what it does not have is taken away", () => {
  const text = (property: string, value_text: string) => ({ property, label: { ru: property }, value_text });
  const kept = text("height", "12 м");
  const stored = {
    kind: "note",
    label: { ru: "Мачта" },
    tags: ["снег"],
    qualifiers: [text("maturity", "росток"), kept],
  };
  const merged = { kind: "note", label: { ru: "Мачта 2" }, qualifiers: [kept] };
  const d = fromPayload(merged, T("note"), "atom", "ru", {}, stored);
  const { payload } = toProposal(d, T("note"), { recordId: "atm:1", base: stored }).proposal;
  expect(payload).toMatchObject({ label: { ru: "Мачта 2" }, qualifiers: [kept] });
  expect(payload.tags).toBeUndefined();
});

test("обычная правка сохраняет закреплённые версии источника и вложения", () => {
  const pin = {
    object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
    object_version: 2,
    digest: `sha256:${"a".repeat(64)}`,
  };
  const base = {
    kind: "note",
    label: { ru: "Старый заголовок" },
    sources: [
      {
        ...pin,
        edition: "ent:manual",
        role: "secondary",
        selectors: [{ type: "page", value: "2", label: "II" }],
        quote: "Точность ±2 %",
      },
    ],
    attachments: [{ ...pin, digest: `sha256:${"b".repeat(64)}`, object_version: 1 }],
  };
  const draft = fromPayload(base, T("note"), "atom", "ru");
  draft.label = "Новый заголовок";
  draft.sources = draft.sources.map((s) => ({
    ...s,
    object_name: "Руководство.pdf",
    media_type: "application/pdf",
  }));
  const { payload } = toProposal(draft, T("note"), {
    base,
    recordId: "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b",
  }).proposal;
  expect(payload.sources).toEqual(base.sources);
  expect(payload.attachments).toEqual(base.attachments);
});

test("английский интерфейс: новое — в en, правка — в показанный слот, другой язык сохраняется", () => {
  const d = { ...emptyDraft("note"), label: "Check the mast", body: "after the wind" };
  expect(toProposal(d, T("note"), { lang: "en" }).proposal.payload).toMatchObject({
    label: { en: "Check the mast" },
    body: { en: "after the wind" },
  });
  const base = { kind: "note", label: { ru: "Проверить мачту" }, summary_plain: { ru: "Р", en: "S" } };
  const e = fromPayload(base, T("note"), "atom", "en");
  expect([e.label, e.summary]).toEqual(["Проверить мачту", "S"]);
  e.label = "Проверить мачту после ветра";
  e.summary = "";
  const out = toProposal(e, T("note"), { recordId: "atm:x", base, lang: "en" }).proposal.payload;
  expect(out.label).toEqual({ ru: "Проверить мачту после ветра" });
  expect(out.summary_plain).toEqual({ ru: "Р" });
  const en = withSummary({
    proposals: [
      { target: "atom" as const, record_id: null, payload: { kind: "note", label: { en: "Mast" } } },
    ],
  });
  expect(en.proposals.map((p) => (p.payload as { summary_plain?: unknown }).summary_plain)).toEqual([
    { en: "Mast" },
  ]);
});

test("замечания проверки — к полям формы, источникам и заголовку", () => {
  const r = issuesToFields(
    [
      { code: "required", severity: "violation", message: "Нужен заголовок", path: "label.ru" },
      { code: "required", severity: "violation", message: "Нужно: значение", path: "content.values" },
      { code: "quote_not_found", severity: "violation", message: "Цитаты нет", path: "sources[0].quote" },
      { code: "x", severity: "violation", message: "Прочее", path: "rank" },
    ],
    T("parameter"),
  );
  expect(r).toEqual({
    label: "Нужен заголовок",
    fields: { value: "Нужно: значение" },
    sources: { 0: "Цитаты нет" },
    other: ["Прочее"],
  });
});

test("пояснение «простыми словами» по умолчанию — заголовок, только у атома и только если его нет", () => {
  const atom = (pl: object) => ({
    target: "atom" as const,
    record_id: null,
    payload: { kind: "note", ...pl },
  });
  const out = withSummary({
    proposals: [
      atom({ label: { ru: "Проверить мачту" } }),
      atom({ label: { ru: "Своё" }, summary_plain: { ru: "своё пояснение" } }),
      {
        target: "entity" as const,
        record_id: null,
        payload: { entity_class: "artifact", label: { ru: "Мачта" } },
      },
    ],
    links: [],
  });
  expect(out.proposals.map((p) => (p.payload as { summary_plain?: unknown }).summary_plain)).toEqual([
    { ru: "Проверить мачту" },
    { ru: "своё пояснение" },
    undefined,
  ]);
});

test("форма ядра: значение параметра — в content.values с кодом величины, у сущности нет part_of в теле", () => {
  const par = { ...emptyDraft("parameter"), label: "Ток потребления МС-1: 0,4 А" };
  par.values = { value: { property: "supply_current", amount: 0.4, unit: "A" } };
  const p = toProposal(par, T("parameter")).proposal.payload as { content?: { values: unknown[] } };
  expect(p.content?.values).toEqual([{ property: "supply_current", amount: 0.4, unit: "A" }]);
  const ent = { ...emptyDraft("artifact", "entity"), label: "Мачта М-3", values: { codes: ["м-3"] } };
  const e = toProposal(ent, T("artifact")).proposal.payload;
  expect(e).not.toHaveProperty("part_of");
  expect(e.codes).toEqual(["м-3"]);
});

// Requirement L1: the language of a thought is its own, the interface language only shows it.
test("new text takes the slot of its own letters under either interface, mixed notes stay one text", () => {
  const nfd = "Кафе\u0301 у моста  \n\n  второй абзац  ";
  for (const lang of ["en", "ru"]) {
    const ru = toProposal({ ...emptyDraft("note"), label: "Кафе\u0301", body: nfd }, T("note"), { lang });
    expect(ru.proposal.payload).toMatchObject({ label: { ru: "Кафе\u0301" }, body: { ru: nfd } });
    expect(Object.keys(ru.proposal.payload.body as object)).toEqual(["ru"]);
    const en = toProposal(
      { ...emptyDraft("note"), label: "Check the mast", body: "after the wind" },
      T("note"),
      {
        lang,
      },
    );
    expect(en.proposal.payload).toMatchObject({
      label: { en: "Check the mast" },
      body: { en: "after the wind" },
    });
    const mixed = toProposal(
      { ...emptyDraft("note"), label: "Deploy", body: "Проверить API endpoint после релиза" },
      T("note"),
      { lang },
    );
    expect(mixed.proposal.payload).toMatchObject({
      label: { en: "Deploy" },
      body: { ru: "Проверить API endpoint после релиза" },
    });
  }
  const digits = toProposal({ ...emptyDraft("note"), label: "42", body: "12:30" }, T("note"), { lang: "en" });
  expect(digits.proposal.payload).toMatchObject({ label: { en: "42" }, body: { en: "12:30" } });
});

test("a draft merged on a screen of another language stays in the languages it was typed in (read-16 live-browser-3)", () => {
  const merged = {
    kind: "note",
    label: { ru: "Мачта", en: "Mast" },
    summary_plain: { en: "In short" },
    body: { ru: "Набрано по-русски", en: "In English" },
    basis: "author",
  };
  const slots = { label: "en", summary_plain: "ru", body: "ru" } as const;
  const d = fromPayload(merged, T("note"), "atom", "en", slots);
  expect(d).toMatchObject({ label: "Mast", summary: "", body: "Набрано по-русски", slots });
  d.body = "Набрано ещё";
  const out = toProposal(d, T("note"), { recordId: "atm:x", base: merged, lang: "en" }).proposal.payload;
  expect(out.body).toEqual({ ru: "Набрано ещё", en: "In English" });
  expect(out.summary_plain).toEqual({ en: "In short" });
});

test("a text typed into an empty field stays in its language when the draft is merged (read-17 live-browser-3)", () => {
  // the record had no text; Russian is typed on an English screen, and a revision brings an English one
  const slots = { label: "en" } as const;
  const d = { ...emptyDraft("note"), label: "Mast", body: "Набрано по-русски", slots };
  expect(typedSlots(d, "en")).toEqual({ label: "en", body: "ru" });
  const merged = {
    kind: "note",
    label: { en: "Mast" },
    body: { ru: "Набрано по-русски", en: "From a revision" },
    basis: "author",
  };
  expect(fromPayload(merged, T("note"), "atom", "en", typedSlots(d, "en")).body).toBe("Набрано по-русски");
});

test("an edit keeps the slot shown at opening after an interface switch; the other language and NFD survive", () => {
  const base = {
    kind: "note",
    label: { ru: "Проверить мачту", en: "Check the mast" },
    body: { ru: "Кафе\u0301 у моста", en: "Cafe\u0301 by the bridge" },
    basis: "author",
  };
  const opened = fromPayload(base, T("note"), "atom", "en");
  expect(opened.slots).toEqual({ label: "en", body: "en" });
  // the stored draft survives a reload as JSON, then the interface becomes Russian before saving
  const d = JSON.parse(JSON.stringify(opened)) as typeof opened;
  d.label = "Check the mast after the wind";
  const out = toProposal(d, T("note"), { recordId: "atm:x", base, lang: "ru" }).proposal.payload;
  expect(out.label).toEqual({ ru: "Проверить мачту", en: "Check the mast after the wind" });
  expect(out.body).toEqual({ ru: "Кафе\u0301 у моста", en: "Cafe\u0301 by the bridge" });
  // a Russian-only record opened under the English interface is edited in ru, never copied into en
  const ruOnly = { kind: "note", label: { ru: "Мачта" }, body: { ru: "Тело" }, basis: "author" };
  const e = fromPayload(ruOnly, T("note"), "atom", "en");
  e.body = "Тело\u0301 правка";
  const out2 = toProposal(e, T("note"), { recordId: "atm:y", base: ruOnly, lang: "en" }).proposal.payload;
  expect(out2.body).toEqual({ ru: "Тело\u0301 правка" });
  expect(out2.label).toEqual({ ru: "Мачта" });
});

const SOURCES = [
  { object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1", object_version: 1, quote: "Отвес не больше 2°" },
  { object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a2", object_version: 3 },
];
/** A record of before one text: its words stand in description. */
const APART = {
  kind: "note",
  label: { ru: "Датчик" },
  description: { ru: "Ёмкостный. #метео" },
  tags: ["метео"],
  basis: "author",
};
const saved = (d: Draft, base: Record<string, unknown>, code = "note") =>
  toProposal(d, T(code), { recordId: "atm:1", base }).proposal.payload;

test("a save moves the words of description into the body letter for letter and copies them nowhere", () => {
  const { description, ...rest } = APART;
  const d = fromPayload(APART, T("note"), "atom");
  expect(d).toMatchObject({ summary: "", body: description.ru, slots: { label: "ru", body: "ru" } });
  expect(saved(d, APART)).toEqual({ ...rest, body: description });
  expect(storedBodies(APART)).toEqual([description.ru]); // its #tags are not new ones of this edit
  const both = { ...APART, body: { ru: "Стоит на мачте.", en: "On the mast." } };
  const e = fromPayload(both, T("note"), "atom");
  expect(e.body).toBe("Стоит на мачте.\n\nЁмкостный. #метео");
  const out = saved({ ...e, body: "Стоит на мачте. Ёмкостный." }, both);
  expect(out.body).toEqual({ ru: "Стоит на мачте. Ёмкостный.", en: "On the mast.\n\nЁмкостный. #метео" });
  expect(out).not.toHaveProperty("description");
  // the whole text erased by the person is gone, from both places
  const none = saved({ ...d, body: "" }, APART);
  expect([none.body, none.description]).toEqual([undefined, undefined]);
});

test("a kind with a description of its own, and one without a text field, keep their words in place", () => {
  const deviation = { ...APART, kind: "deviation", body: { ru: "Не прошёл." } };
  const d = fromPayload(deviation, undefined, "atom");
  expect(d).toMatchObject({ summary: "", body: "Не прошёл." });
  expect(saved(d, deviation, "deviation")).toEqual(deviation);
  const both = { ...deviation, description: { ...deviation.description, en: "Moved." } };
  const edited = fromPayload(both, undefined, "atom", "en");
  expect(saved({ ...edited, decided: "Replaced." }, both, "deviation")).toEqual({
    ...both,
    description: { ...both.description, en: "Replaced." },
  });
  expect(saved({ ...edited, decided: "" }, both, "deviation")).toEqual(deviation);
  const reading = { ...APART, kind: "sensor_reading", body: { ru: "Замер вручную." } };
  const e = fromPayload(reading, T("sensor_reading"), "atom");
  expect(saved(e, reading, "sensor_reading")).toEqual(reading);
});

test("leaving a deviation joins the edited decision once and keeps the other language", () => {
  const base = {
    kind: "deviation",
    body: { ru: "Течь", en: "Leak" },
    description: { ru: "Закрыли", en: "Closed" },
  };
  const d = fromPayload(base, undefined, "atom", "ru");
  const note = withKind({ ...d, decided: "Заменили" }, "note", base);
  expect(note.body).toBe("Течь\n\nЗаменили");
  expect(note.decided).toBeUndefined();
  for (const kind of ["note", "sensor_reading"]) {
    const out = saved(withKind(note, kind, base), base, kind);
    expect(out.body).toEqual({ ru: note.body, en: "Leak\n\nClosed" });
    expect(out).not.toHaveProperty("description");
  }
  expect(saved({ ...note, body: "Течь" }, base).body).toMatchObject({ ru: "Течь" });
  // there and back: the words stand once, in the texts
  const back = saved(withKind(note, "deviation", base), base, "deviation");
  expect(back.body).toEqual({ ru: note.body, en: "Leak\n\nClosed" });
  expect(back).not.toHaveProperty("description");
  const old = { ...d, kind: "note", decided: undefined };
  expect(upgraded(old, base).body).toBe("Течь\n\nЗакрыли");
  const mixed = { ...base, body: { ru: "Течь" } };
  const english = fromPayload(mixed, undefined, "atom", "en");
  // the text has one language: the decision in both stands at its end, where it is seen before the save
  const changed = withKind({ ...english, decided: "Replaced" }, "note", mixed);
  expect(changed.body).toBe("Течь\n\nЗакрыли\n\nReplaced");
  expect(saved(changed, mixed).body).toEqual({ ru: changed.body });
  // without the record at hand («Исходник» read anew) the words wait for it
  const waits = withKind({ ...english, decided: "Replaced" }, "note");
  expect(saved(waits, mixed)).toEqual(saved(changed, mixed));
});

test("a moved «Решили» goes into the texts of the revision it is saved over, and takes nothing of another", () => {
  const base = {
    kind: "deviation",
    body: { ru: "Течь", en: "Leak" },
    description: { ru: "Закрыли", en: "Closed" },
  };
  const note = withKind(fromPayload(base, undefined, "atom"), "note", base);
  const next = { ...base, body: { ru: "Течь", en: "Leak at the seam" } };
  const out = saved(note, next);
  expect(out.body).toEqual({ ru: "Течь\n\nЗакрыли", en: "Leak at the seam\n\nClosed" });
  expect(out).not.toHaveProperty("description");
  const theirs = { ...next, description: { ...base.description, ru: "Новое" } };
  expect(saved(note, theirs).description).toEqual({ ru: "Новое" });
});

test.each([
  ["changed", "Заменили", "Течь\n\nЗаменили"],
  ["erased", "", "Течь"],
])("a text joined with another's version is whole: «Решили» %s does not come back", (_, typed, ru) => {
  const base = {
    kind: "deviation",
    body: { ru: "Течь", en: "Leak" },
    description: { ru: "Закрыли", en: "Closed" },
    basis: "author",
  };
  const note = withKind({ ...fromPayload(base, undefined, "atom"), decided: typed }, "note", base);
  // both changed the English text, and the own one was chosen
  const theirs = { ...base, body: { ru: "Течь", en: "Leak at the seam" } };
  const body = { ru, en: "Leak\n\nClosed" };
  for (const kind of ["note", "deviation"]) {
    const joined = { kind, body, basis: "author" };
    const draft = fromPayload(joined, undefined, "atom", undefined, typedSlots(note), theirs);
    expect(saved(draft, theirs, kind)).toEqual(joined);
  }
});

test("a draft of 0.1.0a19 keeps what was typed, gets the words of description and loses their copy", () => {
  const { ru } = APART.description;
  const old = { ...emptyDraft("note"), label: "Датчик М-2", summary: ru, body: "Набрано", revision: 1 };
  const out = saved(old, APART);
  expect(out).toMatchObject({ label: { ru: "Датчик М-2" }, body: { ru: `Набрано\n\n${ru}` } });
  expect(out).not.toHaveProperty("summary_plain");
  expect(out).not.toHaveProperty("description");
  expect(upgraded({ ...old, summary: "Своё" }, APART, "ru")).toMatchObject({ summary: "Своё", whole: true });
  const now = fromPayload(APART, T("note"), "atom");
  expect(upgraded(now, APART, "ru")).toBe(now);
});

test("the move alone is no news of a draft left behind, a letter is", () => {
  const says = (d: Draft, now: Record<string, unknown>) =>
    saysNothingNew(d, T("note") as Template, APART, now, () => false);
  const d = fromPayload(APART, T("note"), "atom");
  expect(says(d, APART)).toBe(true);
  expect(says({ ...d, body: "Ёмкостный" }, APART)).toBe(false);
  expect(says({ ...d, body: "Ёмкостный" }, { ...saved(d, APART), body: { ru: "Ёмкостный" } })).toBe(true);
});

/** The record a draft was begun from, the draft with its changes, and the record with all of them. */
const WAS = {
  kind: "note",
  label: { ru: "Мачта" },
  body: { ru: "Отвес #высота" },
  tags: ["высота"],
  sources: SOURCES,
};
const left = (changed: Partial<Draft> = {}): Draft => ({
  ...fromPayload(WAS, T("note"), "atom"),
  revision: 1,
  label: "Мачта М-2",
  body: "Отвес 2° #высота #Буря",
  ...changed,
});
const NOW = {
  ...WAS,
  label: { ru: "Мачта М-2" },
  summary_plain: { ru: "Мачта М-2" },
  body: { ru: "Отвес 2° #высота #Буря" },
  tags: ["высота", "буря"],
};
const nothingNew = (draft: Draft, now: Record<string, unknown> = NOW, there: string[] = []) => {
  const linked = (ref: string, rel?: string) => there.includes(rel ? `${rel} ${ref}` : ref);
  return saysNothingNew(draft, T("note") as Template, WAS, now, linked);
};

test("the bibliography of a document goes as one block, the first one with the title of the page", () => {
  const send = (d: Draft, base: Record<string, unknown>) =>
    toProposal(d, T("document"), { recordId: E3, base }).proposal.payload;
  const book = { type: "book", title: "Ветер" };
  const base = { kind: "document", label: { ru: "Ветер" }, bib: book, basis: "author" };
  const card = { bib: { ...book, number: "14" }, en: {} };
  const typed = { ...fromPayload(base, T("document"), "atom"), card };
  expect(send(typed, base).bib).toEqual({ type: "book", title: "Ветер", number: "14" });
  expect(send({ ...typed, kind: "note" }, base).bib).toEqual(book);
  // an old document without one: its names in both languages, as they stand on the page now
  const old = { kind: "document", label: { ru: "Акт", en: "Act" }, basis: "author" };
  const first = { ...fromPayload(old, T("document"), "atom"), card: { bib: { type: "report" }, en: {} } };
  expect(send({ ...first, label: "Акт 14" }, old)).toMatchObject({
    label: { ru: "Акт 14", en: "Act" },
    bib: { type: "report", title: "Акт 14", language: "ru" },
    bib_en: { title: "Act" },
  });
  // joined with what another typed there; the same one is not named
  const joined = { ...base, bib: { ...book, volume: "2" } };
  expect(fromPayload(joined, T("document"), "atom", "ru", {}, base).card?.bib).toEqual(joined.bib);
  expect(fromPayload(base, T("document"), "atom", "ru", {}, base).card).toBeUndefined();
});

test("a draft left behind says nothing new when the record has each of its changes", () => {
  expect(nothingNew(left())).toBe(true); // with the summary and the #tag a save adds
  // what another changed since, and the draft did not touch, is no news of the draft
  expect(nothingNew(left(), { ...NOW, sources: [], about: [E3] })).toBe(true);
  expect(nothingNew(left({ label: "Мачта", body: "Отвес #высота" }))).toBe(true);
});

test("a draft left behind stays for one letter, an order, a tag taken out, another kind or a link", () => {
  expect(nothingNew(left({ label: "Мачта М-3" }))).toBe(false);
  expect(nothingNew(left(), { ...NOW, body: { ru: "Отвес 2° #высота" } })).toBe(false);
  expect(nothingNew(left(), { ...NOW, body: { en: NOW.body.ru } })).toBe(false);
  expect(nothingNew(left({ sources: [...left().sources].reverse() }))).toBe(false);
  expect(nothingNew(left({ values: { tags: [] } }))).toBe(false);
  expect(nothingNew(left({ kind: "lesson" }))).toBe(false);
  const picked = left({ body: "[[Отвес|О нём]]", wiki: { отвес: E3 } });
  const now = { ...NOW, body: { ru: "[[Отвес|О нём]]" }, tags: ["высота"] };
  expect(nothingNew(picked, now)).toBe(false);
  expect(nothingNew(picked, now, [E3])).toBe(true);
  expect(nothingNew(left({ links: { answers: [E3] } }), NOW, [E3])).toBe(false);
  expect(nothingNew(left({ links: { answers: [E3] } }), NOW, [`answers ${E3}`])).toBe(true);
  // a field that waits for its record
  expect(nothingNew(left({ asked: [{ key: "k", label: "Трос", at: "values.about" }] }))).toBe(false);
});

test("a change of kind keeps both days of a stored record, and an end emptied by hand stays empty", () => {
  const base = { label: { ru: "Обход" }, kind: "note", valid_from: "2026-11-05", valid_to: "2026-11-11" };
  const note = T("note") as Template;
  const parameter = T("parameter") as Template;
  const period = parameter.form.find((f) => f.type === "period")?.key ?? "";
  const turned = fieldsForKind(fromPayload(base, note, "atom", "ru"), note, parameter, base);
  const as = (d: Draft, t: Template) =>
    toProposal({ ...d, kind: t.code }, t, { base, lang: "ru" }).proposal.payload;
  expect(as(turned, parameter)).toMatchObject({ valid_from: "2026-11-05", valid_to: "2026-11-11" });
  const emptied = { ...turned, values: { ...turned.values, [period]: { from: "2026-11-05" } } };
  const back = fieldsForKind(emptied, parameter, note, base);
  expect(as(back, note)).toMatchObject({ valid_from: "2026-11-05" });
  expect(as(back, note)).not.toHaveProperty("valid_to");
  expect(as(fieldsForKind(back, note, parameter, base), parameter)).not.toHaveProperty("valid_to");
});
