// The window «Список» against the real service (literature 8.4, lit-23b; П8.30): one card, reached from the record
// selection bar, from the menu of its folder and from the records shown by its tag in Settings → Atoms → Tags.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { openPlace } from "../settings";
import { openCrystalBranch } from "./sample-crystal";

const BIB = {
  type: "article-journal",
  language: "en",
  title: "Molecular structure of nucleic acids",
  author: [{ family: "Watson", given: "J. D." }],
  "container-title": "Nature",
  volume: "171",
  page: "737-738",
  issued: { "date-parts": [[1953]] },
};

async function card(page: Page, tag: string, folder: string) {
  await page.goto("./");
  // the cookie of the person (granted to same-origin requests): a card body is written by a person, not a program
  const session = await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect((await session.json()).agent).toBe("person:e2e");
  const headers = { origin: new URL(page.url()).origin };
  const sent = await page.request.post("/api/v1/submit", {
    headers,
    data: {
      proposals: [
        {
          target: "atom",
          payload: { ref: "@c", kind: "document", label: { en: "Watson 1953" }, bib: BIB, tags: [tag] },
        },
      ],
    },
  });
  expect(sent.ok(), await sent.text()).toBe(true);
  const ref = (await sent.json()).records[0].ref as string;
  const moved = await page.request.patch(`/api/v1/records/${ref}/folder`, { headers, data: { folder } });
  expect(moved.ok(), await moved.text()).toBe(true);
  return ref;
}

async function selectCard(page: Page) {
  await page.getByRole("button", { name: "Выбрать записи" }).click();
  await page.getByRole("checkbox").first().click();
  await page
    .getByRole("toolbar", { name: "Выбранные записи" })
    .getByRole("button", { name: "Ещё", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Список литературы…" }).click();
}

async function seesTheLine(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Список литературы" });
  await expect(dialog.getByText(/^\[1\] J\.D\. Watson, Molecular structure/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Стиль$/ })).toContainText("Elsevier");
  return dialog;
}

test("П8.30: the list from records, from a folder and from a tag", async ({ page }) => {
  const n = Date.now() % 1_000_000;
  const tag = `lit${n}`;
  const folder = `Литература ${n}`;
  const ref = await card(page, tag, folder);

  // a card is no row of the library (literature 5.7): the list shows it under the kind «Документ»
  await page.goto(`./records?folder=${encodeURIComponent(folder)}&kind=document`);
  await selectCard(page);
  const dialog = await seesTheLine(page);
  const more = dialog.locator(".modal__foot").getByRole("button", { name: "Ещё" });
  await expect(more).toBeVisible();
  expect(await more.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(60);
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // the folder stands under the crystal of the card, which is closed when there are several
  const { crystals } = await (await page.request.get("/api/v1/crystals")).json();
  const stored = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  if (crystals.length > 1) await openCrystalBranch(page, stored.crystal.id);
  const nav = page.getByRole("navigation", { name: "Разделы" });
  // the card is no row of the library, so the folder carries no number
  await nav.getByRole("link", { name: folder, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Список литературы", exact: true }).click();
  await seesTheLine(page);
  await page.keyboard.press("Escape");

  const tags = await openPlace(page, "atoms/tags");
  await tags.getByRole("searchbox", { name: "Найти тег" }).fill(tag);
  await tags.getByRole("button", { name: `Ещё, #${tag}` }).click();
  await page.getByRole("menuitem", { name: "Показать записи" }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("tag")?.includes(tag) === true);
  // As in the folder, the list only includes document cards under their kind.
  await page.getByRole("main").getByRole("button", { name: "Фильтры" }).click();
  await page.getByRole("option", { name: "Вид", exact: true }).click();
  await page.getByRole("option", { name: "Документ", exact: true }).click();
  await page.keyboard.press("Escape");
  await selectCard(page);
  await seesTheLine(page);
});
