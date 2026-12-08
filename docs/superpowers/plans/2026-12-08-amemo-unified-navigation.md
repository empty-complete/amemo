# Unified navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The capture home (`/`), the memory map (`/?view=map`) and the records list (`/records`) share one left column with «Запись», «Карта памяти», «Хранитель», the library (folder tree with records inline and «Все записи») and the profile. On desktop the column can collapse to an icon rail with tooltips. The rail state is remembered and the same on every screen. The separate folder drawer behind «Меню» and the «Папки» item go away.

**Architecture:** Part 2 of [the 0.1.0a13 review](../specs/2026-12-08-amemo-ux-overhaul-design.md). A new `app/shell/Sidebar.tsx` replaces both `features/home/CaptureNav.tsx` (home only) and the `<nav id="folders">` wrapper of `app/shell/Folders.tsx` (all other screens, drawer on the map and the home). The tree logic of `Folders.tsx` moves unchanged into `app/shell/Library.tsx` as a section inside the column. A small store `app/shell/sidebar.ts` keeps the rail flag in `localStorage` under `amemo.sidebar.rail` (every access in try/catch). `.shell[data-sidebar="rail"]` switches the CSS width variable. Narrow windows (≤ 60rem) keep today's behaviour: the column is a disclosure under the TopBar «Меню» button (`menuStore`), shown above the content and closed on navigation. The rail applies only on desktop. «Хранитель» opens the chat only from the column. The TopBar chat button and the clickable status bar are removed, and the status bar stays as a status line.

**Tech Stack:** React 19, TanStack Router 1.170, React Aria (drag and drop, menus), react-i18next, Vitest + Testing Library (unit), Playwright + `@axe-core/playwright` (e2e). Tests run only in GitHub Actions (`AGENTS.md`). The `web` job of `.github/workflows/web.yml` runs `npm run lint`, `npm run typecheck`, `npm test` (Vitest) and `npm run e2e` (mock app, projects `desktop` 1280×800 and `phone` Pixel 7). The `web-service` job runs `playwright.service.config.ts` (`web/e2e/service/**`, desktop 1280×800, real service). Do not run them locally. Push the branch and read the job results.

**Out of scope:** renaming «sky» identifiers (`HomeSky`, `features/sky`, `sky.name`, `sky.home`, `amemo.sky.*`) belongs to part 3. This plan refers to the current names. The width variable `--folders-w` and its saved key `amemo.col--folders-w` stay, so the owner's saved column width survives.

## Current behaviour this plan replaces (read before starting)

- `web/src/routes/__root.tsx` renders `<CaptureNav onChat>` only on the capture home (`capturing && !chatOpen`) and always renders `<Folders />`, which is `<nav id="folders" aria-label="Папки">`.
- `web/src/app/shell/shell.css` (`@media (min-width: 60.001rem)`, the block that starts with `.bar__menu {`): on the map and the home, `.folders` becomes an absolutely positioned drawer shown only with `[data-open]`, opened by the TopBar `.bar__menu` button. On every other screen `.folders` is a 248 px grid column and `.bar__menu` is hidden.
- `@media (max-width: 60rem)` in `shell.css`: one grid column, `.folders:not([data-open]) { display: none }`, so the tree sits above the content behind «Меню». **This narrow behaviour stays.**
- `web/src/features/home/capture.css` (`@media (min-width: 60.001rem)`): `.capture-nav` is the home-only column (`--rail-width`). Its «Папки» button calls `menuStore.set(true)`, and `.body:has(> .folders[data-open]) > .capture-nav { visibility: hidden }` opens the drawer over it.
- The keeper has three entries: `.capture-nav__keeper` (CaptureNav), `.bar__chat` (TopBar, every screen) and `.keeper-status__button` (`features/chat/AgentStatusBar.tsx`).
- The map has its own «К записи мысли» and «Все записи» links in `.home__foot` (`features/home/HomeSky.tsx`). The narrow home has a `.map-entry` link (`features/home/CaptureHome.tsx`) that is hidden on desktop.

## File map

| File | Change |
|---|---|
| `web/src/app/shell/sidebar.ts` (new) | Rail flag store, `localStorage` in try/catch |
| `web/src/app/shell/sidebar.test.ts` (new) | Store unit tests |
| `web/src/app/shell/Folders.tsx` → `Library.tsx` (git mv) | Tree becomes `<section aria-labelledby>` «Библиотека» with «Все записи»; no nav, no drawer, no grip, no sections, no footer |
| `web/src/app/shell/Folders.test.tsx` → `Library.test.tsx` (git mv) | Scope to the region; new test for «Все записи» and the inline folder |
| `web/src/app/shell/Sidebar.tsx` (new) | The column |
| `web/src/app/shell/Sidebar.test.tsx` (new) | Active item, keeper, rail, profile |
| `web/src/app/shell/sidebar.css` (new) | Column, rail, tooltips, desktop grid, narrow disclosure |
| `web/src/app/shell/shell.css`, `web/src/features/home/capture.css`, `web/src/features/chat/chat.css` | Remove drawer, `.capture-nav`, `.bar__chat`; rename `.folders` → `.sidebar` |
| `web/src/routes/__root.tsx` | Render `Sidebar`; `data-sidebar` on `.shell`; keeper focus return |
| `web/src/app/shell/TopBar.tsx`, `menu.ts`, `FolderMove.tsx` | Drop the chat button; «Меню» controls `#sidebar` (narrow only) |
| `web/src/features/chat/AgentStatusBar.tsx`, `AgentChat.tsx` | Status line without a button; focus selector |
| `web/src/features/home/CaptureNav.tsx` | Delete |
| `web/src/features/records/RecordList.tsx` | Import `RECORD_MIME` from `Library` |
| `web/src/ui/icons.tsx` | `sidebar` icon |
| `web/src/test/render.tsx` | Register `/records` in the test router |
| `web/src/i18n/ru.json`, `en.json` | New `nav.*` keys, shorter folder labels, unused keys removed |
| `web/e2e/navigation.spec.ts` (new) | Cross-screen column, rail memory, keyboard, axe |
| `web/e2e/shell.spec.ts`, `header.spec.ts`, `base.spec.ts`, `context-menu.spec.ts` | Old drawer assertions rewritten |
| `web/e2e/service/{capture-home,agent-chat,atom-types,folder-move,folder-state,service}.spec.ts` | Same |
| `docs/superpowers/specs/2026-12-04-amemo-ux-ui.md`, `web/DESIGN.md` | Describe the column |

---

### Task 1: Rail state store

**Files:**
- Create: `web/src/app/shell/sidebar.ts`
- Create: `web/src/app/shell/sidebar.test.ts`

- [ ] **Step 1: Write the test**

```ts
// web/src/app/shell/sidebar.test.ts
import { sidebarStore } from "./sidebar";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sidebarStore.reload();
});

test("the rail flag is saved on the device and read back", () => {
  expect(sidebarStore.get()).toBe(false);
  sidebarStore.set(true);
  expect(localStorage.getItem("amemo.sidebar.rail")).toBe("1");
  sidebarStore.reload();
  expect(sidebarStore.get()).toBe(true);
  sidebarStore.toggle();
  expect(sidebarStore.get()).toBe(false);
  expect(localStorage.getItem("amemo.sidebar.rail")).toBeNull();
});

test("subscribers hear every change once", () => {
  const heard = vi.fn();
  const stop = sidebarStore.subscribe(heard);
  sidebarStore.set(true);
  sidebarStore.set(true);
  sidebarStore.set(false);
  stop();
  sidebarStore.set(true);
  expect(heard).toHaveBeenCalledTimes(2);
});

test("blocked storage keeps the column usable for the session", () => {
  const denied = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(denied);
  sidebarStore.reload();
  expect(sidebarStore.get()).toBe(false);
  expect(() => sidebarStore.set(true)).not.toThrow();
  expect(sidebarStore.get()).toBe(true);
  expect(() => sidebarStore.set(false)).not.toThrow();
});
```

