// General, its pages, search, folder and model. All changes below stop at the replies of the sample.
import { asPage } from "./as-page.mjs";
import { atWidths, newsScene } from "./news-scenes.mjs";

const names = [
  "general-backup-off",
  "general-backup-known",
  "general-backup-on",
  "general-backup-first",
  "general-backup-away",
  "general-backup-failed",
  "general-backup-field",
  "general-backup-refused",
  "general-backup-turned-on",
  "general-backup-turned-on-no",
  "general-backup-turned-on-yes",
  "general-backup-turned-on-done",
  "general-backup-turned-off",
  "general-backup-again",
  "general-backup-often",
  "general-backup-keep",
  "general-backup-find",
  "general-keys",
  "general",
  "settings-menu",
  "general-loading",
  "general-failed",
  "general-offline",
  "general-found",
  "general-unseen",
  "general-failed-switch",
  "general-select",
  "general-search",
  "general-search-none",
  "general-dictation",
  "general-dictation-hint",
  "general-dictation-loading",
  "general-dictation-none",
  "general-dictation-menu",
  "general-dictation-ask",
  "general-model",
  "general-model-checking",
  "general-model-facts",
  "general-model-warn",
  "general-model-refused",
  "general-model-unclear",
  "general-model-space",
  "general-model-progress",
  "general-model-guard",
  "general-model-test",
  "general-model-done",
  "shell-news-backup",
];

const folder = "D:\\Архив\\Мои бэкапы\\amemo";
function yesterday() {
  const at = new Date();
  at.setDate(at.getDate() - 1);
  at.setHours(21, 40, 0, 0);
  return at.toISOString();
}

function problem(route, code, extra = {}) {
  return route.fulfill({
    status: 409,
    contentType: "application/problem+json",
    json: { title: code, code, status: 409, ...extra },
  });
}

async function copies(page, state) {
  const empty = !state || ["off", "field"].includes(state) || state.startsWith("turned-on");
  const reason = state === "away" ? "away" : ["again", "failed"].includes(state) ? "full" : null;
  let copy = {
    on: !empty && state !== "known",
    folder: empty ? null : folder,
    every: "day",
    keep: 10,
    last: empty || state === "first" || reason === "full" ? null : yesterday(),
    state: reason ? "failed" : state === "first" ? "running" : "idle",
    reason,
    name: null,
  };
  await page.route("**/api/v1/autobackup", (route) => {
    if (route.request().method() === "PUT") {
      if (state === "refused") return problem(route, "path");
      copy = { ...copy, ...route.request().postDataJSON() };
      if (state === "turned-on-yes") copy.state = "running";
      if (state === "turned-on-done") copy.last = new Date().toISOString();
    }
    return route.fulfill({ json: copy });
  });
  await page.route("**/api/v1/autobackup/run", (route) => {
    copy = { ...copy, state: "idle", reason: null, last: new Date().toISOString() };
    return route.fulfill({ status: 202, json: copy });
  });
  // The desktop picker belongs to the system. Its answer, including cancellation, is all the page sees.
  if (state.startsWith("turned-on"))
    await page.addInitScript(
      ({ state, folder }) => {
        window.__TAURI__ = {
          core: {
            async invoke(op) {
              if (op !== "pick_folder" || state === "turned-on-no") return null;
              if (state === "turned-on") return new Promise(() => {});
              return folder;
            },
          },
        };
      },
      { state, folder },
    );
}

