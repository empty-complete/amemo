import { chromium } from "@playwright/test";
const out = process.argv[2]; const states = (process.argv[3] ?? "idle").split(","); const t = process.argv[4] ?? "0.6";
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
for (const theme of ["dark", "light"]) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });
  await ctx.addInitScript((th) => { localStorage.setItem("amemo.theme", th); localStorage.setItem("amemo.locale", "ru"); }, theme);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") console.log("console:", m.text().slice(0, 300)); });
  for (const state of states) {
    await page.goto(`http://127.0.0.1:5179/ui/lab/crystal?state=${state}&t=${t}`);
    const spot = page.getByTestId("crystal-spot");
    await spot.waitFor();
    await page.waitForTimeout(1500);
    console.log(theme, state, await spot.locator(".cr").first().getAttribute("data-view"), await spot.locator("canvas").count());
    await spot.screenshot({ path: `${out}/spot-${state}-${theme}.png` });
    if (state === states[0]) await page.getByTestId("crystal-grid").screenshot({ path: `${out}/grid-${theme}.png` });
  }
  await ctx.close();
}
await browser.close();
