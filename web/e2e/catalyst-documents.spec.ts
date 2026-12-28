import { expect, test } from "@playwright/test";
import records from "../src/mocks/fixtures/records-b.json" with { type: "json" };

test("the document count of a file opens the same twelve visible atoms in the list and the graph", async ({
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
      // the page of a file asks for more under this address (its highlights): only the document itself is made here
      const mine = [root, `${root}/${id}`, `${root}/${id}/atoms`, `${root}/${id}/graph`];
      if (!mine.includes(url.pathname)) return real(input, init);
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
  // beside a record stands only the page of its source: the document is managed on the page of the file
  await page.goto("./object/" + docId);
  const source = page.locator(".objpage .foot");
  const manage = source.getByRole("button", { name: "Управление документом", exact: true });
  await manage.click();
  await expect(manage).toHaveAttribute("aria-expanded", "true");
  await source.getByRole("button", { name: "12 записей" }).click();
  await expect(source.getByRole("link", { name: /^Visible / })).toHaveCount(12);
  await expect(
    source.getByRole("link", { name: "Скачать" }).and(page.locator('a[href$="/versions/2/content"]')),
  ).toHaveAttribute("href", new RegExp(docId + "/versions/2/content"));
  await source.getByRole("button", { name: "Граф" }).click();
  await expect(source.locator("circle[data-atom]")).toHaveCount(12);
  await expect(source.locator("line")).toHaveCount(10);
});
