import { expect, type Locator, type Page, test } from "@playwright/test";
import { column, openColumn } from "./frame";
import { fileName, pickerPdf, pickerReady, repeated } from "./picker-pdf";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton } from "./select";
import { closeSettings, openPlace } from "./settings";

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

const pencil = (page: Page) => page.getByRole("button", { name: "Править", exact: true });
const ready = (page: Page) => page.getByRole("button", { name: "Готово", exact: true });

/** «Ещё» → «Сведения» of a record: the place beside it. */
async function openDetails(page: Page) {
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  return page.getByRole("complementary", { name: "Сведения" });
}

/** Nothing covers the middle of it: a finger there finds it and not the head of the program. */
const uncovered = (it: Locator) =>
  it.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });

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
  await page.getByRole("textbox", { name: "Название" }).fill("Нужен ли козырёк над В-2?");
  await ready(page).click();
  // read at once where it was typed; after the time to undo the page is that of the record
  await expect(page.getByRole("heading", { level: 1, name: "Нужен ли козырёк над В-2?" })).toBeVisible();
  await page.waitForURL(/\/atom\//);
  await page.goto(`./atom/${E3}`);
  await page.getByRole("button", { name: /^Заметки 1/ }).click();
  const notes = page.getByRole("list", { name: "Заметки" });
  await expect(notes.getByRole("link", { name: /Нужен ли козырёк над В-2\?/ })).toBeVisible();
});

test("old /entity/ent: address opens the same record on the atom page", async ({ page }) => {
  await page.goto(`./entity/${E3.replace("atm:", "ent:")}`);
  await expect.poll(() => decodeURIComponent(page.url())).toContain(`/atom/${E3}`);
  await expect(page.getByRole("heading", { level: 1, name: "Датчик влажности В-2" })).toBeVisible();
});

test("«Готово» ends the writing: the typed text is there at once, and in the record after the time to undo", async ({
  page,
}) => {
  await page.goto(`./atom/${N1}`);
  await pencil(page).click();
  await page.getByRole("textbox", { name: "Название" }).fill("Проверить мачту после бури");
  await ready(page).click();
  const title = page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" });
  await expect(title).toBeVisible();
  await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
  await page.waitForTimeout(WINDOW);
  await expect(page.getByRole("button", { name: /^2 версии/ })).toBeVisible();
  await page.reload();
  await expect(title).toBeVisible();
});

for (const ended of [false, true])
  test(`a window gone over ${ended ? "a text just ended" : "an open editor"}: its text is a version`, async ({
    page,
  }) => {
    await page.goto(`./atom/${N1}`);
    await pencil(page).click();
    await page.getByRole("textbox", { name: "Название" }).fill("Проверить мачту после бури");
    if (ended) await ready(page).click();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Проверить мачту после бури" })).toBeVisible();
    // one version, though the packet may have gone twice: as the window went, and at the start
    await expect(page.getByRole("button", { name: /^2 версии/ })).toBeVisible();
    await expect(page.locator(".sessline")).toHaveCount(0);
  });

test("правка: «Суть» и текст; правая кнопка на выделении — меню оформления", async ({ page }) => {
  await page.goto(`./atom/${N1}`);
  await pencil(page).click();
  await page.getByRole("button", { name: "Все поля" }).click();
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
  await ready(page).click();
  const text = page.locator(".rec__text");
  await expect(text.getByText("Растяжки проверять после каждого шторма")).toBeVisible();
  await expect(text.locator("strong", { hasText: "проверить растяжки" })).toBeVisible();
});

/** Eighty lines in the open editor; the last of them, where the cursor stands. */
async function typeLong(page: Page) {
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await setEditorText(body, Array.from({ length: 80 }, (_, i) => `строка ${i + 1}`).join("\n"));
  return body.getByText("строка 80", { exact: true });
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const address of ["./new", `./atom/${N1}`])
  test(`«Готово» stands at the title, in view over a long text: ${address.slice(2, 6)}`, async ({
    page,
    isMobile,
  }) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(address);
    if (address !== "./new") await pencil(page).click();
    await expect(await typeLong(page)).toBeInViewport();
    await expect(ready(page)).toBeInViewport({ ratio: 1 });
    // before the click, which would scroll the page to free a covered button
    await expect.poll(() => uncovered(ready(page))).toBe(true);
    await ready(page).click({ trial: true });
    // half of the window is left over a keyboard: the button is still in it
    if (isMobile) {
      await page.setViewportSize({ width: 360, height: 400 });
      await expect.poll(() => uncovered(ready(page))).toBe(true);
    }
    expect(await fits(page)).toBe(true);
  });

test("the panel of a record starts under the head of a narrow window, and its button folds it", async ({
  page,
  isMobile,
}) => {
  // on a phone the panel is a page of its own, with ‹ in place of that button
  if (!isMobile) await page.setViewportSize({ width: 800, height: 740 });
  await page.goto(`./atom/${N1}`);
  const details = await openDetails(page);
  const name = isMobile ? "Назад" : "Свернуть панель: Сведения";
  const close = details.getByRole("button", { name, exact: true });
  await expect.poll(() => uncovered(close)).toBe(true);
  await close.click();
  await expect(details).toHaveCount(0);
});

test("the panel of a record and that of Catalyst have one place and one button", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "on a phone a panel is a page");
  await page.goto(`./atom/${A3}`);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const where = async (name: string) => {
    const box = await button(name).boundingBox();
    return box && [box.x, box.y, box.width].map(Math.round);
  };
  await expect(page.getByRole("button", { name: "Есть другой текст" })).toBeVisible();
  await page.keyboard.press("v");
  await expect(page.getByRole("tab", { name: "История" })).toHaveAttribute("aria-selected", "true");
  await button("Свернуть панель: История").click();
  await expect(button("Развернуть панель: История")).toBeFocused();
  const corner = await where("Развернуть панель: История");
  await button("Развернуть панель: История").click();
  await expect.poll(() => where("Свернуть панель: История")).toEqual(corner);
  // Catalyst comes in the same place, and the panel of the record folds for him
  await column(page).getByRole("button", { name: "Каталист", exact: true }).click();
  await expect(page.getByRole("region", { name: "Каталист", exact: true })).toBeVisible();
  await expect(page.locator(".beside")).toHaveCount(0);
  await expect.poll(() => where("Свернуть панель: Каталист")).toEqual(corner);
  await button("Свернуть панель: Каталист").click();
  await expect(button("Развернуть панель: Каталист")).toBeFocused();
  expect(await where("Развернуть панель: Каталист")).toEqual(corner);
});

