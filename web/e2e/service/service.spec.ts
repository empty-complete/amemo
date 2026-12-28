import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { activateSampleLibrary, openCrystalBranch, openSampleCrystal } from "./sample-crystal";

// e2e против настоящей службы на образце tools/seed_sample.py (метеостанция МС-1). Ссылки на записи — через
// поиск службы: идентификаторы у каждого запуска свои. Тесты идут по порядку и меняют базу.
const WINDOW = 6500;

function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const where = m.location().url;
    if (/favicon/.test(where)) return;
    // рамка отчёта изолирована (sandbox без скриптов): браузер пишет это, когда сам Playwright пытается в неё войти
    if (/^Blocked script execution in 'about:srcdoc'/.test(m.text())) return;
    problems.push(`${m.text()} @ ${where}`);
  });
  page.on("pageerror", (e) => problems.push(`page: ${e.message}`));
  return problems;
}

async function refOf(page: Page, q: string) {
  const r = await page.request.get(`/api/v1/search?q=${encodeURIComponent(q)}`);
  const items = ((await r.json()) as { items: { ref: string; label: string }[] }).items;
  const hit = items.find((x) => x.label.startsWith(q));
  if (!hit) throw new Error(`в образце нет записи «${q}»`);
  return hit.ref;
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
}

test("главная: карта и поиск по базе", async ({ page }) => {
  const problems = watch(page);
  await page.goto("./");
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await page.getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "Запомнить" })).toBeVisible();
  await page.getByRole("combobox", { name: "Найти в памяти" }).fill("погрешность влажности");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: /Погрешность влажности В-2: ±2 %/ }).first()).toBeVisible();
  await axe(page);
  expect(problems).toEqual([]);
});

