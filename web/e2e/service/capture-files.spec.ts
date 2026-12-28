import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { chooseValue, selectButton, selectValue } from "../select";

async function selectFiles(
  page: Page,
  button: string,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: button, exact: true }).click();
  await (await picker).setFiles(files);
}

const form = (page: Page) => page.locator("form.thought-composer");

test("a source and an attachment survive a reload and open their own pinned files", async ({
  page,
}, info) => {
  await page.addInitScript(() => localStorage.setItem("amemo.theme", "dark"));
  const evidence = {
    name: "полевой-журнал.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Датчик подняли на два метра.\n"),
  };
  const readings = {
    name: "замеры.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("height_m,noise_db\n1,45\n2,39\n"),
  };
  const uploads: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/v1/objects")) uploads.push(r.url());
  });
  await page.goto("./");
  const field = form(page).getByRole("textbox").first();
  const thought = "После переноса датчика стало меньше помех";
  await field.fill(thought);
  await selectFiles(page, "Добавить файлы", [evidence, readings]);
  const source = selectButton(form(page), "Роль файла полевой-журнал.txt");
  await chooseValue(page, source, "source");
  await form(page).getByLabel("Цитата").fill("Датчик подняли на два метра.");
  await page.reload();
  await expect(field).toHaveValue(thought);
  await expect(selectValue(source)).toHaveValue("source");
  await expect(selectValue(selectButton(form(page), "Роль файла замеры.csv"))).toHaveValue("attachment");
  await expect(form(page).getByLabel("Цитата")).toHaveValue("Датчик подняли на два метра.");
  await expect(page.locator(".thought-suggestions [aria-busy]")).toHaveAttribute("aria-busy", "false");
  expect(uploads).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("files-in-capture.png"), animations: "disabled" });
  const submitted = page.waitForResponse((r) => r.url().endsWith("/api/v1/submit"));
  await form(page).getByRole("button", { name: "Запомнить" }).click();
  const response = await submitted;
  expect(response.status(), await response.text()).toBe(200);
  const [{ ref }] = (await response.json()).records;
  await page.getByRole("link", { name: "Открыть запись", exact: true }).click();
  const record = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  expect(record.attachments).toHaveLength(1);
  expect(record.payload.sources).toHaveLength(1);
  expect(record.payload.sources[0].object).not.toBe(record.attachments[0].object);
  expect(record.payload.sources[0].quote).toBe("Датчик подняли на два метра.");
  /** The line of a file on the page of the record → the file beside it → its own page → the bytes behind «Открыть». */
  const opened = async (name: RegExp) => {
    await page.getByRole("button", { name }).click();
    await page.getByRole("complementary", { name }).getByRole("link", { name }).click();
    const file = page
      .getByRole("region", { name: "Файл", exact: true })
      .getByRole("link", { name: "Открыть" });
    await expect(file).toBeVisible();
    return (await page.request.get((await file.getAttribute("href")) ?? "")).body();
  };
  expect(await opened(/замеры\.csv/)).toEqual(readings.buffer);
  await page.goBack();
  expect(await opened(/полевой-журнал\.txt/)).toEqual(evidence.buffer);
});

test("file-only mobile capture safely retries a lost reply and reuses the upload", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  const file = {
    name: "winter-station-measurements-and-calibration-data.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([0, 2, 128, 255, 1]),
  };
  let uploads = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/v1/objects")) uploads++;
  });
  await selectFiles(page, "Add files", [file]);
  const save = form(page).getByRole("button", { name: "Remember", exact: true });
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  let savedRef = "";
  await page.route("**/api/v1/submit", async (route) => {
    if (savedRef) return route.continue();
    const accepted = await route.fetch();
    expect(accepted.status(), await accepted.text()).toBe(200);
    savedRef = (await accepted.json()).records[0].ref;
    await route.abort("failed");
  });
  await save.click();
  const retry = form(page).getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(selectValue(selectButton(form(page), `Role for ${file.name}`))).toHaveValue("attachment");
  const replay = page.waitForResponse((r) => r.url().endsWith("/api/v1/submit"));
  await retry.click();
  expect(await (await replay).json()).toMatchObject({ replayed: true, records: [{ ref: savedRef }] });
  expect(uploads).toBe(1);
  const record = await (await page.request.get(`/api/v1/records/${savedRef}`)).json();
  expect(record.payload.label.en).toBe(file.name);
  expect(record.attachments[0].label).toBe(file.name);
  await expect(page.getByRole("link", { name: "Open note", exact: true })).toBeVisible();
});

