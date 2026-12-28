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
  const row = (name: string) => nav.getByRole("link", { name: new RegExp(`^${name}( \\d+)?$`) });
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
  const crystalName: string = (await (await page.request.get(recordUrl)).json()).crystal.name;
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
    const refusal = page.getByRole("alert").filter({ hasText: "Папка «Астралит» там уже есть" });
    await expect(refusal).toBeVisible();
    await refusal.getByRole("button", { name: "Закрыть" }).click();
    expect(requests).toEqual([]);
    expect(await readFolder()).toBe(`${source}/Листы`);
    await row("Астралит").dragTo(row("Архив"));
    await expect.poll(readFolder).toBe("Архив/Астралит/Листы");
    await expect.poll(() => new URL(page.url()).searchParams.get("folder")).toBe("Архив/Астралит/Листы");
    await expect(collapse("Астралит")).toHaveAttribute("aria-expanded", "true");
    await expect(link).toHaveAttribute("href", href as string);
    await expect(row("Астралит")).toBeFocused();
    // out of its folder: onto the row of its crystal, or onto the heading when there is only one
    const branch = nav.locator(".crystal-branch > .folder-row").filter({
      has: page.locator(`a[href*="${crystal}"]`),
    });
    await row("Астралит").dragTo((await branch.count()) ? branch : nav.locator(".library__head"));
    await expect.poll(readFolder).toBe("Астралит/Листы");
    await expect(row("Астралит")).toBeFocused();

    // The same from the keyboard. Space chooses and Enter moves.
    const menu = page.getByRole("menu");
    const move = async (to: string) => {
      await row("Астралит").press("Shift+F10");
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      await menu.getByRole("menuitem", { name: "Перенести", exact: true }).press("Enter");
      const tree = page.getByRole("treegrid", { name: "Куда" });
      const target = tree.getByRole("row", { name: to, exact: true });
      await target.press("Space");
      await expect(target).toHaveAttribute("aria-selected", "true");
      await target.press("Enter");
      await expect(tree).toHaveCount(0);
    };
    await move("Ресурсы");
    await expect.poll(readFolder).toBe(`${source}/Листы`);
    await expect(row("Астралит")).toBeFocused();
    await move(crystalName);
    await expect.poll(readFolder).toBe("Астралит/Листы");
    expect(requests).toEqual(["Архив/Астралит", "Астралит", source, "Астралит"]);
    await page.reload();
    await expect(collapse("Астралит")).toHaveAttribute("aria-expanded", "true");
    await expect(collapse("Листы")).toHaveAttribute("aria-expanded", "true");
    await expect(link).toHaveAttribute("href", href as string);
    // A second client can create a namesake after this tree has loaded. The live event would have the tree read again
    // before the drop, and then the page refuses by itself: that answer waits until the service has refused.
    const lateDuplicate = "Области/Астралит";
    let refused = () => {};
    const held = new Promise<void>((done) => {
      refused = done;
    });
    await page.route(/\/api\/v1\/folders\?/, async (route) => {
      await held;
      await route.continue();
    });
    expect(
      (await page.request.post(`${base}/folders`, { headers, data: { path: lateDuplicate } })).ok(),
    ).toBe(true);
    const conflict = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/api/v1/folders/"),
    );
    await row("Астралит").dragTo(row("Области"));
    expect((await conflict).status()).toBe(409);
    refused();
    await expect(page.getByRole("alert").filter({ hasText: "Не перенесено" })).toBeVisible();
    expect(await readFolder()).toBe("Астралит/Листы");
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