- [ ] **Step 2: Implement**

```ts
// web/src/app/shell/sidebar.ts
// The left column collapsed to an icon rail (desktop only): one flag for every screen, kept on this device.
import { useSyncExternalStore } from "react";

const KEY = "amemo.sidebar.rail";

const read = () => {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

let rail = read();
const subs = new Set<() => void>();
const emit = () => {
  for (const s of subs) s();
};

export const sidebarStore = {
  get: () => rail,
  set(v: boolean) {
    if (rail === v) return;
    rail = v;
    try {
      if (v) window.localStorage.setItem(KEY, "1");
      else window.localStorage.removeItem(KEY);
    } catch {
      // no storage: the state lasts until the window closes
    }
    emit();
  },
  toggle: () => sidebarStore.set(!rail),
  /** Read the saved flag again (another window changed it, or a test reset storage). */
  reload() {
    const next = read();
    if (next === rail) return;
    rail = next;
    emit();
  },
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  },
};

if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) sidebarStore.reload();
  });

export const useSidebarRail = () =>
  useSyncExternalStore(sidebarStore.subscribe, sidebarStore.get, sidebarStore.get);
```

- [ ] **Step 3: Commit.** CI: `web` job, `npm test` (Vitest) runs `sidebar.test.ts`. `npm run lint` and `npm run typecheck` cover the file.

```bash
git add web/src/app/shell/sidebar.ts web/src/app/shell/sidebar.test.ts
git commit -m "feat(shell): remember the collapsed navigation column on the device"
```

---

### Task 2: Copy and icon

**Files:**
- Modify: `web/src/i18n/ru.json`, `web/src/i18n/en.json`
- Modify: `web/src/ui/icons.tsx`

- [ ] **Step 1: Add keys to `nav`** (both files keep the same key set):

`ru.json`, inside `"nav"`:

```json
    "capture": "Запись",
    "library": "Библиотека",
    "collapse": "Свернуть панель",
    "expand": "Развернуть панель"
```

`en.json`, inside `"nav"`:

```json
    "capture": "Capture",
    "library": "Library",
    "collapse": "Collapse sidebar",
    "expand": "Expand sidebar"
```

The keeper item uses the existing `chat.title` («Хранитель» / "Vault keeper"). The map item uses the existing `sky.name`. Part 3 renames it.

- [ ] **Step 2: Shorten the two folder labels that named the old panel**

| key | ru | en |
|---|---|---|
| `folders.width` | `Ширина панели` | `Sidebar width` |
| `folders.root_menu` | `Библиотека: действия` | `Library: actions` |

- [ ] **Step 3: Add the icon.** In `web/src/ui/icons.tsx`, in `paths` after `menu`:

```tsx
  sidebar: <path d="M2.5 3.5h11v9h-11ZM6 3.5v9" />,
```

- [ ] **Step 4: Commit.** CI: `web` job (`npm run typecheck`, `npm test`. `app/i18n.test.ts` loads both catalogues).

```bash
git add web/src/i18n/ru.json web/src/i18n/en.json web/src/ui/icons.tsx
git commit -m "feat(i18n): add labels for the shared navigation column"
```

---

### Task 3: The library section (tree without the drawer)

**Files:**
- Rename: `web/src/app/shell/Folders.tsx` → `web/src/app/shell/Library.tsx`
- Rename: `web/src/app/shell/Folders.test.tsx` → `web/src/app/shell/Library.test.tsx`
- Modify: `web/src/features/records/RecordList.tsx:11`
- Modify: `web/src/test/render.tsx`

- [ ] **Step 1: Move the files**

```bash
git mv web/src/app/shell/Folders.tsx web/src/app/shell/Library.tsx
git mv web/src/app/shell/Folders.test.tsx web/src/app/shell/Library.test.tsx
```

- [ ] **Step 2: Update the test first.** In `Library.test.tsx`:
  - `import { Folders } from "./Folders";` → `import { Library } from "./Library";`, and every `<Folders />` → `<Library />`.
  - Replace the `nav` helper:

```tsx
const nav = () => screen.getByRole("region", { name: "Библиотека" });
```

  - `rootMenu` keeps `nav().querySelector(".ftree")`.
  - Append:

```tsx
test("«Все записи» и папка ведут в список; папка раскрывается на месте, без отдельной панели", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  const lib = within(nav());
  expect(lib.getByRole("heading", { level: 2, name: "Библиотека" })).toBeInTheDocument();
  expect(lib.getByRole("link", { name: "Все записи" })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/records$/),
  );
  const archive = await lib.findByRole("link", { name: "Архив 2" });
  expect(decodeURIComponent(archive.getAttribute("href") ?? "")).toContain("/records?folder=Архив");
  await user.click(lib.getByRole("button", { name: "Раскрыть «Архив»" }));
  expect(await lib.findByRole("link", { name: "Станция 2024 2" })).toBeVisible();
  expect(document.getElementById("folders")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Папки" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Папки" })).toBeNull();
});
```

- [ ] **Step 3: Register `/records` in the test router.** In `web/src/test/render.tsx`, add `"/records",` to the `routes` array after `"/new",`.

- [ ] **Step 4: Rework `Library.tsx`**
  - Rename `export function Folders()` → `export function Library()` and update its doc comment to: `/** Библиотека в левой колонке: «Все записи», папки деревом с записями внутри, записи без папки в корне. */`
  - Remove the imports that only the drawer used: `ColumnGrip`, `settingsWindow`, `MOD`, `applyTheme/readTheme/resolveTheme`, `menuStore/useMenuOpen`. Remove the `toggleTheme` const at the top, `const menuOpen = useMenuOpen();`, the `href` selector, the `useEffect(() => menuStore.set(false), [href])` line and `const base = useQuery(q.base());`.
  - `treeOrder` selector: `"#folders [data-ref]"` → `"#sidebar [data-ref]"`.
  - Replace the whole returned JSX of `Library` with:

```tsx
  return (
    <section className="library" aria-labelledby="library-title">
      <h2 id="library-title" className="library__title">
        {t("nav.library")}
      </h2>
      <Link className="library__all" to="/records" activeOptions={{ exact: true }}>
        <Icon name="stack" />
        <span>{t("folders.all")}</span>
      </Link>
      {/* дерево, как в Obsidian: папки, под ними — записи без папки; правая кнопка по пустому месту — новая
          заметка, папка, импорт; перетаскивание сюда — в корень */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: правая кнопка по пустому месту — сокращение мышью; с клавиатуры то же — клавишей меню (Shift+F10) */}
      <div
        ref={area}
        {...dropProps}
        className="ftree"
        data-drop={isDropTarget || undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ at: pointOf(e), on: "root" });
        }}
      >
        {dropFolder && <span className="ftree__root">{t("folders.root")}</span>}
        <ul>
          {tree.data?.folders.map((f) => (
            <FolderItem
              key={f.path}
              f={f}
              edit={edit}
              setEdit={setEdit}
              error={error}
              onMenu={setMenu}
              dropFolder={dropFolder}
              renameFolder={folderMove.rename}
            />
          ))}
          {edit?.mode === "child" && edit.path === null && (
            <li>
              <NewFolder parent={null} onClose={() => setEdit(null)} />
            </li>
          )}
        </ul>
        <TreeRecords folder="-" onMenu={setMenu} />
      </div>
      <PointMenu
        at={menu?.at ?? null}
        label={label}
        items={items}
        onAction={onAction}
        onClose={() => setMenu(null)}
      />
      <TreeDialogs
        sharing={sharing}
        moving={moving}
        onClose={() => {
          setSharing(null);
          setMoving(null);
        }}
      />
      {folderMove.dialog}
    </section>
  );
```

  The `.folders__sections` list, the `.folders__actions` footer (Import, Settings) and the `ColumnGrip` move to `Sidebar` (Task 4).

