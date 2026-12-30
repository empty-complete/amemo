// The list, its questions and the three settings pages. All documents and service answers here are fixtures.
const states = `
 settings-library-menu settings-library-manager settings-library-reading settings-library-hint
 settings-style settings-style-loading settings-style-own settings-style-bad-file
 settings-style-offline settings-style-failed settings-search settings settings-loading settings-failed
 settings-offline settings-gone settings-scans-off settings-language settings-language-failed
 settings-no-language settings-many settings-menu settings-hint settings-choose settings-none
 settings-library settings-library-loading settings-library-failed settings-library-offline
 settings-library-none settings-library-look settings-library-closed settings-library-silent
 settings-library-old settings-library-wsl settings-library-ready settings-library-partial
 settings-library-part settings-library-nothing settings-library-many settings-library-groups
 settings-library-access list-what list-whole list list-loading list-failed list-offline list-empty
 list-well list-looking list-cut list-many list-one list-finding list-found list-left list-maybe
 list-extra list-removing list-scans list-scans-language list-waiting list-adding list-chosen
 list-removed list-nothing list-drop list-missing list-add list-more list-line-menu list-hint
 list-chosen-menu list-hover list-delete list-fold list-filter list-toast list-panel list-extra-done
 list-fill list-send twins twins-done changed changed-answered link link-look link-found link-known
 link-none link-bad link-offline references references-menu export export-menu import retracted
 retracted-look retracted-done files twins-swap references-own-style list-retracted list-merged
 link-retracted retracted-found retracted-failed import-unread import-nothing import-wrong
`
  .trim()
  .split(/\s+/);

const id = (i) => `0193b7c2-5e1a-7d40-9f2e-${String(i).padStart(12, "0")}`;
const now = "2026-12-28T17:04:00Z";
const names = [
  "Прочность стекла при изгибе",
  "Подбор толщины защитного покрытия для конструкций в условиях Крайнего Севера",
  "Городской ветер",
  "Тепловые мосты в ограждающих конструкциях",
  "Оптика тонких плёнок",
  "Результаты измерений",
  "Стальные конструкции",
  "Протокол испытаний",
];
const authors = ["Иванов", "Ветрова", "Петров", "Орлова"];
const collections = names.map((name, i) => ({ key: `C000000${i}`, name, parent: null }));
/** The same article as each style writes it. */
const styles = [
  ["elsevier-with-titles", "Elsevier", "[1] А.П. Иванов, Прочность стекла, Материалы 12 (2020) 34–40."],
  ["ieee", "IEEE", "[1] А. П. Иванов, «Прочность стекла», Материалы, т. 12, вып. 3, сс. 34–40, 2020."],
  ["apa", "APA", "Иванов, А. П. (2020). Прочность стекла. Материалы, 12(3), 34–40."],
  [
    "gost-2018",
    "ГОСТ",
    "Иванов, А. П. Прочность стекла / А. П. Иванов // Материалы. – 2020. – Т. 12, № 3. – С. 34–40.",
  ],
  ["own", "Glass Science", "Иванов А.П., «Прочность стекла», Материалы 12:3 (2020), 34–40."],
].map(([key, name, example], i) => ({
  id: key,
  origin: i === 4 ? "added" : "shipped",
  name,
  name_en: "Glass Science",
  example,
  purpose: i === 3 ? "list" : null,
  own_locale: false,
  sorts: false,
}));
const job = (kind, done, total, state = "running", result = {}) => ({
  id: id(90),
  kind,
  done,
  total,
  failed: 0,
  state,
  result,
  started_at: now,
});

