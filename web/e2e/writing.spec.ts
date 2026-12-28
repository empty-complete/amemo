import { expect, type Locator, test } from "@playwright/test";

const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const WINDOW = 8500;

/**
 * Заменить текст редактора CodeMirror. fill() выделяет всё DOM-диапазоном и сразу вставляет текст, а на телефоне
 * (Android) CodeMirror вводит через EditContext, чьё выделение он сверяет с DOM только по асинхронному
 * selectionchange: вставка иногда успевает раньше и ложится в начало, к прежнему тексту. Ctrl+A идёт через
 * клавиши редактора и передаёт выделение в EditContext сразу.
 */
async function setEditorText(editor: Locator, text: string) {
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  await editor.page().keyboard.insertText(text);
}

test("N на странице объекта — новая заметка в полном редакторе, «О чём» — этот объект", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto(`./atom/${E3}`);
  await expect(page.getByRole("heading", { level: 1, name: "Датчик влажности В-2" })).toBeVisible();
  await page.locator("main h1").click();
  await page.keyboard.press("n");
  await expect(page).toHaveURL(/\/new\?about=/);
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Нужен ли козырёк над В-2?");
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  await page.waitForTimeout(WINDOW);
  await expect(
    page
      .getByRole("region", { name: "Заметки и решения" })
      .getByRole("link", { name: /Нужен ли козырёк над В-2\?/ }),
  ).toBeVisible();
});

test("«Добавить заметку» у объекта: редактор с заголовком; брошенный — черновик «не записано»", async ({
  page,
}) => {
  await page.goto(`./atom/${E3}`);
  const add = page.getByRole("textbox", { name: "Добавить заметку" });
  await add.fill("Временная мысль");
  await add.press("Enter");
  await expect(page).toHaveURL(/\/new\?/);
  await expect(page.getByRole("textbox", { name: "Заголовок" })).toHaveValue("Временная мысль");
  await page.goto(`./atom/${E3}`);
  const notes = page.getByRole("region", { name: "Заметки и решения" });
  await expect(notes.getByText("Временная мысль")).toBeVisible();
  await expect(notes.getByText("не записано")).toBeVisible();
});

test("old /entity/ent: address opens the same record on the atom page", async ({ page }) => {
  await page.goto(`./entity/${E3.replace("atm:", "ent:")}`);
  await expect.poll(() => decodeURIComponent(page.url())).toContain(`/atom/${E3}`);
  await expect(page.getByRole("region", { name: "Свойства" })).toBeVisible();
});

test("пустое поле карточки — значение; «Принять» умолчание — полоса полноты растёт", async ({ page }) => {
  await page.goto(`./atom/${E3}`);
  await expect(page.getByRole("region", { name: "Свойства" })).toBeVisible();
  const cond = page.getByRole("region", { name: "Условия" });
  await cond.getByRole("button", { name: "Нужно" }).click();
  await cond.getByRole("textbox", { name: "Рабочая температура" }).fill("-40");
  await cond.getByRole("textbox", { name: "Рабочая температура" }).press("Enter");
  await page.getByRole("region", { name: "Опрос" }).getByRole("button", { name: "Принять" }).click();
  await page.waitForTimeout(WINDOW);
  await expect(cond.getByText("−40 °C")).toBeVisible();
  await expect(page.getByRole("img", { name: /Известно 4 из 7/ })).toBeVisible();
});

test("правка своей записи: заголовок → новая ревизия", async ({ page }) => {
  await page.goto(`./atom/${N1}`);
  await page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }).click();
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Проверить мачту после бури");
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  await page.waitForTimeout(WINDOW);
  await expect(page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" })).toBeVisible();
  await expect(page.getByText("версия 2")).toBeVisible();
});

