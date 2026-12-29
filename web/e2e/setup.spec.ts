import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/** Мастер первого запуска (setup.html, заглушка моста src/setup/mock.ts). Снимки каждого шага в обеих темах и
 * на обоих языках — в web/setup-shots (артефакт CI setup-shots), их смотрят глазами; проверки — по содержимому и
 * axe. */

const STEPS = ["lang", "data", "docs", "agents", "install", "orca", "done"] as const;

async function open(page: Page, query: string, theme: "light" | "dark") {
  await page.addInitScript((t) => window.localStorage.setItem("amemo.theme", t), theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const params = new URLSearchParams(query);
  if (!params.has("lang")) params.set("lang", "ru");
  await page.goto(`./setup.html?${params}`);
  await expect(page.locator("h1")).toBeVisible();
}

async function axe(page: Page) {
  // the announcer of React Aria keeps «busy» of a button for 7 s and names it by an element that is gone by then
  const result = await new AxeBuilder({ page }).exclude("[data-live-announcer]").analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
}

for (const lang of ["ru", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`снимки шагов: ${lang}, ${theme}`, async ({ page }, info) => {
      for (const step of STEPS) {
        // установка — на середине загрузки; остальные шаги — как их видит человек
        const end = step === "install" ? "freeze=download" : "fast=1";
        const query = `lang=${lang}&orca=1&step=${step}&${end}`;
        await open(page, query, theme);
        if (step === "install") await expect(page.locator("progress")).toBeVisible();
        if (step === "install") await expect(page.locator(".car__img")).toBeVisible();
        await axe(page);
        const shot = await page.screenshot({
          path: `setup-shots/${lang}-${theme}-${STEPS.indexOf(step) + 1}-${step}.png`,
        });
        await info.attach(`${lang}-${theme}-${step}`, { body: shot, contentType: "image/png" });
        if (step !== "orca") continue;
        // Orca спрашивает разрешение — вид после «Подключить»
        await page.getByRole("button", { name: lang === "en" ? "Connect" : "Подключить" }).click();
        await expect(page.getByRole("button", { name: lang === "en" ? "Allow" : "Разрешить" })).toBeVisible();
        await page.screenshot({ path: `setup-shots/${lang}-${theme}-6-orca-permission.png` });
      }
    });
  }
}

const BACKUP = {
  ru: {
    restore: "Восстановить из бэкапа",
    found: "Бэкап от 26 декабря, 21:40",
    none: "В папке нет бэкапа",
    next: "Дальше",
    install: "Установить",
    stage: "Восстановление из бэкапа",
  },
  en: {
    restore: "Restore from a backup",
    found: "Backup of 26 December, 21:40",
    none: "No backup in this folder",
    next: "Next",
    install: "Install",
    stage: "Restoring from the backup",
  },
} as const;

// первый запуск из бэкапа: отказ, найденная копия и её шаг установки (сама кнопка — на снимке шага data)
for (const lang of ["ru", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`снимки бэкапа: ${lang}, ${theme}`, async ({ page }, info) => {
      const words = BACKUP[lang];
      const press = (name: string) => page.getByRole("button", { name }).click();
      const shoot = async (name: string) => {
        await axe(page);
        const shot = await page.screenshot({ path: `setup-shots/${lang}-${theme}-${name}.png` });
        await info.attach(`${lang}-${theme}-${name}`, { body: shot, contentType: "image/png" });
      };
      await open(page, `lang=${lang}&step=data&backup=none&fast=1`, theme);
      await press(words.restore);
      await expect(page.getByRole("alert")).toHaveText(words.none);
      await expect(page.getByRole("button", { name: words.next })).toBeEnabled();
      await shoot("2-data-no-backup");

      await open(page, `lang=${lang}&step=data&freeze=restore&fast=1`, theme);
      await press(words.restore);
      await expect(page.getByRole("status")).toHaveText(words.found);
      await shoot("2-data-backup");
      await press(words.next);
      await press(words.next);
      await press(words.install);
      await expect(page.locator('.wz__stage[data-state="running"]')).toContainText(words.stage);
      await expect(page.locator(".car__img")).toBeVisible();
      await shoot("5-install-restore");
    });
  }
}

