import { expect, test } from "@playwright/test";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test("settings saved under the old name are moved once on startup", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("amemo.sky.scope", JSON.stringify({ kind: "fact" }));
    localStorage.setItem("amemo.core.off", JSON.stringify(["sky.record"]));
    localStorage.setItem("amemo.side", JSON.stringify({ width: 440, tab: "sky", collapsed: false }));
  });
  await page.goto("./");
  const stored = await page.evaluate(() => ({
    scope: localStorage.getItem("amemo.map.scope"),
    old: localStorage.getItem("amemo.sky.scope"),
    off: localStorage.getItem("amemo.core.off"),
    side: localStorage.getItem("amemo.side"),
  }));
  expect(stored).toEqual({
    scope: '{"kind":"fact"}',
    old: null,
    off: '["map.record"]',
    side: '{"width":440,"tab":"map.record","collapsed":false}',
  });
  // the neighbourhood tab that was switched off under the old id stays off
  await page.goto(`./atom/${A3}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Окрестность" })).toHaveCount(0);
});
