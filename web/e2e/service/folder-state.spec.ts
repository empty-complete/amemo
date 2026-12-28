import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { stillProfile } from "../russian-profile";
import { chooseValue, NO_VALUE, selectButton, selectValue } from "../select";
import { openSampleCrystal } from "./sample-crystal";

type Branch = { name: string; folder: string; moved: string; record: string };
const test = base.extend<{ branch: Branch }>({
  branch: async ({ page }, use) => {
    await page.goto("./records");
    const crystal = await openSampleCrystal(page);
    await expect(row(page, "Архив")).toBeVisible();
    const headers = { origin: new URL(page.url()).origin };
    const name = `Astrolite-${randomUUID().slice(0, 8)}`;
    const folder = `${name}/Pages`;
    const listing = await page.request.get(`/api/v1/records?limit=100&crystal=${crystal}`);
    const records: { ref: string; folder: string | null; status: string }[] = (await listing.json()).items;
    // Use a live sample record. Other scenarios leave deprecated revisions in history.
    const record = records.find((r) => r.ref.startsWith("atm:") && r.status === "verified" && r.folder);
    if (!record) throw new Error("Missing sample atom");
    const place = (folder: string | null) =>
      page.request.patch(`/api/v1/records/${record.ref}/folder`, { headers, data: { folder } });
    expect((await place(folder)).ok()).toBe(true);
    try {
      await use({ name, folder, moved: `Архив/${name}`, record: record.ref });
    } finally {
      expect((await place(record.folder)).ok()).toBe(true);
    }
  },
});
// the address of playwright.service.config.ts
const SERVICE = `http://127.0.0.1:${process.env.AMEMO_E2E_PORT ?? 8768}`;
// the whole tree is in sight, as in folder-move.spec.ts: nothing scrolls while a branch is dragged
test.use({
  locale: "en-US",
  storageState: stillProfile(SERVICE),
  viewport: { width: 1280, height: 1400 },
});

const row = (page: Page, name: string) =>
  page.locator("#sidebar").getByRole("link", { name: new RegExp(`^${name} \\d+$`) });
const folderFilter = (page: Page) => selectButton(page, "Folder");
const filters = (page: Page) => page.getByRole("button", { name: /^Filters/ });
const panel = (page: Page) => page.getByRole("dialog", { name: "Filters" });
/** The choices of the map stand behind «Filters»; the map under the open panel is no longer read out. */
async function chooseFolder(page: Page, folder: string) {
  await filters(page).click();
  await chooseValue(page, folderFilter(page), folder);
  await panel(page).press("Escape");
}
const chosen = (page: Page, folder: string) =>
  page.getByRole("button", { name: `Remove the filter «${folder}»` });
const filteredList = (folder: string) => `./records?folder=${encodeURIComponent(folder)}`;

async function dragBranch(page: Page, branch: Branch) {
  await row(page, branch.name).dragTo(row(page, "Архив"));
  await expect(page.locator(`[data-folder-path="${branch.moved}"]`)).toBeFocused();
}

test("Home restores the moved descendant and renders its record", async ({ page, branch }) => {
  await page.goto("./?view=map");
  await chooseFolder(page, branch.folder);
  await expect(page.getByRole("application")).toHaveAccessibleName(/1 record,/);
  await page.goto("./records");
  await dragBranch(page, branch);
  await page.goto("./?view=map");
  await expect(filters(page)).toHaveAttribute("aria-expanded", "false");
  await expect(chosen(page, `${branch.moved}/Pages`)).toBeVisible();
  await expect(page.getByRole("application")).toHaveAccessibleName(/1 record,/);
  await filters(page).click();
  await expect(selectValue(folderFilter(page))).toHaveValue(`${branch.moved}/Pages`);
});

