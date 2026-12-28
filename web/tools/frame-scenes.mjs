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

export default ({ t, open, openMenu, shot, box, idle, find, json, phone }) => {
  const program = (page) =>
    page.addInitScript(() => {
      Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
    });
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
      await page.locator("main").getByText(t("region.offline")).first().waitFor();
      await idle(page);
      await shot(page, "frame-offline");
    },
  };
};
