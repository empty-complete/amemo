import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openSampleCrystal } from "./sample-crystal";

// The whole tree is in sight: a list that scrolls between the press and the first move gives the browser another row
// to drag, the one that came under the pressed point.
test.use({ viewport: { width: 1280, height: 1400 } });

test("перенос ветки мышью и с клавиатуры сохраняет ссылки и раскрытие после перезагрузки", async ({
  page,
}) => {
  await page.goto("./records");
  const crystal = await openSampleCrystal(page);
  const nav = page.getByRole("navigation", { name: "Разделы" });
  const row = (name: string) => nav.getByRole("link", { name: new RegExp(`^${name} \\d+$`) });
  const expand = (name: string) => nav.getByRole("button", { name: `Раскрыть «${name}»`, exact: true });
  const collapse = (name: string) => nav.getByRole("button", { name: `Свернуть «${name}»`, exact: true });
  await expect(row("Ресурсы")).toBeVisible();
  const headers = { origin: new URL(page.url()).origin };
  const base = "/api/v1";
  const listing = await page.request.get(`${base}/records?limit=1&target=atom&crystal=${crystal}`);
  expect(listing.ok()).toBe(true);
  const [record] = (await listing.json()).items as { ref: string; label: string; folder: string | null }[];
  if (!record) throw new Error("нет записи в образце");
  const recordUrl = `${base}/records/${record.ref}`;
  const setRecordFolder = (folder: string | null) =>
    page.request.patch(`${recordUrl}/folder`, { headers, data: { folder } });
  const source = "Ресурсы/Астралит";
  const placed = await setRecordFolder(`${source}/Листы`);
  expect(placed.ok()).toBe(true);
  const readFolder = async () => (await (await page.request.get(recordUrl)).json()).folder as string;
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/api/v1/folders/")) requests.push(r.postDataJSON().path);
  });
  try {
    const duplicate = "Проекты/Астралит";
    expect((await page.request.post(`${base}/folders`, { headers, data: { path: duplicate } })).ok()).toBe(
      true,
    );
    await page.goto(`./records?folder=${encodeURIComponent(`${source}/Листы`)}`);
    await expand("Ресурсы").click();
    await expand("Астралит").click();
    await expand("Листы").click();
    // the row of this very record: another record may bear the same label (two editions of one work, card-editions)
    const link = nav
      .locator(`li[data-ref="${record.ref}"]`)
      .getByRole("link", { name: record.label, exact: true });
    const href = await link.getAttribute("href");
    // Dropping on a descendant must leave the entire subtree and its record where they were.
    await row("Астралит").dragTo(row("Листы"));
    expect(await readFolder()).toBe(`${source}/Листы`);
    await row("Астралит").dragTo(row("Проекты"));
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("alert")).toContainText("уже есть");
    await expect(dialog.getByRole("textbox", { name: "Имя папки" })).toBeFocused();
    const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(audit.violations.map((v) => v.id)).toEqual([]);
    expect(requests).toEqual([]);
    await page.keyboard.press("Escape");
    expect(await readFolder()).toBe(`${source}/Листы`);
    await row("Астралит").dragTo(row("Архив"));
    await expect.poll(readFolder).toBe("Архив/Астралит/Листы");
    await expect.poll(() => new URL(page.url()).searchParams.get("folder")).toBe("Архив/Астралит/Листы");
    await expect(collapse("Астралит")).toHaveAttribute("aria-expanded", "true");
    await expect(link).toHaveAttribute("href", href as string);
    await row("Астралит").dragTo(nav.getByText("Верхний уровень", { exact: true }));
    await expect.poll(readFolder).toBe("Астралит/Листы");

    await row("Астралит").focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu");
    await menu.press("End");
    await menu.press("ArrowUp");
    await expect(page.getByRole("menuitem", { name: "Перенести…" })).toBeFocused();
    await page.keyboard.press("Enter");
    // the app's select (ui/Select.tsx): Enter opens the list, Home goes to its first entry, Enter picks
    const destination = dialog.getByRole("button", { name: /Куда перенести$/ });
    await destination.press("Enter");
    const list = page.getByRole("listbox");
    await list.waitFor();
    await page.keyboard.press("Home");
    const index = (await list.locator(".crymenu__name").allTextContents()).indexOf("Ресурсы");
    expect(index).toBeGreaterThan(0);
    for (let i = 0; i < index; ++i) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(destination).toContainText("Ресурсы");
    await expect(destination).toBeFocused();
    // the name, «Отмена», «Перенести»
    for (let i = 0; i < 3; ++i) await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(readFolder).toBe(`${source}/Листы`);
    await row("Астралит").press("Shift+F10");
    await page.getByRole("menuitem", { name: "Перенести…" }).press("Enter");
    // a key pressed in the very moment the window opens can be lost: pressed again until the list is there
    const again = dialog.getByRole("button", { name: /Куда перенести$/ });
    await expect(async () => {
      if (!(await page.getByRole("listbox").isVisible())) await again.press("Enter", { timeout: 1000 });
      await expect(page.getByRole("listbox")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Перенести", exact: true }).press("Enter");
    await expect.poll(readFolder).toBe("Астралит/Листы");
    expect(requests).toEqual(["Архив/Астралит", "Астралит", source, "Астралит"]);
    await page.reload();
    await expect(collapse("Астралит")).toHaveAttribute("aria-expanded", "true");
    await expect(collapse("Листы")).toHaveAttribute("aria-expanded", "true");
    await expect(link).toHaveAttribute("href", href as string);
    // A second client can create a namesake after this tree has loaded.
    const lateDuplicate = "Области/Астралит";
    expect(
      (await page.request.post(`${base}/folders`, { headers, data: { path: lateDuplicate } })).ok(),
    ).toBe(true);
    const conflict = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/api/v1/folders/"),
    );
    await row("Астралит").dragTo(row("Области"));
    expect((await conflict).status()).toBe(409);
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await readFolder()).toBe("Астралит/Листы");
    await page.keyboard.press("Escape");
    await expect(row("Астралит")).toBeFocused();
    await link.click();
    await expect(page.getByRole("heading", { name: record.label, exact: true }).first()).toBeVisible();
  } finally {
    expect((await setRecordFolder(record.folder)).ok()).toBe(true);
    for (const path of [source, "Архив/Астралит", "Астралит", "Проекты/Астралит", "Области/Астралит"]) {
      for (const suffix of ["/Листы", ""]) {
        const deleted = await page.request.delete(`${base}/folders/${encodeURIComponent(path + suffix)}`, {
          headers,
        });
        expect([200, 204, 404]).toContain(deleted.status());
      }
    }
  }
});