test("запись: место, значение, формула, цитата на странице PDF рядом, «Сведения»", async ({ page }) => {
  const problems = watch(page);
  await page.goto(`./atom/${await refOf(page, "Погрешность влажности В-2")}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Погрешность влажности В-2: ±2 %" }),
  ).toBeVisible();
  const place = page.locator(".meta__place");
  await expect(place.getByRole("link", { name: "Датчик влажности В-2" })).toBeVisible();
  await expect(page.locator(".rec__value")).toContainText("±2");
  await expect(page.locator(".rec__text .katex").first()).toBeVisible();
  const source = /Руководство_МС-1\.pdf, стр\. 12$/;
  await page.getByRole("button", { name: source }).click();
  const beside = page.getByRole("complementary", { name: source });
  await expect(beside.locator(".textLayer mark").first()).toBeVisible({ timeout: 15_000 });
  await axe(page);
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  const details = page.getByRole("complementary", { name: "Сведения" });
  await expect(details.getByText("Параметр", { exact: true })).toBeVisible();
  await axe(page);
  expect(problems).toEqual([]);
});

test("содержание записи на службе: формула с обозначениями и таблица с единицами", async ({ page }) => {
  const problems = watch(page);
  await page.goto(`./atom/${await refOf(page, "Точка росы по формуле Магнуса")}`);
  const formula = page.getByRole("region", { name: "Формула" });
  await expect(formula.locator(".katex").first()).toBeVisible();
  await expect(formula.getByRole("definition").first()).toContainText("точка росы");
  await page.goto(`./atom/${await refOf(page, "В-2 и психрометр")}`);
  const table = page.getByRole("region", { name: "Таблица", exact: true });
  await expect(table.getByRole("columnheader", { name: "В-2, %" })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(4);
  await axe(page);
  expect(problems).toEqual([]);
});

test("запись по N: полный редактор, «Отменить» — ничего нет; без отмены — запись в «Изменениях»", async ({
  page,
}) => {
  const problems = watch(page);
  const write = async (title: string) => {
    await page.goto("./records");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("n");
    await expect(page).toHaveURL(/\/new/);
    await page.getByRole("textbox", { name: "Заголовок" }).fill(title);
    await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  };
  const cancelledTitle = "Отменённая мысль о мачте";
  await write(cancelledTitle);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await page.waitForTimeout(WINDOW);
  const none = await page.request.get(`/api/v1/search?q=${encodeURIComponent("Отменённая мысль")}`);
  expect(none.ok()).toBe(true);
  const results: { items: { label: string }[] } = await none.json();
  expect(results.items.map((item) => item.label)).not.toContain(cancelledTitle);

  await write("Проверить растяжки мачты после ветра");
  await expect(page.getByText(/^Записано/)).toBeVisible();
  await page.waitForTimeout(WINDOW);
  await page.goto("./changes");
  await expect(page.getByText("Проверить растяжки мачты после ветра").first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("проверка: Y — решено в службе после окна; второй раз — «Уже решено»", async ({ page }) => {
  const problems = watch(page);
  // пункты образца — смысловая проверка черновиков модели: вкладка «Разбирает модель»
  await page.goto("./review?who=model");
  const list = page.getByRole("listbox", { name: "Очередь проверки" });
  // the two items of the sample: other scenes leave records of a model here too
  const items = list.getByRole("option").filter({ hasText: "В-2" });
  await expect(items).toHaveCount(2);
  // порядок пунктов с одинаковым временем задаёт служба; берём пункт, у которого есть похожие записи
  const issues = page.getByRole("region", { name: "Замечания проверки" });
  for (const option of await items.all()) {
    await option.click();
    await expect(option).toHaveAttribute("aria-selected", "true");
    const linked = await issues
      .getByRole("link")
      .first()
      .waitFor({ timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (linked) break;
  }
  const id = new URL(page.url()).pathname.split("/").pop() as string;
  // похожие записи — ссылками на записи, а не @именами пачки (ядро: check._details)
  await expect(issues.getByRole("link").first()).toBeVisible();
  await expect(issues).not.toContainText("@");
  await page.keyboard.press("y");
  await expect(page.getByText("Подтверждено", { exact: true })).toBeVisible();
  await page.waitForTimeout(WINDOW);
  const item = await page.request.get(`/api/v1/review/items/${id}`);
  expect(((await item.json()) as { item: { state: string } }).item.state).toBe("done");
  await expect(items).toHaveCount(1);
  const again = await page.request.post(`/api/v1/review/items/${id}/resolve`, {
    data: { outcome: "confirmed" },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(again.status()).toBe(409);
  await axe(page);
  expect(problems).toEqual([]);
});

test("очередь по документам: пункт знает документ, группа с его именем", async ({ page }) => {
  const problems = watch(page);
  const items = (await (await page.request.get("/api/v1/review/items?state=queued&limit=500")).json()) as {
    reason: string;
    source: { object_name: string } | null;
  }[];
  const hit = items.find((i) => i.source?.object_name);
  const named = hit?.source?.object_name;
  expect(named, "у открытого пункта образца есть документ").toBeTruthy();
  // смысловую проверку показывает вкладка «Разбирает модель», остальное — «Ждут вас»
  await page.goto(`./review?group=source${hit?.reason === "semantic" ? "&who=model" : ""}`);
  const list = page.getByRole("listbox", { name: "Очередь проверки" });
  // заголовок группы называет документ пункта (порядок групп одного размера — по имени)
  await expect(list.locator(".qhead").filter({ hasText: named as string })).toHaveCount(1);
  await axe(page);
  expect(problems).toEqual([]);
});

test("вещь по профилю пакета-образца: только известные значения, каждое ведёт к своей записи", async ({
  page,
}) => {
  const problems = watch(page);
  await page.goto(`./atom/${await refOf(page, "Датчик влажности В-2")}`);
  const range = page.locator(".facts__row").filter({ hasText: /диапазон влажности/i });
  await expect(range.getByRole("link")).toHaveAttribute("href", /\/atom\//);
  // чего в базе нет, страница не перечисляет
  await expect(page.getByText(/спросить|нужно, если/)).toHaveCount(0);
  await axe(page);
  expect(problems).toEqual([]);
});

test("папки: создать, перенести запись из «Сведений», переименовать, удалить пустую", async ({ page }) => {
  const problems = watch(page);
  const ref = await refOf(page, "Проверить растяжки мачты после ветра");
  await page.goto("./records");
  const nav = page.getByRole("navigation", { name: "Разделы" });
  // действия папок — правой кнопкой: по пустому месту панели — новая папка
  await nav.locator(".ftree").dispatchEvent("contextmenu");
  await page.getByRole("menuitem", { name: "Новая папка" }).click();
  await page.getByRole("textbox", { name: "Имя новой папки" }).fill("Обходы");
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("link", { name: "Обходы 0", exact: true })).toBeVisible();

  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  const details = page.getByRole("complementary", { name: "Сведения" });
  await details.getByRole("button", { name: "Без папки" }).click();
  await page.getByRole("menuitem", { name: "Обходы", exact: true }).click();
  await expect(details.getByRole("button", { name: "Обходы" })).toBeVisible();
  await page.goto(`./records?folder=${encodeURIComponent("Обходы")}`);
  await expect(page.getByRole("link", { name: /Проверить растяжки мачты/ })).toBeVisible();

  // A folder containing the capture appears under the capture's own crystal.
  const stored = await page.request.get(`/api/v1/records/${ref}`);
  await openCrystalBranch(page, (await stored.json()).crystal.id);
  await nav.getByRole("link", { name: "Обходы 1", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Переименовать" }).click();
  await page.getByRole("textbox").filter({ hasText: "" }).last().fill("Обходы площадки");
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("link", { name: "Обходы площадки 1", exact: true })).toBeVisible();
  const moved = await page.request.get(`/api/v1/records/${ref}`);
  expect(((await moved.json()) as { folder: string }).folder).toBe("Обходы площадки");

  await page.request.patch(`/api/v1/records/${ref}/folder`, {
    data: { folder: null },
    headers: { origin: new URL(page.url()).origin },
  });
  await page.reload();
  await openSampleCrystal(page);
  await nav.getByRole("link", { name: "Обходы площадки 0", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Удалить" }).click();
  await expect(nav.getByRole("link", { name: /^Обходы площадки \d+$/ })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("подборка: антология — zip и HTML-отчёт", async ({ page }) => {
  const problems = watch(page);
  await page.goto("./bundles");
  // as a person: open «Отчёт для чтения» by its button, then tick the report by its visible text
  await page.getByRole("button", { name: "Отчёт для чтения", exact: true }).click();
  await page.getByText(/^Отчёт для чтения \(HTML\)/).click();
  await expect(page.getByRole("checkbox", { name: /^Отчёт для чтения \(HTML\)/ })).toBeChecked();
  await page.getByRole("textbox", { name: "Название отчёта" }).fill("Метеостанция");
  await page.getByRole("button", { name: "Собрать подборку" }).click();
  await expect(page.getByRole("heading", { name: /Подборка собрана/ })).toBeVisible();
  await page.getByRole("button", { name: "Открыть отчёт" }).click();
  // рамка отчёта изолирована (sandbox без скриптов): содержимое сверяем по srcdoc, внутрь рамки не заходим
  const frame = page.getByRole("dialog", { name: "Отчёт подборки" }).locator("iframe");
  await expect(frame).toHaveAttribute("srcdoc", /Метеостанция/);
  const zip = await page
    .getByRole("link", { name: /zip|Скачать/ })
    .first()
    .getAttribute("href");
  expect((await page.request.get(zip as string)).headers()["content-type"]).toContain("zip");
  expect(problems).toEqual([]);
});

test("«Мои виды» на службе: свой вид, запись по его форме, удалить вид с записями — отказ словами", async ({
  page,
}) => {
  // длинный путь по службе: сохранение вида, запись с окном отмены 6,5 с, снова конструктор
  test.setTimeout(90_000);
  const problems = watch(page);
  await page.goto("./kinds");
  await page.getByRole("link", { name: "Настроить шаблоны" }).click();
  const dlg = page.getByRole("region", { name: "Мои виды" });
  await dlg.getByRole("button", { name: "Вид", exact: true }).click();
  await dlg.getByRole("textbox", { name: "Имя вида" }).fill("Обход площадки");
  await dlg.getByRole("button", { name: "Добавить свойство" }).click();
  await dlg.getByRole("textbox", { name: "Имя свойства" }).fill("Что нашли");
  await dlg.getByRole("button", { name: "Сохранить вид" }).click();
  await expect(dlg.getByText("Вид «Обход площадки» сохранён")).toBeVisible();
  await page.keyboard.press("Escape");
  const home = await activateSampleLibrary(page);

  await page.goto("./kinds");
  await page
    .getByRole("main")
    .getByRole("link", { name: /Обход площадки.*0 записей/ })
    .press("Enter");
  await expect(page.locator("main .page-head .count")).toHaveText("0 записей");

  // форма вида — от службы: запись уходит с полем свойства и проходит проверку
  await page.goto(`./new?kind=obkhod_ploshchadki&crystal=${home}`);
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Обход 10 ноября");
  await page.getByRole("textbox", { name: "Что нашли" }).fill("растяжка ослабла");
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  await page.waitForTimeout(WINDOW);
  const ref = await refOf(page, "Обход 10 ноября");
  const rec = (await (await page.request.get(`/api/v1/records/${ref}`)).json()) as {
    payload: { kind: string; qualifiers?: { value_text?: string }[] };
  };
  expect(rec.payload.kind).toBe("obkhod_ploshchadki");
  expect(rec.payload.qualifiers?.[0]?.value_text).toBe("растяжка ослабла");

  await page.goto("./kinds");
  const tile = page.getByRole("main").getByRole("link", { name: /Обход площадки/ });
  await expect(tile).toContainText("1 запись");
  await tile.press("Enter");
  await expect(page.locator("main .page-head .count")).toHaveText("1 запись");
  await expect(page.getByRole("main").getByRole("link", { name: /Обход 10 ноября/ })).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "Настроить шаблоны" }).click();
  await dlg.getByRole("button", { name: "Обход площадки" }).click();
  await dlg.getByRole("button", { name: "Удалить вид" }).click();
  await expect(dlg).toContainText("есть записи");
  expect(problems.filter((p) => !p.includes("409"))).toEqual([]);
});

test("загрузка файла на службу: новый — объект, тот же ещё раз — тот же объект", async ({ page }) => {
  const problems = watch(page);
  const file = {
    name: "Обход_ноябрь.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Обход\nвсё в порядке\n"),
  };
  for (let i = 0; i < 2; i++) {
    await page.goto("./new");
    await page.getByRole("button", { name: "Добавить источник" }).click();
    await page.locator('input[type="file"]').setInputFiles(file);
    await expect(page.getByRole("heading", { name: "Обход_ноябрь.md" })).toBeVisible();
  }
  const found = (await (await page.request.get("/api/v1/objects?q=Обход_ноябрь")).json()) as {
    items: unknown[];
  };
  expect(found.items).toHaveLength(1);
  expect(problems).toEqual([]);
});
