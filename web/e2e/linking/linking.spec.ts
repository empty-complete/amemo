import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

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

async function openLinkHistory(page: Page, ref: string, other: string) {
  await page.goto(atom(ref));
  const why = page.getByRole("button", { name: `Почему есть связь с «${other}»` });
  await expect(why).toBeVisible({ timeout: 20_000 }); // общая тестовая PostgreSQL бывает нагружена
  await why.focus();
  await page.keyboard.press("Enter");
  await expect(why).toHaveAttribute("aria-expanded", "true");
  return page.getByRole("region", { name: `История связи с «${other}»` });
}

async function signIn(page: Page, token: string) {
  await page.goto(`${info.token_url}/ui/`);
  const dlg = page.getByRole("dialog", { name: "Вход в общую службу" });
  await dlg.getByLabel("Токен").fill(token);
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg).toBeHidden();
}

test.describe.configure({ mode: "serial" });

test("история опубликованной связи: обе цитаты с версиями, основание, кто предложил и кто проверил", async ({
  page,
}) => {
  const panel = await openLinkHistory(page, info.question, "Два слова на закладке");
  await expect(
    panel.getByText("Установлена: принята после независимой проверки обоих текстов."),
  ).toBeVisible();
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
  await expect(panel.getByText(/^Статус неизвестен: машинная связь без записи о проверке/)).toBeVisible();
  await expect(panel.getByText("Для этой связи нет доступной истории проверки.")).toBeVisible();
});

test("по-английски: та же история с английскими подписями и исходными цитатами", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("amemo.locale", "en"));
  await page.goto(atom(info.question));
  const why = page.getByRole("button", { name: "Why this link to “Два слова на закладке”" });
  await why.click();
  const panel = page.getByRole("region", { name: "History of the link to “Два слова на закладке”" });
  await expect(
    panel.getByText("Established: accepted after an independent check of both texts."),
  ).toBeVisible();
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
  await page.getByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }).click();
  const panel = page.getByRole("region", { name: "История связи с «Два слова на закладке»" });
  await expect(panel.getByText("claude-sonnet-5-5")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Убрать связь" })).toHaveCount(0);
  await page.goto(`${info.token_url}/ui/settings`);
  await page.getByRole("button", { name: "Фоновое связывание" }).click();
  await expect(
    page.getByText("Менять фоновое связывание может только владелец с правом записи."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Включить" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Запустить проход сейчас" })).toHaveCount(0);
});

test("другой человек с правом записи не владелец: «Убрать связь» скрыта", async ({ page }) => {
  await signIn(page, info.writer_token);
  await page.goto(`${info.token_url}/ui/${atom(info.question)}`);
  await page.getByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }).click();
  await expect(
    page
      .getByRole("region", { name: "История связи с «Два слова на закладке»" })
      .getByText("claude-opus-5-5"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Убрать связь" })).toHaveCount(0);
});

test("настройки: состояние простыми словами, недоступный рецензент, включение, пауза, продолжение, проход", async ({
  page,
}) => {
  await page.goto("settings");
  await page.getByRole("button", { name: "Фоновое связывание" }).click();
  const sec = page.locator("section.mnt");
  await expect(sec.getByRole("status").first()).toHaveText(/Выключено|Включено|На паузе/);
  // в изолированном окружении нет ни Claude Code, ни Codex: независимая проверка честно недоступна
  await expect(
    sec.getByText("Сейчас связи не могут быть опубликованы. Предложения ждут, ничего не теряется."),
  ).toBeVisible();
  await expect(
    sec.getByText(/Недоступен: Программа агента не установлена или не найдена в PATH\./).first(),
  ).toBeVisible();
  await expect(sec.getByText(/ежедневное системное расписание/).first()).toBeVisible();
  await expect(sec.getByText("Ожидающих предложений нет.")).toBeVisible();
  await fits(page, "section.mnt");
  await shot(page, "settings-before");

  if (await sec.getByRole("button", { name: "Включить" }).isVisible()) {
    await sec.getByRole("button", { name: "Включить" }).click();
  }
  await expect(sec.getByText("Включено, ждёт следующего прохода")).toBeVisible();
  // включение пробует установить расписание; в стенде регистрация запрещена прослойкой systemctl —
  // служба отвечает 200 с ошибкой, и экран показывает её дословно с кнопкой повтора
  await expect(
    sec.getByText("Не удалось установить ежедневное системное расписание. Ответ системы:"),
  ).toBeVisible();
  await expect(sec.getByText(/registration disabled in this test fixture/)).toBeVisible();
  await sec.getByRole("button", { name: "Повторить установку расписания" }).click();
  await expect(sec.getByText(/registration disabled in this test fixture/)).toBeVisible();
  const pause = sec.getByRole("button", { name: "Приостановить" });
  await expect(pause).toBeEnabled(); // повтор установки закончился
  await pause.focus();
  await page.keyboard.press("Enter");
  await expect(sec.getByText("На паузе", { exact: true })).toBeVisible();
  await expect(sec.getByRole("button", { name: "Запустить проход сейчас" })).toBeDisabled();
  await sec.getByRole("button", { name: "Продолжить" }).click();
  await expect(sec.getByText("Включено, ждёт следующего прохода")).toBeVisible();
  await sec.getByRole("button", { name: "Запустить проход сейчас" }).click();
  await expect(sec.getByText("Проход запущен.")).toBeVisible();
  // проход ушёл в заглушку службы через обычный вход владельца — агент не запускался
  const passes = readFileSync(info.pass_log, "utf8").trim().split("\n");
  expect(passes.length).toBeGreaterThanOrEqual(1);
  // перезагрузка: состояние хранит служба, а не страница
  await page.reload();
  await page.getByRole("button", { name: "Фоновое связывание" }).click();
  await expect(page.locator("section.mnt").getByText("Включено, ждёт следующего прохода")).toBeVisible();
  await shot(page, "settings-after");
  await page.locator("section.mnt").getByRole("button", { name: "Выключить" }).click();
  await expect(page.locator("section.mnt").getByText("Выключено", { exact: true })).toBeVisible();
});

