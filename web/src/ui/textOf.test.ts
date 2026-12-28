import { firstLine } from "./FirstLine";
import type { Lang, LangString } from "./lang";
import { oneText, placeOf, sameText, summaryOf, textOf, textPieces, wholeText, withDecision } from "./textOf";

const ru = (text: string) => ({ ru: text });
const record = (fields: object) => ({ kind: "note", label: ru("Прогиб ригеля"), ...fields });

test("the short line under a name is words without the marks of Markdown", () => {
  expect(firstLine(record({ body: ru("---\n\n## Нормативы\n\nПо [[Справочник|справочнику]].") }), "ru")).toBe(
    "Нормативы",
  );
  expect(firstLine(record({ summary_plain: ru("Сводка для [[Справочник]].") }), "ru")).toBe(
    "Сводка для Справочник.",
  );
  expect(firstLine(record({}), "ru")).toBe("");
});

test("the text is the body, else the description, and both when they say different things", () => {
  expect(textOf(record({ body: ru("Замерили в июне.") }))).toBe("Замерили в июне.");
  expect(textOf(record({ description: ru("Считали по нормам.") }))).toBe("Считали по нормам.");
  const both = { body: ru("Замерили в июне."), description: ru("Считали по нормам.") };
  expect(textOf(record(both))).toBe("Замерили в июне.\n\nСчитали по нормам.");
  // what one of them says already is not said twice, whichever it is
  const [whole, part] = [ru("Замерили в июне.\n\nСчитали по нормам"), ru("Считали  по нормам.")];
  expect(textOf(record({ body: whole, description: part }))).toBe(whole.ru);
  expect(textOf(record({ body: part, description: whole }))).toBe(whole.ru);
  expect(textOf(undefined)).toBe("");
});

test("a first paragraph equal to the title is not shown twice, and nothing else is left out", () => {
  const p = record({ body: ru("Прогиб ригеля.\n\n11,8 мм при снеге.") });
  expect(textOf(p)).toBe("11,8 мм при снеге.");
  expect(wholeText(p)).toBe("Прогиб ригеля.\n\n11,8 мм при снеге.");
  expect(textOf(record({ body: ru("Прогиб ригеля…") }))).toBe("");
  expect(textOf(record({ body: ru("Прогиб ригеля 11,8 мм.") }))).toBe("Прогиб ригеля 11,8 мм.");
  expect(textOf({ body: ru("Без названия.") })).toBe("Без названия.");
});

test("both texts of a deviation are read under their names, the same words in both too", () => {
  const p = record({ kind: "deviation", body: ru("М10 не держит."), description: ru("- М12\n- капсула") });
  expect(textOf(p, "ru")).toBe("Что не так: М10 не держит.\n\nРешили:\n\n- М12\n- капсула");
  expect(textOf({ ...p, description: null }, "en")).toBe("What is wrong: М10 не держит.");
  expect(textOf({ ...p, description: ru("М10 не держит") }, "ru")).toContain("Решили: М10 не держит");
});

test("the gist is summary_plain alone, and it says neither the title nor the text again", () => {
  const gist = (text: string, fields: object = {}) =>
    summaryOf(record({ summary_plain: ru(text), ...fields }));
  expect(gist("Ригель держит снег")).toBe("Ригель держит снег");
  expect(gist("Прогиб ригеля ")).toBe("");
  expect(gist("Прогиб ригеля…")).toBe("");
  // the form of 0.1.0a19 copied the description there
  expect(gist("Считали по нормам.", { description: ru("Считали по нормам") })).toBe("");
  expect(gist("Замерили в июне", { body: ru("Замерили в июне.") })).toBe("");
  expect(summaryOf(record({ description: ru("Считали по нормам.") }))).toBe("");
});

test("a text that repeats another one, but for the last dot or the layout, is the same text", () => {
  expect(sameText("Прогиб ригеля: 11,8.", "Прогиб ригеля: 11,8")).toBe(true);
  expect(sameText("Прогиб ригеля: 11,8.", "Прогиб ригеля: 5,8")).toBe(false);
  expect(sameText("Зимой -- до -5 °C", "Зимой – до −5 °C.")).toBe(true);
  expect(sameText("Ка\u00adнат , опора !", "Канат, опора!")).toBe(true);
});

test("words selected in the shown text have their place in the field they are written in", () => {
  const p = {
    label: ru("Прогиб ригеля"),
    body: ru("Прогиб ригеля\n\nДа 😀 нет"),
    description: ru("Считали по нормам."),
  };
  const shown = textOf(p);
  expect(shown).toBe("Да 😀 нет\n\nСчитали по нормам.");
  const at = (quote: string) => {
    const start = Array.from(shown.slice(0, shown.indexOf(quote))).length;
    return { start, end: start + Array.from(quote).length, quote };
  };
  for (const [quote, field] of [
    ["нет", "body"],
    ["по нормам", "description"],
  ] as const) {
    const place = placeOf(textPieces(p), at(quote));
    expect(place).toMatchObject({ field, language: "ru", quote });
    expect(Array.from(p[field].ru).slice(place?.start, place?.end).join("")).toBe(quote);
  }
  expect(placeOf(textPieces(p), at("нет\n\nСчитали"))).toBeNull(); // in no single field
});

test("the description moves into the body as it was read in each language, letter for letter", () => {
  const words = { ru: "Считали по нормам.  ", en: "By the code." };
  expect(oneText(record({ description: words }))).toEqual(record({ body: words }));
  const both = oneText(record({ body: ru("Замерили в июне."), description: words }));
  expect(both).toEqual(
    record({
      body: { ru: "Замерили в июне.\n\nСчитали по нормам.  ", en: "Замерили в июне.\n\nBy the code." },
    }),
  );
  expect(both).not.toHaveProperty("description");
  // nothing to move, or a description with a name of its own: the record itself
  for (const p of [
    record({ body: ru("Замерили в июне.") }),
    record({ kind: "deviation", body: ru("Не прошёл."), description: ru("Ставим М16.") }),
  ])
    expect(oneText(p)).toBe(p);
});

test.each<[string, LangString, LangString, Lang, LangString]>([
  [
    "each to the text of its language",
    { ru: "Течь", en: "Leak" },
    { ru: "Заменили", en: "Closed" },
    "ru",
    { ru: "Течь\n\nЗаменили", en: "Leak\n\nClosed" },
  ],
  [
    "one language for two texts",
    { ru: "Течь", en: "Leak" },
    { ru: "Заменили" },
    "en",
    { ru: "Течь\n\nЗаменили", en: "Leak\n\nЗаменили" },
  ],
  [
    "a language without a text",
    { ru: "Течь" },
    { ru: "Закрыли", en: "Replaced" },
    "ru",
    { ru: "Течь\n\nЗакрыли\n\nReplaced" },
  ],
  [
    "erased words",
    { ru: "Течь", en: "Leak" },
    { ru: "", en: "Closed" },
    "ru",
    { ru: "Течь", en: "Leak\n\nClosed" },
  ],
  ["no text at all", {}, { ru: "Закрыли", en: "Closed" }, "en", { en: "Closed\n\nЗакрыли" }],
  ["words it has", { ru: "Течь\n\nЗакрыли." }, { ru: "Закрыли" }, "ru", { ru: "Течь\n\nЗакрыли." }],
])("«Решили» goes into the text: %s", (_, body, said, shown, out) => {
  expect(withDecision(body, said, shown)).toEqual(out);
});
