// «Из текста», «Латиницей» and «Для LaTeX» against the real service (literature 8.3–8.6, lit-24): a pasted article
// gives the list of its labels; a Russian card goes into Latin script; the LaTeX block reaches the clipboard.
import { expect, test } from "@playwright/test";

const RU = {
  type: "article-journal",
  language: "ru",
  title: "Локальная структура турбулентности",
  author: [{ family: "Колмогоров", given: "Андрей Николаевич" }],
  "container-title": "Доклады Академии наук СССР",
  volume: "30",
  page: "299-303",
  issued: { "date-parts": [[1941]] },
};

test("a pasted text gives the list of its labels, in Latin script and for LaTeX", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const n = Date.now() % 1_000_000;
  const folder = `Латиница ${n}`;
  await page.goto("./");
  const headers = { origin: new URL(page.url()).origin };
  const sent = await page.request.post("/api/v1/submit", {
    headers,
    data: {
      proposals: [{ payload: { ref: "@c", kind: "document", label: { ru: "Колмогоров 1941" }, bib: RU } }],
    },
  });
  expect(sent.ok(), await sent.text()).toBe(true);
  const ref = (await sent.json()).records[0].ref as string;
  const card = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  const key = card.payload.bib["citation-key"] as string;
  expect(key).toMatch(/^kolmogorov1941/);
  expect(
    (await page.request.patch(`/api/v1/records/${ref}/folder`, { headers, data: { folder } })).ok(),
  ).toBe(true);

  await page.goto(`./records?folder=${encodeURIComponent(folder)}`);
  await page.getByRole("checkbox").first().check();
  await page.getByRole("toolbar").getByRole("button", { name: "Список", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Список литературы" });
  await expect(dialog.getByText(/Колмогоров/)).toBeVisible();

  await dialog.getByRole("button", { name: "Из текста" }).click();
  await dialog
    .getByRole("textbox", { name: "Из текста" })
    .fill(`As shown [@${key}] and @ann, \\cite{nobody${n}}.`);
  await expect(dialog.getByText(`@nobody${n}`)).toBeVisible();

  await dialog.getByRole("checkbox", { name: "Латиницей" }).check();
  await expect(dialog.getByText(/Kolmogorov, Lokalnaya struktura turbulentnosti/)).toBeVisible();
  await expect(dialog.getByText("транслит.")).toBeVisible();

  await dialog.getByRole("button", { name: "Для LaTeX" }).click();
  const block = await page.evaluate(() => navigator.clipboard.readText());
  expect(block).toContain(`\\bibitem{${key}} A.N. Kolmogorov`);
  expect(block).not.toContain("[1]");
  expect(block).not.toContain("транслит.");
});