test("the pencil ends the edit: the typed text is there at once, and in the record after the time to undo", async ({
  page,
}) => {
  await page.goto(`./atom/${N1}`);
  const pencil = page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ });
  await pencil.click();
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Проверить мачту после бури");
  await page.getByRole("button", { name: /^Готово, (⌘|Ctrl\+)E$/ }).click();
  const title = page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" });
  await expect(title).toBeVisible();
  await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
  await page.waitForTimeout(WINDOW);
  await expect(page.getByText("версия 2")).toBeVisible();
  await page.reload();
  await expect(title).toBeVisible();
});

for (const ended of [false, true])
  test(`a window gone over ${ended ? "a text just ended" : "an open editor"}: its text is a version`, async ({
    page,
  }) => {
    await page.goto(`./atom/${N1}`);
    const pencil = page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ });
    await pencil.click();
    await page.getByRole("textbox", { name: "Заголовок" }).fill("Проверить мачту после бури");
    if (ended) await page.getByRole("button", { name: /^Готово,/ }).click();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" })).toBeVisible();
    // one version, though the packet may have gone twice: as the window went, and at the start
    await expect(page.getByText("версия 2")).toBeVisible();
    await expect(page.locator(".sessline")).toHaveCount(0);
  });

test("правка: «Суть» — строка свойств; правая кнопка на выделении — меню оформления", async ({ page }) => {
  await page.goto(`./atom/${N1}`);
  await page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }).click();
  await page.getByRole("textbox", { name: "Суть" }).fill("Растяжки проверять после каждого шторма");
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await setEditorText(body, "проверить растяжки");
  await body.press("ControlOrMeta+a");
  await body.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Оформление" });
  // как в Obsidian: «Добавить ссылку», «Формат ▸», «Абзац ▸», «Вставить ▸», буфер обмена
  await expect(menu.getByRole("menuitem", { name: "Добавить ссылку" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Формат" }).hover();
  await page
    .getByRole("menu", { name: "Формат" })
    .getByRole("menuitem", { name: /^Жирный/ })
    .click();
  await expect(menu).toBeHidden();
  await expect(body).toHaveText("**проверить растяжки**");
  // панели кнопок нет, как в Obsidian: оформление — меню по правой кнопке и клавиши
  await expect(page.getByRole("toolbar", { name: "Оформление" })).toHaveCount(0);
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  await page.waitForTimeout(WINDOW);
  const props = page.getByRole("definition").filter({ hasText: "Растяжки проверять" });
  await expect(props).toBeVisible();
  await expect(page.locator(".prose strong", { hasText: "проверить растяжки" })).toBeVisible();
});

const LONG = "The editor foot is in view over a long text and covers none of it (spec-27 live-7)";
for (const place of [`atom/${N1}`, "new"])
  test(`${LONG}: ${place}`, async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`./${place}`);
    const pencil = page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ });
    if (place !== "new") await pencil.click();
    const body = page.getByRole("textbox", { name: "Текст записи" });
    await setEditorText(body, Array.from({ length: 80 }, (_, i) => `строка ${i + 1}`).join("\n"));
    const foot = page.locator(".editor__foot--stick");
    const save = foot.getByRole("button", { name: place === "new" ? "Записать" : "Готово" });
    // the cursor stands at the end of the text, and its line above the foot
    const last = body.getByText("строка 80", { exact: true });
    const clear = async () => {
      const [line, bar] = [await last.boundingBox(), await foot.boundingBox()];
      return !!line && !!bar && line.y + line.height <= bar.y;
    };
    await expect.poll(clear).toBe(true);
    await expect(save).toBeInViewport({ ratio: 1 });
    // at the beginning of the text too, with no line of it under the foot
    await page.getByRole("textbox", { name: "Заголовок" }).focus();
    await expect(page.getByRole("textbox", { name: "Заголовок" })).toBeInViewport();
    await expect(save).toBeInViewport({ ratio: 1 });
    await save.click({ trial: true });
    const below = await foot.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return !!document.elementFromPoint(box.left + 24, box.bottom + 4)?.closest(".cm-editor");
    });
    expect(below).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