- [ ] **Step 5: Fix the importer.** `web/src/features/records/RecordList.tsx:11`: `import { RECORD_MIME } from "../../app/shell/Library";`.

- [ ] **Step 6: Commit.** Leave `__root.tsx` alone until Task 5, so the tree keeps its old import for one commit. To keep that commit green, add a temporary re-export at the end of `Library.tsx`: `export { Library as Folders };` and change the import in `__root.tsx` to `import { Folders } from "../app/shell/Library";`. Task 5 removes both. CI: `web` job, `npm test` (`Library.test.tsx`, all existing tree tests scoped to the region), `npm run typecheck`, `npm run lint`.

```bash
git add web/src/app/shell web/src/features/records/RecordList.tsx web/src/test/render.tsx web/src/routes/__root.tsx
git commit -m "refactor(shell): turn the folder drawer into a library section with «Все записи»"
```

---

### Task 4: The shared column component

**Files:**
- Create: `web/src/app/shell/Sidebar.tsx`
- Create: `web/src/app/shell/Sidebar.test.tsx`

- [ ] **Step 1: Write the test**

```tsx
// web/src/app/shell/Sidebar.test.tsx
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { settingsWindow } from "../../features/settings/store";
import { renderWithApp } from "../../test/render";
import { Sidebar } from "./Sidebar";
import { sidebarStore } from "./sidebar";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sidebarStore.reload();
});

const column = () => within(screen.getByRole("navigation", { name: "Разделы" }));
const noop = () => {};

test.each([
  ["/", "Запись"],
  ["/?view=map", "Карта памяти"],
  ["/?view=map&f=work", "Карта памяти"],
  ["/records", "Все записи"],
])("на %s текущий пункт — «%s»", async (path, current) => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, path);
  const nav = column();
  expect(nav.getByRole("link", { name: current })).toHaveAttribute("aria-current", "page");
  for (const other of ["Запись", "Карта памяти", "Все записи"].filter((n) => n !== current))
    expect(nav.getByRole("link", { name: other })).not.toHaveAttribute("aria-current");
});

test("с карты «Запись» ведёт на главную одним переходом", async () => {
  const { router } = await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, "/?view=map&f=work");
  const capture = column().getByRole("link", { name: "Запись" });
  expect(capture).toHaveAttribute("href", "/");
  await userEvent.setup().click(capture);
  expect(router.state.location.pathname).toBe("/");
  expect(router.state.location.search).toEqual({});
});

/** Как оболочка: кнопка колонки открывает и закрывает панель хранителя. */
function KeeperHarness({ onChat }: { onChat: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Sidebar
      chatOpen={open}
      onChat={() => {
        onChat();
        setOpen((v) => !v);
      }}
    />
  );
}

test("«Хранитель» — кнопка колонки с состоянием панели", async () => {
  const user = userEvent.setup();
  const onChat = vi.fn();
  await renderWithApp(<KeeperHarness onChat={onChat} />);
  const keeper = column().getByRole("button", { name: "Хранитель" });
  expect(keeper).toHaveAttribute("aria-expanded", "false");
  expect(keeper).not.toHaveAttribute("aria-controls");
  await user.click(keeper);
  expect(onChat).toHaveBeenCalledTimes(1);
  expect(keeper).toHaveAttribute("aria-expanded", "true");
  expect(keeper).toHaveAttribute("aria-controls", "agent-chat-panel");
  await user.click(keeper);
  expect(keeper).toHaveAttribute("aria-expanded", "false");
});

test("в колонке нет пункта «Папки» и нет второй навигации", async () => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(screen.getAllByRole("navigation")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Папки" })).toBeNull();
  expect(column().getByRole("region", { name: "Библиотека" })).toBeInTheDocument();
});

test("свёрнутая колонка сохраняет имена пунктов, подсказки и положение после новой отрисовки", async () => {
  const user = userEvent.setup();
  const first = await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  const nav = screen.getByRole("navigation", { name: "Разделы" });
  const collapse = column().getByRole("button", { name: "Свернуть панель" });
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  await user.click(collapse);
  expect(nav).toHaveAttribute("data-rail");
  expect(column().getByRole("button", { name: "Развернуть панель" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  for (const name of ["Запись", "Карта памяти", "Библиотека"])
    expect(column().getByRole("link", { name })).toHaveAttribute("data-tip", name);
  expect(column().getByRole("button", { name: "Хранитель" })).toHaveAttribute("data-tip", "Хранитель");
  expect(localStorage.getItem("amemo.sidebar.rail")).toBe("1");
  first.unmount();
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, "/records");
  expect(screen.getByRole("navigation", { name: "Разделы" })).toHaveAttribute("data-rail");
});

test("профиль открывает настройки на разделе профиля", async () => {
  const open = vi.spyOn(settingsWindow, "open");
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  await userEvent.setup().click(column().getByRole("button", { name: /Профиль$/ }));
  expect(open).toHaveBeenCalledWith("profile");
});
```

- [ ] **Step 2: Implement**