test("if the device already delivered the text, saving its attachment updates that same note", async ({
  page,
}) => {
  await page.goto("./");
  await form(page).getByRole("textbox").fill("План выездного наблюдения");
  await selectFiles(page, "Добавить файлы", [
    { name: "trip-list.txt", mimeType: "text/plain", buffer: Buffer.from("anemometer") },
  ]);
  await expect(selectValue(selectButton(form(page), "Роль файла trip-list.txt"))).toHaveValue("attachment");
  let priorRef = "";
  await page.route("**/api/v1/submit", async (route) => {
    if (!priorRef) {
      const plain = route.request().postDataJSON();
      expect(plain.proposals[0].payload.attachments).toHaveLength(1);
      delete plain.proposals[0].payload.attachments;
      const deviceDelivery = await route.fetch({ postData: JSON.stringify(plain) });
      expect(deviceDelivery.status(), await deviceDelivery.text()).toBe(200);
      priorRef = (await deviceDelivery.json()).records[0].ref;
    }
    await route.continue();
  });
  await form(page).getByRole("button", { name: "Запомнить" }).click();
  const open = page.getByRole("link", { name: "Открыть запись", exact: true });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("href", new RegExp(encodeURIComponent(priorRef)));
  const record = await (await page.request.get(`/api/v1/records/${priorRef}`)).json();
  expect(record).toMatchObject({
    revision: 2,
    payload: { body: { ru: "План выездного наблюдения" } },
    attachments: [{ label: "trip-list.txt" }],
  });
});

test("Ctrl+N on the map cites a page of the selected PDF", async ({ page }) => {
  await page.goto("./?view=map");
  await expect(page.getByRole("application").first()).toBeVisible();
  await page.keyboard.press("Control+n");
  const sheet = page.getByRole("dialog");
  const field = sheet.getByRole("textbox");
  await field.fill("Данные передаются раз в минуту");
  // bytes of its own: the sample's manual lies in the documents folder, and amemo would find it there
  const file = {
    name: "station-manual.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.concat([
      readFileSync("src/mocks/fixtures/manual.pdf"),
      Buffer.from(`\n% ${randomUUID()}\n`),
    ]),
  };
  await selectFiles(page, "Добавить файлы", [file]);
  // a document is a source from the start (П6.21)
  await expect(selectValue(selectButton(sheet, "Роль файла station-manual.pdf"))).toHaveValue("source");
  const done = sheet.getByRole("button", { name: "Запомнить" });
  await sheet.getByLabel("Цитата").fill("Данные");
  await expect(done).toBeDisabled();
  const quote = "Данные передаются по линии RS-485 раз в минуту.";
  await sheet.getByLabel("Цитата").fill(quote);
  await sheet.getByLabel("Страница").fill("1");
  const submitted = page.waitForResponse((r) => r.url().endsWith("/api/v1/submit"));
  await done.click();
  const response = await submitted;
  expect(response.status(), await response.text()).toBe(200);
  const [{ ref }] = (await response.json()).records;
  await expect(sheet).toHaveCount(0);
  const record = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  expect(record.attachments).toEqual([]);
  expect(record.sources[0]).toMatchObject({
    quote,
    selectors: [{ type: "page", value: "1" }],
    verdict: "ok",
  });
  // no copy and no file in the documents folder: amemo holds the bytes until the person says where the file lies
  const listed = await (await page.request.get("/api/v1/documents?q=station-manual")).json();
  const row = listed.items.find((r: { object: string }) => record.sources[0].object.endsWith(r.object));
  expect(row).toMatchObject({ name: "station-manual.pdf", state: "no_place" });
});