async function fixtures(page, state, json) {
  const has = (suffix) => state.endsWith(`-${suffix}`);
  const settings = state.startsWith("settings");
  const library = state.includes("settings-library");
  const style = state.includes("settings-style");
  const issue = has("loading") || has("offline") || (has("failed") && !has("language-failed"));
  const pause = async (route) => {
    await new Promise((resolve) => page.once("close", resolve));
    await route.abort().catch(() => {});
  };
  const error = (route, code = "unavailable", status = 503) =>
    route.fulfill({
      status,
      contentType: "application/problem+json",
      body: JSON.stringify({ type: "about:blank", title: "Нет связи", code, status }),
    });
  const problem = (route) => (has("loading") ? pause(route) : has("offline") ? route.abort() : error(route));
  const route = (address, fn) => page.route((u) => u.pathname === `/api/v1/${address}`, fn);
  const answer = (address, body) => route(address, (r) => json(r, body));
  const langs = ["rus", "eng", "deu", "spa", "ita", "fra", "por", "pol"];
  let folder = has("none") ? "" : "D:\\Книги";
  await route("settings/documents", (r) => {
    if (settings && !library && !style && issue) return problem(r);
    if (r.request().method() !== "GET") {
      if (has("language")) return pause(r);
      if (has("language-failed")) return error(r);
      folder = r.request().postDataJSON().docs ?? folder;
    }
    const selected =
      has("no-language") || state === "list-scans-language" ? [] : langs.slice(0, has("many") ? 8 : 2);
    return json(r, {
      docs: { path: folder, exists: !has("gone"), locked: false },
      search: { on: false, state: "off", semantic: "off", locked: false },
      ocr: {
        mode: has("scans-off") ? "none" : "tesseract",
        languages: selected,
        choices: langs,
        installed: selected,
        working: selected,
        locked: false,
      },
    });
  });
  const split = ["part", "nothing", "many", "menu"].some(has);
  const picked = !split || has("nothing") || has("menu") ? [] : collections.slice(0, has("many") ? 7 : 2);
  const status =
    ["closed", "silent", "wsl"].find(has) ?? (has("access") ? "forbidden" : has("old") ? "version" : "ready");
  const shared = has("groups") ? [{ name: "Конструкции", library: "group:42" }] : [];
  await route("zotero", (r) => {
    if (library && issue) return problem(r);
    if (library && has("look") && r.request().url().includes("check=")) return pause(r);
    return json(r, {
      enabled: !has("none"),
      count: 214,
      notes: true,
      whole: !split,
      picked: picked.map((c) => c.key),
      groups: shared.map((g) => ({ ...g, count: 67, enabled: false })),
      read_at: has("ready") || split ? null : now,
      zotero: { state: status, count: 214 },
      job: has("reading")
        ? job("zotero", 96, 214)
        : has("partial")
          ? { ...job("zotero", 211, 214, "done"), failed: 3 }
          : null,
    });
  });
  await answer("zotero/collections", { collections, groups: shared });
  await route("references/styles", (r) => {
    if (style && issue) return problem(r);
    if (r.request().method() !== "GET") return error(r, "style_broken", 422);
    return json(r, { styles, last: has("own-style") || has("own") ? "own" : styles[0].id });
  });
  const lines = names.map((label, i) => {
    const text = `[${i + 1}] ${authors[i % 4]} И. ${label}. Материалы, 2020, № 3. – С. 34–40.`;
    return { id: `atm:${id(i)}`, text, html: text, marks: [] };
  });
  await answer("references/list", { lines, missing: [], left: [], latex: "", style: styles[0].id });
  const rows = names.map((label, i) => ({
    id: id(i),
    card: id(i),
    label,
    object: id(i + 10),
    version: 1,
    name: label + ".pdf",
    type: "article-journal",
    author: authors[i % 4],
    year: String(2020 + (i % 4)),
    kind: "file",
    status: "checked",
    records: i === 0 ? 8 : i,
    state: i === 2 ? "not_found" : i === 4 ? "no_place" : i === 6 ? "no_file" : "in_place",
    retracted: i === 0 && has("retracted"),
    scan: i === 5,
    changed: i === 3,
  }));
  await route("documents", (r) => {
    const query = new URL(r.request().url()).searchParams;
    const disconnected = state === "list-offline";
    if (state.startsWith("list") && issue && (!disconnected || query.has("cursor"))) return problem(r);
    const filter = query.get("filter");
    const removed = rows.slice(0, 3).map((row, i) => ({
      ...row,
      merged: !i && has("merged") ? { id: id(70), label: names[1] } : null,
    }));
    const items =
      has("empty") || query.get("q")
        ? []
        : filter === "removed"
          ? removed
          : filter === "not_found"
            ? rows.slice(2, 3)
            : rows;
    return json(r, { items, cursor: disconnected ? "next" : null, no_card: 0 });
  });
  const held = ["Обзор.pdf", "Расчёт.pdf", "Схема.pdf", "Наблюдения.pdf"].map((name, i) => ({
    name,
    digest: String(i).repeat(64),
    size: 1024,
    cited: i === 1 ? 14 : 0,
  }));
  const options = {
    zotero_trash: { count: 2 },
    not_found: { count: has("left") || has("maybe") ? 1 : 3 },
    no_place: { count: 4, files: held },
    changed: { count: 2 },
    duplicates: { count: 5 },
    no_card: { count: 12 },
    scans: { count: 6 },
    extra: { count: 180, copies: 180, bytes: 1288490189, texts: 6, protected: 16 },
  };
  let codes = ["not_found", "no_place", "changed", "duplicates", "no_card", "extra"];
  if (["well", "empty", "looking", "cut", "adding", "removing", "finding"].some(has)) codes = [];
  if (has("many")) codes = Object.keys(options);
  if (has("one")) codes = ["not_found"];
  if (["waiting", "delete", "line-menu"].some(has)) codes = ["no_place"];
  if (has("scans") || has("language")) codes = ["scans"];
  if (["left", "maybe", "found", "missing", "filter"].some(has)) codes = ["not_found"];
  if (state.startsWith("twins")) codes = ["duplicates"];
  if (state.startsWith("changed")) codes = ["changed"];
  if (has("extra") || has("extra-done")) codes = ["extra"];
  if (has("toast")) codes = ["no_card"];
  let jobs = [];
  if (has("looking")) jobs = [job("care_look", 2, 12)];
  if (has("removing")) jobs = [job("care_extra", 74, 180)];
  if (has("finding")) jobs = [job("care_find", 6, 14)];
  if (has("maybe") || has("left")) {
    const offers = has("maybe") ? [{ id: id(5), label: names[0], name: "Прочность.pdf · Книги" }] : [];
    jobs = [job("care_find", 14, 14, "done", { offers, left: 1 })];
  }
  const filters = { all: has("empty") ? 0 : 264, removed: has("empty") || has("well") ? 0 : 3 };
  const care = () => ({
    filters,
    checked_at: now,
    due: false,
    partial: has("cut"),
    jobs,
    lines: codes.map((code) => ({ code, ...options[code] })),
  });
  await route("documents/care", (r) => json(r, care()));
  await route("documents/care/jobs", (r) => json(r, care()));
  for (const kind of ["find", "cards", "extra"]) {
    await route("documents/care/" + kind, (r) => {
      const result = kind === "find" ? { found: 2, left: 1 } : { bytes: 1288490189 };
      jobs = [job("care_" + kind, 12, 12, "done", result)];
      if (kind !== "find") codes = [];
      return json(r, jobs[0]);
    });
  }
  await answer("documents/jobs", {
    items: has("adding") ? [{ ...job("folder", 12, 48), folder: "Книги" }] : [],
  });
  await answer("documents/fill", { files: 3, plan: "preview" });
  await answer("documents/lookup", { cards: 3, recipients: [{ to: "doi", count: 2 }] });
  await route("documents/add", (r) => {
    if (has("look")) return pause(r);
    if (has("offline") || has("bad")) return error(r, has("bad") ? "identifier_invalid" : "lookup_offline");
    const bib = {
      title: names[0],
      author: [{ family: authors[0], given: "И." }],
      issued: { "date-parts": [[2020]] },
      "container-title": "Материалы",
      status: has("retracted") ? "retracted" : null,
    };
    const preview = has("none") ? {} : { line: lines[0].text, bib, known: has("known") ? id(0) : null };
    return json(r, { preview, added: [], refused: [] });
  });
  await answer("references/import/inspect", {
    entries: has("wrong") ? 0 : 50,
    new: has("nothing") ? 0 : 38,
    known: 12,
    unread: [14, 96, 210].map((line) => ({ line })),
    unread_count: has("unread") ? 3 : 0,
  });
  await route("documents/retractions/check", (r) => {
    if (has("look")) return pause(r);
    if (has("failed")) return error(r, "lookup_offline");
    const retracted = has("found") ? [id(0), id(1)] : [];
    const list = { source: "retraction_watch", fetched: now, written: retracted.length, proposals: 0 };
    return json(r, { checked: 50, retracted, ...list });
  });
  for (let i = 0; i < 2; i++) {
    await answer("documents/" + id(i), {
      ...rows[i],
      files: [{ name: rows[i].name }],
      bib: { author: [{ family: authors[i] }] },
    });
  }
  const item = {
    id: id(30),
    ref: "atm:" + id(0),
    label: "Расчёт",
    kind_or_class: "document",
    source: { object_name: "Расчёт.pdf" },
  };
  await answer("review/queue", { items: state === "twins-done" ? [] : [item] });
  await answer("review/items/" + item.id, {
    item,
    pair: { other: { ref: "atm:" + id(1) } },
    record: { ref: item.ref, payload: { sources: [{ object: id(8), quote: "1/200" }] } },
    changed_quotes: [{ position: 0, object: id(8), quote: "1/200", anchor: "1/250", page: 41, version: 3 }],
  });
  await answer("review/items/" + item.id + "/resolve", {});
}

