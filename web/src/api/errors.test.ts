import { changeLocale, i18n } from "../app/i18n";
import { versionError } from "../features/versions/words";
import { ApiError, offlineError, problemFromResponse, problemText } from "./errors";
import "../features/chat/dialogue-i18n/CatalystTexts";

test("problem+json становится ApiError с кодом и замечаниями", async () => {
  const res = new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Отклонено",
      status: 422,
      code: "level1",
      issues: [{ code: "has_label", severity: "violation", message: "Нет подписи" }],
    }),
    { status: 422, headers: { "content-type": "application/problem+json" } },
  );
  const err = await problemFromResponse(res);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.status).toBe(422);
  expect(err.code).toBe("level1");
  expect(err.issues[0]?.message).toBe("Нет подписи");
});

test("ответ без тела становится ApiError по статусу", async () => {
  const err = await problemFromResponse(new Response(null, { status: 503 }));
  expect(err.status).toBe(503);
  expect(err.title).toBe("Служба недоступна");
});

test("check_rejected: замечания и предупреждения вместе; 413 — словами", async () => {
  const body = {
    title: "Отклонено проверкой",
    status: 422,
    code: "check_rejected",
    issues: [{ code: "schema", severity: "violation", message: "Не по схеме", ref: "@n0", path: "label" }],
    warnings: [
      { code: "private_removed", severity: "warning", message: "Вырезано скрытое", ref: "@n0", path: "body" },
    ],
  };
  const res = new Response(JSON.stringify(body), {
    status: 422,
    headers: { "content-type": "application/problem+json" },
  });
  const err = await problemFromResponse(res);
  expect(err.issues.map((i) => i.code)).toEqual(["schema", "private_removed"]);
  expect((await problemFromResponse(new Response("", { status: 413 }))).title).toBe("Слишком большой запрос");
});

test("заголовок по коду точнее статуса: 503 timeout, 507 quota_exceeded, 408", async () => {
  const pj = (status: number, code: string) =>
    new Response(JSON.stringify({ title: "x", status, code, detail: "подробно" }), {
      status,
      headers: { "content-type": "application/problem+json" },
    });
  expect((await problemFromResponse(pj(503, "timeout"))).title).toMatch(/Нет ответа за 15 с/);
  expect((await problemFromResponse(pj(507, "quota_exceeded"))).title).toMatch(/исчерпано/);
  const e = await problemFromResponse(new Response("", { status: 408 }));
  expect(e.title).toBe("Служба не дождалась запроса");
});

const problem = (body: object, status: number) =>
  problemFromResponse(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json" } }),
  );

afterEach(async () => {
  await changeLocale("ru");
});

test("proof_invalid с reason clock — слова о часах, без него — о подписи", async () => {
  const said = async (extra: object) =>
    problemText(await problem({ title: "x", status: 400, code: "proof_invalid", ...extra }, 400));
  expect(await said({ reason: "clock" })).toBe("Проверьте часы компьютера.");
  expect(await said({})).toBe("Подпись не принята, обновите amemo.");
});

test("у кода со своими словами на экране они одни, на любом языке подробности", async () => {
  const english = await problem(
    { title: "Not found", status: 404, code: "not_found", detail: "no record with the key wind_old" },
    404,
  );
  expect(english.title).toBe("Не найдено.");
  expect(problemText(english)).toBe("Не найдено.");
  const russian = await problem(
    { status: 404, code: "not_found", detail: "нет записи с ключом wind_old" },
    404,
  );
  expect(problemText(russian)).toBe("Не найдено.");
  const bare = await problem({ status: 409, code: "folder_exists" }, 409);
  expect(problemText(bare)).toBe("Такая папка уже есть.");
  // a wrong export file of Evernote or Notion: the person reads one plain sentence
  const wrongFile = await problem(
    { status: 422, code: "migration_invalid", detail: "notes.enex: not an Evernote export" },
    422,
  );
  expect(problemText(wrongFile)).toBe("Это не выгрузка программы или файл повреждён.");
  // у кода свой текст целым предложением: он один, без «.:» и английской подробности
  const sentence = await problem(
    { status: 409, code: "bundle_ontology_mismatch", detail: "target ontology changed during import" },
    409,
  );
  expect(problemText(sentence)).toBe(sentence.title);
  expect(problemText(sentence)).not.toMatch(/\.:|target ontology/);
  // код без своего текста: общий заголовок по статусу не заменяет подробность
  const untexted = await problem(
    { status: 409, code: "brand_new_refusal", detail: "brand new refusal" },
    409,
  );
  expect(problemText(untexted)).toContain("brand new refusal");
  // a refused note says which rules it breaks, in Russian, without the English detail
  const rules = await problem(
    {
      status: 422,
      code: "note_rules",
      detail: "Refused: the note contains a record id; link the record instead.",
      rules: ["record_id", "code"],
    },
    422,
  );
  expect(problemText(rules)).toBe(
    "Заметка не проходит правила заметок Каталиста: в ней номер записи — дайте ссылку на запись; в ней код или обратные кавычки.",
  );
  // a file that moved was looked for, but a limit stopped the search: the words say so
  const away = { status: 404, code: "not_found", detail: "no file" };
  expect(problemText(await problem(away, 404))).toBe("Не найдено.");
  expect(problemText(await problem({ ...away, cut: true }, 404))).toBe("Не найдено. Искали не везде.");
  // no answer: the words of the browser are not shown
  const offline = offlineError(new TypeError("Failed to fetch"));
  expect(problemText(offline)).toBe(offline.title);
  const unknown = await problem({ title: "Teapot", status: 418, code: "brand_new" }, 418);
  expect(unknown.title).toBe("Teapot");
  // без code — ответ не от службы amemo: его заголовок точнее общего по статусу
  const foreign = await problem({ title: "Такая папка уже есть", status: 409 }, 409);
  expect(foreign.title).toBe("Такая папка уже есть");
});

