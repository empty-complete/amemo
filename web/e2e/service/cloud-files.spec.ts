// lit-31: a file of a cloud crystal in the block «Файл». A real cloud crystal needs a team server, so the object view
// is the service's own with the part cloud added by a route, and the addresses of the cloud are routes too: the
// sender confirms removal, and a member who keeps a copy can keep or delete it here.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument, openFile } from "./documents";

// a path pasted on «Документы» takes documents only (spec 6.2): a PDF whose first page names it
const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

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

async function filePage(page: Page, name: string, extra: Record<string, unknown>, state?: string) {
  // the title of the card is the text of the first page; the tag keeps a retry from meeting the same file
  const title = `${name} ${Date.now().toString(36)}`;
  const file = join(filesFolder("cloud"), `${name}.pdf`);
  writeFileSync(file, pdf(title));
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
  await addByPath(page, file);
  await openDocument(page, title);
  await openFile(page, `${name}.pdf`);
  return page.getByRole("region", { name: "Файл", exact: true });
}

// the page reads the object again after a press; that answer may still be on its way when a test ends
test.afterEach(async ({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("the sender takes a file back after the line about copies", async ({ page }) => {
  const block = await filePage(page, "cloud-sent", { mine: true, sender: null, may_take_back: true });
  let taken = 0;
  await page.route(/\/api\/v1\/crystals\/[0-9a-f-]+\/files\/sha256(:|%3A)[0-9a-f]+$/, async (route) => {
    taken += 1;
    await route.fulfill({ json: { digest: "x", taken: true } });
  });
  await block.getByRole("button", { name: "Убрать из облака" }).click();
  await expect(block.getByText("Файл исчезнет у всех. Скачанные копии останутся.")).toBeVisible();
  expect(taken).toBe(0);
  await block.getByRole("button", { name: "Убрать из облака" }).click();
  await expect.poll(() => taken).toBe(1);
});

test("a member sees who sent the file and decides about a copy the author took back", async ({ page }) => {
  const block = await filePage(page, "cloud-taken", { stored: false, taken: 1 }, "copy");
  const asked: unknown[] = [];
  await page.route(/\/api\/v1\/objects\/[0-9a-f-]+\/taken$/, async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: { removed: 0 } });
  });
  await expect(block.getByText("От: Анна")).toBeVisible();
  await expect(block.getByText("Файл убран из облака")).toBeVisible();
  await block.getByRole("button", { name: "Оставить" }).click();
  await expect.poll(() => asked.length).toBe(1);
  await block.getByRole("button", { name: "Удалить у себя" }).click();
  await expect.poll(() => asked).toEqual([{ remove: false }, { remove: true }]);
  await expect(block.getByText("Файл остался: он ваш")).toBeVisible();
});

test("«Открыть» of a file that is not here brings it first; a taken file says so plainly", async ({
  page,
}) => {
  const block = await filePage(page, "cloud-away", {}, "in_cloud");
  await expect(block.getByText("В облачном кристалле")).toBeVisible();
  await page.route(/\/versions\/\d+\/view$/, (route) =>
    route.fulfill({ status: 404, json: { code: "file_taken", detail: "taken" } }),
  );
  await block.getByRole("button", { name: "Открыть" }).click();
  await expect(block.getByText("Файл убран из облака.")).toBeVisible();
});

test("«Вместе с документами» includes files and counts missing ones", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "showSaveFilePicker"));
  await page.goto("./bundles");
  const tick = page.getByRole("switch", { name: "Вместе с документами" });
  await expect(tick).not.toBeChecked();
  const sent = page.waitForRequest((r) => r.url().endsWith("/bundles/export") && r.method() === "POST");
  await page.route(/\/api\/v1\/bundles\/export$/, async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    body.summary = { ...body.summary, missing_files: 2 };
    await route.fulfill({ response: answer, json: body });
  });
  await tick.check();
  await expect(tick).toBeChecked();
  await page.getByRole("button", { name: /^Выгрузить [0-9]/ }).click();
  expect((await sent).postDataJSON().with_files).toBe(true);
  await expect(page.getByText(/^Не вошли: (?:[2-9]|\d{2,})$/)).toBeVisible();
});