async function settingsPage(page, state, { t, openPlace }) {
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async (cmd) => (cmd === "pick_folder" ? "D:\\Статьи" : null) } };
  });
  const at = state.startsWith("settings-style")
    ? "documents/library/style"
    : state.startsWith("settings-library")
      ? "documents/library"
      : "documents";
  await openPlace(page, state === "settings-search" ? "menu" : at);
  const win = page.locator(".setwin");
  const row = (key) =>
    win
      .locator(".settings__row")
      .filter({ hasText: t(key) })
      .first();
  const tip = (key) => row(key).locator(".infotip__btn").last().click();
  if (state === "settings-search")
    await win.getByRole("searchbox", { name: t("settings.find") }).fill("копии");
  if (state === "settings-library-manager")
    await row("zotero.manager").locator(".uisel button").first().click();
  if (state === "settings-library-hint") await tip("zotero.manager");
  if (state === "settings-library-access") await tip("zotero.status");
  if (state === "settings-menu" || state === "settings-library-menu")
    await win.locator(".chipfield__input").first().click();
  if (state === "settings-language" || state === "settings-language-failed") {
    await win.locator(".chipfield__input").first().click();
    await page
      .getByRole("option", { name: /Немецкий/ })
      .first()
      .click();
  }
  if (state === "settings-gone") await tip("docset.docs");
  if (state === "settings-hint") await row("docset.docs").locator(".infotip__btn").first().click();
  if (state === "settings-choose") await win.getByRole("button", { name: t("docs.do.choose") }).click();
  if (state === "settings-style-own" || state === "settings-style-bad-file") {
    await win.locator(".uifile").scrollIntoViewIfNeeded();
    if (state === "settings-style-bad-file") {
      await win.locator('.uifile input[type="file"]').setInputFiles({
        name: "example.csl",
        mimeType: "text/plain",
        buffer: Buffer.from("example"),
      });
      await win.getByText(t("styles.bad", { file: "example.csl" }), { exact: true }).waitFor();
    }
  }
}

