// lit-18: the screen of a document card against the real service. A file added by its path gets a card that knows only
// the file name; the person corrects it («Править», names, «Ещё поля», «Сохранить», «Отмена»), takes or refuses
// proposals («Принять», «Нет», «Принять все»), marks it right («Верно»). With the file gone the card offers the DOI as a
// link, and nothing goes to doi.org before the press (П6.32). The PDF has no text: a text on its page would give the
// card a title by pattern (lit-20), and the card would know more than the file name. A document keeps its authors
// and the DOI under «Ещё поля». The file lies outside the temporary folder: there amemo would hold its bytes, and a
// file whose bytes amemo holds is here, so the card would never offer the link (e2e/service/documents.ts).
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

test("a card is read, corrected, takes proposals and is marked right; its DOI opens only on a press", async ({
  page,
}) => {
  const name = `wind-facade-${randomUUID().slice(0, 6)}`;
  const file = join(filesFolder("card"), `${name}.pdf`);
  writeFileSync(file, pdf());
  await page.goto("./documents");
  await addByPath(page, file);
  await openDocument(page, name);

  // little is known: the file name is the title, «Черновик», «Известно только имя файла.»
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Черновик", { exact: true })).toBeVisible();
  await expect(page.getByText("Известно только имя файла.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Файл" })).toBeVisible();
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  expect(card).not.toBe("");

  // «Отмена» leaves the card as it was
  await page.getByRole("button", { name: "Править" }).click();
  await page.getByLabel("Название").fill("Something else");
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

  // the title; an author and the DOI under «Ещё поля»; an empty second author is removed by «Убрать»
  await page.getByRole("button", { name: "Править" }).click();
  await page.getByLabel("Название").fill("Wind loads on facades");
  await page.getByRole("button", { name: "Ещё поля" }).click();
  const authors = page.getByRole("group", { name: "Авторы" });
  await authors.getByRole("button", { name: "Добавить" }).click();
  await authors.getByLabel("Фамилия").fill("Ivanov");
  await authors.getByLabel("Имя").fill("Petr");
  await authors.getByRole("button", { name: "Добавить" }).click();
  await authors.getByRole("button", { name: "Убрать" }).last().click();
  await expect(authors.getByLabel("Фамилия")).toHaveCount(1);
  await page.getByLabel("DOI").fill("10.1234/wind.2019");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByRole("heading", { name: "Wind loads on facades", level: 1 })).toBeVisible();
  await expect(page.getByText("Неполная: нет года")).toBeVisible();
  await page.getByRole("button", { name: "Ещё поля" }).click();
  await expect(page.getByText("Ivanov Petr")).toBeVisible();

  // proposals: «Нет» closes one, «Принять» takes one, «Принять все» the rest
  execFileSync(process.env.AMEMO_PYTHON ?? "python", [resolve("e2e/service/seed-card.py"), card], {
    encoding: "utf8",
  });
  await page.reload();
  const proposals = page.getByRole("region", { name: "Предложение" });
  await expect(proposals.getByRole("listitem")).toHaveCount(4);
  await proposals
    .getByRole("listitem")
    .filter({ hasText: "Стройиздат" })
    .getByRole("button", { name: "Нет" })
    .click();
  await expect(proposals.getByRole("listitem")).toHaveCount(3);
  await proposals
    .getByRole("listitem")
    .filter({ hasText: "2019" })
    .getByRole("button", { name: "Принять", exact: true })
    .click();
  await expect(page.getByText("Неполная: нет года")).toHaveCount(0);
  await proposals.getByRole("button", { name: "Принять все" }).click();
  await expect(page.getByRole("heading", { name: "Wind loads on building facades", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Предложение" })).toHaveCount(0);

  // «Верно»: the card is checked and the button is gone
  await page.getByRole("button", { name: "Верно" }).click();
  await expect(page.getByText("Проверено", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Верно" })).toHaveCount(0);

  // П6.32: the file is gone («Не найден»); the DOI is a link, and doi.org hears nothing until the press
  rmSync(file);
  const asked: string[] = [];
  page.context().on("request", (request) => {
    if (request.url().includes("doi.org")) asked.push(request.url());
  });
  await page.context().route("https://doi.org/**", (route) => route.fulfill({ body: "work" }));
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Файл" }).getByText("Не найден", { exact: true }),
  ).toBeVisible();
  const link = page.getByRole("link", { name: "https://doi.org/10.1234/wind.2019" });
  await expect(link).toBeVisible();
  expect(asked).toEqual([]);
  const popup = page.waitForEvent("popup");
  await link.click();
  await (await popup).close();
  expect(asked).toEqual(["https://doi.org/10.1234/wind.2019"]);
});
