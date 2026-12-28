// Installed NSIS acceptance on the disposable Windows runner. Playwright attaches to the app's own WebView2.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect as baseExpect, chromium } from "@playwright/test";

const expect = baseExpect.configure({ timeout: 20_000 });
const exe = process.env.APP_EXE;
assert.equal(process.platform, "win32");
assert.ok(exe && process.env.RUNNER_TEMP && process.env.WEBVIEW_REPORT);
const report = process.env.WEBVIEW_REPORT;
const root = await mkdtemp(join(process.env.RUNNER_TEMP, "amemo-webview-"));
const state = join(root, "state");
const api = "http://127.0.0.1:8767/api/v1";
const runId = randomUUID();
const offlineTitle = `Офлайн ${runId}`;
const offlineText = `${offlineTitle}\n\n  сохранено без службы`;
await mkdir(report, { recursive: true });

// A fresh debug port for each launch prevents attaching to a WebView2 process still releasing its profile.
// profile: the port of the launch whose storage of the page (its tabs) this one opens; without it a new one.
async function installed(port, env, check, profile = port) {
  const cdp = `http://127.0.0.1:${port}`;
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      ...env,
      AMEMO_STATE: state,
      WEBVIEW2_USER_DATA_FOLDER: join(root, `profile-${profile}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
    stdio: "ignore",
  });
  let page;
  try {
    await expect
      .poll(
        async () => {
          assert.equal(child.exitCode, null, "installed application exited before WebView2 started");
          const res = await fetch(`${cdp}/json/version`).catch(() => null);
          return res?.ok ?? false;
        },
        { timeout: 90_000 },
      )
      .toBe(true);
    const browser = await chromium.connectOverCDP(cdp);
    const ctx = browser.contexts()[0];
    page = ctx.pages()[0] ?? (await ctx.waitForEvent("page", { timeout: 30_000 }));
    return await check(page, child);
  } catch (error) {
    if (!page) await diagnose(port);
    if (page && !page.isClosed()) {
      console.error(`Installed window at ${page.url()}`);
      await page.screenshot({ path: join(report, `failed-${port}.png`), timeout: 5000 }).catch(() => {});
    }
    throw error;
  } finally {
    if (child.exitCode === null) {
      execFileSync(exe, ["--quit"], { timeout: 90_000, windowsHide: true });
      await expect.poll(() => child.exitCode, { timeout: 60_000 }).toBe(0);
    }
  }
}

// Without an attached page there is no screenshot: record which WebView2 processes started and with which switches.
async function diagnose(port) {
  const script =
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'amemo|msedgewebview2' } | " +
    "Select-Object ProcessId, ParentProcessId, Name, CommandLine | Format-List | Out-String -Width 4096";
  let text = `debug port ${port}\n`;
  try {
    text += execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 60_000,
    });
  } catch (error) {
    text += `process list failed: ${error}\n`;
  }
  for (const dir of [join(state, "logs"), join(process.env.LOCALAPPDATA ?? "", "amemo", "logs")]) {
    for (const name of await readdir(dir).catch(() => [])) {
      const body = await readFile(join(dir, name), "utf8").catch(() => "");
      text += `\n=== ${join(dir, name)}\n${body.slice(-8000)}`;
    }
  }
  console.error(text);
  await writeFile(join(report, `diagnose-${port}.txt`), text).catch(() => {});
}

/** A new profile opens on «Запись», one that was closed on the map (onMap) opens on the map. */
async function ready(page, onMap = false) {
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:8767\/ui\//, { timeout: 150_000 });
  await expect(page.locator('header[data-app="tauri"]')).toBeVisible();
  if (onMap) await expect(page).toHaveURL(/[?&]view=map/);
  else await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await passCard(page);
  await passWizard(page);
}

/** The first run asks for the Pass Card before anything else: «Готово» makes the key of this system user and signs the
 * card with it. The name is the login already; a login like «owner» is no name, then the field is empty. Later runs do
 * not ask. */
async function passCard(page) {
  const step = page.locator(".first__in");
  const shown = await step
    .waitFor({ timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  const name = step.getByRole("textbox", { name: "Имя", exact: true });
  if (!(await name.inputValue())) await name.fill("Проверка");
  await page.screenshot({ path: join(report, "pass-card.png") });
  await step.getByRole("button", { name: "Готово", exact: true }).click();
  await expect(step.getByRole("heading", { name: "Подписана" })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(2500); // the colours come in 1.9 s
  await page.screenshot({ path: join(report, "pass-card-signed.png") });
  await step.getByRole("button", { name: "Дальше", exact: true }).click();
}

/** The connection wizard opens by itself on the first run of the installed app: its picture goes into the report,
 * and every step is skipped («Пропустить» changes nothing on the runner). Later runs do not show it. */
async function passWizard(page) {
  const wizard = page.getByRole("dialog", { name: "Подключение amemo" });
  const shown = await wizard
    .waitFor({ timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  await page.screenshot({ path: join(report, "connection-wizard.png") });
  for (let step = 0; step < 4 && (await wizard.isVisible()); step++) {
    for (const name of ["Пропустить", "Дальше", "Готово"]) {
      const button = wizard.getByRole("button", { name, exact: true });
      if (await button.isVisible()) {
        await button.click();
        break;
      }
    }
    await page.waitForTimeout(300);
  }
  await expect(wizard).toHaveCount(0);
}

async function get(page, path) {
  const response = await page.request.get(`${api}${path}`);
  assert.ok(response.ok(), `GET ${path}: ${response.status()}`);
  return response.json();
}

/** The shell's new-window hook: window.open and a link with target=_blank open no second webview; the shell logs
 * that the page went to the person's browser. */
/** «Обновить» in Settings: the service page may call update_now (capabilities/service.json) with the word of the
 * service, and the shell runs it — with no manifest server the answer is a network error, not a refusal. */
async function updateNow(page) {
  const answer = await page.evaluate(async () => {
    try {
      const said = await fetch("/api/v1/desktop/word").then((r) => r.json());
      return { ok: true, value: await window.__TAURI__.core.invoke("update_now", { word: said.word }) };
    } catch (e) {
      return { ok: false, value: String(e) };
    }
  });
  assert.ok(!answer.ok, `update_now found an update on a dead address: ${JSON.stringify(answer)}`);
  assert.ok(
    !/^word$|unavailable|not allowed|denied|permission/i.test(answer.value),
    `update_now refused: ${answer.value}`,
  );
}

async function externalLinks(page) {
  const pages = page.context().pages().length;
  await page.evaluate(() => {
    window.open("https://example.invalid/amemo-window-open", "_blank", "noopener,noreferrer");
    const a = Object.assign(document.createElement("a"), {
      href: "https://example.invalid/amemo-target-blank",
      target: "_blank",
      rel: "noreferrer",
    });
    document.body.append(a);
    a.click();
    a.remove();
  });
  const logged = async () => {
    let text = "";
    // the shell writes its log beside its exe (paths.rs: the folder of the program)
    text += await readFile(join(dirname(exe), "logs", "app.log"), "utf8").catch(() => "");
    return (text.match(/ссылка в браузер: example\.invalid/g) ?? []).length;
  };
  await expect.poll(logged, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  assert.equal(page.context().pages().length, pages, "a new window opened inside the app");
  await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:8767\/ui\//);
}

async function deviceFiles() {
  return (await readdir(join(state, "drafts"))).filter((name) => /^[a-f0-9]{32}\.json$/.test(name));
}

// the manifest address of this launch answers nothing: «Обновить» reaches the shell's update_now and fails on the
// network, so nothing can be installed here
const keyboard = await installed(
  19171,
  { AMEMO_UPDATE_URL: "http://127.0.0.1:9/latest.json" },
  async (page, child) => {
    await ready(page);
    await externalLinks(page);
    await updateNow(page);
    const before = await get(page, "/base");
    await page.keyboard.press("Control+k");
    const search = page.getByRole("search").getByRole("combobox");
    await expect(search).toBeFocused();
    await page.keyboard.press("Control+n");
    await expect(page.locator("textarea[data-home-input]")).toBeFocused();
    await page.getByRole("link", { name: "Карта памяти", exact: true }).click();
    await expect(page).toHaveURL(/[?&]view=map/);
    await page.keyboard.press("Control+k");
    await expect(search).toBeFocused();
    await page.keyboard.press("Control+n");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    // Ctrl+N has closed the search: nothing is left over the page
    await expect(sheet).toHaveCount(0);
    await page.keyboard.press("Control+n");
    const field = sheet.getByRole("textbox");
    await expect(field).toBeFocused();
    const first = `Клавиатура ${runId}`;
    const last = "Second line cafe\u0301";
    await page.keyboard.insertText(first);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText(last);
    await expect(field).toHaveValue(`${first}\n${last}`);
    await page.screenshot({ path: join(report, "keyboard.png") });
    // Closing the sheet confirms the submission. Its generation-specific device
    // cleanup runs separately and must finish before the window is hidden.
    const [submitted, removed] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${api}/submit` && r.request().method() === "POST"),
      page.waitForResponse((r) => r.url().startsWith(`${api}/drafts/`) && r.request().method() === "DELETE"),
      page.keyboard.press("Control+Enter"),
    ]);
    assert.equal(submitted.status(), 200);
    assert.equal(removed.status(), 204);
    assert.ok(new URL(removed.url()).searchParams.get("updated"));
    assert.deepEqual(await deviceFiles(), [], "online capture left a pending device draft");
    const [{ ref }] = (await submitted.json()).records;
    await expect(sheet).toHaveCount(0);
    const record = await get(page, `/records/${ref}`);
    assert.ok(Object.values(record.payload.body).includes(`${first}\n${last}`));
    assert.match(record.agent, /^person:/);
    assert.equal((await get(page, "/base")).counts.atoms, before.counts.atoms + 1);
    // WM_CLOSE follows the user's close-to-tray path. Submit after the window
    // is hidden, so an already completed foreground step cannot satisfy this check.
    const closeToTray = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;