async function documentsPage(page, state, { t, open, openMenu, phone }) {
  await open(page, "/ui/documents", 400);
  const head = page.locator(".docs-page__head");
  const care = page.locator(".docs-care");
  const bar = page.locator(".docs-select");
  const box = page.getByRole("dialog").last();
  const rows = page.locator(".docs-row");
  const press = (where, key) => where.getByRole("button", { name: t(key), exact: true }).click();
  const choose = (key) => page.getByRole("menuitem", { name: t(key), exact: true }).click();
  const add = () => press(head, "docs.do.add");
  const more = () => press(head, "record.more");
  const kind = state.split("-")[0];
  if (state === "list-offline") {
    await press(page, "docs.page.more");
    const fault = page.getByText(t("docs.page.disconnected"));
    await fault.waitFor();
    await fault.scrollIntoViewIfNeeded();
  }
  if (state === "list-what") await head.locator(".infotip__btn").click();
  if (state === "list-whole") {
    await rows.nth(1).locator(".docs-row__label").hover();
    await page.waitForTimeout(900);
  }
  if (state === "list-hover") await rows.first().hover();
  if (state === "list-panel") {
    if (phone) await openMenu(page);
    await page.locator(".sidebar__keeper").click();
    await page.locator("#agent-chat-panel .talk").waitFor();
  }
  if (state === "list-found") await press(care, "docs.file.do.find");
  if (state === "list-extra" || state === "list-extra-done") {
    await press(care, "docs.do.remove");
    if (state === "list-extra-done") await press(care, "docs.do.remove");
  }
  if (state === "list-toast") await press(care, "docs.do.create");
  if (state === "list-nothing") {
    await page.getByRole("searchbox", { name: t("docs.page.search") }).fill("нелинейность");
    await page.waitForTimeout(350);
  }
  if (state === "list-drop") {
    const dataTransfer = await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["example"], "Протокол.pdf"));
      return dt;
    });
    await page.locator(".docs-page").dispatchEvent("dragover", { dataTransfer });
  }
  if (state === "list-removed" || state === "list-merged") {
    const name = new RegExp(t("docs.filter.removed"));
    if (phone) {
      await page.locator(".docs-filters__small button").first().click();
      await page.getByRole("option", { name }).click();
    } else await page.locator(".docs-filters__set").getByRole("button", { name }).click();
  }
  if (state === "list-fold" || state === "list-hint") {
    await care.locator(":scope > button[aria-expanded=false]").click();
    if (state === "list-hint")
      await care.locator(".docs-task", { hasText: "повторов" }).locator(".infotip__btn").click();
  }
  if (state === "list-line-menu" || state === "list-delete") {
    await press(care, "record.more");
    if (state === "list-delete") await choose("docs.care.delete");
  }
  if (state === "list-missing" || state === "list-filter") {
    await press(care, "record.more");
    await choose("docs.care.show");
    if (phone && state === "list-filter") await page.locator(".docs-filters__small button").first().click();
  }
  if (state === "list-add") await add();
  if (state === "list-more") await more();
  if (state.startsWith("list-chosen") || state === "list-fill" || state === "list-send") {
    for (let i = 0; i < 3; i++) await rows.nth(i).locator(".uicheck").click();
    if (state !== "list-chosen") await press(bar, "docs.do.more");
    if (state === "list-fill" || state === "list-send") await choose("docs.page." + state.slice(5));
  }
  if (kind === "twins" || kind === "changed") {
    await press(care, "docs.care.see");
    if (state === "twins-swap") await box.locator(".docs-compare .uicheck").last().click();
    if (state === "changed-answered") await press(box, "docs.pair.leave");
  }
  if (kind === "link") {
    await add();
    await choose("docs.page.link");
    if (state !== "link") {
      await box.getByRole("textbox").fill(state === "link-bad" ? "10." : "10.5555/glass.2020");
      await press(box, "docs.file.do.find");
    }
  }
  if (["references", "export", "retracted"].includes(kind)) {
    await more();
    await choose("docs.page." + { references: "list", export: "export", retracted: "retract" }[kind]);
    if (state.endsWith("-menu")) await box.locator(".uisel button").first().click();
    if (kind === "retracted" && state !== "retracted") {
      await press(box, "docs.retract.do.check");
      const wait = box.getByText(t("docs.retract.wait"), { exact: true });
      await wait.waitFor({ state: state === "retracted-look" ? "visible" : "detached" });
    }
  }
  if (kind === "import" || kind === "files") {
    await add();
    const picker = page.waitForEvent("filechooser");
    await choose(kind === "files" ? "docs.page.files" : "docs.page.import");
    if (kind === "files") await (await picker).setFiles([]);
    else
      await (await picker).setFiles({
        name: "references.bib",
        mimeType: "text/plain",
        buffer: Buffer.from("example"),
      });
  }
}