// окно до мастера (первый запуск): проверка обновления и его загрузка с ходом
for (const lang of ["ru", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`снимки окна обновления до мастера: ${lang}, ${theme}`, async ({ page }, info) => {
      for (const phase of ["checking", "updating"] as const) {
        await open(page, `lang=${lang}&update=${phase}`, theme);
        const title = {
          ru: { checking: "Проверяем обновление…", updating: "Обновляем amemo…" },
          en: { checking: "Checking for an update…", updating: "Updating amemo…" },
        }[lang][phase];
        await expect(page.locator("h1")).toHaveText(title);
        if (phase === "updating") await expect(page.locator("progress")).toBeVisible();
        else await expect(page.locator(".st__spin")).toBeVisible();
        await axe(page);
        const shot = await page.screenshot({ path: `setup-shots/${lang}-${theme}-0-update-${phase}.png` });
        await info.attach(`${lang}-${theme}-update-${phase}`, { body: shot, contentType: "image/png" });
      }
    });
  }
}

test("a fresh setup opens with English selected", async ({ page }) => {
  await page.goto("./setup.html");
  await expect(page.getByRole("heading", { name: "amemo language" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /English/ })).toBeChecked();
});

test("мастер от языка до «Готово»", async ({ page }) => {
  await open(page, "fast=1", "light");
  await expect(page.getByRole("heading", { name: "Язык amemo" })).toBeVisible();
  await page.getByText("English").click();
  await expect(page.getByRole("heading", { name: "amemo language" })).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "Where to keep the crystal" })).toBeVisible();
  await expect(page.getByText("C:\\Users\\anna\\amemo-data")).toBeVisible();
  await expect(page.getByText(/free, about .* needed/)).toBeVisible();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("D:\\amemo-1")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "Documents folder" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByText(/Not chosen/)).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();

  await expect(page.getByRole("heading", { name: "Connect apps" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Claude Code connected" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "Claude on the computer" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "ChatGPT and Codex" })).toBeChecked();
  await expect(page.getByText("Gemini CLI")).toHaveCount(0); // it is not on this computer
  await page.getByRole("button", { name: "Install" }).click();

  await expect(page.getByRole("heading", { name: "amemo is ready" })).toBeVisible();
  await expect(page.getByText("Restart the apps that are open now.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(1); // the last question is the start with Windows
  await expect(page.getByLabel("Start when I sign in to Windows")).toBeChecked();
  await page.getByRole("button", { name: "Open amemo" }).click();
});

test("программа не подключилась: установка кончается и называет её", async ({ page }) => {
  await open(page, "step=install&left=1&fast=1", "light");
  await expect(page.getByRole("heading", { name: "amemo готов" })).toBeVisible();
  await expect(page.getByText("Не подключились: Cursor. Подключите в настройках.")).toBeVisible();
  await axe(page);
});

test("папка с символами вне кодировки Windows: подсказка и запасной путь", async ({ page }) => {
  await open(page, "step=data&nonansi=1&fast=1", "light");
  await expect(page.getByRole("alert")).toContainText("Путь не подойдёт");
  await expect(page.getByRole("button", { name: "Дальше" })).toBeDisabled();
  await page.getByRole("button", { name: "Использовать C:\\amemo-data" }).click();
  await expect(page.getByText("C:\\amemo-data", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Дальше" })).toBeEnabled();
});

test("мало места: дальше нельзя", async ({ page }) => {
  await open(page, "step=data&low=1&fast=1", "light");
  await expect(page.getByText(/Мало места/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Дальше" })).toBeDisabled();
});

test("ошибка установки: сообщение и «Повторить»", async ({ page }) => {
  await open(page, "step=install&fail=database&fast=1", "dark");
  await expect(page.getByRole("heading", { name: "Установка остановилась" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("pg_ctl start");
  await axe(page);
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("heading", { name: "amemo готов" })).toBeVisible();
});

test("карусель: следующий пример, пауза, подписи на языке мастера", async ({ page }) => {
  await open(page, "step=install&freeze=download&lang=en", "light");
  const carousel = page.getByRole("region", { name: "What amemo does" });
  const caption = carousel.locator(".car__cap");
  await expect(caption).toHaveText("Records and their links.");
  await carousel.getByRole("button", { name: "Next example" }).click();
  await expect(caption).toContainText("One line: claim");
  await expect(carousel.getByRole("button", { name: "Example 2" })).toHaveAttribute("aria-current", "true");
  // «уменьшить движение» — сюжеты меняет только человек: кнопка «Дальше», а не «Пауза»
  await expect(carousel.getByRole("button", { name: "Play" })).toBeVisible();
});

const START = {
  starting: "freeze=start",
  updating: "freeze=start",
  failed: "fail=start&fast=1",
  paused: "fast=1",
} as const;

for (const lang of ["ru", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`снимки экрана запуска: ${lang}, ${theme}`, async ({ page }, info) => {
      for (const [state, query] of Object.entries(START)) {
        const start = state === "paused" || state === "updating" ? state : "1";
        await open(page, `lang=${lang}&start=${start}&${query}`, theme);
        if (state === "updating") await expect(page.locator("h1")).toContainText("0.1.0a2");
        if (state === "failed" || state === "paused") {
          const actions =
            lang === "en"
              ? { failed: "Try again", paused: "Resume" }
              : { failed: "Повторить", paused: "Продолжить" };
          await expect(page.getByRole("button", { name: actions[state], exact: true })).toBeVisible();
        }
        await axe(page);
        const shot = await page.screenshot({ path: `setup-shots/${lang}-${theme}-start-${state}.png` });
        await info.attach(`${lang}-${theme}-start-${state}`, { body: shot, contentType: "image/png" });
        if (state !== "paused") continue;
        // мысль, записанная, пока amemo стоит, не повторяется под полем
        const save = lang === "en" ? "Save" : "Сохранить";
        const saved = lang === "en" ? "Saved" : "Сохранено";
        await page.getByRole("textbox").fill("Проверить крепление датчика на мачте\nпосле ветра");
        await page.getByRole("button", { name: save }).click();
        await expect(page.getByRole("button", { name: saved })).toBeDisabled();
        await expect(page.getByRole("listitem")).toHaveCount(0);
        await axe(page);
        await page.screenshot({ path: `setup-shots/${lang}-${theme}-start-draft.png` });
      }
    });
  }
}

test("экран запуска: ошибка и «Повторить», пауза и «Продолжить»", async ({ page }) => {
  await open(page, "start=1&fail=start&fast=1", "light");
  await expect(page.getByRole("heading", { name: "amemo не запустился" })).toBeVisible();
  await expect(page.getByText("Записи целы.")).toBeVisible();
  const error = page.getByText("PostgreSQL amemo не запустился");
  await expect(error).toBeHidden();
  await page.getByText("Подробнее", { exact: true }).click();
  await expect(error).toBeVisible();
  await expect(error).toContainText("Журнал —");
  await expect(error).toHaveCSS("user-select", "text");
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("heading", { name: "amemo запускается" })).toBeVisible();
  await expect(error).toHaveCount(0);

  await open(page, "lang=en&start=paused&fast=1", "dark");
  await expect(page.getByRole("heading", { name: "amemo is paused" })).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("heading", { name: "amemo is starting" })).toBeVisible();
});

test("Orca IDE requires consent", async ({ page }) => {
  await open(page, "step=agents&orca=1&fast=1&lang=en", "light");
  await expect(page.getByRole("checkbox", { name: "Orca IDE" })).toBeChecked();
  await page.getByRole("button", { name: "Install" }).click();

  await expect(page.getByRole("heading", { name: "Connect Orca IDE" })).toBeVisible();
  await expect(page.getByText("Orca asks for permission")).toHaveCount(0);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText("Orca asks for permission")).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("status")).toContainText("amemo is in Orca IDE");
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Next" })).toHaveClass(/button--primary/);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "amemo is ready" })).toBeVisible();
});
