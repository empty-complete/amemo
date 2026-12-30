// Scenes of tools/ui-review.mjs for the frame of the program: the head with its tabs, the left column, the menu «…»,
// a narrow window, a phone, the page of a team server and a service that does not answer. Nothing here changes the
// base. The program is the same page with a stand-in for its shell; its tabs are those kept from the last time.
import { asPage } from "./as-page.mjs";

export const only = {
  "frame-one": "desktop",
  "frame-three": "desktop",
  "frame-narrow": "desktop",
  "frame-menu-program": "desktop",
  "frame-phone": "phone",
};

/** Records of the sample whose pages stand in the tabs; the last one is in front. */
const RECORDS = [
  "Мачта М-2",
  "Датчик влажности В-2",
  "Метеостанция МС-1",
  "Точка росы по формуле Магнуса",
  "Иней на корпусе завышает показания В-2",
  "Датчик температуры Т-1",
  "Нужен ли обогрев В-2 зимой?",
  "Проверить крепление мачты после ветра",
];

export const program = (page) =>
  page.addInitScript(() => {
    Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
  });

/** A first visit: no suggestions and the same empty library behind the talk. */
export async function emptyHome(page, json) {
  const on = (path, body) =>
    page.route(
      (url) => url.pathname === `/api/v1/${path}`,
      (route) => json(route, body),
    );
  await on("thought-suggestions", []);
  await on("records", { items: [], total: 0 });
  await on("folders", { folders: [], unfiled: 0, total: 0, keeper: 0 });
  await page.route("**/api/v1/crystals", async (route) => {
    const body = await (await asPage(route)).json();
    const main = body.crystals.find((c) => c.main);
    return json(route, { ...body, crystals: [{ ...main, atoms: 0 }] });
  });
}

/** The same states of the service as scene 40, over a record. Each window must reach the whole button. */
export async function barScenes({ page, show, close, shot, find, phone }) {
  const record = `/ui/atom/${encodeURIComponent(await find(RECORDS[1]))}`;
  const figure = page.locator(".sbar__catalyst");
  const trouble = page.locator(".sbar__trouble");
  const load = async (mode) => {
    await show(mode, record);
    if (mode === 4 || mode === "full") {
      await page.clock.fastForward(21_000);
      await trouble.waitFor();
    }
    if (mode === "several") await trouble.filter({ hasText: /ещё 2/ }).waitFor();
  };
  const capture = async (state) => {
    const name = `frame-bar-${state}-${page.viewportSize().width}`;
    const bar = await figure.evaluate((el) => {
      const count = document.querySelectorAll(".sbar__catalyst [data-catalyst], .small [data-catalyst]");
      if (count.length !== 1) throw new Error("expected one figure in the bar with its window");
      const word = el.querySelector(".sbar__shown").textContent;
      if (word && word !== "Не подключён") throw new Error(`unexpected word beside Catalyst: ${word}`);
      const pop = document.querySelector(".small-pop");
      if (!pop) return { word };
      const box = pop.getBoundingClientRect();
      const foot = document.querySelector(".sbar__item[data-foot]").getBoundingClientRect();
      const line = document.querySelector(".sbar").getBoundingClientRect();
      const path = pop.querySelector(".small__shape path").getBoundingClientRect();
      const minimum = Math.min(352, innerWidth - 16);
      if (box.left > foot.left + 1 || box.right < foot.right - 1 || box.width < minimum)
        throw new Error("the window is narrower than its button");
      if (Math.abs(box.bottom - line.top) > 1 || path.bottom < foot.bottom - 1 || path.width < foot.width - 1)
        throw new Error("the window and its button do not share an outline");
      return { word, width: box.width, button: foot.width, outline: path.width };
    });
    await shot(page, name, { bar });
  };
  const press = async (state, button) => {
    await button.click();
    await page.locator(".small").waitFor();
    if (!phone) await page.locator(".small__shape path[d]").waitFor({ state: "attached" });
    await capture(state);
    await close();
  };
  await page.evaluate(() => localStorage.removeItem("amemo.migration"));
  if (phone) {
    await load(4);
    await press("sheet", trouble);
    return;
  }
  const limits = page.locator(".sbar__usage");
  const fold = async (folded) => {
    await page.locator(".bar__fold").click();
    await page.locator(folded ? "#sidebar[data-rail]" : "#sidebar:not([data-rail])").waitFor();
  };
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await load("usual");
    await capture("rest");
    await press("window-rest", figure);
    await load("think");
    await capture("think");
    await load("pass");
    await capture("pass");
    await press("window", figure);
    await press("limits", limits);
    await fold(true);
    await capture("rail");
    await fold(false);
    await load("failure");
    await capture("failed");
    if (width === 1440) {
      await fold(true);
      await press("window-rail", figure);
      await fold(false);
    }
    await load("signed-out");
    await figure.locator(".sbar__state").waitFor();
    if (await limits.count()) throw new Error("limits beside a signed-out figure");
    await capture("signed-out");
    await load("off");
    await figure.locator('[data-problem="off"]').waitFor();
    if (await figure.locator(".sbar__state").count()) throw new Error("word beside a switched-off figure");
    await capture("off");
    await press("window-off", figure);
    await load("full");
    await capture("full");
    if (width === 1440) await press("limits-three", limits);
    await load(4);
    await press("trouble", trouble);
  }
  for (const width of [820, 600, 400]) {
    if (width === 600) await program(page);
    await page.setViewportSize({ width, height: width === 820 ? 900 : 844 });
    await load(4);
    await press("window", figure);
    await press("limits", limits);
    await load("several");
    await press("trouble", trouble);
  }
}