```tsx
// web/src/app/shell/Sidebar.tsx
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { showsMap } from "../../features/home/entry";
import { useProfileName } from "../../features/settings/profile";
import { settingsWindow, useCorePlugin } from "../../features/settings/store";
import { ColumnGrip } from "../../ui/ColumnGrip";
import { Icon } from "../../ui/icons";
import { applyTheme, readTheme, resolveTheme } from "../theme";
import { Library } from "./Library";
import { menuStore, useMenuOpen } from "./menu";
import { sidebarStore, useSidebarRail } from "./sidebar";
import "./sidebar.css";

const toggleTheme = () => applyTheme(resolveTheme(readTheme()) === "dark" ? "light" : "dark");

/** Левая колонка на всех экранах: запись, карта, хранитель, библиотека, профиль. На компьютере сворачивается
 * до полосы иконок (подсказка — data-tip), в узком окне открывается кнопкой «Меню» над содержимым. */
export function Sidebar({ chatOpen, onChat }: { chatOpen: boolean; onChat: () => void }) {
  const { t } = useTranslation();
  const rail = useSidebarRail();
  const open = useMenuOpen();
  const mapEnabled = useCorePlugin("sky.home");
  const location = useRouterState({ select: (s) => s.location });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the narrow disclosure closes on every navigation
  useEffect(() => menuStore.set(false), [location.href]);
  const home = location.pathname === "/";
  const onMap = home && mapEnabled && showsMap(location.search as Parameters<typeof showsMap>[0]);
  const capturing = home && !showsMap(location.search as Parameters<typeof showsMap>[0]);
  const base = useQuery(q.base());
  const { name } = useProfileName();
  const initial = Array.from(name)[0]?.toLocaleUpperCase();
  const profile = name ? `${name}, ${t("settings.profile")}` : t("settings.profile");
  const label = (text: string) => ({ "aria-label": text, "data-tip": text });
  return (
    <nav
      id="sidebar"
      className="sidebar"
      tabIndex={-1}
      aria-label={t("nav.sections")}
      data-open={open || undefined}
      data-rail={rail || undefined}
    >
      <div className="sidebar__top">
        <button
          type="button"
          className="iconbtn sidebar__toggle"
          aria-expanded={!rail}
          {...label(t(rail ? "nav.expand" : "nav.collapse"))}
          onClick={sidebarStore.toggle}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <ul className="sidebar__main">
        <li>
          <Link
            to="/"
            search={{}}
            activeOptions={{ exact: true }}
            aria-current={capturing ? "page" : undefined}
            {...label(t("nav.capture"))}
          >
            <Icon name="pencil" />
            <span className="sidebar__label">{t("nav.capture")}</span>
          </Link>
        </li>
        {mapEnabled && (
          <li>
            <Link
              to="/"
              search={{ view: "map" }}
              activeOptions={{ exact: true }}
              aria-current={onMap ? "page" : undefined}
              {...label(t("sky.name"))}
            >
              <Icon name="mapNodes" />
              <span className="sidebar__label">{t("sky.name")}</span>
            </Link>
          </li>
        )}
        <li>
          <button
            type="button"
            className="frow-btn sidebar__keeper"
            aria-expanded={chatOpen}
            aria-controls={chatOpen ? "agent-chat-panel" : undefined}
            {...label(t("chat.title"))}
            onClick={onChat}
          >
            <Icon name="chat" />
            <span className="sidebar__label">{t("chat.title")}</span>
          </button>
        </li>
        <li className="sidebar__library-rail">
          <Link to="/records" activeOptions={{ exact: true }} {...label(t("nav.library"))}>
            <Icon name="folder" />
            <span className="sidebar__label">{t("nav.library")}</span>
          </Link>
        </li>
      </ul>
      <div className="sidebar__content">
        <Library />
        <ul className="sep sidebar__sections">
          <li>
            <Link to="/kinds">
              <Icon name="stack" />
              <span>{t("catalogue.title")}</span>
            </Link>
          </li>
          <li className="show-s">
            <Link to="/review">
              <Icon name="check" />
              <span>{t("nav.review")}</span>
              <span className="n">{base.data?.review_open || ""}</span>
            </Link>
          </li>
          <li className="show-s">
            <Link to="/changes">
              <Icon name="history" />
              <span>{t("nav.changes")}</span>
            </Link>
          </li>
          <li>
            <Link to="/base">
              <Icon name="archive" />
              <span>{t("nav.base")}</span>
            </Link>
          </li>
          <li className="show-s">
            <Link to="/bundles">
              <Icon name="archive" />
              <span>{t("nav.bundles")}</span>
            </Link>
          </li>
          <li>
            <Link to="/bundles" search={{ tab: "import" } as never}>
              <Icon name="inbox" />
              <span>{t("tree.import")}</span>
            </Link>
          </li>
          <li className="show-s">
            <button type="button" className="frow-btn" onClick={toggleTheme}>
              <Icon name="theme" />
              <span>{t("nav.theme")}</span>
            </button>
          </li>
        </ul>
      </div>
      <div className="sidebar__foot">
        <button
          className="profile-link"
          type="button"
          aria-label={profile}
          data-tip={name || t("settings.profile")}
          onClick={() => settingsWindow.open("profile")}
        >
          <span className="profile-initial" aria-hidden="true" data-initial={initial}>
            {!initial && <Icon name="user" />}
          </span>
          <span className="sidebar__label">{name || t("settings.profile")}</span>
          <Icon name="chev" />
        </button>
      </div>
      {!rail && (
        <ColumnGrip
          name="--folders-w"
          label={t("folders.width")}
          min={180}
          max={520}
          initial={248}
          className="sidebargrip"
        />
      )}
    </nav>
  );
}
```

  Notes for the implementer:
  - TanStack Link (`node_modules/@tanstack/react-router/dist/esm/link.js`, `applyLinkState`) sets `aria-current="page"` itself only when the link is active. With `activeOptions={{ exact: true }}` that happens only for the exact search (`{}` or `{view: "map"}`), which agrees with our own `aria-current`. Our prop covers map URLs with extra parameters (`f`, `center`, …) and the old map links without `view`.
  - The grip is the last child, so Tab goes from the TopBar to the collapse toggle and then to «Запись».
  - Every rail item has `aria-label` equal to its visible text. The CSS tooltip (`::after { content: attr(data-tip) }`) therefore never enters the accessible name.

- [ ] **Step 3: Commit.** CI: `web` job, `npm test` (`Sidebar.test.tsx`).

```bash
git add web/src/app/shell/Sidebar.tsx web/src/app/shell/Sidebar.test.tsx
git commit -m "feat(shell): add one navigation column with capture, map, keeper, library and profile"
```

---

### Task 5: Wire the column into the shell and consolidate the keeper

**Files:**
- Modify: `web/src/routes/__root.tsx`
- Modify: `web/src/app/shell/TopBar.tsx`
- Modify: `web/src/app/shell/menu.ts`
- Modify: `web/src/app/shell/FolderMove.tsx:37`
- Modify: `web/src/features/chat/AgentStatusBar.tsx`
- Modify: `web/src/features/chat/AgentChat.tsx:268`
- Modify: `web/src/features/chat/AgentChat.test.tsx`
- Delete: `web/src/features/home/CaptureNav.tsx`
- Modify: `web/src/app/shell/Library.tsx` (drop the temporary `Folders` re-export)

- [ ] **Step 1: Test that the status bar is a status line, not a second keeper entry.** In `AgentChat.test.tsx`, after `const bar = screen.getByRole("contentinfo");` add:

```tsx
  expect(within(bar).queryByRole("button")).toBeNull();
  expect(within(bar).getByRole("status")).toHaveTextContent("Idle");
```

- [ ] **Step 2: `AgentStatusBar.tsx`.** Change the signature to `export function AgentStatusBar()` and replace the `<button …>…</button>` with:

```tsx
      <div
        className="keeper-status__line"
        title={
          activity?.reason ? t(`maintenance.reason.${activity.reason}`, { defaultValue: label }) : undefined
        }
      >
        <span aria-hidden="true" className="keeper-status__light" />
        <span className="keeper-status__name">{t("chat.title")}</span>
        {keeper && (
          <span className="keeper-status__client" title={keeper.model}>
            {clientName(keeper.client)}
          </span>
        )}
        <span role="status">{label}</span>
      </div>
```

  In `web/src/features/chat/chat.css`, rename `.keeper-status__button` → `.keeper-status__line` and delete its `background`, `border`, `font: inherit` and `cursor: pointer` lines.

- [ ] **Step 3: `AgentChat.tsx:268`** selector becomes:

```tsx
      document.activeElement?.matches(".sidebar__keeper, [aria-controls=agent-chat-panel]")
```

- [ ] **Step 4: `TopBar.tsx`**
  - Signature: `export function TopBar({ onMenu }: { onMenu?: () => void } = {})`.
  - Delete the whole `{onChat && ( <button … className="iconbtn bar__chat" …> … )}` block.
  - In the Escape effect: `document.getElementById("folders")` → `document.getElementById("sidebar")`, and rename the local `folders` to `column`.
  - On the menu button: `aria-controls="folders"` → `aria-controls="sidebar"`.

