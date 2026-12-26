// lit-31: a file of a cloud crystal in the block «Файл». A real cloud crystal needs a team server, so the object view
// is the service's own with the part cloud added by a route, and the addresses of the cloud are routes too: the
// sender sees «Забрать файл» only after the line «У участников могли остаться копии.»; a member who keeps a copy sees
// «Автор забрал файл: 1» with «Убрать» and «Оставить»; «Открыть» of a file that is not here brings it first.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const cloud = (extra: Record<string, unknown>) => ({
  crystal: "Лаборатория",
  crystal_id: "0190a000-0000-7000-8000-000000000001",
  remote: "lab",
  stored: true,
  mine: false,
  sender: "Анна",
  may_take_back: false,
  cached: false,
  taken: 0,
  ...extra,
});

async function documentPage(page: Page, name: string, extra: Record<string, unknown>, state?: string) {
  const folder = mkdtempSync(join(tmpdir(), "amemo-cloud-"));
  const file = join(folder, `${name}.md`);
  writeFileSync(file, `# ${name}\n\nСопротивление теплопередаче стеклопакета.\n`);
  await page.route(/\/api\/v1\/objects\/[0-9a-f-]+$/, async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    if (body.kind === "file") {
      body.cloud = cloud(extra);
      if (state) for (const v of body.versions) v.state = state;
    }
    await route.fulfill({ response: answer, json: body });
  });
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  await page.getByRole("link", { name, exact: true }).click();
  return page.getByRole("region", { name: "Файл" });
}

test("the sender takes a file back after the line about copies", async ({ page }) => {
  const block = await documentPage(page, "cloud-sent", { mine: true, sender: null, may_take_back: true });
  let taken = 0;
  await page.route(/\/api\/v1\/crystals\/[0-9a-f-]+\/files\/sha256:[0-9a-f]+$/, async (route) => {
    taken += 1;
    await route.fulfill({ json: { digest: "x", taken: true } });
  });
  await block.getByRole("button", { name: "Забрать файл" }).click();
  await expect(block.getByText("У участников могли остаться копии.")).toBeVisible();
  expect(taken).toBe(0);
  await block.getByRole("button", { name: "Забрать файл" }).click();
  await expect.poll(() => taken).toBe(1);
});

test("a member sees who sent the file and decides about a copy the author took back", async ({ page }) => {
  const block = await documentPage(page, "cloud-taken", { stored: false, taken: 1 }, "copy");
  const asked: unknown[] = [];
  await page.route(/\/api\/v1\/objects\/[0-9a-f-]+\/taken$/, async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: { removed: 0 } });
  });
  await expect(block.getByText("От: Анна")).toBeVisible();
  await expect(block.getByText("Автор забрал файл: 1")).toBeVisible();
  await block.getByRole("button", { name: "Оставить" }).click();
  await expect.poll(() => asked.length).toBe(1);
  await block.getByRole("button", { name: "Убрать" }).click();
  await expect.poll(() => asked).toEqual([{ remove: false }, { remove: true }]);
});

test("«Открыть» of a file that is not here brings it first; a taken file says so plainly", async ({
  page,
}) => {
  const block = await documentPage(page, "cloud-away", {}, "in_cloud");
  await expect(block.getByText("В облачном кристалле")).toBeVisible();
  await page.route(/\/versions\/\d+\/view$/, (route) =>
    route.fulfill({ status: 404, json: { code: "file_taken", detail: "taken" } }),
  );
  await block.getByRole("button", { name: "Открыть" }).click();
  await expect(block.getByText("Автор забрал файл.")).toBeVisible();
});

test("a bundle takes files only with «Приложить файлы»; the ones not here are counted", async ({ page }) => {
  await page.goto("./bundles");
  const tick = page.getByRole("checkbox", { name: "Приложить файлы" });
  await expect(tick).not.toBeChecked();
  const sent = page.waitForRequest((r) => r.url().endsWith("/bundles/export") && r.method() === "POST");
  await page.route(/\/api\/v1\/bundles\/export$/, async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    body.summary = { ...body.summary, missing_files: 2 };
    await route.fulfill({ response: answer, json: body });
  });
  await page.getByText("Приложить файлы", { exact: true }).click();
  await expect(tick).toBeChecked();
  await page.getByRole("button", { name: "Собрать подборку" }).click();
  expect((await sent).postDataJSON().with_files).toBe(true);
  await expect(page.getByText("Не найдено: 2")).toBeVisible();
});
