import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openSearch } from "./find";
import { openColumn } from "./frame";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const pages = [
  "./",
  "./?view=map",
  "./records",
  `./?center=${E3}`,
  "./search?q=погрешность",
  "./settings",
  `./atom/${A3}`,
  `./atom/${A3}?view=versions`,
  `./atom/${N1}`,
  "./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000021",
  "./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000022",
  `./atom/${E3}`,
  "./object/0193b7c2-5e1a-7d40-9f2e-0000000000a1",
  "./object/0193b7c2-5e1a-7d40-9f2e-0000000000a2",
  "./changes?since=ever",
  `./new?about=${E3}`,
  "./news",
  "./news?needs=crowded",
  "./news?needs=two_values",
  "./news?needs=backup",
  "./news?needs=failed",
  "./base",
  "./bundles",
];

for (const theme of ["light", "dark"] as const) {
  for (const path of pages) {
    test(`axe: ${path} в теме ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem("amemo.theme", t), theme);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("main")).not.toContainText("Загрузка");
      const r = await new AxeBuilder({ page }).analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(
        bad.map(
          (v) =>
            `${v.id}: ${v.nodes
              .map((n) => n.target.join(" "))
              .slice(0, 3)
              .join(", ")}`,
        ),
      ).toEqual([]);
    });
  }
}

const opened: [string, string, (p: import("@playwright/test").Page) => Promise<void>][] = [
  [
    "правка записи",
    `./atom/${N1}`,
    async (p) => {
      await p.getByRole("button", { name: "Править", exact: true }).click();
      // the marks of the line with the cursor are on the screen: their colours are checked too
      const text = "## Глава\n\n> Цитата\n\n- **важное**, `код` и [карта](https://example.org)";
      await p.getByRole("textbox", { name: "Текст записи" }).fill(text);
    },
  ],
  [
    "таблица на странице файла",
    "./object/0193b7c2-5e1a-7d40-9f2e-0000000000a2",
    async (p) => {
      await p.getByRole("button", { name: "Наблюдения_ноябрь.xlsx", exact: true }).click();
      await p.getByRole("table", { name: "Лист В-2" }).waitFor();
    },
  ],
  [
    "страница источника рядом с записью",
    `./atom/${A3}`,
    async (p) => {
      await p.getByRole("button", { name: "Руководство_МС-1.pdf, стр. 12" }).click();
      await p.locator(".beside .textLayer mark.q").first().waitFor();
    },
  ],
  [
    "«Окрестность» рядом с записью",
    `./atom/${A3}`,
    async (p) => {
      await p.keyboard.press("v");
      // a phone has no such panel: there the rows of the history are looked at in their card
      if ((p.viewportSize()?.width ?? 0) < 704) {
        await p.getByRole("button", { name: /^История/ }).click();
        return p.locator(".vs [data-version]").first().waitFor();
      }
      await p.getByRole("tab", { name: "Окрестность" }).click();
      await p.locator(".around a").first().waitFor();
    },
  ],
  [
    "«Сведения» рядом с записью",
    `./atom/${N1}`,
    async (p) => {
      await p.getByRole("button", { name: "Ещё", exact: true }).click();
      await p.getByRole("menuitem", { name: "Сведения" }).click();
      await p.getByRole("complementary", { name: "Сведения" }).waitFor();
    },
  ],
  [
    "служебные сведения",
    "./base",
    async (p) => {
      await p.getByRole("button", { name: "Бэкапы", exact: true }).click();
      await p.getByRole("group", { name: "Бэкапы" }).waitFor();
    },
  ],
  ["виды записей", "./kinds", async (p) => p.getByRole("button", { name: "Заметка" }).waitFor()],
  [
    "страница нового вида",
    "./?settings=atoms/kinds/new",
    async (p) => {
      await p.getByRole("textbox", { name: "Текст новой записи" }).waitFor();
      await p.getByRole("button", { name: "Свойство", exact: true }).click();
    },
  ],
  [
    "«+ Источник»",
    `./new?about=${E3}`,
    async (p) => {
      await p.getByRole("button", { name: "Все поля" }).click();
      await p.getByRole("button", { name: "Добавить источник" }).click();
    },
  ],
  [
    "окно поиска",
    "./records",
    async (p) => {
      await (await openSearch(p)).fill("погрешность");
      await p.getByRole("option", { name: /^Погрешность влажности В-2/ }).waitFor();
    },
  ],
  [
    "фильтры окна поиска",
    "./records",
    async (p) => {
      await (await openSearch(p)).fill("/");
      await p.getByRole("option", { name: "Кристалл", exact: true }).waitFor();
    },
  ],
  [
    "окно поиска с ошибкой",
    "./records",
    async (p) => {
      await (await openSearch(p)).fill("ошибка");
      await p.getByRole("alert").waitFor();
    },
  ],
  [
    "фильтры страницы поиска",
    "./search?q=погрешность",
    async (p) => {
      await p.getByRole("main").getByRole("button", { name: "Фильтры", exact: true }).click();
      await p.getByRole("option", { name: "Кристалл", exact: true }).waitFor();
    },
  ],
  [
    "меню папки",
    "./records",
    async (p) => {
      const nav = await openColumn(p);
      await nav.getByRole("link", { name: /^Архив/ }).click({ button: "right" });
      await p.getByRole("menuitem", { name: "Новая папка" }).waitFor();
    },
  ],
  [
    "меню программы",
    "./records",
    async (p) => {
      // a phone has no such menu: its column is open here instead
      const dots = p.getByRole("button", { name: "Меню", exact: true });
      const nav = await openColumn(p);
      if (await dots.isVisible()) await dots.click();
      else await nav.getByRole("switch", { name: "Тёмная тема" }).scrollIntoViewIfNeeded();
    },
  ],
];

for (const theme of ["light", "dark"] as const) {
  for (const [name, path, open] of opened) {
    test(`axe: ${name} открыто, тема ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem("amemo.theme", t), theme);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await open(page);
      await page.waitForTimeout(600);
      const r = await new AxeBuilder({ page }).analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(
        bad.map(
          (v) =>
            `${v.id}: ${v.nodes
              .map((n) => n.target.join(" "))
              .slice(0, 3)
              .join(", ")}`,
        ),
      ).toEqual([]);
    });
  }
}