- [ ] **Step 5: `menu.ts`**

```ts
/** Navigation disclosure in narrow windows: the left column above the content. */
let open = false;
const subs = new Set<() => void>();

export const menuStore = {
  set(v: boolean) {
    if (open === v) return;
    if (!v && document.getElementById("sidebar")?.contains(document.activeElement)) {
      document.querySelector<HTMLButtonElement>(".bar__menu")?.focus();
    }
    open = v;
    for (const s of subs) s();
  },
```

  (rest unchanged). On desktop `.bar__menu` is `display: none`, so `focus()` is a no-op there.

- [ ] **Step 6: `FolderMove.tsx:37`** selector → `".bar__menu[aria-expanded=\"false\"]"` and update the comment to `// A rewritten filter closes the narrow column. Its hidden link cannot receive focus.`

- [ ] **Step 7: `__root.tsx`**
  - Imports: remove `Folders`, `CaptureNav`, `showsMap`, `useMatch`. Add `import { Sidebar } from "../app/shell/Sidebar";` and `import { useSidebarRail } from "../app/shell/sidebar";`.
  - In `Shell`: delete `const home = useMatch(…)` and `const capturing = …`. Add `const rail = useSidebarRail();`.
  - `closeChat` focus fallback:

```tsx
      requestAnimationFrame(() =>
        (opener.current?.isConnected && opener.current.getClientRects().length
          ? opener.current
          : [...document.querySelectorAll<HTMLElement>(".sidebar__keeper, .bar__menu")].find(
              (el) => el.getClientRects().length,
            )
        )?.focus(),
      );
```

  - JSX:

```tsx
      <div className="shell" data-sidebar={rail ? "rail" : undefined}>
        <TopBar
          onMenu={() => {
            chatEntry.current = undefined;
            setChatOpen(false);
          }}
        />
        <ReloadBanner />
        <div className="body" data-chat={chatOpen || undefined}>
          <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
          {chatOpen && (
            <aside id="agent-chat-panel" className="agent-chat-panel">
              <Suspense fallback={null}>
                <AgentChat onClose={closeChat} />
              </Suspense>
            </aside>
          )}
          <main className="main" id="main">
            <div className="main__in">
              <Outlet />
            </div>
          </main>
        </div>
        <AgentStatusBar />
```

- [ ] **Step 8: Clean up.** `git rm web/src/features/home/CaptureNav.tsx`. Remove `export { Library as Folders };` from `Library.tsx`. In `CaptureHome.tsx:56` drop `".map-entry-desktop"` from the focus-return selector list: `[searchInput, ".map-entry"]`.

- [ ] **Step 9: Commit.** CI: `web` job (`npm run typecheck`, `npm run lint`, `npm test`: `AgentChat.test.tsx`, `QuickWrite*.test.tsx` render `<TopBar />` without props and must still pass).

```bash
git add -A web/src
git commit -m "feat(shell): show the navigation column on every screen and open the keeper only from it"
```

---

### Task 6: Column styles, rail and narrow behaviour

**Files:**
- Create: `web/src/app/shell/sidebar.css`
- Modify: `web/src/app/shell/shell.css`
- Modify: `web/src/features/home/capture.css`

- [ ] **Step 1: Rename the column selectors in `shell.css`**

```bash
sed -i -E 's/\.folders\b/.sidebar/g; s/\.folders__sections/.sidebar__sections/g; s/\.folders__content/.sidebar__content/g' web/src/app/shell/shell.css
```

  Then by hand in `shell.css`:
  - `.body`: `grid-template-columns: var(--folders-w, 248px) minmax(0, 1fr);` → `grid-template-columns: var(--sidebar-w, 248px) minmax(0, 1fr);`.
  - Delete the `.sidebar > .colgrip.foldersgrip { … }` rule (sidebar.css has its replacement).
  - Delete `.sidebar { … }` (the base rule with `overflow: hidden; padding…; border-right…`). sidebar.css owns it.
  - In `@media (max-width: 60rem)`: delete the `.sidebar { max-height…; border-right: 0; border-bottom… }` and `.sidebar:not([data-open]) { display: none; }` rules (moved).
  - In `@media (max-width: 25rem)`: `.bar :is(.bar__menu, .bar__chat, .wordmark)` → `.bar :is(.bar__menu, .wordmark)`. Delete `.shell:has(> .keeper-status):not(:has(.capture-home)) .bar__chat { display: none; }`.
  - Delete the whole `@media (min-width: 60.001rem) { .bar__menu { … } … .main:has(.home) { isolation: isolate; } }` block, then re-add only:

```css
@media (min-width: 60.001rem) {
  .show-s {
    display: none;
  }
  .main:has(.home) {
    isolation: isolate;
  }
}
```

  - Delete `.folders__actions { … }` and `.folders__settings { … }`. The sed leaves them unrenamed, because `\b` does not match before `__`. Delete `.bar__chat { … }` and `.bar__chat[aria-expanded="true"] { … }`.
  - Delete the `@media (min-width: 60.001rem) { .body[data-chat], … }` chat block (sidebar.css replaces it). The `@media (max-width: 60rem)` chat block stays. sed already turned its `.body[data-chat] > .folders` into `.body[data-chat] > .sidebar`.

- [ ] **Step 2: Trim `capture.css`**
  - Delete the first rule `.capture-nav { display: none; }`.
  - In `@media (min-width: 60.001rem)` keep only these rules and delete the rest of that block (`--rail-width`, `> .bar`, `.bar .wordmark`, `.bar__menu > span, .bar__chat`, `.body:not([data-chat]):has(.main .capture-home)`, every `.capture-nav…`, `.body:has(> .folders[data-open]) …`, `.body:has(.capture-home) > .folders[data-open]`, `.profile-link…`, `.profile-initial…`):

```css
@media (min-width: 60.001rem) {
  .shell:has(.capture-home) .bar__search {
    margin-inline: auto 8px;
    height: 32px;
    width: min(15.5rem, 25vw);
    background: transparent;
    border-color: var(--separator);
    box-shadow: none;
  }
  .capture-home .map-entry {
    display: none;
  }
}
```

- [ ] **Step 3: Write `sidebar.css`**