async function speech(page, name, hold) {
  const none = name === "general-dictation-none";
  const medium = {
    id: "Systran/faster-whisper-medium",
    label: "Whisper Medium",
    link: "https://huggingface.co/Systran/faster-whisper-medium",
    bytes: 1_528_000_000,
    license: "MIT",
    languages: ["ru", "en"],
    russian: true,
    free: 84_000_000_000,
    heavy: false,
    installed: false,
  };
  const exact = {
    id: "sample/large",
    name: "exact",
    label: "Whisper Large",
    installed: false,
    size_mb: 1620,
  };
  const state = {
    model: none ? null : "sample/small",
    language: none ? "auto" : "ru",
    runtime: true,
    downloading: null,
    download: null,
    failure: null,
    models: [
      { id: "sample/base", name: "fast", label: "Whisper Base", installed: false, size_mb: 148 },
      { id: "sample/small", name: "normal", label: "Whisper Small", installed: !none, size_mb: 486 },
      exact,
    ],
  };
  function job({ id, label }, total, phase = "downloading") {
    state.downloading = id;
    state.download = { model: id, label, phase, bytes: 612_000_000, total };
  }
  if (name === "general-dictation-loading") job(exact, 1_620_000_000);
  await page.route("**/api/v1/speech", (route) => route.fulfill({ json: state }));
  await page.route("**/api/v1/speech/warm", (route) => route.fulfill({ json: { model: state.model } }));
  await page.route("**/api/v1/speech/models/check", async (route) => {
    if (name === "general-model-checking") await hold;
    if (name === "general-model-unclear") return problem(route, "speech_model_id");
    if (name === "general-model-refused") return problem(route, "speech_model_ggml");
    if (name === "general-model-space") return problem(route, "speech_no_space", { needed: 3_100_000_000 });
    if (name === "general-model-warn")
      Object.assign(medium, { license: null, languages: [], russian: false });
    return route.fulfill({ json: medium });
  });
  await page.route("**/api/v1/speech/models", (route) => {
    if (name === "general-model-done")
      state.models.push({ id: medium.id, label: medium.label, name: null, size_mb: 1528, installed: true });
    else job(medium, medium.bytes, name === "general-model-test" ? "testing" : "downloading");
    return route.fulfill({ status: 202, json: state });
  });
  return medium.link;
}

async function sample(page, name, hold) {
  await page.route("**/api/v1/session", async (route) => {
    if (name === "general-loading") await hold;
    if (name === "general-failed") return route.fulfill({ status: 500, json: { code: "internal" } });
    const response = await asPage(route);
    const person = { role: null, owner: true, local: true, off: [], can_write: true };
    return route.fulfill({ response, json: { ...(await response.json()), ...person } });
  });
  const found = name === "general-found";
  await page.route("**/api/v1/updates", (route) =>
    route.request().method() === "PUT"
      ? problem(route, "auto_update_off")
      : route.fulfill({
          json: {
            current: "0.1.0a20",
            latest: found ? { version: "0.1.0a21", url: null } : null,
            state: found ? "available" : "idle",
            install: "pip",
            auto: true,
            auto_locked: false,
            rolled_back: null,
            message: name === "general-unseen" ? "Update check failed: offline" : "",
          },
        }),
  );
  await page.route("**/api/v1/settings/documents", async (route) => {
    const response = await asPage(route);
    const search = { state: "works", on: true, locked: false, missing: 0 };
    return route.fulfill({ response, json: { ...(await response.json()), search } });
  });
  await copies(page, name.startsWith("general-backup-") ? name.slice("general-backup-".length) : "");
  return speech(page, name, hold);
}

