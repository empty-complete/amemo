import { expect, type Locator, test } from "@playwright/test";

const borders = (scope: Locator, selector: string) =>
  scope.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      return `${s.borderTopWidth}/${s.borderBottomWidth}`;
    }),
  );

test("settings rows have one divider between them and none after the last", async ({ page }) => {
  await page.goto("./settings");
  const nav = page.getByRole("navigation", { name: "Разделы настроек" });
  for (const name of ["Профиль", "Плагины ядра", "Клавиши"]) {
    await nav.getByRole("button", { name, exact: true }).click();
    const group = page.getByRole("region", { name, exact: true });
    const rows = await borders(group, ":scope > .settings__row, :scope > .settings__wide");
    expect(rows[0]).toBe("0px/0px");
    for (const r of rows.slice(1)) expect(r).toBe("1px/0px");
  }
  const keys = page.getByRole("region", { name: "Клавиши", exact: true });
  const cells = await keys.locator(".settings__keys tr").evaluateAll((trs) =>
    trs.map((tr) =>
      [...tr.children].map((td) => {
        const s = getComputedStyle(td);
        return `${s.borderTopWidth}/${s.borderBottomWidth}`;
      }),
    ),
  );
  expect(cells.length).toBeGreaterThan(1);
  expect(cells[0]).toEqual(["0px/0px", "0px/0px"]);
  for (const row of cells.slice(1)) expect(row).toEqual(["1px/0px", "1px/0px"]);
});
