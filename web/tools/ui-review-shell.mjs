// Снимки страницы-образца аморфной оболочки (/ui/shell-demo, шаг 1 спецификации
// docs/superpowers/specs/2026-12-14-amemo-amorphous-shell-design.md) рядом со снимками tools/ui-review.mjs.
// Сцены: рамка; панель у каждого края закрытой, на середине роста и открытой; две панели у одного края; панели в
// углах; узкие панели; три панели сразу; элементы (капсула выбранного пункта, наведение, нажатие). На столе ещё
// дробные масштабы 1.25 и 1.5 — на них видны швы и волоски между рамкой и панелью, если они есть.
// Рядом — shell-perf.json: время расчёта контура и кадры живого открытия панели.
// Падает, если сцена не открылась или расчёт контура в среднем дольше миллисекунды.
// Запуск из web/: node tools/ui-review-shell.mjs <адрес службы> <light|dark> <desktop|phone> [папка]
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const base = (process.argv[2] ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const theme = process.argv[3] ?? "light";
const viewportName = process.argv[4] ?? "desktop";
const out = process.argv[5] ?? join(tmpdir(), "ui-review");
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
};
const device = VIEWPORTS[viewportName];
if (!device) throw new Error(`нет размера окна ${viewportName}`);
const phone = viewportName === "phone";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const failed = [];
const shots = [];

async function page(extra = {}) {
  const ctx = await browser.newContext({ ...device, ...extra, colorScheme: theme, locale: "ru-RU" });
  await ctx.addInitScript((th) => {
    try {
      localStorage.setItem("amemo.locale", "ru");
      localStorage.setItem("amemo.theme", th);
    } catch {
      // без хранилища — тема по умолчанию
    }
  }, theme);
  const p = await ctx.newPage();
  p.setDefaultTimeout(15_000);
  return p;
}

async function scene(p, name, query, file = name) {
  try {
    await p.goto(`${base}/ui/shell-demo${query}`);
    await p.locator(".amd .am-shell[data-ready]").waitFor();
    await p.waitForLoadState("networkidle").catch(() => {});
    await p.waitForTimeout(700);
    const path = `60-shell-${file}-${theme}-${viewportName}.png`;
    await p.screenshot({ path: join(out, path) });
    shots.push(path);
    console.log(path);
  } catch (e) {
    await p.screenshot({ path: join(out, `failed-60-shell-${file}.png`) }).catch(() => {});
    console.error(`сцена ${name}: ${e.message}`);
    failed.push({ scene: name, error: String(e.message).split("\n")[0] });
  }
}

const p = await page();
await scene(p, "frame", "?scene=frame");
const edges = phone ? ["right", "bottom"] : ["right", "top", "bottom", "left"];
for (const edge of edges)
  for (const [label, progress] of [
    ["closed", 0],
    ["mid", 0.5],
    ["open", 1],
  ])
    await scene(p, `${edge}-${label}`, `?scene=${edge}&p=${progress}`);
for (const s of phone ? [] : ["pair", "corner", "thin", "all"]) await scene(p, s, `?scene=${s}&p=1`);

// элементы: капсула на «Записи», наведение на «Отмена», нажатие на «Нажатие» (круг удерживается)
try {
  await p.goto(`${base}/ui/shell-demo?scene=elements`);
  await p.locator(".amd .am-shell[data-ready]").waitFor();
  await p.getByRole("tab", { name: "Источники" }).click();
  await p.waitForTimeout(800);
  const pressBox = await p.locator('[data-demo="press"]').boundingBox();
  await p.locator('[data-demo="hover"]').hover();
  await p.waitForTimeout(300);
  if (pressBox) {
    await p.mouse.move(pressBox.x + 12, pressBox.y + pressBox.height / 2);
    await p.mouse.down();
  }
  await p.waitForTimeout(600);
  const path = `60-shell-elements-${theme}-${viewportName}.png`;
  await p.screenshot({ path: join(out, path) });
  await p.mouse.up();
  shots.push(path);
  console.log(path);
} catch (e) {
  console.error(`сцена elements: ${e.message}`);
  failed.push({ scene: "elements", error: String(e.message).split("\n")[0] });
}

// скорость: расчёт контура (среднее по 2000 расчётам шести панелей) и живое открытие панели
const perf = { theme, viewport: viewportName };
try {
  await p.goto(`${base}/ui/shell-demo`);
  await p.locator(".amd .am-shell[data-ready]").waitFor();
  perf.pathMeanMs = await p.evaluate(() => window.__amorph.bench());
  await p.locator('[data-open-panel="catalyst"]').click();
  perf.frames = await p.evaluate(
    () =>
      new Promise((resolve) => {
        const deltas = [];
        let last = performance.now();
        const t0 = last;
        const step = (t) => {
          deltas.push(Math.round((t - last) * 10) / 10);
          last = t;
          if (t - t0 < 700) requestAnimationFrame(step);
          else resolve(deltas);
        };
        requestAnimationFrame(step);
      }),
  );
  perf.engine = await p.evaluate(() => window.__amorph.stats());
  const d = perf.frames.slice(1);
  perf.meanFrameMs = d.length ? Math.round((d.reduce((a, b) => a + b, 0) / d.length) * 10) / 10 : null;
  perf.maxFrameMs = d.length ? Math.max(...d) : null;
  // открытая панель держит фокус и закрывается по Esc
  perf.focusInPanel = await p.evaluate(() => !!document.activeElement?.closest(".am-panel"));
  await p.keyboard.press("Escape");
  await p.waitForTimeout(700);
  perf.closedByEsc = (await p.locator(".am-panel").count()) === 0;
  perf.focusBack = await p.evaluate(
    () => document.activeElement?.getAttribute("data-open-panel") === "catalyst",
  );
  if (perf.pathMeanMs > 1) failed.push({ scene: "perf", error: `контур ${perf.pathMeanMs} мс > 1 мс` });
  if (!perf.focusInPanel || !perf.closedByEsc || !perf.focusBack)
    failed.push({ scene: "focus", error: JSON.stringify(perf) });
} catch (e) {
  failed.push({ scene: "perf", error: String(e.message).split("\n")[0] });
}
await p.context().close();

// дробные масштабы: шов между рамкой и панелью виден прежде всего здесь
if (!phone)
  for (const scale of [1.25, 1.5]) {
    const z = await page({ deviceScaleFactor: scale });
    const tag = `x${String(scale).replace(".", "")}`;
    await scene(z, `pair-${tag}`, "?scene=pair&p=1", `pair-${tag}`);
    await scene(z, `right-mid-${tag}`, "?scene=right&p=0.5", `right-mid-${tag}`);
    await z.context().close();
  }

await browser.close();
writeFileSync(join(out, "shell-perf.json"), `${JSON.stringify({ ...perf, shots, failed }, null, 2)}\n`);
if (failed.length) {
  console.error(`не вышло: ${failed.map((f) => f.scene).join(", ")}`);
  process.exitCode = 1;
}
