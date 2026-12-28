// lit-36: a highlight saved in the PDF itself shows on the page of the document with its page and comment;
// «В запись» makes a record of it, and then the row shows its record instead of the button. No Zotero is needed.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument } from "./documents";

const python = process.env.AMEMO_PYTHON ?? "python";

test("a highlight of a PDF becomes a record by one press", async ({ page }) => {
  const file = join(filesFolder("highlights"), "facade-study.pdf");
  execFileSync(python, [join(process.cwd(), "..", "tests", "fixtures", "highlights", "make.py"), file]);
  await page.goto("./documents");
  await addByPath(page, file);
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await openDocument(page, "Introduction to the facade study of the station.");
  // the closed line «Выделения 1» under the text
  const fold = page.getByRole("button", { name: "Выделения 1", exact: true });
  const block = page.locator("section.line").filter({ has: fold });
  await fold.click();
  await expect(block.getByText("lose a third of the heat")).toBeVisible();
  await expect(block.getByText("the main figure")).toBeVisible();
  await block.getByRole("button", { name: "В запись" }).click();
  await expect(block.getByRole("link", { name: "Запись" })).toBeVisible();
  await expect(block.getByRole("button", { name: "В запись" })).toHaveCount(0);
});
