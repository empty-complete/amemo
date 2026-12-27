import { ApiError, problemFromResponse, problemText } from "./errors";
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

test("proof_invalid с reason clock — слова о часах, без него — о подписи", async () => {
  const said = async (extra: object) =>
    problemText(
      await problemFromResponse(
        new Response(JSON.stringify({ title: "x", status: 400, code: "proof_invalid", ...extra }), {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        }),
      ),
    );
  expect(await said({ reason: "clock" })).toBe("Проверьте часы компьютера.");
  expect(await said({})).toBe("Подпись не принята, обновите amemo.");
});

test("заголовок — по коду на языке интерфейса; английская подробность идёт следом, русская — одна", async () => {
  const problem = (body: object, status: number) =>
    problemFromResponse(
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json" } }),
    );
  const english = await problem(
    { title: "Not found", status: 404, code: "not_found", detail: "no record with the key wind_old" },
    404,
  );
  expect(english.title).toBe("Не найдено");
  expect(problemText(english)).toBe("Не найдено: no record with the key wind_old");
  const russian = await problem(
    { status: 404, code: "not_found", detail: "нет записи с ключом wind_old" },
    404,
  );
  expect(problemText(russian)).toBe("нет записи с ключом wind_old");
  const bare = await problem({ status: 409, code: "folder_exists" }, 409);
  expect(problemText(bare)).toBe("Папка уже есть");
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
  const unknown = await problem({ title: "Teapot", status: 418, code: "brand_new" }, 418);
  expect(unknown.title).toBe("Teapot");
  // без code — ответ не от службы amemo: его заголовок точнее общего по статусу
  const foreign = await problem({ title: "Такая папка уже есть", status: 409 }, 409);
  expect(foreign.title).toBe("Такая папка уже есть");
});
