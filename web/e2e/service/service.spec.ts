import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { searchAll } from "../find";
import { openPlace } from "../settings";
import { openCrystalBranch, openSampleCrystal } from "./sample-crystal";

// e2e против настоящей службы на образце tools/seed_sample.py (метеостанция МС-1). Ссылки на записи — через
// поиск службы: идентификаторы у каждого запуска свои. Тесты идут по порядку и меняют базу.
const WINDOW = 8500;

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
  await searchAll(page, "погрешность влажности");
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
  const beside = page.getByRole("complementary", { name: "Источник", exact: true });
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

test("запись по N: полный редактор, «Отменить» — снова форма, ничего нет; без отмены — запись в «Изменениях»", async ({
  page,
}) => {
  const problems = watch(page);
  const write = async (title: string) => {
    await page.goto("./records");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("n");
    await expect(page).toHaveURL(/\/new/);
    await page.getByRole("textbox", { name: "Название" }).fill(title);
    await page.getByRole("main").getByRole("button", { name: "Готово" }).click();
  };
  const cancelledTitle = "Отменённая мысль о мачте";
  await write(cancelledTitle);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  // the filled form is back, and nothing goes out
  await expect(page.getByRole("textbox", { name: "Название" })).toHaveValue(cancelledTitle);
  await page.waitForTimeout(WINDOW);
  const none = await page.request.get(`/api/v1/search?q=${encodeURIComponent("Отменённая мысль")}`);
  expect(none.ok()).toBe(true);
  const results: { items: { label: string }[] } = await none.json();
  expect(results.items.map((item) => item.label)).not.toContain(cancelledTitle);
  // left with a word in it, it would become a record
  await page.getByRole("textbox", { name: "Название" }).fill("");

  await write("Проверить растяжки мачты после ветра");
  await expect(page.getByText(/^Сохранено/)).toBeVisible();
  await page.waitForURL(/\/atom\//);
  await page.goto("./changes");
  await expect(page.getByText("Проверить растяжки мачты после ветра").first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("the old queue opens New and its link opens Changes", async ({ page }) => {
  const problems = watch(page);
  await page.goto("./review?group=source");
  await expect(page).toHaveURL(/\/news(?:\?|$)/);
  await expect(page.locator("#news-head")).toHaveText("Новое");
  await expect(page.locator(".news-page [role=listbox]")).toHaveCount(0);
  await axe(page);
  await page.locator(".news-lines").getByRole("link", { name: "Изменения" }).click();
  await expect(page.locator("#ch-title")).toHaveText("Изменения");
  await page.goBack();
  await expect(page.locator("#news-head")).toHaveText("Новое");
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
  const original = await page.request.get(`/api/v1/records/${ref}`);
  const { crystal }: { crystal: { id: string; name: string } } = await original.json();
  await page.goto("./records");
  const nav = page.getByRole("navigation", { name: "Разделы" });
  // действия папок — правой кнопкой: по пустому месту панели — новая папка
  await nav.locator(".ftree").dispatchEvent("contextmenu");
  await page.getByRole("menuitem", { name: "Новая папка" }).click();
  await page.getByRole("textbox", { name: "Имя новой папки" }).fill("Обходы");
  await page.keyboard.press("Enter");
  // a folder with nothing in it stands without a number
  await expect(nav.getByRole("link", { name: "Обходы", exact: true })).toBeVisible();

  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  const details = page.getByRole("complementary", { name: "Сведения" });
  await details.getByRole("button", { name: "Без папки", exact: true }).click();
  const tree = page.getByRole("treegrid", { name: "Куда" });
  await expect(tree.getByRole("row", { name: `${crystal.name}, здесь`, exact: true })).toBeVisible();
  await tree.getByRole("row", { name: "Обходы", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Перенести", exact: true }).click();
  await expect(details.getByRole("button", { name: "Обходы" })).toBeVisible();
  await page.goto(`./records?folder=${encodeURIComponent("Обходы")}`);
  await expect(page.getByRole("main").getByRole("link", { name: /Проверить растяжки мачты/ })).toBeVisible();

  // The folder now holds the capture in its original crystal.
  await openCrystalBranch(page, crystal.id);
  await nav.getByRole("link", { name: "Обходы 1", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Переименовать" }).click();
  await nav.getByRole("textbox", { name: "Переименовать" }).fill("Обходы площадки");
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("link", { name: "Обходы площадки 1", exact: true })).toBeVisible();
  const moved = await page.request.get(`/api/v1/records/${ref}`);
  expect(await moved.json()).toMatchObject({ folder: "Обходы площадки", crystal: { id: crystal.id } });

  await page.request.patch(`/api/v1/records/${ref}/folder`, {
    data: { folder: null },
    headers: { origin: new URL(page.url()).origin },
  });
  await page.reload();
  await openSampleCrystal(page);
  await nav.getByRole("link", { name: "Обходы площадки", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Удалить" }).click();
  const question = page.getByRole("alertdialog", { name: "Удалить папку?" });
  await expect(question).toContainText("Обходы площадки");
  await question.getByRole("button", { name: "Удалить" }).click();
  await expect(nav.getByRole("link", { name: /^Обходы площадки( \d+)?$/ })).toHaveCount(0);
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

test("свой вид на службе: страница вида, сразу запись по нему, удаление при записях — отказ", async ({
  page,
}) => {
  // длинный путь по службе: сохранение вида, запись с окном отмены 6,5 с, снова страница вида
  test.setTimeout(90_000);
  const problems = watch(page);
  const place = await openPlace(page, "kinds");
  await place.getByRole("button", { name: "Новый вид", exact: true }).click();
  await place.getByRole("textbox", { name: "Название", exact: true }).fill("Обход площадки");
  await place.getByRole("button", { name: "Свойство", exact: true }).click();
  await page.keyboard.type("Что нашли");
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PUT" && !!r.request().postData()?.includes("Что нашли"),
  );
  await page.keyboard.press("Enter");
  expect((await saved).ok()).toBe(true);

  // вид уже есть в кристаллах человека; форма — от службы: запись уходит с полем свойства и проходит проверку
  await page.goto("./new?kind=obkhod_ploshchadki");
  await page.getByRole("textbox", { name: "Название" }).fill("Обход 10 ноября");
  await page.getByRole("textbox", { name: "Что нашли" }).fill("растяжка ослабла");
  await page.getByRole("main").getByRole("button", { name: "Готово" }).click();
  await page.waitForTimeout(WINDOW);
  const ref = await refOf(page, "Обход 10 ноября");
  const rec = (await (await page.request.get(`/api/v1/records/${ref}`)).json()) as {
    payload: { kind: string; qualifiers?: { value_text?: string }[] };
  };
  expect(rec.payload.kind).toBe("obkhod_ploshchadki");
  expect(rec.payload.qualifiers?.[0]?.value_text).toBe("растяжка ослабла");

  await openPlace(page, "atoms/kinds/obkhod_ploshchadki");
  await expect(place.getByRole("link", { name: "1 запись", exact: true })).toBeVisible();
  await place.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Удалить", exact: true }).click();
  const held = place.getByRole("alert");
  await expect(held).toHaveText("Сначала смените вид у 1 записи");
  await held.getByRole("link").click();
  await expect(page.locator("main .page-head .count")).toHaveText("1 запись");
  await expect(page.getByRole("main").getByRole("link", { name: /Обход 10 ноября/ })).toBeVisible();
  expect(problems).toEqual([]);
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
    await page.getByRole("button", { name: "Все поля" }).click();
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