```css
/* One left column on the capture home, the map, the records list and every other screen
   (docs/superpowers/specs/2026-12-08-amemo-ux-overhaul-design.md, part 2). */
.shell {
  --sidebar-w: var(--folders-w, 248px);
}
.sidebar {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: var(--s-md);
  padding: var(--s-sm);
  border-right: 1px solid var(--separator);
  background: var(--sidebar);
}
.sidebar:focus {
  outline: none;
}
.sidebar__top {
  display: flex;
  justify-content: flex-end;
}
.sidebar__main {
  display: grid;
  gap: 2px;
}
.sidebar__keeper[aria-expanded="true"] {
  background: var(--select);
  color: var(--foreground);
}
.sidebar__library-rail {
  display: none;
}
.library {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--s-3xs);
}
.library__title {
  margin: 0 var(--s-sm) var(--s-2xs);
  font-size: var(--t-meta);
  font-weight: 550;
  color: var(--muted);
}
.sidebar__foot {
  flex: none;
  padding-top: var(--s-xs);
  border-top: 1px solid var(--separator);
}
.profile-link {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  min-height: 38px;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink-2);
  font: inherit;
  font-size: var(--t-label);
  font-weight: 550;
  text-align: start;
  cursor: pointer;
}
.profile-link:hover {
  background: var(--surface-secondary);
}
.profile-link > .sidebar__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.profile-link > svg {
  margin-inline-start: auto;
  color: var(--muted);
}
.profile-initial[data-initial]::before {
  content: attr(data-initial);
}
.profile-initial {
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface-tertiary);
  font-family: Georgia, serif;
}
.sidebar :is(a, button):focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

@media (min-width: 60.001rem) {
  .shell[data-sidebar="rail"] {
    --sidebar-w: 3.5rem;
  }
  .body,
  .body:has(.main :is(.home, .capture-home)) {
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
  }
  .body[data-chat] {
    grid-template-columns: var(--sidebar-w) minmax(280px, min(32vw, 405px)) minmax(0, 1fr);
  }
  .bar__menu {
    display: none;
  }
  /* the column continues into the top bar, as on the capture home before */
  .shell > .bar {
    position: relative;
    padding-left: calc(var(--sidebar-w) + 10px);
    background: linear-gradient(
      to right,
      var(--sidebar) calc(var(--sidebar-w) - 1px),
      var(--separator) 0 var(--sidebar-w),
      var(--background) 0
    );
  }
  .shell > .bar .wordmark {
    position: absolute;
    left: 24px;
    font:
      600 26px / 1 Georgia,
      "Times New Roman",
      serif;
    letter-spacing: -0.06em;
  }
  .shell[data-sidebar="rail"] > .bar .wordmark {
    left: 0;
    width: var(--sidebar-w);
    text-align: center;
    font-size: 0;
  }
  .shell[data-sidebar="rail"] > .bar .wordmark::before {
    content: "a";
    font-size: 26px;
  }
  .sidebar > .colgrip.sidebargrip {
    right: auto;
    left: calc(var(--sidebar-w) - 4px);
  }
  /* the map links in its footer repeat the column on desktop */
  .home__foot .navlink {
    display: none;
  }

  /* icon rail: the same items, labels become tooltips on hover and keyboard focus */
  .sidebar[data-rail] {
    overflow: visible;
    align-items: stretch;
    padding-inline: var(--s-2xs);
  }
  .sidebar[data-rail] :is(.library, .sidebar__sections) {
    display: none;
  }
  .sidebar[data-rail] .sidebar__library-rail {
    display: block;
  }
  .sidebar[data-rail] .sidebar__top {
    justify-content: center;
  }
  .sidebar[data-rail] .sidebar__foot {
    margin-top: auto;
  }
  .sidebar[data-rail] :is(.sidebar__main a, .sidebar__main .frow-btn, .profile-link) {
    position: relative;
    grid-template-columns: 16px;
    justify-content: center;
    padding-inline: 0;
  }
  .sidebar[data-rail] .profile-link > svg:last-child {
    display: none;
  }
  .sidebar[data-rail] .sidebar__label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .sidebar[data-rail] [data-tip]:is(:hover, :focus-visible)::after {
    content: attr(data-tip);
    position: absolute;
    left: calc(100% + 8px);
    top: 50%;
    translate: 0 -50%;
    z-index: 5;
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--foreground);
    color: var(--background);
    font-size: var(--t-meta);
    font-weight: 500;
    white-space: nowrap;
    pointer-events: none;
  }
}

/* narrow windows: unchanged behaviour, the full column opens above the content from «Меню»; no rail */
@media (max-width: 60rem) {
  .sidebar {
    max-height: calc(100dvh - var(--bar-h) - var(--status-height, 0px));
    border-right: 0;
    border-bottom: 1px solid var(--separator);
  }
  .sidebar:not([data-open]) {
    display: none;
  }
  .sidebar__top,
  .sidebargrip {
    display: none;
  }
}
```

- [ ] **Step 4: Check the low-window rule.** After sed, `@media (max-width: 60rem) and (max-height: 22rem)` reads `.sidebar .sidebar__sections` / `.sidebar__content`. It keeps the library and sections scrolling above the pinned `.sidebar__foot`. Nothing else to change.

- [ ] **Step 5: Commit.** CI: `web` job (`npm run lint` runs Biome on CSS. `npm run build`, `npm run size`). The e2e in Task 7 and Task 8 check the visuals.

```bash
git add web/src/app/shell/sidebar.css web/src/app/shell/shell.css web/src/features/home/capture.css web/src/features/chat/chat.css
git commit -m "style(shell): lay out the shared column, its icon rail and the narrow disclosure"
```

---

### Task 7: Retire the drawer assertions in existing e2e

**Files:** `web/e2e/shell.spec.ts`, `header.spec.ts`, `base.spec.ts`, `context-menu.spec.ts`, `web/e2e/service/{capture-home,agent-chat,atom-types,folder-move,folder-state,service}.spec.ts`

- [ ] **Step 1: Mechanical renames**
  - Every `getByRole("navigation", { name: "Папки" })` → `getByRole("navigation", { name: "Разделы" })`, and `"Folders"` → `"Sections"` in `shell.spec.ts:73`. This covers `shell.spec.ts`, `context-menu.spec.ts:72`, `service/folder-move.spec.ts:8` and `service/service.spec.ts:183`.
  - `service/folder-state.spec.ts:29`: `page.locator("#folders")` → `page.locator("#sidebar")`. Its narrow test (`412×800`, «Menu» trigger, focus back to the closed trigger) keeps working because the narrow column still closes on navigation and `menuStore` returns focus to `.bar__menu`.

- [ ] **Step 2: Replace the first test of `shell.spec.ts`** (it asserted the drawer over a full-width map):

```ts
test("the map keeps the column, opens a folder inline and the list in place", async ({ page, isMobile }) => {
  await page.goto("./?view=map");
  const nav = page.getByRole("navigation", { name: "Разделы" });
  const toggle = page.getByRole("button", { name: "Меню", exact: true });
  const map = page.getByRole("application");
  const canvas = map.locator("canvas").first();
  await expect(canvas).toBeVisible();
  if (isMobile) {
    await expect(nav).toBeHidden();
    await toggle.press("Enter");
    await expect(nav).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  } else {
    await expect(toggle).toBeHidden();
    await expect(nav).toBeVisible();
    const column = await nav.boundingBox();
    expect((await canvas.boundingBox())?.x).toBeGreaterThanOrEqual((column?.x ?? 0) + (column?.width ?? 0));
  }
  await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  const station = nav.getByRole("link", { name: "Станция 2024 2" });
  await expect(station).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (isMobile) {
    await station.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(nav).toBeHidden();
    await toggle.click();
  }
  await station.click();
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив/Станция 2024",
  );
  if (isMobile) {
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
  } else {
    await expect(nav).toBeVisible();
    await expect(station).toHaveAttribute("aria-current", "page");
  }
});
```

- [ ] **Step 3: `shell.spec.ts`, «длинное дерево …»**: `nav.locator(".folders__actions")` → `nav.locator(".sidebar__foot")`. Replace the two action checks with the profile:

```ts
    await expect(actions.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
```

  and `await actions.getByRole("button", { name: /Профиль$/ }).click({ trial: true });` instead of the Импорт/Настройки trial clicks.

- [ ] **Step 4: `shell.spec.ts`, «в низком узком окне …»**: the footer now holds only the profile, and «Импорт» sits in the scrolling sections.