test.each([
  ["ru", "Слишком длинно.", "Файл настроек не изменить: amemo.toml: line 3"],
  ["en", "Too long.", "The settings file cannot be changed: amemo.toml: line 3"],
] as const)("подробность службы (%s) — только у кодов из DETAILED", async (lang, plain, detailed) => {
  await changeLocale(lang);
  const long = await problem(
    { status: 400, code: "too_long", detail: "name: at most 200 characters are allowed" },
    400,
  );
  expect(problemText(long)).toBe(plain);
  const settings = await problem({ status: 500, code: "settings", detail: "amemo.toml: line 3" }, 500);
  expect(problemText(settings)).toBe(detailed);
  // код службы новее этого экрана: подробность не прячется
  const newer = await problem({ status: 409, code: "brand_new_refusal", detail: "say what" }, 409);
  expect(problemText(newer)).toMatch(/say what$/);
});

test("отказ проверки называет нарушение, а не предупреждение перед ним", async () => {
  const issues = [
    { code: "place_unresolved", severity: "warning", message: "no quote, no place", ref: "@n0" },
    { code: "schema", severity: "violation", message: "label: required", ref: "@n0" },
  ];
  const err = await problem({ status: 422, code: "check_rejected", detail: "1 issue", issues }, 422);
  expect(problemText(err)).toBe("Проверка отклонила запись: Не по схеме: required");
});

test.each([
  ["роль или чужое дело", { reason: "role" }, "Ваша роль не даёт это сделать."],
  ["отказ сервера прежней версии через своё amemo", { server: "team" }, "Ваша роль не даёт это сделать."],
  ["связь с кристаллом закрыта", { reason: "access" }, "Доступ к серверу закрыт."],
  ["это делает только владелец", {}, "Это может только владелец amemo."],
])("forbidden говорит, почему нельзя: %s", async (_, extra, words) => {
  const err = await problem({ status: 403, code: "forbidden", detail: "in English", ...extra }, 403);
  expect(problemText(err)).toBe(words);
  expect(versionError(err, i18n.t)).toBe(words);
});

test.each([
  ["ru", "Этот пункт сейчас разбирает другой.", "Этот пункт решаете не вы."],
  ["en", "Someone else is on this item now.", "This item is not yours to resolve."],
] as const)("занятый пункт (%s) — не чужой: его можно решить позже", async (lang, claimed, other) => {
  await changeLocale(lang);
  const refused = async (review: string) =>
    problemText(await problem({ status: 403, code: "review_forbidden", detail: "claimed by", review }, 403));
  expect(await refused("claimed")).toBe(claimed);
  expect(await refused("forbidden")).toBe(other);
});

test.each([
  ["ru", "В кристалле «Фасады» нет вида «Замер».", " Его добавляет администратор."],
  ["en", "The crystal “Фасады” has no kind “Survey”.", " Its administrator adds it."],
] as const)("a crystal without the kind (%s): both are named, and who adds it", async (lang, says, who) => {
  await changeLocale(lang);
  const refused = async (extra: object) =>
    problemText(
      await problem({ status: 409, code: "kind_missing", detail: "the crystal has no kind", ...extra }, 409),
    );
  const kind = { crystal: "Фасады", kind: "zamer", kind_label: { ru: "замер", en: "survey" } };
  expect(await refused(kind)).toBe(says + who);
  expect(await refused({ ...kind, own: true })).toBe(says);
  // a kind without a name goes by its code
  expect(await refused({ ...kind, kind_label: undefined, own: true })).toContain("zamer");
});
