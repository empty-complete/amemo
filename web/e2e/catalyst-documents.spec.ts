import { expect, test } from "@playwright/test";
import records from "../src/mocks/fixtures/records-b.json" with { type: "json" };

test("the document count of the source opens the same twelve visible atoms in the list and the graph", async ({
  page,
}) => {
  const record = records["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];
  const docId = record.sources[0]?.object;
  if (!docId) throw Error("Expected a cited fixture document");
  await page.addInitScript((id) => {
    const real = window.fetch;
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: "0193b7c2-5e1a-7d40-9f2e-" + String(i + 1).padStart(12, "0"),
      label: "Visible " + (i + 1),
    }));
    const edges = items
      .slice(1, 11)
      .map((a, i) => ({ src: "atm:" + items[i]?.id, dst: "atm:" + a.id, rel: "related" }));
    const doc = {
      id,
      kind: "file",
      name: "editions.pdf",
      url: null,
      version: 2,
      size: 345,
      count: 12,
      manage: false,
      archived: false,
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const root = "/api/v1/documents";
      if (!url.pathname.startsWith(root)) return real(input, init);
      const response =
        url.pathname === root
          ? { items: [doc], next: null }
          : url.pathname.endsWith("/atoms")
            ? { items, next: null }
            : url.pathname.endsWith("/graph")
              ? { items, edges }
              : doc;
      return Promise.resolve(Response.json(response));
    };
  }, docId);
  await page.goto("./atom/" + record.ref);
  // the side panel «Документы» is gone (lit-17b): the same count opens from «Управление документом» of the source
  await page.getByRole("tab", { name: "Источник", exact: true }).click();
  const manage = page.getByRole("button", { name: "Управление документом", exact: true });
  await manage.click();
  await expect(manage).toHaveAttribute("aria-expanded", "true");
  const source = page.getByRole("complementary", { name: "Источник" });
  await source.getByRole("button", { name: "12 записей" }).click();
  await expect(source.getByRole("link", { name: /^Visible / })).toHaveCount(12);
  await expect(
    source.getByRole("link", { name: "Скачать" }).and(page.locator('a[href$="/versions/2/content"]')),
  ).toHaveAttribute("href", new RegExp(docId + "/versions/2/content"));
  await source.getByRole("button", { name: "Граф" }).click();
  await expect(source.locator("circle[data-atom]")).toHaveCount(12);
  await expect(source.locator("line")).toHaveCount(10);
  await expect(page.getByRole("tab", { name: "Документы" })).toHaveCount(0);
});
