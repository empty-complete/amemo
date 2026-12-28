import { expect, test } from "@playwright/test";
import { openSearch, searchButton, searchField } from "./find";

for (const width of [375, 412]) {
  test(`Search and Write both fit and work at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto("./?view=map");
    const write = page.getByRole("banner").getByRole("button", { name: "Запомнить" });
    await expect(searchButton(page)).toBeInViewport({ ratio: 1 });
    await expect(write).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth)),
    ).toBeLessThanOrEqual(width);
    const search = await openSearch(page);
    await search.fill("мысль");
    await page.getByRole("dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(searchButton(page)).toBeFocused();
    await write.click();
    await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(write).toBeFocused();
  });
}

test("the first note opens in compact capture from an empty memory map", async ({ page }) => {
  await page.goto("./?project=empty");
  const firstNote = page.getByRole("button", { name: "Записать заметку", exact: true });
  await firstNote.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("textbox")).toBeFocused();
  await expect(sheet.getByRole("textbox")).toHaveCount(1);
  await expect(page).toHaveURL(/\/ui\/\?project=empty$/);
  await page.keyboard.press("Escape");
  await expect(firstNote).toBeFocused();
});

test("Write opens one focused field over the graph and restores the button on Escape", async ({ page }) => {
  await page.goto("./?view=map");
  const write = page.getByRole("banner").getByRole("button", { name: "Запомнить", exact: true });
  await expect(write).toBeInViewport({ ratio: 1 });
  const url = page.url();
  await write.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("textbox")).toBeFocused();
  await expect(sheet.getByRole("textbox")).toHaveCount(1);
  await expect(page).toHaveURL(url);
  const bounds = await sheet.boundingBox();
  expect(bounds?.width).toBeLessThanOrEqual(600);
  await sheet.getByRole("textbox").fill("Мысль для проверки");
  await sheet.getByRole("button", { name: "Запомнить" }).click({ trial: true });
  await page.screenshot({
    path: test.info().outputPath("quick-entry.png"),
    animations: "disabled",
    scale: "css",
  });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(write).toBeFocused();
});

test("Ctrl+N opens over the graph and the return key follows the keyboard", async ({ page, isMobile }) => {
  await page.goto("./?view=map");
  const graph = page.getByRole("application").first();
  await graph.focus();
  await page.keyboard.press("Control+n");
  const field = page.getByRole("dialog").getByRole("textbox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText("Первая мысль");
  await expect(field).toHaveAttribute("enterkeyhint", isMobile ? "enter" : "send");
  await page.keyboard.press(isMobile ? "Enter" : "Shift+Enter");
  await page.keyboard.insertText("Вторая строка");
  await expect(field).toHaveValue("Первая мысль\nВторая строка");
  const sent = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith("/api/v1/submit"));
  if (isMobile) await page.getByRole("dialog").getByRole("button", { name: "Запомнить" }).click();
  else await page.keyboard.press("Enter");
  expect((await sent).postDataJSON().proposals[0].payload.body.ru).toBe("Первая мысль\nВторая строка");
  await expect(field).toHaveCount(0);
  await expect(graph).toBeFocused();
});

test("physical Cmd+N on a Russian layout closes the search; its field is edited as any other", async ({
  page,
}) => {
  await page.goto("./changes");
  const search = await openSearch(page);
  await search.pressSequentially("nn");
  await search.press("Control+a");
  await search.press("n");
  await expect(search).toHaveValue("n");
  for (const flags of [
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
    { shiftKey: true },
    { altKey: true },
    { ctrlKey: true },
  ]) {
    await search.dispatchEvent("keydown", { key: "т", code: "KeyN", metaKey: true, ...flags });
    await expect(page.getByRole("dialog").getByRole("textbox")).toHaveCount(0);
    await expect(search).toHaveValue("n");
  }
  await search.dispatchEvent("keydown", { key: "т", code: "KeyN", metaKey: true });
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
  await expect(search).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(searchButton(page)).toBeFocused();
  await expect(page).toHaveURL(/\/changes$/);
});

test("Ctrl+N in the full editor leaves its draft and route intact", async ({ page }) => {
  await page.goto("./new");
  const title = page.getByRole("textbox", { name: "Заголовок" });
  await title.fill("Отдельная заметка");
  const editor = page.getByRole("textbox", { name: "Текст записи" });
  await editor.focus();
  await page.keyboard.press("Control+n");
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(title).toHaveValue("Отдельная заметка");
  await expect(page).toHaveURL(/\/new$/);
});

test("the search opens the full editor by its name and does not come over the quick capture", async ({
  page,
}) => {
  await page.goto("./changes");
  await (await openSearch(page)).press("Control+n");
  const capture = page.getByRole("dialog").getByRole("textbox");
  await expect(capture).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(capture).toBeFocused();
  await expect(searchField(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(capture).toHaveCount(0);
  await (await openSearch(page)).fill("Новая запись");
  await page.getByRole("option", { name: /^Новая запись/ }).click();
  await expect(page.getByRole("textbox", { name: "Заголовок" })).toBeVisible();
  await expect(page).toHaveURL(/\/new/);
});
