import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { openPlace } from "../settings";

// Против настоящей изолированной службы (playwright.linking.config.ts): связь answers опубликована обычным
// жизненным циклом — предложение связывателя на claude-opus-5-5, независимое принятие рецензентом на
// claude-sonnet-5-5, обе модели удостоверены при запечатывании запусков. Вторая связь see_also — машинная без
// записи о проверке. Проход обслуживания подменён заглушкой службы: агент не запускается.
const info = JSON.parse(readFileSync(process.env.AMEMO_LINKING_INFO ?? "", "utf8")) as {
  question: string;
  answer: string;
  legacy: string;
  link: string;
  owner_url: string;
  token_url: string;
  reader_token: string;
  writer_token: string;
  pass_log: string;
  shots: string;
};

const atom = (ref: string) => `atom/${encodeURIComponent(ref)}`;
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${info.shots}/${test.info().project.name}-${name}.png`, fullPage: true });

/** Нет горизонтальной прокрутки страницы, и элемент целиком в ширине окна. */
async function fits(page: Page, selector: string) {
  const m = await page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement | null;
    const r = el?.getBoundingClientRect();
    const chain: string[] = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const b = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      chain.push(
        `${e.tagName.toLowerCase()}.${[...e.classList].join(".")}:${Math.round(b.left)}-${Math.round(b.right)} ${cs.display} ws=${cs.whiteSpace} mw=${cs.minWidth} gtc=${cs.gridTemplateColumns}`,
      );
    }
    // самый широкий потомок — кто распирает
    let widest = "";
    let wr = 0;
    for (const d of el?.querySelectorAll("*") ?? []) {
      const b = d.getBoundingClientRect();
      if (b.right > wr) {
        wr = b.right;
        widest = `${d.tagName.toLowerCase()}.${[...d.classList].join(".")}:${Math.round(b.right)} «${(d.textContent ?? "").slice(0, 40)}»`;
      }
    }
    return {
      chain,
      widest,
      vw: window.innerWidth,
      scroll: document.scrollingElement?.scrollWidth ?? 0,
      left: r?.left ?? -1,
      right: r?.right ?? 1e9,
      width: r?.width ?? 0,
    };
  }, selector);
  test.info().annotations.push({ type: "measure", description: `${selector} ${JSON.stringify(m)}` });
  expect(m.scroll).toBeLessThanOrEqual(m.vw);
  expect(m.left).toBeGreaterThanOrEqual(0);
  expect(m.right, JSON.stringify(m)).toBeLessThanOrEqual(m.vw + 0.5);
  return m;
}

/** The row of a link on the page of a record: its relation, the other record and «⋯». */
const row = (page: Page, other: string) => page.locator(".facts__row--links dd").filter({ hasText: other });

/** «⋯» of the row of a link, by the keyboard. */
async function linkMenu(page: Page, other: string, menu = "Меню") {
  const more = row(page, other).getByRole("button", { name: menu });
  await expect(more).toBeVisible({ timeout: 20_000 }); // общая тестовая PostgreSQL бывает нагружена
  await more.focus();
  await page.keyboard.press("Enter");
  return page.getByRole("menu", { name: menu });
}

/** «Почему связаны» → история связи. */
async function openHistory(page: Page, other: string) {
  await (await linkMenu(page, other)).getByRole("menuitem", { name: "Почему связаны" }).click();
  return page.getByRole("region", { name: `История связи с «${other}»` });
}

async function openLinkHistory(page: Page, ref: string, other: string) {
  await page.goto(atom(ref));
  return openHistory(page, other);
}

/** «Убранные связи» в «Сведениях» рядом с записью. */
async function goneLinks(page: Page) {
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  return page.getByRole("complementary", { name: "Сведения" }).getByRole("list", { name: "Убранные связи" });
}

async function signIn(page: Page, token: string) {
  await page.goto(`${info.token_url}/ui/`);
  const dlg = page.getByRole("dialog", { name: "Вход", exact: true });
  await dlg.getByLabel("Ключ доступа").fill(token);
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg).toBeHidden();
}

test.describe.configure({ mode: "serial" });

test("история опубликованной связи: обе цитаты с версиями, основание, кто предложил и кто проверил", async ({
  page,
}) => {
  const panel = await openLinkHistory(page, info.question, "Два слова на закладке");
  await expect(panel.getByText("Установлена: проверена другой моделью по обоим текстам.")).toBeVisible();
  await expect(panel.getByText("Опубликована")).toBeVisible();
  await expect(panel.getByText("Эта запись · версия 1")).toBeVisible();
  await expect(panel.getByText("место, где остановился", { exact: true })).toBeVisible();
  await expect(panel.getByText("Другая запись · версия 1")).toBeVisible();
  await expect(panel.getByText("по ним нашёл нужный абзац", { exact: true })).toBeVisible();
  await expect(
    panel.getByText("Наблюдение отвечает на вопрос: два слова помогли найти абзац."),
  ).toBeVisible();
  await expect(panel.getByText("claude-opus-5-5")).toBeVisible();
  await expect(panel.getByText("claude-sonnet-5-5")).toBeVisible();
  await expect(panel.getByText("(модель сообщена запуском)")).toHaveCount(2);
  await expect(panel.getByText("принял")).toBeVisible();
  await expect(panel.getByText("Результат записан и закрывает вопрос полностью.")).toBeVisible();
  await expect(panel.getByText("Правила связывания linking/1")).toBeVisible();
  await fits(page, ".lev");
  await shot(page, "history-ru");

  // со стороны другой записи — те же цитаты, «эта» и «другая» меняются местами
  const back = await openLinkHistory(page, info.answer, "Где я остановился в книге?");
  await expect(back.getByText("Эта запись · версия 1")).toBeVisible();
  const quotes = back.locator(".lev__quote blockquote");
  await expect(quotes.nth(0)).toHaveText("по ним нашёл нужный абзац");
  await expect(quotes.nth(1)).toHaveText("место, где остановился");
});

test("машинная связь без проверки — «статус неизвестен», не «установлена»", async ({ page }) => {
  const panel = await openLinkHistory(page, info.question, "Ключ от мастерской");
  await expect(panel.getByText(/^Статус неизвестен: машинная связь без проверки/)).toBeVisible();
  // истории у неё нет, и об этом ничего не говорится
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(panel.getByRole("listitem")).toHaveCount(0);
});

test("по-английски: та же история с английскими подписями и исходными цитатами", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("amemo.locale", "en"));
  await page.goto(atom(info.question));
  await (await linkMenu(page, "Два слова на закладке", "Menu"))
    .getByRole("menuitem", { name: "Why linked" })
    .click();
  const panel = page.getByRole("region", { name: "History of the link to “Два слова на закладке”" });
  await expect(panel.getByText("Established: checked by another model against both texts.")).toBeVisible();
  await expect(panel.getByText("This note · version 1")).toBeVisible();
  await expect(panel.getByText("место, где остановился", { exact: true })).toBeVisible();
  await expect(panel.getByText("Proposed by")).toBeVisible();
  await expect(panel.getByText("accepted", { exact: true })).toBeVisible();
  await fits(page, ".lev");
  await shot(page, "history-en");
});

test("читатель по токену видит историю, но не «Убрать связь» и не кнопки обслуживания", async ({ page }) => {
  await signIn(page, info.reader_token);
  await page.goto(`${info.token_url}/ui/${atom(info.question)}`);
  const menu = await linkMenu(page, "Два слова на закладке");
  await expect(menu.getByRole("menuitem", { name: "Почему связаны" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Убрать связь" })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Почему связаны" }).click();
  const panel = page.getByRole("region", { name: "История связи с «Два слова на закладке»" });
  await expect(panel.getByText("claude-sonnet-5-5")).toBeVisible();
  const keeper = await openPlace(page, "keeper", `${info.token_url}/ui/`);
  await expect(keeper.getByText("Менять настройки Каталиста может только владелец.")).toBeVisible();
  await expect(keeper.getByRole("switch", { name: "Фоновая работа" })).toBeDisabled();
  await expect(keeper.getByRole("button", { name: "Запустить", exact: true })).toHaveCount(0);
});

test("другой человек с правом записи не владелец: «Убрать связь» скрыта", async ({ page }) => {
  await signIn(page, info.writer_token);
  await page.goto(`${info.token_url}/ui/${atom(info.question)}`);
  const menu = await linkMenu(page, "Два слова на закладке");
  await expect(menu.getByRole("menuitem", { name: "Почему связаны" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Убрать связь" })).toHaveCount(0);
});

test("настройки Каталиста: состояние простыми словами, включение, пауза, продолжение, проход", async ({
  page,
}) => {
  await openPlace(page, "keeper");
  const sec = page.locator(".keeper-set");
  await expect(sec.getByRole("status").first()).toHaveText(/Выключена|Ждёт следующего прохода|На паузе/);
  // в изолированном окружении нет ни Claude Code, ни Codex: проверка честно недоступна
  await expect(
    sec.getByText("Программа не найдена. Установите её или выберите другую.").first(),
  ).toBeVisible();
  await fits(page, ".keeper-set");
  await shot(page, "settings-before");

  const background = sec.getByRole("switch", { name: "Фоновая работа" });
  if (!(await background.isChecked())) await background.click();
  await expect(sec.getByText("Ждёт следующего прохода")).toBeVisible();
  // включение пробует установить расписание; в стенде регистрация запрещена прослойкой systemctl —
  // служба отвечает 200 с ошибкой, и экран показывает её дословно с кнопкой повтора
  await expect(sec.getByText("Не удалось установить расписание. Ответ системы:")).toBeVisible();
  await expect(sec.getByText(/registration disabled in this test fixture/)).toBeVisible();
  await sec.getByRole("button", { name: "Повторить" }).click();
  await expect(sec.getByText(/registration disabled in this test fixture/)).toBeVisible();
  const pause = sec.getByRole("switch", { name: "Пауза" });
  await expect(pause).toBeEnabled(); // повтор установки закончился
  await pause.click();
  await expect(sec.getByText("На паузе", { exact: true })).toBeVisible();
  await expect(sec.getByRole("button", { name: "Запустить", exact: true })).toBeEnabled();
  await pause.click();
  await expect(sec.getByText("Ждёт следующего прохода")).toBeVisible();
  await sec.getByRole("button", { name: "Запустить", exact: true }).click();
  await expect(sec.getByText("Проход запущен.")).toBeVisible();
  // проход ушёл в заглушку службы через обычный вход владельца — агент не запускался
  const passes = readFileSync(info.pass_log, "utf8").trim().split("\n");
  expect(passes.length).toBeGreaterThanOrEqual(1);
  // страница загружена заново: состояние хранит служба, а не она
  await openPlace(page, "keeper");
  await expect(page.locator(".keeper-set").getByText("Ждёт следующего прохода")).toBeVisible();
  await shot(page, "settings-after");
  await page.locator(".keeper-set").getByRole("switch", { name: "Фоновая работа" }).click();
  await expect(page.locator(".keeper-set").getByText("Выключена", { exact: true })).toBeVisible();
});

test("владелец убирает связь без вопроса; «Убранные связи» возвращают её", async ({ page }, ti) => {
  test.skip(ti.project.name !== "desktop", "меняет данные: один раз, последним проектом");
  const other = "Два слова на закладке";
  await page.goto(atom(info.question));
  await (await linkMenu(page, other)).getByRole("menuitem", { name: "Убрать связь" }).click();
  await expect(page.getByText("Связь убрана", { exact: true })).toBeVisible();
  await expect(row(page, other)).toHaveCount(0);
  await expect(row(page, "Ключ от мастерской")).toBeVisible();
  // перезагрузка: решение хранит служба
  await page.reload();
  const gone = await goneLinks(page);
  await expect(gone.getByRole("listitem")).toHaveCount(1);
  await expect(gone.getByRole("link", { name: other })).toBeVisible();
  await shot(page, "withdrawn");
  await gone.getByRole("button", { name: "Вернуть" }).focus();
  await page.keyboard.press("Enter");
  await expect(gone).toHaveCount(0);
  // связь снова здесь, и теперь её сделал человек: проверка прежней к ней не относится
  await expect(row(page, other)).toBeVisible();
  const history = await openHistory(page, other);
  await expect(history.getByText(/^Установлена человеком/)).toBeVisible();
});

test("«Отменить» возвращает связь на место, «Вернуть» убирает её снова", async ({ page }, ti) => {
  test.skip(ti.project.name !== "desktop", "после снятия и возврата");
  const other = "Ключ от мастерской";
  await page.goto(atom(info.question));
  await (await linkMenu(page, other)).getByRole("menuitem", { name: "Убрать связь" }).click();
  await expect(row(page, other)).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(row(page, other)).toBeVisible();
  await page
    .getByText("Отменено", { exact: true })
    .locator("..")
    .getByRole("button", { name: "Вернуть" })
    .click();
  await expect(row(page, other)).toHaveCount(0);
});

test("устаревшая страница: «Вернуть» из старой вкладки — понятное объяснение и обновление", async ({
  page,
  context,
}, ti) => {
  test.skip(ti.project.name !== "desktop", "после снятия и возврата");
  // связь see_also убрана прошлым тестом: вернуть во второй вкладке, затем нажать «Вернуть» в первой
  await page.goto(atom(info.question));
  const stale = await goneLinks(page);
  await expect(stale.getByRole("listitem")).toHaveCount(1);
  const other = await context.newPage();
  await other.goto(atom(info.question));
  const fresh = await goneLinks(other);
  await fresh.getByRole("button", { name: "Вернуть" }).click();
  await expect(fresh).toHaveCount(0);
  await stale.getByRole("button", { name: "Вернуть" }).click();
  await expect(page.getByRole("alert")).toContainText("Уже возвращено.");
  await expect(stale).toHaveCount(0);
  await expect(row(page, "Ключ от мастерской")).toBeVisible();
});