public static class TrayCheck {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}'
$window = (Get-Process -Id ${child.pid}).MainWindowHandle
if ($window -eq 0) { throw "missing main window" }
if (![TrayCheck]::PostMessage($window,16,0,0)) { throw "could not close window" }
for ($i=0; $i -lt 100 -and [TrayCheck]::IsWindowVisible($window); $i++) { Start-Sleep -Milliseconds 100 }
if ([TrayCheck]::IsWindowVisible($window)) { throw "window did not hide" }`;
    execFileSync("powershell", ["-NoProfile", "-Command", closeToTray], { timeout: 20_000 });
    const queued = await page.request.post(`${api}/catalyst/jobs`, {
      data: {
        client_key: runId,
        intent: "usage",
        thread: "tray",
        context: { scope: { atoms: [], crystals: [] } },
        limits: {},
      },
    });
    assert.equal(queued.status(), 202);
    const { id } = await queued.json();
    await expect.poll(async () => (await get(page, `/catalyst/jobs/${id}`)).state).toBe("completed");
    assert.deepEqual(await deviceFiles(), [], "a pending device draft appeared in the tray");
    return { ref, vault: before.base_id, initialAtoms: before.counts.atoms };
  },
);

await expect
  .poll(async () => (await fetch("http://127.0.0.1:8767/health").catch(() => null))?.ok ?? false)
  .toBe(false);

// A copy lets us restore PostgreSQL while the failed window is open. The installed settings stay intact.
const actualConfig =
  process.env.AMEMO_CONFIG ?? join(process.env.USERPROFILE, ".config", "amemo", "amemo.toml");
const original = await readFile(actualConfig, "utf8");
const faultConfig = join(root, "outage.toml");
const pgBin = /^pg_bin\s*=.*$/m;
assert.match(original, pgBin);
await writeFile(
  faultConfig,
  original.replace(pgBin, () => `pg_bin = ${JSON.stringify(join(root, "unavailable-postgres"))}`),
);
const outage = { AMEMO_CONFIG: faultConfig };
const saved = await installed(19172, outage, async (page) => {
  const panel = page.getByRole("region", { name: "Записать, пока amemo остановлен" });
  await expect(panel).toBeVisible({ timeout: 150_000 });
  assert.equal(new URL(page.url()).hostname, "tauri.localhost");
  const health = await fetch("http://127.0.0.1:8767/health").catch(() => null);
  assert.ok(!health?.ok, "the service must be unavailable during device capture");
  await panel.getByRole("textbox").fill(offlineText);
  await panel.getByRole("button", { name: "Сохранить на устройстве" }).click();
  await expect(panel.getByRole("status")).toHaveText("Сохранено на устройстве");
  await expect(panel.getByRole("button", { name: offlineTitle })).toBeVisible();
  await page.screenshot({ path: join(report, "offline-draft.png") });
  const dir = join(state, "drafts");
  const files = await deviceFiles();
  assert.equal(files.length, 1);
  const file = join(dir, files[0]);
  const draft = JSON.parse(await readFile(file, "utf8"));
  assert.equal(draft.text, offlineText);
  assert.equal(draft.vault, keyboard.vault);
  return file;
});
assert.equal(JSON.parse(await readFile(saved, "utf8")).text, offlineText);

async function recovered(page, onMap) {
  await ready(page, onMap);
  const base = await get(page, "/base");
  assert.equal(base.base_id, keyboard.vault);
  assert.equal(base.counts.atoms, keyboard.initialAtoms + 2);
  const records = await get(page, "/records?target=atom&limit=200");
  const matches = records.items.filter((r) => r.label === offlineTitle);
  assert.equal(matches.length, 1);
  const record = await get(page, `/records/${matches[0].ref}`);
  assert.equal(record.payload.body.ru, offlineText);
  assert.match(record.agent, /^person:/);
  await assert.rejects(readFile(saved), { code: "ENOENT" });
  return record.ref;
}
const delivered = await installed(19173, outage, async (page) => {
  const panel = page.getByRole("region", { name: "Записать, пока amemo остановлен" });
  await expect(panel).toBeVisible({ timeout: 150_000 });
  await panel.getByRole("button", { name: offlineTitle }).click();
  await expect(panel.getByRole("textbox")).toHaveValue(offlineText);
  await writeFile(faultConfig, original);
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  return recovered(page);
});
assert.ok(delivered);
// the first launch left its window on the map: the same storage opens there again
assert.equal(await installed(19174, {}, (page) => recovered(page, true), 19171), delivered);
await writeFile(
  join(report, "receipt.json"),
  JSON.stringify({ runId, keyboard, offline: delivered }, null, 2),
);
console.log(
  `Installed WebView2 accepted keyboard capture ${keyboard.ref} and recovered ${delivered} across two starts.`,
);