test("in a middle-sized window Catalyst stays when he comes over a version", async ({ page, isMobile }) => {
  test.skip(isMobile, "on a phone a panel is a page");
  await page.setViewportSize({ width: 900, height: 740 });
  await page.goto(`./atom/${A3}`);
  await expect(page.getByRole("button", { name: "Есть другой текст" })).toBeVisible();
  await page.keyboard.press("v");
  const rows = page.getByRole("list", { name: "Версии, новые сверху" });
  await rows.getByRole("button", { name: /^Анна/ }).click();
  await expect(page).toHaveURL(/at=/);
  const nav = await openColumn(page);
  await nav.getByRole("button", { name: "Каталист", exact: true }).click();
  await expect(page.locator(".beside")).toHaveCount(0);
  await expect(page).not.toHaveURL(/at=/);
  await expect(page.getByRole("region", { name: "Каталист", exact: true })).toBeVisible();
});

test("живой предпросмотр: разметка скрыта вне строки с курсором", async ({ page }) => {
  await page.goto(`./atom/${N1}`);
  await pencil(page).click();
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await setEditorText(body, "## Растяжки\n\n**жирный** и [[Мачта]]");
  await page.getByRole("textbox", { name: "Название" }).click();
  await expect(body).toContainText("жирный и Мачта");
  await expect(body).not.toContainText("**");
  await expect(body).not.toContainText("## ");
  await body.getByText("жирный").click();
  await expect(body).toContainText("**жирный** и [[Мачта]]");
  await expect(body).toContainText("Растяжки");
  await expect(body).not.toContainText("## ");
});