export default ({ t, open, openMenu, shot, box, idle, find, json, phone }) => {
  /** The program with these pages in its tabs: [address, name, mark], the last one in front. */
  const withTabs = async (page, pages) => {
    await program(page);
    await page.addInitScript((kept) => {
      if (localStorage.getItem("amemo.tabs")) return;
      const tabs = kept.map(([href, name, mark], i) => ({
        id: `t${i}`,
        entries: [{ href, state: { __TSR_key: `k${i}`, __TSR_index: 0 }, slot: `k${i}` }],
        index: 0,
        name,
        mark,
        seen: i + 1,
      }));
      const people = [{ owner: "", tabs, front: `t${kept.length - 1}`, closed: [] }];
      localStorage.setItem("amemo.tabs", JSON.stringify({ v: 1, people }));
    }, pages);
    await open(page, "/ui/");
    await page.locator("main h1").first().waitFor();
  };
  const records = (names) =>
    Promise.all(
      names.map(async (name) => [`/ui/atom/${encodeURIComponent(await find(name))}`, name, "text"]),
    );
  const places = [
    ["/ui/news", t("nav.news"), "bell"],
    ["/ui/records", t("folders.all"), "stack"],
    ["/ui/documents", t("nav.documents"), "file"],
    ["/ui/drafts", t("drafts.title"), "text"],
  ];
  /** Where everything in the head stands. */
  const head = (page) =>
    page.locator(".bar > *, .bar [role=tab], .bar__plus").evaluateAll((els) =>
      els.map((el) => {
        const { x, y, width } = el.getBoundingClientRect();
        return `${el.className} ${x} ${y} ${width}`;
      }),
    );

  return {
    // Recent records, similar thoughts, the chosen crystal and its list, then a base without records.
    async "frame-pages"(page) {
      const home = page.locator(".thought-suggestions");
      const all = home.locator(".thought-suggestions__all");
      const field = page.locator("textarea[data-home-input]");
      const capture = async (state) => {
        const size = page.viewportSize();
        await shot(page, `frame-page-${state}-${size.width}`);
        if (phone) return;
        await page.setViewportSize({ width: 1024, height: 768 });
        await shot(page, `frame-page-${state}-1024`);
        await page.setViewportSize(size);
      };
      await open(page, "/ui/");
      await all.waitFor();
      await capture("write");
      await field.fill("Проверить крепление мачты");
      await home.locator('[aria-busy="false"] [data-thought-ref]').first().waitFor();
      if (await all.count()) throw new Error("all records among similar thoughts");
      await capture("near");
      await field.fill("");
      await all.waitFor();
      await all.click();
      await page.locator(".record-list .rowgrid__open").first().waitFor();
      await capture("all");
      await open(page, "/ui/");
      await home.locator(".crysel__btn").click();
      await page.locator(".crymenu [role=option]").nth(1).click();
      await page.waitForURL(/\?crystal=/);
      await all.waitFor();
      await capture("crystal");
      const crystal = new URL(page.url()).searchParams.get("crystal");
      await all.click();
      await page.locator(".record-list .rowgrid__open").first().waitFor();
      if (new URL(page.url()).searchParams.get("crystal") !== crystal) throw new Error("lost the crystal");
      await page.evaluate(() => localStorage.removeItem("amemo.crystal"));
      await emptyHome(page, json);
      await open(page, "/ui/");
      await field.waitFor();
      await home.waitFor({ state: "hidden" });
      if (await all.count()) throw new Error("all records on an empty page");
      await capture("empty");
    },
    async "frame-one"(page) {
      await program(page);
      await open(page, "/ui/");
      await page.getByRole("tab").waitFor();
      await shot(page, "frame-one", { head: await head(page) });
    },
    // three pages; then the column folded: nothing in the head moves by a pixel
    async "frame-three"(page) {
      await withTabs(page, [places[1], ...(await records(RECORDS.slice(-2)))]);
      const before = await head(page);
      await shot(page, "frame-three", { head: before });
      await page.locator(".bar__fold").click();
      await page.locator("#sidebar[data-rail]").waitFor();
      await page.waitForTimeout(500);
      const after = await head(page);
      await shot(page, "frame-three-folded", { head: after });
      if (before.join() !== after.join()) throw new Error("the head moved as the column was folded");
    },
    // twelve and the list of them: «⌄» of the full strip, on a phone the one button of the tabs
    async "frame-tabs-many"(page) {
      await withTabs(page, [...places, ...(await records(RECORDS))]);
      await shot(page, "frame-twelve", { tabs: await page.getByRole("tab").count() });
      await page.locator(".bar__all, .bar__one").click();
      await page.getByRole("menuitemradio").nth(11).waitFor();
      await shot(page, "frame-twelve-list", { menu: await box(page.locator(".fmenu")) });
    },
    // «…» of the program, then of a browser, where the tabs, the zoom and the way out are its own
    async "frame-menu-program"(page) {
      await withTabs(page, places.slice(0, 2));
      await page.keyboard.press("F10");
      await page.getByRole("menuitem", { name: t("menu.quit"), exact: true }).waitFor();
      await shot(page, "frame-menu-program", { menu: await box(page.locator(".fmenu")) });
    },
    async "frame-browser"(page) {
      await open(page, "/ui/records");
      await shot(page, "frame-browser", { head: await head(page) });
      if (phone) return; // there «…» is not drawn
      await page.locator(".bar__dots").click();
      await page.getByRole("menuitemcheckbox", { name: t("menu.dark"), exact: true }).waitFor();
      await shot(page, "frame-browser-menu", { menu: await box(page.locator(".fmenu")) });
    },
    // 900 px: the column lies over the page when it is asked for, one button stands for the tabs
    async "frame-narrow"(page) {
      await page.setViewportSize({ width: 900, height: 700 });
      await withTabs(page, [places[1], ...(await records(RECORDS.slice(-2)))]);
      await shot(page, "frame-narrow", { head: await head(page) });
      await page.locator(".bar__one").click();
      await page.getByRole("menuitemradio").nth(2).waitFor();
      await shot(page, "frame-narrow-tabs", { menu: await box(page.locator(".fmenu")) });
      await page.keyboard.press("Escape");
      await openMenu(page);
      await shot(page, "frame-narrow-column", { column: await box(page.locator("#sidebar")) });
    },
    // the end of the column on a phone: the switch of the tone stands there instead of «…»
    async "frame-phone"(page) {
      await open(page, "/ui/records");
      await openMenu(page);
      await page.getByRole("switch", { name: t("menu.dark"), exact: true }).scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, "frame-phone-end");
    },
    // the page of a team server as a reader sees it: no «Запись», «Каталист», «Документы», no quick note
    async "frame-server"(page) {
      await page.route(
        (u) => u.pathname === "/api/v1/session",
        async (route) => {
          const body = await (await asPage(route)).json();
          const off = ["write", "catalyst", "maintenance", "drafts", "speech", "remotes", "sync", "publish"];
          const reader = { owner: false, local: false, role: "reader", can_write: false, off };
          return json(route, { ...body, ...reader });
        },
      );
      await open(page, "/ui/records");
      if (phone) await openMenu(page);
      await page.locator("#sidebar .library__all").waitFor();
      await shot(page, "frame-server", {
        places: await page.locator("#sidebar .sidebar__main .sidebar__label").allTextContents(),
      });
    },
    // the service went away while the program was open, and the next page asks it in vain
    async "frame-offline"(page) {
      await open(page, "/ui/");
      await page.route(
        (u) => u.pathname.startsWith("/api/v1/"),
        (route) => route.abort(),
      );
      if (phone) await openMenu(page);
      await page.locator("#sidebar .library__all").click();
      await page.locator("main").getByText(t("region.read")).first().waitFor();
      await idle(page);
      await shot(page, "frame-offline");
    },
  };
};
