import { expect, test } from "@playwright/test";

test("settings saved under the old name are moved once on startup", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("amemo.sky.scope", JSON.stringify({ kind: "fact" }));
    localStorage.setItem("amemo.core.off", JSON.stringify(["sky.record"]));
  });
  await page.goto("./");
  const stored = await page.evaluate(() => ({
    scope: localStorage.getItem("amemo.map.scope"),
    old: localStorage.getItem("amemo.sky.scope"),
    off: localStorage.getItem("amemo.core.off"),
  }));
  expect(stored).toEqual({
    scope: '{"kind":"fact"}',
    old: null,
    off: '["map.record"]',
  });
});
