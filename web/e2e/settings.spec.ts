// The settings on the sample: the one grid of their rows (features/settings/rows.css) measured in the browser,
// the list and the place by turns on a phone, and axe over the places finished in the new look.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { PLACES } from "../src/features/settings/places";
import { openPlace, still } from "./settings";

/** Every place and page of the person of their own amemo; «Команда» is on a team server only. */
const OPEN = PLACES.filter((x) => x.id !== "team").flatMap((x) => [
  x.id as string,
  ...x.pages.map((p) => `${x.id}/${p.id}`),
]);
/** The insides of the other places keep their old buttons until their own parts of the redesign. */
const FINISHED = OPEN.filter((x) => /^(atoms|general)/.test(x));

/** The sample as the person of the app on this computer: every row that can be there is there. */
const seed = (page: Page, theme = "light") =>
  page.addInitScript((value) => {
    localStorage.setItem("amemo.theme", value);
    if (!sessionStorage.getItem("amemo.mock.db"))
      sessionStorage.setItem("amemo.mock.db", JSON.stringify({ session: { local: true } }));
  }, theme);

const loaded = (place: Locator) => expect(place.getByRole("status", { name: "Загрузка" })).toHaveCount(0);

/** What of the open place is off the grid, in words; an empty list when all is well. */
const offGrid = (place: Locator, finished: boolean, wide: boolean) =>
  place.evaluate(
    (el, [strict, desk]) => {
      const out: string[] = [];
      const box = (x: Element) => x.getBoundingClientRect();
      const near = (a: number, b: number) => Math.abs(a - b) <= 1;
      const name = (x: Element) => (x.textContent ?? "").trim().slice(0, 40);
      const body = el.closest(".setview__body");
      const all = (scope: Element, selector: string) => [...scope.querySelectorAll(selector)];
      if (body && body.scrollWidth > body.clientWidth) out.push("the place scrolls sideways");
      const edge = box(el).right;
      for (const row of all(el, ".setgroup__rows > .settings__row, .setlist > li")) {
        if (!near(box(row).right, edge))
          out.push(`${name(row)}: the row ends at ${box(row).right}, not ${edge}`);
        if (!strict) continue;
        if (box(row).height < 55) out.push(`${name(row)}: ${box(row).height} high`);
        for (const cell of all(row, ".settings__ctl, .setitem__menu")) {
          const last = box(cell.lastElementChild ?? cell).right;
          if (!near(last, edge)) out.push(`${name(row)}: the control ends at ${last}, not ${edge}`);
        }
        if (!desk) continue;
        for (const x of all(row, ".settings__ctl > .button, .setitem__act > .button")) {
          const { width } = box(x);
          if (!x.classList.contains("button--icon-only") && !near(width, 160) && !near(width, 328))
            out.push(`${name(row)}: a button ${width} wide`);
        }
        for (const x of all(row, ".settings__ctl > .uisel, .settings__ctl > .react-aria-ComboBox"))
          if (!near(box(x).width, 328)) out.push(`${name(row)}: a field ${box(x).width} wide`);
      }
      // one line between two rows, none over the first and none after the last
      for (const rows of strict ? all(el, ".setgroup__rows") : [])
        all(rows, ":scope > .settings__row").forEach((row, i) => {
          const s = getComputedStyle(row);
          const first = i === 0 && row === rows.firstElementChild;
          if (s.borderTopWidth !== (first ? "0px" : "1px") || s.borderBottomWidth !== "0px")
            out.push(`${name(row)}: lines ${s.borderTopWidth} and ${s.borderBottomWidth}`);
        });
      return out;
    },
    [finished, wide] as const,
  );

test("every place keeps the grid: one right edge, two widths of a button, no sideways scroll", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(isMobile ? { width: 375, height: 812 } : { width: 1280, height: 800 });
  await seed(page);
  const edges = new Set<number>();
  for (const id of OPEN) {
    const place = await openPlace(page, id);
    await loaded(place);
    expect(await offGrid(place, FINISHED.includes(id), !isMobile), id).toEqual([]);
    edges.add(await place.evaluate((el) => Math.round(el.getBoundingClientRect().right)));
  }
  // the place itself does not move from one to the next either
  expect([...edges]).toHaveLength(1);
});

test("the table of keys has one line between two rows", async ({ page }) => {
  const keys = await openPlace(page, "general/keys");
  // the keys of the field of a new record stand in a table of their own
  const tables = await keys.locator(".settings__keys").evaluateAll((all) =>
    all.map((table) =>
      [...table.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map((td) => {
          const s = getComputedStyle(td);
          return `${s.borderTopWidth}/${s.borderBottomWidth}`;
        }),
      ),
    ),
  );
  expect(tables).toHaveLength(2);
  for (const cells of tables) {
    expect(cells.length).toBeGreaterThan(1);
    expect(cells[0]).toEqual(["0px/0px", "0px/0px"]);
    for (const row of cells.slice(1)) expect(row).toEqual(["1px/0px", "1px/0px"]);
  }
});

test("the mark of the menu goes to the chosen row", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no mark: the list is not beside the place");
  await openPlace(page, "profile");
  const row = page.locator('.setwin [data-sec="general"]');
  await row.click();
  await still(page);
  const mark = await page.locator(".setwin .setview__mark").boundingBox();
  const at = await row.boundingBox();
  for (const side of ["x", "y", "width", "height"] as const)
    expect(Math.abs((mark?.[side] ?? 0) - (at?.[side] ?? -9)), side).toBeLessThanOrEqual(1);
});

test("on a phone the list and the place are shown by turns", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide window shows both");
  await page.goto("./?settings=menu");
  const win = page.getByRole("dialog", { name: "Настройки" });
  const general = win.getByRole("button", { name: "Общие", exact: true });
  const place = page.locator(".setwin .setview__page");
  await expect(general).toBeVisible();
  await expect(place).toBeHidden();

  await general.click();
  await expect(place).toBeVisible();
  await expect(general).toBeHidden();
  await place.getByRole("button", { name: "Клавиши" }).click();
  await expect(place.getByRole("heading", { name: "Клавиши" })).toBeVisible();
  await place.getByRole("button", { name: "Общие", exact: true }).click();
  await expect(place.getByRole("button", { name: "Клавиши" })).toBeFocused();

  await win.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(place).toBeHidden();
  await expect(general).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`no axe violations in «Атомы» and «Общие», ${theme} theme`, async ({ page }) => {
    test.setTimeout(60_000);
    await seed(page, theme);
    for (const id of FINISHED) {
      const place = await openPlace(page, id);
      await loaded(place);
      const r = await new AxeBuilder({ page }).include(".setwin").analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(
        bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
        id,
      ).toEqual([]);
    }
  });
}
