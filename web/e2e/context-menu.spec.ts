import { expect, type Locator, test } from "@playwright/test";
import { openSearch } from "./find";

// dispatchEvent returns false only when a handler cancels the browser's default menu.
function allowsNativeMenu(target: Locator, point?: { x: number; y: number }) {
  return target.evaluate((el, point) => {
    const box = el.getBoundingClientRect();
    return el.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: point?.x ?? box.left + 2,
        clientY: point?.y ?? box.top + 2,
      }),
    );
  }, point);
}

test("record menus share the size of folder menus and omit tabs on a phone", async ({ page }) => {
  await page.goto("./records");
  await page.locator(".record-list .rowgrid__open").first().press("Shift+F10");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Скопировать ссылку" })).toBeVisible();
  await expect(page.locator(".stepmenu")).toHaveCSS("width", "272px");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator(".record-list .rowgrid__open").first().press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Скопировать ссылку" })).toHaveCSS("min-height", "44px");
  await expect(menu.getByRole("menuitem", { name: "Открыть в новой вкладке" })).toHaveCount(0);
});

for (const desktopShell of [true, false]) {
  test(`context menus in the ${desktopShell ? "desktop shell" : "web browser"}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "desktop mouse interaction");
    if (desktopShell) {
      await page.addInitScript(() => {
        Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
      });
    }
    await page.goto("./?view=map");
    const canvas = page.locator(".memory-map__canvas canvas").first();
    await expect(canvas).toBeVisible();
    const bar = page.getByRole("banner");
    const [canvasMenu] = await Promise.all([
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            window.addEventListener("contextmenu", (event) => resolve(!event.defaultPrevented), {
              once: true,
            });
          }),
      ),
      canvas.click({ button: "right", position: { x: 8, y: 8 } }),
    ]);
    expect(canvasMenu).toBe(!desktopShell);
    expect(await allowsNativeMenu(bar)).toBe(!desktopShell);
    expect(await allowsNativeMenu(await openSearch(page))).toBe(true);

    await page.goto("./records");
    const heading = page.getByRole("heading", { name: "Все записи", level: 1 });
    const point = await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = el.firstChild;
      const selection = window.getSelection();
      if (!text || !selection) throw new Error("Cannot select the heading");
      range.setEnd(text, 3);
      selection.removeAllRanges();
      selection.addRange(range);
      const box = range.getBoundingClientRect();
      return { x: box.right - 2, y: box.top + box.height / 2 };
    });
    expect(await allowsNativeMenu(heading, point)).toBe(true);
    expect(await allowsNativeMenu(heading, { x: point.x + 12, y: point.y })).toBe(!desktopShell);
    expect(await allowsNativeMenu(bar)).toBe(!desktopShell);
    await heading.evaluate((el) => {
      window.getSelection()?.removeAllRanges();
      el.setAttribute("contenteditable", "true");
    });
    expect(await allowsNativeMenu(heading)).toBe(true);

    const tree = page.getByRole("navigation", { name: "Разделы" });
    await tree.getByRole("link", { name: "Архив 1", exact: true }).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Открыть в новой вкладке" })).toBeVisible();
    await page.keyboard.press("Escape");
    await tree
      .getByRole("link", { name: "Проверить крепление мачты после ветра" })
      .click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Перенести в папку" })).toBeVisible();

    await page.goto("./new");
    expect(await allowsNativeMenu(page.getByRole("textbox", { name: "Название" }))).toBe(true);
    expect(await allowsNativeMenu(page.locator(".cm-editor").first())).toBe(true);
    await page.getByRole("textbox", { name: "Текст записи" }).click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Оформление" })).toBeVisible();
  });
}