test("владелец убирает связь и возвращает её; возврат не публикует связь заново", async ({ page }, ti) => {
  test.skip(ti.project.name !== "desktop", "меняет данные: один раз, последним проектом");
  const panel = await openLinkHistory(page, info.question, "Два слова на закладке");
  await panel.getByRole("button", { name: "Убрать связь" }).click();
  const reason = panel.getByRole("textbox", { name: "Почему убрать?" });
  await expect(panel.getByRole("button", { name: "Убрать", exact: true })).toBeDisabled();
  await reason.fill("Это разные случаи");
  await panel.getByRole("button", { name: "Убрать", exact: true }).click();
  const withdrawn = page.getByRole("region", { name: "1 связь убрана владельцем" });
  await expect(withdrawn).toBeVisible();
  await expect(withdrawn.getByText(/Это разные случаи/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Почему есть связь с «Два слова на закладке»" })).toHaveCount(
    0,
  );
  await shot(page, "withdrawn");
  // перезагрузка: решение хранит служба
  await page.reload();
  const again = page.getByRole("region", { name: "1 связь убрана владельцем" });
  await expect(again).toBeVisible();
  // история предложения теперь — «убрана владельцем» (со стороны второй записи — ссылка на запрет по вопросу)
  const restore = again.getByRole("button", { name: "Вернуть" });
  await restore.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: /убрана владельцем/ })).toHaveCount(0);
  // возврат лишь снимает запрет: опубликованной связи нет до новой проверки или ручной связи
  await expect(page.getByRole("button", { name: "Почему есть связь с «Два слова на закладке»" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Почему есть связь с «Ключ от мастерской»" })).toBeVisible();
});

test("устаревшая страница: повторный «Вернуть» из старой вкладки — понятное объяснение и обновление", async ({
  page,
  context,
}, ti) => {
  test.skip(ti.project.name !== "desktop", "после снятия и возврата");
  // снять связь see_also в одной вкладке, вернуть во второй, затем нажать «Вернуть» в первой ещё раз
  const panel = await openLinkHistory(page, info.question, "Ключ от мастерской");
  await panel.getByRole("button", { name: "Убрать связь" }).click();
  await panel.getByRole("textbox", { name: "Почему убрать?" }).fill("Омоним");
  await panel.getByRole("button", { name: "Убрать", exact: true }).click();
  const stale = page.getByRole("region", { name: "1 связь убрана владельцем" });
  await expect(stale).toBeVisible();
  const other = await context.newPage();
  await other.goto(atom(info.question));
  await other
    .getByRole("region", { name: "1 связь убрана владельцем" })
    .getByRole("button", { name: "Вернуть" })
    .click();
  await expect(other.getByRole("region", { name: /убрана владельцем/ })).toHaveCount(0);
  await stale.getByRole("button", { name: "Вернуть" }).click();
  await expect(page.getByRole("alert")).toContainText("Пока страница была открыта, связь изменилась");
  await expect(page.getByRole("region", { name: /убрана владельцем/ })).toHaveCount(0);
});