test("a previously saved missing folder can be cleared on Home", async ({ page, branch }) => {
  await page.goto("./?view=map");
  await chooseFolder(page, branch.folder);
  await expect(page.getByRole("application")).toHaveAccessibleName(/1 record,/);
  const renamed = await page.request.patch(`/api/v1/folders/${branch.name}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { path: `${branch.name}-external` },
  });
  expect(renamed.ok()).toBe(true);
  await page.goto("./?view=map");
  await expect(page.getByText("No links yet. They appear when there is a reason.")).toBeVisible();
  await expect(filters(page)).toHaveAttribute("aria-expanded", "false");
  await expect(chosen(page, branch.folder)).toBeVisible();
  await filters(page).press("Enter");
  await expect(selectValue(folderFilter(page))).toHaveValue(branch.folder);
  await panel(page).getByRole("button", { name: "Clear filters" }).press("Enter");
  await panel(page).press("Escape");
  await expect(filters(page)).toBeFocused();
  await expect(page.getByRole("application")).toHaveAccessibleName(/Memory Map\. [1-9]\d+ records,/);
  await page.goto("./?view=map");
  await filters(page).click();
  await expect(selectValue(folderFilter(page))).toHaveValue(NO_VALUE);
});

test("the next note is actually stored in the moved default folder", async ({ page, branch }) => {
  await page.goto("./records");
  await row(page, branch.name).press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Atoms", exact: true }).click();
  const field = dialog.getByRole("combobox", { name: "Folder for new ones" });
  await field.fill(branch.folder);
  await field.press("Enter");
  await dialog.getByRole("button", { name: "Close" }).click();
  await dragBranch(page, branch);
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await dialog.getByRole("textbox").fill("Synthetic note after moving a folder");
  const placement = page.waitForResponse((r) => r.url().endsWith("/api/v1/records/move"));
  await page.keyboard.press("Control+Enter");
  const response = await placement;
  expect(response.ok()).toBe(true);
  const [ref] = response.request().postDataJSON().refs;
  try {
    const note = await page.request.get(`/api/v1/records/${ref}`);
    expect(await note.json()).toMatchObject({ folder: `${branch.moved}/Pages` });
  } finally {
    // The new note belongs to Inbox. Leave the sample archive in the main crystal.
    const cleared = await page.request.patch(`/api/v1/records/${ref}/folder`, {
      headers: { origin: new URL(page.url()).origin },
      data: { folder: null },
    });
    expect(cleared.ok()).toBe(true);
  }
});

for (const action of ["move", "inline rename"] as const) {
  test(`the open versions of a record tell of the folder event from a sidebar ${action}`, async ({
    page,
    branch,
  }) => {
    // in a narrower window the versions take the place of the sidebar
    await page.setViewportSize({ width: 1440, height: 1400 });
    // what changed no text (checks, statuses, folders and links) stands under one line, below the versions
    await page.goto(`./atom/${branch.record}?view=versions`);
    await page.getByRole("button", { name: /^Other changes/ }).click();
    const events = page.locator(".vs__events > li");
    await expect(events.first()).toBeVisible();
    const before = await events.count();
    const renamed = action === "move" ? branch.moved : `${branch.name}-renamed`;
    if (action === "move") {
      await dragBranch(page, branch);
    } else {
      await row(page, branch.name).press("Shift+F10");
      await page.getByRole("menuitem", { name: "Rename", exact: true }).press("Enter");
      const input = page.getByRole("textbox", { name: "Rename", exact: true });
      await input.fill(renamed);
      await input.press("Enter");
      await expect(row(page, renamed)).toBeVisible();
    }
    const history = await page.request.get(`/api/v1/records/${branch.record}/history`);
    const entries: { type: string; to?: string; at: string }[] = (await history.json()).events;
    const event = entries.find((e) => e.type === "folder" && e.to === `${renamed}/Pages`);
    if (!event) throw new Error("Missing folder event for the moved descendant");
    await expect(events).toHaveCount(before + 1);
    await expect(events.filter({ has: page.locator(`time[datetime="${event.at}"]`) })).toContainText("Pages");
  });
}

test("keyboard move rewrites the selected folder and returns focus to the closed drawer trigger", async ({
  page,
  branch,
}) => {
  await page.setViewportSize({ width: 412, height: 800 });
  await page.goto(filteredList(branch.folder));
  const trigger = page.getByRole("button", { name: "Menu", exact: true });
  await trigger.click();
  const source = row(page, branch.name);
  const choose = async () => {
    await source.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Move…" }).press("Enter");
  };
  await choose();
  await page.keyboard.press("Escape");
  await expect(source).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await choose();
  const dialog = page.getByRole("dialog");
  await selectButton(dialog, "Move to").click();
  await page.getByRole("option", { name: "Архив", exact: true }).click();
  await dialog.getByRole("button", { name: "Move", exact: true }).press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("folder")).toBe(`${branch.moved}/Pages`);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row(page, branch.name)).toBeVisible();
});