```ts
  const actions = nav.locator(".sidebar__foot");
  const settings = actions.getByRole("button", { name: /Профиль$/ });
  const importLink = nav.getByRole("link", { name: "Импорт" });
  const content = nav.locator(".sidebar__content");
```

  Delete the `toHaveCount(1)` line for «Настройки». In `snapshot` keep `await expect(settings).toBeInViewport({ ratio: 1 })` and remove the `importLink` viewport check and its `boundingBox` field. At the end keep `await expect(nav.getByRole("link", { name: "Подборки" })).toBeInViewport({ ratio: 1 });`, add `await expect(importLink).toBeInViewport({ ratio: 1 });`, then click the profile (dialog «Настройки» opens, close it). Because navigation closes the narrow column, reopen it with `await page.getByRole("button", { name: "Меню" }).click();` before `await importLink.click()`.

- [ ] **Step 5: `shell.spec.ts`, settings test (Ctrl+,)**: replace

```ts
  await expect(page.getByRole("button", { name: "Меню", exact: true })).toBeVisible();
```

with

```ts
  await expect(page.getByRole("navigation", { name: "Разделы" })).toBeVisible();
```

  The final `await expect(mapEntry).toHaveCount(0)` still holds, because the column hides «Карта памяти» when the plugin is off.

- [ ] **Step 6: `header.spec.ts`**: the menu exists only on a phone.

```ts
      const menu = bar.getByRole("button", { name: copy.menu, exact: true });
      if (isMobile) await expect(menu).toBeInViewport({ ratio: 1 });
      else await expect(menu).toBeHidden();
```

  Delete `if (!isMobile) await expect(menu.getByText(copy.menu)).toBeVisible();`. Wrap `await menu.click(); await expect(menu).toHaveAttribute("aria-expanded", "true");` and the later `await expect(menu).toHaveAttribute("aria-expanded", "true");` in `if (isMobile) { … }`. Add after the search checks:

```ts
      await expect(bar.getByRole("button", { name: locale === "en" ? "Vault keeper" : "Хранитель" })).toHaveCount(0);
```

- [ ] **Step 7: `base.spec.ts:14`** → `if (isMobile) await page.getByRole("button", { name: copy.menu, exact: true }).click();`

- [ ] **Step 8: `service/atom-types.spec.ts`**
  - Lines 7–8:

```ts
  await page.getByRole("navigation", { name: "Разделы" }).getByRole("button", { name: /Профиль$/ }).click();
```

  - Lines 57–58:

```ts
  await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Atom types", exact: true }).click();
```

- [ ] **Step 9: `service/agent-chat.spec.ts:21-23`**: the bar is a status line, and the column opens the keeper.

```ts
  const bar = page.locator(".keeper-status");
  await expect(bar).toContainText("Агент не подключён");
  await expect(bar.getByRole("button")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Разделы" }).getByRole("button", { name: "Хранитель", exact: true }).click();
```

- [ ] **Step 10: `service/capture-home.spec.ts`, the English mobile test** (from `const chat = …` to the last `toHaveValue`):

```ts
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const column = page.getByRole("navigation", { name: "Sections" });
  await expect(page.getByRole("banner").getByRole("button", { name: "Vault keeper" })).toHaveCount(0);
  await menu.click();
  const keeper = column.getByRole("button", { name: "Vault keeper", exact: true });
  await keeper.click();
  const panel = page.locator("#agent-chat-panel");
  await expect(panel).toBeVisible();
  await expect(column).toBeHidden();
  await expect(field).toBeHidden();
  await menu.click();
  await expect(panel).toHaveCount(0);
  await expect(column).toBeVisible();
  await menu.click();
  await expect(field).toHaveValue("A thought to finish here");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("link", { name: "Memory Map", exact: true }).click();
  await page.getByRole("link", { name: "Back to capture" }).click();
  await expect(field).toHaveValue("A thought to finish here");
```

  (On a 390 px window the home's `.map-entry` and the map's footer «Back to capture» stay, as today.)

- [ ] **Step 11: Commit.** CI: `web` job (`npm run e2e`, projects `desktop` and `phone`) and `web-service` job (`playwright.service.config.ts`).

```bash
git add web/e2e
git commit -m "test(e2e): check the shared column instead of the folder drawer"
```

---

### Task 8: Cross-screen behaviour, keyboard access and axe

**Files:**
- Create: `web/e2e/navigation.spec.ts`

- [ ] **Step 1: Write the spec**