test("живой предпросмотр: разметка скрыта вне строки с курсором", async ({ page }) => {
  await page.goto(`./atom/${N1}`);
  await page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }).click();
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await setEditorText(body, "## Растяжки\n\n**жирный** и [[Мачта]]");
  await page.getByRole("textbox", { name: "Заголовок" }).click();
  await expect(body).toContainText("жирный и Мачта");
  await expect(body).not.toContainText("**");
  await expect(body).not.toContainText("## ");
  await body.getByText("жирный").click();
  await expect(body).toContainText("**жирный** и [[Мачта]]");
  await expect(body).toContainText("Растяжки");
  await expect(body).not.toContainText("## ");
});

test("версии: значок открывает экран, точка показывает отличие от текущей", async ({ page, isMobile }) => {
  await page.goto(`./atom/${N1}`);
  await page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }).click();
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Проверить мачту после бури");
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  await page.waitForTimeout(WINDOW);
  await expect(page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" })).toBeVisible();
  await page
    .getByRole("button", { name: /^Версии/ })
    .first()
    .click();
  await expect(page).toHaveURL(/view=versions/);
  const list = page.getByRole("listbox", { name: "Версии" });
  await expect(list.getByRole("option").first()).toBeVisible();
  await list.getByRole("option").last().click();
  await expect(page.locator(".vpane__h")).toBeVisible();
  // on a phone the pane covers the list: back to the list first
  if (isMobile) await page.getByRole("button", { name: "К списку" }).click();
  // Esc in the list returns to the record
  await list.getByRole("option").last().press("Escape");
  await expect(page).not.toHaveURL(/view=versions/);
});

test("запись модели — «Поставить на проверку» из меню «Ещё»", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Поставить на проверку" }).click();
  await expect(page.getByText("Поставлено на проверку")).toBeVisible();
});

test("правка записи модели: новая ревизия, статус прежний", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  const status = page.locator(".note__bar").getByText("Ждёт проверки");
  await expect(status).toBeVisible();
  await page.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }).click();
  await expect(page.getByText(/статус не изменится/)).toBeVisible();
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Погрешность влажности: ±2 %");
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  await page.waitForTimeout(WINDOW);
  await expect(page.getByRole("heading", { level: 1, name: "Погрешность влажности: ±2 %" })).toBeVisible();
  await expect(status).toBeVisible();
});