export default ({ t, open, openPlace, shot, phone, base }) => {
  const buttonNamed = (where, name) => where.getByRole("button", { name, exact: true });
  const button = (where, key) => buttonNamed(where, t(key));
  const select = (where, key) => where.getByRole("button", { name: new RegExp(`${t(key)}$`) }).click();

  async function backup(page, state) {
    const group = page.locator('[data-need="autobackup"]');
    const toggle = group.getByRole("switch");
    await toggle.waitFor();
    await group.evaluate((el) => el.scrollIntoView({ block: "start" }));
    if (state.startsWith("turned-") || state === "field") await toggle.click();
    if (state === "refused") {
      await button(group, "autoBackup.choose").click();
      const path = group.getByRole("textbox");
      await path.fill("Бэкапы");
      await path.press("Enter");
      await group.getByRole("alert").waitFor();
    }
    if (state === "again") await button(group, "autoBackup.run").click();
    if (state === "again" || state === "turned-on-done") await group.getByText(t("autoBackup.now")).waitFor();
    if (state === "turned-on-yes") await group.getByText(t("autoBackup.busy")).waitFor();
    if (state === "often") await select(group, "autoBackup.every");
    if (state === "keep") await select(group, "autoBackup.count");
  }

  async function models(page, name, link) {
    await openPlace(page, "general/dictation");
    const rows = page.locator(".setwin .setlist");
    await rows.waitFor();
    if (name === "general-dictation-hint")
      await page.locator(".setwin .setgroup__head .infotip__btn").click();
    if (name === "general-dictation-menu" || name === "general-dictation-ask") {
      await buttonNamed(rows, `${t("record.more")}, ${t("speech.normal")}`).click();
      if (name.endsWith("-ask")) await page.getByRole("menuitem").click();
    }
    if (!name.startsWith("general-model")) return;
    await button(page.locator(".setwin"), "speech.add").click();
    const modal = page.getByRole("dialog", { name: t("speech.custom"), exact: true });
    const field = modal.getByRole("textbox");
    await field.waitFor();
    if (name === "general-model") return;
    const other = "https://huggingface.co/ggerganov/whisper.cpp";
    await field.fill(name.endsWith("-unclear") ? "Whisper" : name.endsWith("-refused") ? other : link);
    await button(modal, "speech.check").click();
    if (name.endsWith("-checking")) return modal.getByText(t("speech.testing")).waitFor();
    if (["refused", "unclear", "space"].includes(name.split("-").at(-1))) {
      await modal.getByRole("alert").waitFor();
      return;
    }
    await modal.locator(".speech-facts").waitFor();
    if (name.endsWith("-warn")) return modal.locator(".speech-facts .infotip__btn").first().click();
    if (name.endsWith("-facts")) return;
    await button(modal, "speech.download").click();
    if (name.endsWith("-done")) return button(modal, "speech.choose").waitFor();
    if (name.endsWith("-test")) return modal.getByText(t("speech.testing")).waitFor();
    await modal.getByRole("progressbar").waitFor();
    if (name.endsWith("-guard")) {
      await page.keyboard.press("Escape");
      await button(modal, "speech.back").waitFor();
    }
  }

  async function show(page, name, hold) {
    const link = await sample(page, name, hold);
    if (name === "shell-news-backup") {
      const news = await newsScene(page, "backup");
      news.rows[0].values.last = yesterday();
      await open(page, "/ui/news");
      return page.locator(".needs").waitFor();
    }
    if (name.startsWith("general-dictation") || name.startsWith("general-model"))
      return models(page, name, link);
    if (name === "general-keys") {
      await page.addInitScript(() => {
        Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
      });
      return openPlace(page, "general/keys");
    }
    const query = { "general-backup-find": "бэкап", "general-search": "ди", "general-search-none": "погода" };
    if (name === "settings-menu" || query[name]) {
      await open(page, "/ui/?settings=menu");
      const field = page.locator(".setwin").getByRole("searchbox", { name: t("settings.find") });
      await field.waitFor();
      if (query[name]) await field.fill(query[name]);
      return;
    }
    if (name === "general-loading" || name === "general-failed") {
      await page.goto(base + "/ui/?settings=general");
      const state = name === "general-loading" ? ".setgray" : ".region-msg";
      return page.locator(`.setview__body ${state}`).first().waitFor();
    }
    await openPlace(page, "general");
    const win = page.locator(".setwin");
    if (name.startsWith("general-backup-")) return backup(page, name.slice("general-backup-".length));
    if (name === "general-select") await select(win, "settings.theme");
    if (name === "general-offline") {
      await page.route("**/api/v1/**", (route) => route.abort());
      await win.locator(".setlost").waitFor({ timeout: 30_000 });
    }
    if (["general-found", "general-unseen", "general-failed-switch"].includes(name)) {
      await win.locator(".setview__body").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      if (name === "general-unseen") await win.locator(".setfault .infotip__btn").click();
      if (name === "general-failed-switch") {
        await win.getByRole("switch", { name: t("updates.auto") }).click();
        await win.locator(".setfault").waitFor();
      }
    }
  }

  const scenes = {};
  for (const name of names)
    scenes[name] = async (page) => {
      let release;
      const hold = new Promise((resolve) => {
        release = resolve;
      });
      try {
        await show(page, name, hold);
        await atWidths(page, phone, (suffix) => shot(page, name + suffix));
      } finally {
        release();
      }
    };
  return scenes;
};