```ts
// web/e2e/navigation.spec.ts
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const column = (page: Page) => page.getByRole("navigation", { name: "Разделы" });
const screens = [
  ["./", "Запись"],
  ["./?view=map", "Карта памяти"],
  ["./records", "Все записи"],
] as const;

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(
    bad.map(
      (v) =>
        `${v.id}: ${v.nodes
          .map((n) => n.target.join(" "))
          .slice(0, 3)
          .join(", ")}`,
    ),
  ).toEqual([]);
}

test("one column on the capture home, the map and the records list", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone keeps the column behind «Меню»");
  let width: number | undefined;
  for (const [path, current] of screens) {
    await page.goto(path);
    const nav = column(page);
    await expect(nav).toBeVisible();
    await expect(page.locator("#folders, .capture-nav")).toHaveCount(0);
    await expect(nav.getByRole("link", { name: current, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Запись", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Хранитель", exact: true })).toBeVisible();
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
    await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Меню", exact: true })).toBeHidden();
    await expect(page.getByRole("banner").getByRole("button", { name: "Хранитель" })).toHaveCount(0);
    await expect(page.getByRole("contentinfo").getByRole("button")).toHaveCount(0);
    const box = await nav.boundingBox();
    expect(box?.x).toBe(0);
    width ??= box?.width;
    expect(box?.width).toBe(width);
  }
});

test("«Запись» returns from the map in one click", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop column");
  await page.goto("./?view=map&f=work");
  await expect(page.getByRole("application")).toBeVisible();
  await column(page).getByRole("link", { name: "Запись", exact: true }).click();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname.endsWith("/ui/") && url.search === "");
  await expect(column(page).getByRole("link", { name: "Запись", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a folder opens inline and its name opens the list, never a second panel", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop column");
  await page.goto("./?view=map");
  const nav = column(page);
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  await expect(nav.getByRole("link", { name: "Станция 2024 2" })).toBeVisible();
  await nav.getByRole("link", { name: "Архив 2", exact: true }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив",
  );
  await expect(page.locator("#folders")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "Все записи", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
});

test("the rail is remembered and identical on every screen", async ({ page, isMobile }) => {
  test.skip(isMobile, "the rail is a desktop layout");
  await page.goto("./");
  await column(page).getByRole("button", { name: "Свернуть панель" }).click();
  const expand = column(page).getByRole("button", { name: "Развернуть панель" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  const rail = (await column(page).boundingBox())?.width ?? 0;
  expect(rail).toBeLessThan(80);
  for (const path of ["./?view=map", "./records", "reload"]) {
    if (path === "reload") await page.reload();
    else await page.goto(path);
    const nav = column(page);
    await expect(nav.getByRole("button", { name: "Развернуть панель" })).toBeVisible();
    expect((await nav.boundingBox())?.width).toBe(rail);
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeHidden();
    for (const name of ["Запись", "Карта памяти", "Библиотека"])
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Хранитель", exact: true })).toBeVisible();
  }
  await column(page).getByRole("button", { name: "Развернуть панель" }).click();
  await expect(column(page).getByRole("region", { name: "Библиотека" })).toBeVisible();
  await page.goto("./");
  await expect(column(page).getByRole("button", { name: "Свернуть панель" })).toBeVisible();
});

test("the column works from the keyboard, expanded and as a rail", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop keyboard");
  await page.goto("./records");
  const nav = column(page);
  const capture = nav.getByRole("link", { name: "Запись", exact: true });
  const map = nav.getByRole("link", { name: "Карта памяти", exact: true });
  const keeper = nav.getByRole("button", { name: "Хранитель", exact: true });
  await nav.getByRole("button", { name: "Свернуть панель" }).focus();
  await page.keyboard.press("Tab");
  await expect(capture).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(map).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keeper).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Хранитель", exact: true })).toBeVisible();
  await expect(keeper).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Закрыть Хранителя" }).press("Enter");
  await expect(keeper).toBeFocused();
  await expect(keeper).toHaveAttribute("aria-expanded", "false");

  await nav.getByRole("button", { name: "Свернуть панель" }).press("Enter");
  const expand = nav.getByRole("button", { name: "Развернуть панель" });
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(capture).toBeFocused();
  expect(await capture.evaluate((el) => getComputedStyle(el, "::after").content)).toBe('"Запись"');
  await page.keyboard.press("Tab");
  await expect(map).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keeper).toBeFocused();
  await page.keyboard.press("Tab");
  const library = nav.getByRole("link", { name: "Библиотека", exact: true });
  await expect(library).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeFocused();
  await library.press("Enter");
  await expect(page).toHaveURL(/\/records$/);
  await map.press("Enter");
  await expect(page.getByRole("application")).toBeVisible();
  await expect(map).toHaveAttribute("aria-current", "page");
  await expand.press("Enter");
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
});

test("a phone keeps the column behind «Меню» and ignores a saved rail", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await page.addInitScript(() => localStorage.setItem("amemo.sidebar.rail", "1"));
  await page.goto("./?view=map");
  const menu = page.getByRole("button", { name: "Меню", exact: true });
  const nav = column(page);
  await expect(nav).toBeHidden();
  await menu.click();
  await expect(nav).toBeFocused();
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
  await expect(nav.getByRole("button", { name: /панель$/ })).toBeHidden();
  await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toHaveAttribute("aria-current", "page");
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(nav).toBeHidden();
  await menu.click();
  await nav.getByRole("link", { name: "Запись", exact: true }).click();
  await expect(nav).toBeHidden();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

for (const theme of ["light", "dark"] as const) {
  for (const rail of [false, true]) {
    for (const [path] of screens) {
      test(`axe: column ${rail ? "rail" : "expanded"} on ${path}, ${theme}`, async ({ page, isMobile }) => {
        test.skip(isMobile && rail, "no rail on a phone");
        await page.addInitScript(
          ({ theme, rail }) => {
            localStorage.setItem("amemo.theme", theme);
            if (rail) localStorage.setItem("amemo.sidebar.rail", "1");
            else localStorage.removeItem("amemo.sidebar.rail");
          },
          { theme, rail },
        );
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        if (isMobile) await page.getByRole("button", { name: "Меню", exact: true }).click();
        await expect(column(page)).toBeVisible();
        if (rail) await column(page).getByRole("link", { name: "Запись", exact: true }).focus();
        await axe(page);
      });
    }
  }
}
```

  The keyboard test relies on these Task 4 details: the grip is the last child (Tab does not stop on it before «Запись»), the keeper button is the opener that `closeChat` refocuses, and in the rail the library and sections are `display: none`, so Tab goes from «Хранитель» to «Библиотека» and then to the profile.

- [ ] **Step 2: Commit.** CI: `web` job, `npm run e2e` (desktop and phone projects). Failures show up in the `playwright-report` artifact.

```bash
git add web/e2e/navigation.spec.ts
git commit -m "test(e2e): cover the shared column across screens, its rail, keyboard use and axe"
```

---

### Task 9: Remove unused copy and update the docs

**Files:**
- Modify: `web/src/i18n/ru.json`, `web/src/i18n/en.json`
- Modify: `docs/superpowers/specs/2026-12-04-amemo-ux-ui.md`
- Modify: `web/DESIGN.md`

- [ ] **Step 1: Find keys that lost their last user**

```bash
rg -n 'capture\.(workspace|library|chat)\b|folders\.title\b|settings\.open\b' web/src --glob '!**/i18n/*.json'
```

  Delete from both catalogues every key from that list that has no hit (expected: `capture.workspace`, `capture.library`, `capture.chat`, `folders.title`. `settings.open` only if no palette or settings file uses it).

- [ ] **Step 2: `2026-12-04-amemo-ux-ui.md`**
  - In «Главная карта», replace `название amemo и вход в навигацию слева` with `название amemo; слева от рабочей области — общая колонка разделов`.
  - Replace the paragraph that starts with `Дерево папок выдвигается из навигации.` with:

```markdown
Левая колонка одна на всех экранах: «Запись», «Карта памяти», «Хранитель», библиотека и профиль. Библиотека показывает «Все записи» и папки деревом. Стрелка раскрывает папку прямо в колонке и показывает её записи, имя папки открывает список. При сворачивании родителя прячутся все потомки. Колонку можно свернуть до полосы иконок с подсказками; положение запоминается на устройстве. В узком окне колонка открывается кнопкой «Меню» над содержимым. Папку можно перетащить или переместить через меню, в том числе в корень. Правый клик по папке открывает действия папки, по выделенному тексту — привычные команды редактирования. Пустое поле карты свободно от меню браузера.
```

- [ ] **Step 3: `web/DESIGN.md:190-192`**: replace `В обычном сценарии карта занимает рабочую область, дерево папок открывается по желанию. Ширина открытой колонки папок — 248 px` with `Слева на всех экранах — колонка разделов шириной 248 px (тянется от 180 до 520 px, свёрнутая — 56 px, полоса иконок)`. Then replace `папки и разделы (Проверка, Изменения, База, Подборки, Настройки, тема) уходят в меню за кнопкой в верхней строке` with `колонка разделов (запись, карта, хранитель, библиотека, Проверка, Изменения, Подборки, тема, профиль) открывается кнопкой «Меню» над содержимым, полосы иконок нет`.

- [ ] **Step 4: Commit.** CI: `web` job (`npm test` loads both catalogues, `npm run typecheck`).

```bash
git add web/src/i18n docs/superpowers/specs/2026-12-04-amemo-ux-ui.md web/DESIGN.md
git commit -m "docs(ux): describe the shared navigation column and drop the drawer copy"
```

---

## Verification (GitHub Actions only)

- [ ] Push `feat/ux-overhaul` and open or update the PR. Wait for `web` (lint, typecheck, Vitest, build, chunks, size, e2e on desktop and phone) and `web-service` (service e2e). If a run hangs, close and reopen the PR to restart it.
- [ ] In the `playwright-report` artifact, open `navigation.spec.ts` and the `capture-home-phone.png` / `capture-home.png` shots from `service/capture-home.spec.ts`: one column on the home, the map and the list, the rail tooltips, no TopBar keeper button.
- [ ] Spec acceptance (part 2): one column on `/`, `/?view=map` and `/records` ✔ Task 8. Rail with tooltips, remembered and identical ✔ Tasks 1, 6, 8. Library tree inline, no drawer and no «Папки» ✔ Tasks 3, 7, 8. Map → «Запись» in one click ✔ Task 8. Keeper only in the column ✔ Tasks 5, 7, 8.
