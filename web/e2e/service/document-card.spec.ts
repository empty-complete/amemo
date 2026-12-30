// lit-18: the page of a document against the real service. A file added by its path gets a record that knows only the
// file name; the person writes its title and its bibliography in place («Править», «Все поля», names, «Готово»), and
// takes or refuses proposals («Принять», «Нет», «Принять все»). With the file gone its line says so, the DOI is still a
// link, and nothing goes to doi.org before the press (П6.32). The PDF has no text: a text on its page would give the
// document a title by pattern (lit-20), and more than the file name would be known. The file lies outside the temporary
// folder: there amemo would hold its bytes, and a file whose bytes amemo holds is here (e2e/service/documents.ts).
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument } from "./documents";

// bytes of their own on each run: the same bytes added again join the card of the run before
const pdf = () =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n%${randomUUID()}\n`,
  );
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

test("a document is read, written in place and takes proposals; its DOI opens only on a press", async ({
  page,
}) => {
  const name = `wind-facade-${randomUUID().slice(0, 6)}`;
  const file = join(filesFolder("card"), `${name}.pdf`);
  writeFileSync(file, pdf());
  await page.goto("./documents");
  await addByPath(page, file);
  await openDocument(page, name);

  // little is known: the file name is the title, and its file stands in one line; nobody is asked to approve it
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: `${name}.pdf` })).toBeVisible();
  await expect(page.getByRole("button", { name: "Верно" })).toHaveCount(0);
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  expect(card).not.toBe("");

  // the title of the page, and an author and the DOI under «Все поля»; an empty second author goes by «Убрать»
  await page.getByRole("button", { name: "Править" }).click();
  await page.getByRole("textbox", { name: "Название" }).fill("Wind loads on facades");
  await page.getByRole("button", { name: "Все поля" }).click();
  const authors = page.getByRole("group", { name: "Авторы", exact: true });
  await authors.getByRole("button", { name: "Добавить" }).click();
  await authors.getByLabel("Фамилия").fill("Ivanov");
  await authors.getByLabel("Имя").fill("Petr");
  await authors.getByRole("button", { name: "Добавить" }).click();
  await authors.getByRole("button", { name: "Убрать" }).last().click();
  await expect(authors.getByLabel("Фамилия")).toHaveCount(1);
  await page.getByLabel("DOI").fill("10.1234/wind.2019");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/submit") && r.ok(), {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Готово" }).click();
  // one writing for the text and the bibliography, on the page at once
  await expect(page.getByRole("heading", { name: "Wind loads on facades", level: 1 })).toBeVisible();
  await expect(page.getByText("Ivanov Petr", { exact: true })).toBeVisible();
  await saved;

  // proposals: «Нет» closes one, «Принять» takes one, «Принять все» the rest
  execFileSync(process.env.AMEMO_PYTHON ?? "python", [resolve("e2e/service/seed-card.py"), card], {
    encoding: "utf8",
  });
  await page.reload();
  const proposals = page.locator("dl.facts > [data-proposal]");
  await expect(proposals).toHaveCount(4);
  await expect(proposals.nth(1)).toHaveCSS("border-top-width", "1px");
  // the card has no type yet, so its publisher reads «Организация»
  await proposals.getByRole("button", { name: "Нет: Организация" }).click();
  await expect(proposals).toHaveCount(3);
  const year = page.locator("dl.facts > .facts__row").filter({
    has: page.getByText("Год", { exact: true }),
  });
  await expect(year).toHaveCount(0);
  const offered = proposals.filter({ hasText: "2019" });
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const accept = offered.getByRole("button", { name: "Принять: Год" });
  await expect(accept).toHaveCSS("width", "44px");
  const fields = await offered.locator("dl").boundingBox();
  const actions = await offered.locator(".card-proposal__actions").boundingBox();
  if (!fields || !actions) throw new Error("Missing proposal controls");
  expect(actions.y).toBeGreaterThanOrEqual(fields.y + fields.height);
  expect(actions.x + actions.width).toBeCloseTo(fields.x + fields.width);
  await offered.getByRole("button", { name: "Принять: Год" }).click();
  if (size) await page.setViewportSize(size);
  await expect(year).toContainText("2019");
  await page.getByRole("button", { name: "Принять все" }).click();
  await expect(page.getByRole("heading", { name: "Wind loads on building facades", level: 1 })).toBeVisible();
  await expect(proposals).toHaveCount(0);

  // П6.32: the file is gone («Не найден»); the DOI is a link, and doi.org hears nothing until the press
  rmSync(file);
  const asked: string[] = [];
  page.context().on("request", (request) => {
    if (request.url().includes("doi.org")) asked.push(request.url());
  });
  await page.context().route("https://doi.org/**", (route) => route.fulfill({ body: "work" }));
  await page.reload();
  await expect(page.locator(".rec__sources").getByText("Не найден", { exact: true })).toBeVisible();
  const link = page.getByRole("link", { name: "10.1234/wind.2019" });
  await expect(link).toBeVisible();
  expect(asked).toEqual([]);
  const popup = page.waitForEvent("popup");
  await link.click();
  await (await popup).close();
  expect(asked).toEqual(["https://doi.org/10.1234/wind.2019"]);
});