test("V: the column is the chosen version with its changes marked; Esc returns to the record", async ({
  page,
  isMobile,
}) => {
  await page.goto(`./atom/${A3}`);
  await expect(page.getByRole("button", { name: "Есть другой текст" })).toBeVisible();
  await page.keyboard.press("v");
  // on a phone the rows stand in a closed card over the title, and a choice closes it
  if (isMobile) await page.getByRole("button", { name: /^История/ }).click();
  const rows = page.getByRole("list", { name: "Версии, новые сверху" });
  await expect(rows.locator('[aria-current="true"]')).toContainText("Нынешняя");
  await rows.getByRole("button", { name: /^Анна/ }).click();
  await expect(page).toHaveURL(/view=versions/);
  const text = page.locator(".rec__text");
  await expect(text.locator("del")).toHaveText(["часто", "85"]);
  await expect(text.locator("ins")).toHaveText(["почти всегда", "90"]);
  await expect(page.getByRole("button", { name: "Взять этот текст" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/view=versions/);
  await expect(page.getByRole("button", { name: "Есть другой текст" })).toBeVisible();
});

test("«Отмена» of a joining from the history: the pencil opens the editor again", async ({
  page,
  isMobile,
}) => {
  await page.goto(`./atom/${A3}`);
  await expect(page.getByRole("button", { name: "Есть другой текст" })).toBeVisible();
  await page.keyboard.press("v");
  const history = page.getByRole("button", { name: /^История/ });
  const anna = page.getByRole("list", { name: "Версии, новые сверху" }).locator("li", { hasText: /^Анна/ });
  if (isMobile) {
    // the button of a row stands at the chosen one alone, and a choice closes the rows
    await history.click();
    await anna.getByRole("button", { name: /^Анна/ }).click();
    await history.click();
  }
  await anna.getByRole("button", { name: /^Ещё: / }).click();
  await page.getByRole("menuitem", { name: "Объединить с моей…" }).click();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(page.locator(".rec__text")).toBeVisible();
  // over the version of another there is nothing to edit: back to the text of today
  if (isMobile) {
    const card = page.getByRole("region", { name: "История", exact: true });
    await card.getByRole("button", { name: "Назад", exact: true }).click();
  }
  await pencil(page).click();
  await expect(page.getByRole("textbox", { name: "Текст записи" })).toBeVisible();
  await expect(page.locator(".rec__page--still")).toHaveCount(0);
});

function sourceFoot(foot: Element) {
  const css = getComputedStyle(foot);
  const box = foot.getBoundingClientRect();
  const px = Number.parseFloat;
  const left = box.left + px(css.paddingLeft);
  const right = box.right - px(css.paddingRight);
  const buttons = Array.from(foot.querySelectorAll("button"), (button) => {
    const style = getComputedStyle(button);
    const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(button);
    const label = range.getBoundingClientRect();
    const start = px(style.paddingLeft) + px(style.borderLeftWidth);
    const end = px(style.paddingRight) + px(style.borderRightWidth);
    const middle = (label.top + label.bottom) / 2;
    const whole =
      label.width > 0 &&
      label.left >= left + start - 1 &&
      label.right <= right - end + 1 &&
      label.top >= top &&
      label.bottom <= bottom &&
      [...range.getClientRects()].every((rect) => rect.top < middle && rect.bottom > middle);
    const center = left + width / 2;
    const hit = [top + 3, bottom - 3].every((y) => button.contains(document.elementFromPoint(center, y)));
    return { left, right, top, bottom, width, height, whole, hit, needed: start + label.width + end };
  });
  const fits = box.left >= -1 && box.right <= innerWidth + 1 && foot.scrollWidth <= foot.clientWidth + 1;
  return { buttons, left, right, gap: px(css.columnGap), rowGap: px(css.rowGap), fits };
}

async function checkSourceFoot(foot: Locator, width: number, touch: boolean, count: 1 | 3) {
  const narrow = width <= 704;
  await expect(async () => {
    const { buttons, left, right, gap, rowGap, fits } = await foot.evaluate(sourceFoot);
    expect(fits).toBe(true);
    expect(buttons).toHaveLength(count);
    const [cancel, other, add] = buttons;
    if (!cancel) throw new Error("Missing Cancel");
    const room = right - left;
    expect(gap).toBe(8);
    for (const button of buttons) {
      expect(button.whole).toBe(true);
      expect(button.hit).toBe(true);
      expect(button.height).toBeGreaterThanOrEqual(narrow || touch ? 44 : 32);
      expect(button.left).toBeGreaterThanOrEqual(left - 1);
      expect(button.right).toBeLessThanOrEqual(right + 1);
      if (!narrow || count === 1) expect(button.width).toBeCloseTo(Math.max(168, button.needed), 0);
    }
    if (!other || !add) {
      expect(cancel.right).toBeCloseTo(right, 0);
      return;
    }
    expect(other.top).toBeCloseTo(cancel.top, 0);
    expect(other.left - cancel.right).toBeCloseTo(gap, 0);
    expect(other.width).toBeCloseTo(cancel.width, 0);
    expect(add.right).toBeCloseTo(right, 0);
    const third = (room - 2 * gap) / 3;
    const widest = Math.max(...buttons.map((button) => button.needed));
    const wrapped = add.top > cancel.top + 1;
    // At a fractional pixel boundary either layout can be correct after rounding.
    if (!narrow || Math.abs(widest - third) > 0.5) expect(wrapped).toBe(narrow && widest > third);
    if (narrow) expect(cancel.left).toBeCloseTo(left, 0);
    if (wrapped) {
      expect(other.right).toBeCloseTo(right, 0);
      expect(add.top - other.bottom).toBeCloseTo(rowGap, 0);
      expect(add.width).toBeCloseTo(room, 0);
    } else {
      expect(add.top).toBeCloseTo(cancel.top, 0);
      expect(add.left - other.right).toBeCloseTo(gap, 0);
      expect(add.width).toBeCloseTo(cancel.width, 0);
    }
  }).toPass({ timeout: WINDOW });
}

/** Measure the visible type and make sure only the PDF scrolls while there is room for the page. */
async function checkPdfRoom(dialog: Locator, minimum: number, letter = 11) {
  await expect(async () => {
    const layout = await dialog.evaluate((el) => {
      const doc = el.querySelector(".pdf__doc");
      const sheet = doc?.querySelector('[data-page="1"]');
      const canvas = sheet?.querySelector("canvas");
      const layer = sheet?.querySelector(".textLayer");
      const text = [...(layer?.querySelectorAll("span") ?? [])].find((s) =>
        s.textContent?.includes("Метеостанция"),
      );
      if (!doc || !canvas || !layer || !text) throw new Error("Missing the manual's first paragraph");
      const view = doc.getBoundingClientRect();
      const ink = canvas.getBoundingClientRect();
      const overlay = layer.getBoundingClientRect();
      const line = text.getBoundingClientRect();
      const boxes = [
        document.documentElement,
        el.closest(".modal"),
        el,
        ...el.querySelectorAll(".pick__place, .pick__preview, .pdf, .pdf__bar, .pick__edit"),
      ];
      return {
        height: doc.clientHeight,
        letter: line.height,
        start: (layer.querySelector("mark.q")?.getBoundingClientRect() ?? line).left - view.left,
        ink: [ink.left, ink.top, ink.width, ink.height],
        overlay: [overlay.left, overlay.top, overlay.width, overlay.height],
        resolution: canvas.width / devicePixelRatio - ink.width,
        across: doc.scrollWidth > doc.clientWidth,
        down: doc.scrollHeight > doc.clientHeight,
        fits: boxes.every(
          (box) => box && box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1,
        ),
      };
    });
    expect(layout.fits).toBe(true);
    expect(layout.height).toBeGreaterThan(minimum);
    expect(layout.letter).toBeGreaterThanOrEqual(letter - 0.5);
    expect(layout.start).toBeGreaterThanOrEqual(-1);
    expect(layout.start).toBeLessThan(48);
    expect(layout.resolution).toBeGreaterThanOrEqual(-2);
    for (const [i, side] of layout.ink.entries()) {
      expect(Math.abs((layout.overlay[i] ?? Number.NaN) - side)).toBeLessThan(1.5);
    }
    expect(layout.across && layout.down).toBe(true);
  }).toPass({ timeout: WINDOW });
}

async function selectHeading(line: Locator, field: Locator, touch: boolean) {
  if (touch) {
    // Synthetic touch events and a moving range exercise the handlers, not native long-press recognition.
    await line.evaluate((el) => {
      const node = el.firstChild as Text;
      const at = node.data.indexOf("Комплект");
      el.dispatchEvent(new Event("touchstart", { bubbles: true }));
      window.getSelection()?.setBaseAndExtent(node, at, node, at + 4);
      el.dispatchEvent(new Event("touchend", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(field).toHaveValue("Комп");
    await line.evaluate(() => {
      const sel = window.getSelection();
      if (!sel?.focusNode || sel.toString() !== "Комп") throw new Error("Lost the selection handles");
      sel.extend(sel.focusNode, sel.focusOffset + 4);
    });
  } else {
    const box = await line.boundingBox();
    if (!box) throw new Error("Missing PDF heading");
    const y = box.y + box.height / 2;
    const mouse = line.page().mouse;
    await mouse.move(box.x + 1, y);
    await mouse.down();
    await mouse.move(box.x + box.width - 1, y, { steps: 8 });
    await mouse.up();
  }
  await expect(field).toHaveValue(/Комплект/);
  await field.focus();
  await expect(line.locator("mark.q")).toContainText("Комплект");
}

async function phoneKeyboard(page: Page, height: number, top = 0) {
  // The keyboard takes part of the layout viewport. Test the actual viewport listeners as well as the
  // height variable written by React Aria. Each test has its own new page.
  await page.locator(".modal-overlay:has(> .pick-pdf)").evaluate(
    (overlay, size) => {
      const screen = window.visualViewport;
      if (!screen) throw new Error("Missing visual viewport");
      for (const [key, value] of Object.entries(size)) {
        Object.defineProperty(screen, key, { configurable: true, value });
      }
      screen.dispatchEvent(new Event("resize"));
      screen.dispatchEvent(new Event("scroll"));
      (overlay as HTMLElement).style.setProperty("--visual-viewport-height", `${size.height}px`);
    },
    { height, offsetTop: top },
  );
}

async function checkPdfFocus(field: Locator, height: number, offset = 0) {
  await expect(field).toBeFocused();
  await expect.poll(() => uncovered(field)).toBe(true);
  await expect(async () => {
    const { start, top, bottom, foot, end } = await field.evaluate((el) => {
      const bar = el.closest(".modal")?.querySelector(".modal__bar");
      const foot = el.closest(".modal")?.querySelector(".modal__foot")?.getBoundingClientRect();
      if (!bar || !foot) throw new Error("Missing window controls");
      const box = el.getBoundingClientRect();
      return {
        start: bar.getBoundingClientRect().top,
        top: box.top - bar.getBoundingClientRect().bottom,
        bottom: foot.top - box.bottom,
        foot: foot.height,
        end: foot.bottom,
      };
    });
    expect(start).toBeGreaterThanOrEqual(offset - 1);
    expect(top).toBeGreaterThanOrEqual(-1);
    expect(bottom).toBeGreaterThanOrEqual(-1);
    expect(foot).toBeGreaterThanOrEqual(44);
    expect(end).toBeLessThanOrEqual(offset + height + 1);
    const actions = await field.page().locator(".pick-pdf .modal__foot").evaluate(sourceFoot);
    expect(actions.buttons).toHaveLength(3);
    expect(actions.buttons.every((button) => button.hit && button.whole)).toBe(true);
    expect(await uncovered(field.page().locator(".pick-pdf .modal__bar > button"))).toBe(true);
  }).toPass({ timeout: WINDOW });
}

for (const lang of ["ru", "en"] as const) {
  test.describe(`source picker in ${lang}`, () => {
    if (lang === "en") test.use({ locale: "en-US", storageState: stillProfile(MOCK_APP) });

    test("the PDF and sheet keep the footer readable at every width", async ({ page, isMobile }) => {
      const ru = lang === "ru";
      const labels = ru ? ["Отмена", "Другой файл", "Добавить"] : ["Cancel", "Another file", "Add"];
      await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
      await page.getByRole("button", { name: ru ? "Все поля" : "All fields" }).click();
      await page.getByRole("button", { name: ru ? "Добавить источник" : "Add a source" }).click();
      const dialog = page.getByRole("dialog", { name: ru ? "Источник" : "Source", exact: true });
      const foot = dialog.locator(".modal__foot");
      const buttons = foot.locator(":scope > button");
      await expect(buttons).toHaveCount(1);
      await expect(buttons).toHaveAccessibleName(ru ? "Отмена" : "Cancel");
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await checkSourceFoot(foot, width, isMobile, 1);
      }
      for (const [file, preview] of [
        [/Руководство_МС-1\.pdf/, ".pdf__inner canvas"],
        [/Наблюдения_ноябрь\.xlsx/, ".sheet tbody td"],
      ] as const) {
        await dialog.getByRole("button", { name: file }).click();
        await expect(dialog.locator(preview).first()).toBeVisible({ timeout: 15_000 });
        await expect(buttons).toHaveCount(3);
        for (const [i, label] of labels.entries()) {
          await expect(buttons.nth(i)).toHaveAccessibleName(label);
          await expect(buttons.nth(i)).toHaveText(label, { useInnerText: true });
          await expect(buttons.nth(i)).toBeEnabled();
          await expect(buttons.nth(i)).toHaveCSS("border-top-width", "1px");
        }
        await page.evaluate(async () => void (await document.fonts.ready));
        for (const width of [1440, 1024, 390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          await checkSourceFoot(foot, width, isMobile, 3);
          await dialog.evaluate((el) => {
            const modal = el.closest(".modal");
            if (modal) modal.scrollTop = modal.scrollHeight;
          });
          const field = dialog.locator(".pick__quote textarea, .pick__row input");
          await expect(field).toBeInViewport({ ratio: 0.99 });
          expect(await uncovered(field)).toBe(true);
          const inputEnd = await field.evaluate((el) => el.getBoundingClientRect().bottom);
          const footTop = await foot.evaluate((el) => el.getBoundingClientRect().top);
          expect(inputEnd).toBeLessThanOrEqual(footTop + 1);
        }
        await buttons.first().press("Tab");
        await expect(buttons.nth(1)).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(buttons.last()).toBeFocused();
        await buttons.nth(1).click();
        await expect(buttons).toHaveCount(1);
      }
      await buttons.first().click();
      await expect(dialog).toBeHidden();
    });

    for (const theme of ["light", "dark"] as const) {
      test(`PDF text, selection and editing space in ${theme}`, async ({ page, isMobile }) => {
        const ru = lang === "ru";
        const dark = theme === "dark";
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.addInitScript((mode) => {
          localStorage.setItem("amemo.theme", mode);
          localStorage.removeItem("amemo.motion");
        }, theme);
        await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
        await expect(page.locator("html")).toHaveAttribute("data-move", "fade");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.getByRole("button", { name: ru ? "Все поля" : "All fields" }).click();
        const opener = page.getByRole("button", { name: ru ? "Добавить источник" : "Add a source" });
        await opener.click();
        const dialog = page.getByRole("dialog", { name: ru ? "Источник" : "Source", exact: true });
        const button = (name: string) => dialog.getByRole("button", { name, exact: true });
        await dialog.getByRole("button", { name: /Руководство_МС-1\.pdf/ }).click();
        const doc = dialog.locator(".pdf__doc");
        const go = dialog.getByRole("textbox", { name: ru ? "Перейти к странице" : "Go to page" });
        const field = dialog.getByRole("textbox", { name: ru ? "Цитата" : "Quote", exact: true });
        const heading = doc.locator('[data-page="1"] .textLayer span', { hasText: "Комплект" }).first();
        const colors = button(ru ? "Как в файле" : "Original colours");
        await expect(heading).toBeVisible({ timeout: 15_000 });
        await expect(field).toHaveAttribute(
          "placeholder",
          ru ? "Выделите текст на странице" : "Select text on the page",
        );
        if (dark) {
          await expect(colors).toBeVisible();
          const canvas = doc.locator("canvas").first();
          await expect(canvas).toHaveCSS("filter", /invert/);
          await colors.click();
          await expect(colors).toHaveAttribute("aria-pressed", "true");
          await expect(canvas).not.toHaveCSS("filter", /invert/);
          await colors.click();
        } else await expect(colors).toBeHidden();
        for (const width of isMobile ? [390, 360] : [1440, 1024]) {
          await page.setViewportSize({ width, height: 844 });
          await checkPdfRoom(dialog, width === 360 ? 390 : 430);
          await expect(go).toHaveValue("1");
          await expect(field).toBeInViewport({ ratio: 1 });
          await checkSourceFoot(dialog.locator(".modal__foot"), width, isMobile, 3);
          const controls = dialog.locator(".pdf__bar :is(button,input):visible, .modal__bar button");
          for (const control of await controls.all()) {
            expect(await uncovered(control)).toBe(true);
            if (isMobile) {
              const box = await control.boundingBox();
              expect(box?.width).toBeGreaterThanOrEqual(44);
              expect(box?.height).toBeGreaterThanOrEqual(44);
            }
          }
        }
        if (isMobile) {
          await page.evaluate(() => {
            document.documentElement.style.fontSize = "125%";
          });
          await checkPdfRoom(dialog, 300);
        }
        const top = () => field.evaluate((el) => el.getBoundingClientRect().top);
        const before = await top();
        await selectHeading(heading, field, isMobile);
        const context = button(ru ? "Контекст" : "Context");
        await expect(context).toHaveAttribute("aria-expanded", "false");
        expect(await top()).toBeCloseTo(before, 0);
        const zoom = button(ru ? "Крупнее" : "Zoom in");
        if (isMobile) await zoom.tap();
        else await zoom.press("Enter");
        await checkPdfRoom(dialog, 300, 16.5);
        await expect(heading.locator("mark.q")).toBeInViewport();
        const left = await doc.evaluate((el) => el.scrollLeft);
        await doc.press("ArrowRight");
        await expect.poll(() => doc.evaluate((el) => el.scrollLeft)).toBeGreaterThan(left);
        await button(ru ? "Уменьшить" : "Zoom out").click();
        const full = button(ru ? "На весь экран" : "Full screen");
        await full.press("Enter");
        await expect(dialog.locator(".pdf[data-full]")).toBeVisible();
        await expect(field).toBeHidden();
        await page.keyboard.press("Escape");
        await expect(full).toBeFocused();
        await expect(field).toBeVisible();
        await go.fill("2");
        await go.press("Enter");
        await expect(go).toHaveValue("2");
        await expect(doc.locator('[data-page="2"]')).toBeInViewport();
        await button(ru ? "Предыдущая страница" : "Previous page").click();
        await expect(go).toHaveValue("1");
        await button(ru ? "Следующая страница" : "Next page").click();
        await expect(go).toHaveValue("2");
        await field.focus();
        if (isMobile) {
          await phoneKeyboard(page, 390);
          await checkPdfFocus(field, 390);
        }
        const selected = await field.inputValue();
        await field.press("ControlOrMeta+End");
        await field.press("Backspace");
        await expect(field).toHaveValue(selected.slice(0, -1));
        await field.press("Tab");
        await expect(context).toBeFocused();
        await context.press("Enter");
        const prefix = dialog.getByRole("textbox", { name: ru ? "До цитаты" : "Before quote" });
        const suffix = dialog.getByRole("textbox", { name: ru ? "После цитаты" : "After quote" });
        await expect(prefix).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(prefix).toBeFocused();
        if (isMobile) await checkPdfFocus(prefix, 390);
        await prefix.press("Tab");
        await expect(suffix).toBeFocused();
        if (isMobile) await checkPdfFocus(suffix, 390);
        await button(ru ? "Добавить" : "Add").click();
        await expect(dialog).toBeHidden();
        const sources = page.getByRole("region", { name: ru ? "Источники" : "Sources", exact: true });
        await expect(sources).toContainText(ru ? "стр. файла 1" : "file page 1");
        await expect(sources.locator("q")).toHaveText(selected.slice(0, -1));
        const again = sources.getByRole("button", { name: ru ? "Добавить источник" : "Add a source" });
        await expect(again).toBeFocused();
      });

      test(`PDF fields above the keyboard after rotation in ${theme}`, async ({ page, isMobile }) => {
        test.skip(!isMobile, "the phone keeps its layout viewport under the keyboard");
        const ru = lang === "ru";
        const width = theme === "light" ? 390 : 360;
        const font = theme === "light" ? "125%" : "150%";
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.addInitScript((mode) => localStorage.setItem("amemo.theme", mode), theme);
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
        await page.getByRole("button", { name: ru ? "Все поля" : "All fields" }).click();
        const opener = page.getByRole("button", { name: ru ? "Добавить источник" : "Add a source" });
        await opener.press("Enter");
        const dialog = page.getByRole("dialog", { name: ru ? "Источник" : "Source", exact: true });
        const button = (name: string) => dialog.getByRole("button", { name, exact: true });
        await dialog.getByRole("button", { name: /Руководство_МС-1\.pdf/ }).click();
        const go = dialog.locator(".pdf__goto");
        const field = dialog.locator(".pick__quote textarea");
        const zoom = button(ru ? "Крупнее" : "Zoom in");
        const full = button(ru ? "На весь экран" : "Full screen");
        await expect(go).toBeVisible({ timeout: 15_000 });
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, font);
        await field.fill("Проверка полей с клавиатурой");
        await button(ru ? "Контекст" : "Context").press("Enter");
        const inputs = dialog.locator(".pick__edit input");
        await expect(inputs).toHaveCount(2);
        const checkInputs = async (height: number, offset: number) => {
          for (const input of [field, inputs.first(), inputs.last(), go]) {
            await input.focus();
            await checkPdfFocus(input, height, offset);
          }
        };
        await phoneKeyboard(page, 275, 32);
        await checkInputs(275, 32);
        await field.focus();
        await page.setViewportSize({ width: 844, height: width });
        await phoneKeyboard(page, 220, 48);
        await checkPdfFocus(field, 220, 48);
        await checkInputs(220, 48);
        await zoom.focus();
        await expect.poll(() => uncovered(zoom)).toBe(true);
        await zoom.tap();
        await checkInputs(220, 48);
        await full.focus();
        await expect.poll(() => uncovered(full)).toBe(true);
        await full.tap();
        const screen = dialog.locator(".pdf[data-full]");
        await go.focus();
        const checkFull = async (height: number, offset: number) => {
          await expect(go).toBeFocused();
          await expect(async () => {
            const box = await screen.boundingBox();
            expect(box?.y).toBeCloseTo(offset, 0);
            expect(box?.height).toBeCloseTo(height, 0);
            const controls = screen.locator(".pdf__bar :is(input,button):enabled:visible");
            for (const control of await controls.all()) expect(await uncovered(control)).toBe(true);
          }).toPass({ timeout: WINDOW });
        };
        await checkFull(220, 48);
        await button(ru ? "Уменьшить" : "Zoom out").tap();
        await go.focus();
        await checkFull(220, 48);
        await phoneKeyboard(page, width);
        await checkFull(width, 0);
        await page.keyboard.press("Escape");
        await expect(screen).toBeHidden();
        await checkInputs(width, 0);
        await page.setViewportSize({ width, height: 844 });
        await phoneKeyboard(page, 844);
        await checkInputs(844, 0);
        await button(ru ? "Отмена" : "Cancel").tap();
        await expect(opener).toBeFocused();
      });
    }
  });
}

/** Check the glyphs under this particular line as well as the two rectangles of the sheet. */
async function lineOnPaper(line: Locator) {
  await expect(line).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      line.evaluate((el) => {
        const canvas = el.closest(".pdf__sheet")?.querySelector("canvas");
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return false;
        const box = canvas.getBoundingClientRect();
        const text = el.getBoundingClientRect();
        const x = canvas.width / box.width;
        const y = canvas.height / box.height;
        const ink = ctx.getImageData(
          (text.left - box.left) * x,
          (text.top - box.top) * y,
          text.width * x,
          text.height * y,
        );
        return ink.data.some((value, i) => i % 4 === 0 && value < 160);
      }),
    )
    .toBe(true);
}

for (const lang of ["ru", "en"]) {
  test(`mixed PDF, repeated columns and a raster page in ${lang}`, async ({ page, isMobile }) => {
    test.setTimeout(60_000);
    const ru = lang === "ru";
    const width = isMobile ? 360 : 1024;
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: ru ? "light" : "dark", reducedMotion: "reduce" });
    // The sample starts in Russian and serves uploaded bytes back to pdf.js from memory.
    await page.goto(`./new?kind=fact&show=sample${ru ? "" : "&settings=general"}`);
    if (!ru) {
      await chooseValue(page, selectButton(page.locator(".setwin"), "Язык"), "en");
      await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
      await closeSettings(page);
    }
    await page.getByRole("button", { name: ru ? "Все поля" : "All fields" }).click();
    const opener = page.getByRole("button", { name: ru ? "Добавить источник" : "Add a source" });
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: ru ? "Источник" : "Source", exact: true });
    const button = (name: string) => dialog.getByRole("button", { name, exact: true });
    const doc = dialog.locator(".pdf__doc");
    const go = dialog.locator(".pdf__goto");
    const field = dialog.locator(".pick__quote textarea");
    const sheet = (n: number) => doc.locator(`[data-page="${n}"]`);
    const jump = async (n: number) => {
      await go.fill(String(n));
      await go.press("Enter");
    };
    const upload = async (year: number, pages: number) => {
      const name = fileName(year);
      await dialog.locator('input[type="file"]').setInputFiles({
        name,
        mimeType: "application/pdf",
        buffer: pickerPdf(pages),
      });
      await pickerReady(page, 1);
      const title = button(name);
      if (isMobile) await title.tap();
      else await title.press("Space");
      const full = dialog.locator(".pick__name");
      await expect(full).toHaveText(name);
      await expect(full).toBeInViewport({ ratio: 1 });
      expect(await full.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await uncovered(dialog.locator(".modal__bar > button"))).toBe(true);
      const foot = await dialog.locator(".modal__foot").evaluate(sourceFoot);
      expect(foot.buttons.every((b) => b.whole && b.hit)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(title).toBeFocused();
      await expect(full).toBeHidden();
      await expect(field).toHaveValue("");
      await lineOnPaper(sheet(1).getByText("Observation sheet 1", { exact: true }));
    };
    await upload(2025, 1000);
    if (isMobile) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "125%";
      });
    }
    await expect(sheet(120).locator("canvas")).toHaveCount(0);
    await jump(120);
    await pickerReady(page, 120);
    await expect(sheet(1).locator("canvas")).toHaveCount(0);
    const columns = sheet(120).locator(".textLayer span", { hasText: repeated });
    await expect(columns).toHaveCount(2);
    await lineOnPaper(columns.first());
    await button(ru ? "Следующая страница" : "Next page").click();
    await pickerReady(page, 121);
    await lineOnPaper(sheet(121).getByText("Observation sheet 121", { exact: true }));
    await button(ru ? "Предыдущая страница" : "Previous page").click();
    await pickerReady(page, 120);
    await doc.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await lineOnPaper(columns.last());
    await columns.last().evaluate((el) => {
      el.dispatchEvent(new Event("touchstart", { bubbles: true }));
      window.getSelection()?.selectAllChildren(el);
      el.dispatchEvent(new Event("touchend", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(field).toHaveValue(repeated);
    await field.focus();
    await pickerReady(page, 120, repeated);
    await expect(columns.first().locator("mark.q")).toHaveCount(0);
    const edited = repeated.slice(0, -1);
    await field.fill(edited);
    await pickerReady(page, 120, edited);
    await button(ru ? "Крупнее" : "Zoom in").click();
    await pickerReady(page, 120, edited, 1.5);
    await lineOnPaper(columns.last().locator("mark.q"));
    // A scroll to an unmeasured row from the right, with a different sheet still carrying the quote.
    await sheet(1000).evaluate((el) => {
      const doc = el.closest(".pdf__doc");
      if (doc) doc.scrollTop = (el as HTMLElement).offsetTop - 8;
    });
    await expect(go).toHaveValue("1000");
    await expect(doc).toHaveAttribute("aria-busy", "false");
    expect(await go.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await uncovered(go)).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await lineOnPaper(sheet(1000).getByText("Observation sheet 1000", { exact: true }));
    await expect(sheet(120).locator("canvas, .textLayer")).toHaveCount(0);
    expect(await doc.locator("canvas").count()).toBeLessThan(40);
    for (const invalid of [0, 1001]) {
      await jump(invalid);
      await expect(go).toHaveValue("1000");
    }
    await expect(button(ru ? "Следующая страница" : "Next page")).toBeDisabled();
    await jump(120);
    await pickerReady(page, 120, edited, 1.5);
    await lineOnPaper(columns.last().locator("mark.q"));
    await expect(columns.first().locator("mark.q")).toHaveCount(0);
    await field.fill("Observation sheet 120");
    await button(ru ? "Уменьшить" : "Zoom out").click();
    await pickerReady(page, 120, "Observation sheet 120");
    await lineOnPaper(sheet(120).locator("mark.q"));
    await field.clear();
    await jump(1000);
    await pickerReady(page, 1000);
    await jump(3);
    await pickerReady(page, 3);
    await expect(sheet(3).locator(".textLayer span")).toHaveCount(0);
    await expect(field).not.toHaveAttribute("placeholder");
    const scan = sheet(3).locator("canvas");
    await expect(scan).toBeInViewport();
    expect(
      await scan.evaluate((canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) return false;
        const image = canvas.getContext("2d")?.getImageData(canvas.width / 2, 0, 1, canvas.height);
        return image?.data.some((value, i) => i % 4 === 0 && value < 100);
      }),
    ).toBe(true);
    await field.fill("Handwritten survey note");
    await button(ru ? "Другой файл" : "Another file").click();
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await upload(2026, 3);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  });
}

test("длинное имя и PDF без текста: лист целиком, цитата вручную и возврат фокуса", async ({ page }) => {
  // The walkthrough mock keeps uploaded bytes in memory and serves them back to pdf.js.
  await page.setViewportSize({ width: 360, height: 844 });
  await page.goto("./new?kind=fact&show=sample");
  await page.getByRole("button", { name: "Все поля" }).click();
  const opener = page.getByRole("button", { name: "Добавить источник" });
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Источник", exact: true });
  const name = `Скан_${"наблюдений_за_ветром_".repeat(4)}2025.pdf`;
  let blank = "%PDF-1.4\n";
  const offsets = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<<>>>>",
  ].map((object, i) => {
    const offset = String(blank.length).padStart(10, "0");
    blank += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const xref = blank.length;
  blank += `xref\n0 4\n0000000000 65535 f \n${offsets.join("")}`;
  blank += `trailer\n<</Size 4/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  await dialog.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(blank),
  });
  const doc = dialog.locator(".pdf__doc");
  await expect(doc.locator("canvas")).toBeVisible({ timeout: 15_000 });
  await expect(doc).toHaveAttribute("aria-busy", "false");
  await expect(doc.locator(".textLayer span")).toHaveCount(0);
  const heading = dialog.getByRole("heading", { name, exact: true });
  const close = dialog.getByRole("button", { name: "Закрыть", exact: true });
  const field = dialog.getByRole("textbox", { name: "Цитата", exact: true });
  await expect(field).not.toHaveAttribute("placeholder");
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(heading).toBeVisible();
    expect(await uncovered(close)).toBe(true);
    await expect.poll(() => doc.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(field).toBeInViewport({ ratio: 1 });
  }
  const go = dialog.getByRole("textbox", { name: "Перейти к странице" });
  await go.fill("9999");
  await go.press("Enter");
  await expect(go).toHaveValue("1");
  await field.fill("Строка со скана");
  await expect(field).toHaveValue("Строка со скана");
  await expect(dialog.getByText("Цитаты нет")).toHaveCount(0);
  await close.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("запись по шаблону пакета с источником-таблицей", async ({ page, isMobile }) => {
  test.skip(isMobile, "протяжка по ячейкам — мышью");
  await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=sensor_reading`);
  await page.getByRole("textbox", { name: "Название" }).fill("Влажность 7 ноября: 87 %");
  await page.getByRole("textbox", { name: "Влажность" }).fill("87");
  await page.getByLabel("Когда").fill("2026-11-07");
  await page.getByRole("button", { name: "Все поля" }).click();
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
  await ready(page).click();
  await page.waitForURL(/\/atom\//);
  await page.goto("./records");
  // записи без папки стоят и в дереве слева — ищем в списке рабочей области
  await expect(page.getByRole("main").getByRole("link", { name: /Влажность 7 ноября: 87 %/ })).toBeVisible();
});

test("в выборе источника прокрутка PDF не уносит выделение и его страницу", async ({ page }) => {
  await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
  await page.getByRole("button", { name: "Все поля" }).click();
  await page.getByRole("button", { name: "Добавить источник" }).click();
  const dlg = page.getByRole("dialog", { name: "Источник" });
  await dlg.getByRole("button", { name: /Руководство_МС-1.pdf/ }).click();
  const go = dlg.getByRole("textbox", { name: "Перейти к странице" });
  await expect(go).toHaveValue("1");
  const quote = dlg.getByRole("textbox", { name: "Цитата", exact: true });
  await quote.fill("В комплекте есть вторая опора");
  await expect(dlg.getByText("Цитаты нет")).toBeVisible({ timeout: 15_000 });
  const line = dlg.locator('[data-page="1"] .textLayer span', { hasText: "Комплект" }).first();
  await line.evaluate((el) => {
    window.getSelection()?.selectAllChildren(el);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await expect(quote).toHaveValue(/Комплект/);
  await expect(dlg.getByText("Цитаты нет")).toHaveCount(0);
  const mark = line.locator("mark.q");
  await expect(mark).toBeAttached();
  const first = await mark.evaluateHandle((el) => el);
  await dlg.locator(".pdf__doc").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(go).toHaveValue("2");
  await expect(dlg.locator('[data-page="2"] .textLayer span').first()).toBeAttached();
  expect(await first.evaluate((el) => el.isConnected)).toBe(true);
  await expect(dlg.getByText("Цитаты нет")).toHaveCount(0);
  await expect(quote).toHaveValue(/Комплект/);
  await dlg.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(page.getByRole("region", { name: "Источники" })).toContainText("стр. файла 1");
});

test("неверная цитата — замечание уровня 2 у источника и «Взять это»", async ({ page }) => {
  await page.goto(`./new?about=${encodeURIComponent(E3)}&kind=fact`);
  await page.getByRole("textbox", { name: "Название" }).fill("Погрешность В-2 — 2 %");
  await page.getByRole("button", { name: "Все поля" }).click();
  await page.getByRole("button", { name: "Добавить источник" }).click();
  const dlg = page.getByRole("dialog", { name: "Источник" });
  await dlg.getByRole("button", { name: /Руководство_МС-1.pdf/ }).click();
  await dlg.getByRole("textbox", { name: /Цитата/ }).fill("Погрешность ±2 % во всём диапазоне");
  await dlg.getByRole("button", { name: "Добавить", exact: true }).click();
  await ready(page).click();
  // the text goes out when the time to undo is over; a refused new one comes back open, with the words at its source
  const sources = page.getByRole("region", { name: "Источники" });
  const alert = sources.getByRole("alert").filter({ hasText: "Цитаты на странице нет" });
  await expect(alert).toBeVisible({ timeout: 2 * WINDOW });
  await alert.getByRole("button", { name: "Взять это" }).click();
  await expect(sources).toContainText("Погрешность ±2 % в диапазоне");
});

/** The save of a kind that carries these words. */
const kindSaved = (page: Page, words: string) =>
  page.waitForResponse((r) => r.request().method() === "PUT" && !!r.request().postData()?.includes(words));

test("свой вид со страницы в настройках — сразу в /new", async ({ page }) => {
  const place = await openPlace(page, "kinds");
  await place.getByRole("button", { name: "Новый вид", exact: true }).click();
  const name = place.getByRole("textbox", { name: "Название", exact: true });
  await expect(name).toBeFocused();
  await name.fill("Обход площадки");
  await place.getByRole("button", { name: "Свойство", exact: true }).click();
  await page.keyboard.type("Что нашли");
  const saved = kindSaved(page, "Что нашли");
  await page.keyboard.press("Enter");
  await saved;
  await page.goto("./new?kind=obkhod_ploshchadki");
  await expect(page.getByRole("button", { name: /Вид: Обход площадки/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Что нашли" })).toBeVisible();
});

test("другая папка сохраняется, даже если сразу обновить страницу; «Отменить» возвращает прежнюю", async ({
  page,
}) => {
  const move = async (from: string, to: string) => {
    await page.goto(`./atom/${N1}`);
    const details = await openDetails(page);
    await details.getByRole("button", { name: from }).click();
    const done = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/folder"));
    await page.getByRole("treegrid").getByRole("row", { name: to, exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Перенести", exact: true }).click();
    await expect(page.getByText(`Перенесено в «${to}»`, { exact: true })).toBeVisible();
    await done;
  };
  const inArchive = () => page.getByRole("main").getByRole("link", { name: /Проверить крепление мачты/ });
  await move("Без папки", "Архив");
  // не ждём окна отмены: перенос уже у службы
  await page.goto(`./records?folder=${encodeURIComponent("Архив")}`);
  await expect(inArchive()).toBeVisible();
  await move("Архив", "Основной");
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
  await page.getByRole("button", { name: "Все поля" }).click();
  await page.getByRole("button", { name: "Добавить источник" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "Обход_ноябрь.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Обход\nвсё в порядке"),
  });
  await expect(page.getByRole("heading", { name: "Обход_ноябрь.md" })).toBeVisible();
});

test("страница вида на низком экране: до последнего свойства и до текста можно дойти", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "высота окна задаётся явно");
  await page.setViewportSize({ width: 1280, height: 520 });
  const place = await openPlace(page, "atoms/kinds/new");
  const name = place.getByRole("textbox", { name: "Название", exact: true });
  await name.fill("Длинный обход");
  const props = ["Что нашли", "Где", "Кто смотрел", "Что сделали"];
  for (const prop of props) {
    await place.getByRole("button", { name: "Свойство", exact: true }).click();
    // the kind is saved meanwhile: the cursor stays in the new line
    await page.keyboard.type(prop);
  }
  await place.getByRole("textbox", { name: "Текст новой записи" }).click();
  await page.keyboard.type("Начало обхода:");
  const saved = kindSaved(page, "Начало обхода:");
  await name.click();
  type Saved = { form: { label: { ru?: string } }[]; start?: { ru?: string } };
  const kind = (await (await saved).json()) as Saved;
  expect(kind.form.map((x) => x.label.ru)).toEqual(props);
  expect(kind.start?.ru).toBe("Начало обхода:");
});

test("подсказки в тексте: @ — вид из настроек в «О чём», [[ — запись; ссылки уходят связями", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "набор с клавиатуры — на компьютере");
  // @ marks the kind chosen in Settings (a person by default), as in the quick capture; here a device (artifact)
  await page.addInitScript(() => localStorage.setItem("amemo.capture.mention-kind", "artifact"));
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Название" }).fill("Заметка со ссылками");
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await body.click();
  // @ — атомы этого вида: подсказка видна сразу и сужается по набранному
  await page.keyboard.type("Смотри @Датчик вл");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option", { name: /Датчик влажности В-2/ })).toBeVisible();
  await list.getByRole("option", { name: /Датчик влажности В-2/ }).click();
  await expect(body).toContainText("[[Датчик влажности В-2]]");
  await expect(page.locator(".facts__row").filter({ hasText: "О чём" })).toContainText(
    "Датчик влажности В-2",
  );
  const about = page.locator(".refs[data-about]");
  await expect(about.locator(".pill__t")).toHaveText("Датчик влажности В-2");
  const gaps = await about.evaluate((field) => {
    const chip = field.querySelector(".pill");
    const text = field.querySelector(".pill__t");
    if (!text || !chip || !field.parentElement) throw new Error("Missing about row");
    const before = text.textContent;
    text.textContent = "широкое название ".repeat(20);
    const space = [field.parentElement.clientWidth - field.clientWidth, field.clientWidth - chip.clientWidth];
    text.textContent = before;
    return space;
  });
  expect(Math.max(...gaps)).toBeLessThan(12);
  await expect(about.locator(".pill button")).toBeVisible();
  // [[ — записи базы
  await page.keyboard.type(" и [[Погрешность влаж");
  await expect(list.getByRole("option", { name: /Погрешность влажности В-2/ })).toBeVisible();
  // щелчок, а не Enter: CodeMirror не принимает клавиши первые 75 мс после открытия списка
  await list.getByRole("option", { name: /Погрешность влажности В-2/ }).click();
  // разметка [[ ]] вне строки с курсором скрыта живым просмотром — сверяем подпись
  await expect(body).toContainText("Погрешность влажности В-2: ±2 %");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/v1/submit") && r.method() === "POST");
  await ready(page).click();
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
    await page.getByRole("textbox", { name: "Название" }).fill(twin);
    await ready(page).click();
    await page.waitForURL(/\/atom\//);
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
  await page.getByRole("textbox", { name: "Название" }).fill("Ссылка на второго");
  const body = page.getByRole("textbox", { name: "Текст записи" });
  await body.click();
  await page.keyboard.type("См. [[Двойник у ма");
  const options = page.getByRole("listbox").getByRole("option", { name: twin });
  await expect(options).toHaveCount(2);
  await options.nth(1).click();
  // the draft lies in this browser; reopened, it keeps the record picked, not the first of that name
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Название" })).toHaveValue("Ссылка на второго");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/v1/submit") && r.method() === "POST");
  await ready(page).click();
  const links = ((await sent).postDataJSON() as { links: { dst: string; rel: string }[] }).links;
  expect(links.filter((l) => l.rel === "see_also").map((l) => l.dst)).toEqual([twins[1]]);
});