test("запись по шаблону пакета с источником-таблицей", async ({ page, isMobile }) => {
  test.skip(isMobile, "протяжка по ячейкам — мышью");
  await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=sensor_reading`);
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Влажность 7 ноября: 87 %");
  await page.getByRole("textbox", { name: "Влажность" }).fill("87");
  await page.getByLabel("Когда").fill("2026-11-07");
  await page.getByRole("button", { name: "Добавить источник" }).click();
  const dlg = page.getByRole("dialog", { name: "Источник" });
  await dlg.getByRole("button", { name: /Наблюдения_ноябрь.xlsx/ }).click();
  await page.getByRole("tab", { name: "В-2" }).click();
  const table = page.getByRole("table", { name: "Лист В-2" });
  const from = table.getByRole("cell", { name: "99", exact: true }).first();
  const to = table.getByRole("cell", { name: "85", exact: true }).first();
  await from.dispatchEvent("pointerdown", { bubbles: true });
  await to.dispatchEvent("pointerenter");
  await to.dispatchEvent("pointerup", { bubbles: true });
  await expect(page.getByRole("textbox", { name: "Диапазон" })).toHaveValue(/^B\d+:C\d+$/);
  await dlg.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(page.getByRole("region", { name: "Источники" })).toContainText("Наблюдения_ноябрь.xlsx");
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  await page.waitForTimeout(WINDOW);
  await page.goto("./records");
  // записи без папки стоят и в дереве слева — ищем в списке рабочей области
  await expect(page.getByRole("main").getByRole("link", { name: /Влажность 7 ноября: 87 %/ })).toBeVisible();
});

test("неверная цитата — замечание уровня 2 у источника и «Взять это»", async ({ page }) => {
  await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Погрешность В-2 — 2 %");
  await page.getByRole("button", { name: "Добавить источник" }).click();
  const dlg = page.getByRole("dialog", { name: "Источник" });
  await dlg.getByRole("button", { name: /Руководство_МС-1.pdf/ }).click();
  await dlg.getByRole("textbox", { name: /Цитата/ }).fill("Погрешность ±2 % во всём диапазоне");
  await dlg.getByRole("button", { name: "Добавить", exact: true }).click();
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  await page.waitForTimeout(WINDOW);
  const alert = page.getByRole("alert").filter({ hasText: "Цитаты на странице нет" });
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: "Взять это" }).click();
  await expect(page.getByRole("region", { name: "Источники" })).toContainText("Погрешность ±2 % в диапазоне");
});

test("свой вид из конструктора — сразу в /new", async ({ page }) => {
  await page.goto("./kinds");
  await page.getByRole("link", { name: "Настроить шаблоны" }).click();
  const dlg = page.getByRole("region", { name: "Мои виды" });
  await dlg.getByRole("button", { name: "Вид" }).click();
  await dlg.getByRole("textbox", { name: "Имя вида" }).fill("Обход площадки");
  await dlg.getByRole("button", { name: "Добавить свойство" }).click();
  await dlg.getByRole("textbox", { name: "Имя свойства" }).fill("Что нашли");
  await dlg.getByRole("button", { name: "Сохранить вид" }).click();
  await expect(dlg.getByText("Вид «Обход площадки» сохранён")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("./new?kind=obkhod_ploshchadki");
  await expect(page.getByRole("button", { name: /Вид: Обход площадки/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Что нашли" })).toBeVisible();
});

test("перенос в папку сохраняется, даже если сразу обновить страницу; «Отменить» возвращает", async ({
  page,
}) => {
  const move = async () => {
    await page.goto(`./atom/${N1}`);
    await page.getByRole("button", { name: "Ещё" }).click();
    await page.getByRole("menuitem", { name: "Перенести в папку" }).click();
    await page.getByRole("radio", { name: "Архив" }).check({ force: true });
    const done = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/folder"));
    await page.getByRole("dialog").getByRole("button", { name: "Перенести в папку" }).click();
    await expect(page.getByText("Перенесено в «Архив»")).toBeVisible();
    await done;
  };
  const inArchive = () => page.getByRole("main").getByRole("link", { name: /Проверить крепление мачты/ });
  await move();
  // не ждём окна отмены: перенос уже у службы
  await page.goto(`./records?folder=${encodeURIComponent("Архив")}`);
  await expect(inArchive()).toBeVisible();
  await page.goto(`./atom/${N1}`);
  await page.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Перенести в папку" }).click();
  await page.getByRole("radio", { name: "Без папки" }).check({ force: true });
  await page.getByRole("dialog").getByRole("button", { name: "Перенести в папку" }).click();
  const back = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.request().postData()?.includes("Архив") === true,
  );
  await page.getByRole("button", { name: "Отменить" }).click();
  await back;
  await page.goto(`./records?folder=${encodeURIComponent("Архив")}`);
  await expect(inArchive()).toBeVisible();
});

test("загрузка файла в «+ Источник»", async ({ page }) => {
  await page.goto(`./new?about=${encodeURIComponent(E3)}`);
  await page.getByRole("button", { name: "Добавить источник" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "Обход_ноябрь.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Обход\nвсё в порядке"),
  });
  await expect(page.getByRole("heading", { name: "Обход_ноябрь.md" })).toBeVisible();
});

test("конструктор видов на низком экране: длинная форма листается, «Сохранить вид» достижима", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "высота окна задаётся явно");
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto("./kinds");
  await page.getByRole("link", { name: "Настроить шаблоны" }).click();
  const dlg = page.getByRole("region", { name: "Мои виды" });
  await dlg.getByRole("button", { name: "Вид", exact: true }).click();
  await dlg.getByRole("textbox", { name: "Имя вида" }).fill("Длинный обход");
  for (const name of ["Что нашли", "Где", "Кто смотрел", "Что сделали"]) {
    await dlg.getByRole("button", { name: "Добавить свойство" }).click();
    await dlg.getByRole("textbox", { name: "Имя свойства" }).last().fill(name);
  }
  await dlg.getByRole("button", { name: "Сохранить вид" }).click();
  await expect(dlg.getByText("Вид «Длинный обход» сохранён")).toBeVisible();
});

test("подсказки в тексте: @ — вид из настроек в «О чём», [[ — запись; ссылки уходят связями", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "набор с клавиатуры — на компьютере");
  // @ marks the kind chosen in Settings (a person by default), as in the quick capture; here a device (artifact)
  await page.addInitScript(() => localStorage.setItem("amemo.capture.mention-kind", "artifact"));
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Заметка со ссылками");
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await body.click();
  // @ — атомы этого вида: подсказка видна сразу и сужается по набранному
  await page.keyboard.type("Смотри @Датчик вл");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option", { name: /Датчик влажности В-2/ })).toBeVisible();
  await list.getByRole("option", { name: /Датчик влажности В-2/ }).click();
  await expect(body).toContainText("[[Датчик влажности В-2]]");
  await expect(page.locator(".props--edit")).toContainText("Датчик влажности В-2");
  // [[ — записи базы
  await page.keyboard.type(" и [[Погрешность влаж");
  await expect(list.getByRole("option", { name: /Погрешность влажности В-2/ })).toBeVisible();
  // щелчок, а не Enter: CodeMirror не принимает клавиши первые 75 мс после открытия списка
  await list.getByRole("option", { name: /Погрешность влажности В-2/ }).click();
  // разметка [[ ]] вне строки с курсором скрыта живым просмотром — сверяем подпись
  await expect(body).toContainText("Погрешность влажности В-2: ±2 %");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/v1/submit") && r.method() === "POST");
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const req = await sent;
  const sentBody = req.postDataJSON() as {
    proposals: { payload: { about?: string[] } }[];
    links: { dst: string; rel: string }[];
  };
  // the object is an atom: it is named in the note's «about» field; other [[…]] references go as see_also links
  expect(sentBody.proposals[0]?.payload.about).toEqual([E3]);
  expect(sentBody.links).toContainEqual(expect.objectContaining({ rel: "see_also", dst: A3 }));
  expect(sentBody.links.every((l) => l.rel === "see_also")).toBe(true);
  // the object picked with @ is already in «about»: no second, see_also link to the same record
  expect(sentBody.links.some((l) => l.dst === E3)).toBe(false);
});

test("a [[link]] to one of two records with the same name keeps the picked one after the draft is restored", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "набор с клавиатуры — на компьютере");
  // three saves, each after its undo window
  test.setTimeout(90_000);
  const twin = "Двойник у мачты";
  for (let i = 0; i < 2; i++) {
    await page.goto("./new");
    await page.getByRole("textbox", { name: "Заголовок" }).fill(twin);
    await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
    await page.waitForTimeout(WINDOW);
  }
  // the order the suggestions list them in: the mock store's records, newest first
  const twins = await page.evaluate((label) => {
    const db = JSON.parse(sessionStorage.getItem("amemo.mock.db") ?? "{}") as {
      records: { ref: string; label: string }[];
    };
    return db.records.filter((r) => r.label === label).map((r) => r.ref);
  }, twin);
  expect(twins).toHaveLength(2);
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Ссылка на второго");
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await body.click();
  await page.keyboard.type("См. [[Двойник у ма");
  const options = page.getByRole("listbox").getByRole("option", { name: twin });
  await expect(options).toHaveCount(2);
  await options.nth(1).click();
  // the draft lies in this browser; reopened, it keeps the record picked, not the first of that name
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Заголовок" })).toHaveValue("Ссылка на второго");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/v1/submit") && r.method() === "POST");
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const links = ((await sent).postDataJSON() as { links: { dst: string; rel: string }[] }).links;
  expect(links.filter((l) => l.rel === "see_also").map((l) => l.dst)).toEqual([twins[1]]);
});