// Keep the original list data and the names of the existing scenes. Use the actual localized controls.
async function listSizes(page, locale, { phone, open, json, shot }) {
  await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fixtures(page, "list", json);
  await open(page, "/ui/documents", 400);
  await page.locator(`html[lang="${locale}"] .docs-row`).first().waitFor();
  const add = page.locator(".docs-page__head button:has(.docs-add__plus)");
  const menu = page.getByRole("menu");
  const search = page.locator(".docs-search");
  const reveal = page.locator(".docs-row").nth(1).locator(".docs-row__reveal");
  for (const width of phone ? [390, 360] : [1440, 1024]) {
    const take = (state, extra) => shot(page, `documents-list-${state}-${locale}-${width}`, extra);
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await page.evaluate(async () => void (await document.fonts.ready));
    await take("closed");
    await search.focus();
    await take("search-focus");
    if (phone) {
      await reveal.tap();
      await take("full-title");
      await reveal.tap();
    }
    await add.press("Enter");
    await menu.waitFor();
    const panel = await page.locator(".palette.stepmenu").boundingBox();
    const field = await search.boundingBox();
    if (!panel || !field) throw new Error("Missing Add menu or document search field");
    await take("add", { menuWidth: panel.width, searchGap: field.y - panel.y - panel.height });
    await menu.getByRole("menuitem", { name: /ISBN/ }).click();
    const dialog = page.getByRole("dialog").last();
    await dialog.getByRole("textbox").fill("978-0-00-000000-2");
    await take("isbn");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
}

export default function documentScenes(ctx) {
  const scenes = {};
  for (const state of states) {
    const name = "documents-" + state;
    scenes[name] = async (page) => {
      await fixtures(page, state, ctx.json);
      if (state.startsWith("settings")) await settingsPage(page, state, ctx);
      else await documentsPage(page, state, ctx);
      await page.waitForTimeout(500);
      await ctx.shot(page, name);
    };
  }
  for (const locale of ["ru", "en"]) {
    scenes[`documents-list-sizes-${locale}`] = (page) => listSizes(page, locale, ctx);
  }
  return scenes;
}
