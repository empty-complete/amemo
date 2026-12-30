// The library tree by crystal and author (spec 2026-12-15-amemo-catalyst-review-design, section 6).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { rememberCrystal } from "../../features/crystals/choice";
import { settingsWindow } from "../../features/settings/store";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
import { collapseAll } from "./folderTree";
import { Library } from "./Library";
import { AuthorFilter } from "./Sidebar";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const TEAM = "0193b7c2-0000-7000-8000-00000000c002";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";

// the newest library: a navigation mounts the next page's column while the previous one leaves
const nav = () => screen.getAllByRole("region", { name: "Библиотека" }).at(-1) as HTMLElement;
const link = (name: RegExp) => within(nav()).findByRole("link", { name });

/** One note of Catalyst's own, without a folder, like the notes it writes. */
function keeperNote() {
  const [first] = db.records;
  if (!first) throw new Error("no sample record");
  db.records.push({
    ...first,
    ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ee",
    label: "Вывод Каталиста о датчиках",
    folder: null,
    agent: "model:keeper",
    tags: [],
    about: [],
  });
}

function threeCrystals() {
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    {
      id: TEAM,
      name: "Команда",
      main: false,
      created_at: "2026-12-02T10:00:00Z",
      remote: {
        name: "team",
        url: "https://team.example",
        role: "member",
        sync: true,
        state: "offline",
        error: null,
        unsent: 0,
        rejected: 0,
        diverged: 0,
        parked: 0,
        parked_reasons: [],
        incomplete: [],
        lost: 0,
        synced_at: null,
      },
    },
  );
  db.placement[STATION] = WORK;
}

beforeEach(collapseAll);
afterEach(() => {
  rememberCrystal(null);
  localStorage.clear();
});

test("with one crystal the tree has no crystal level", async () => {
  await renderWithApp(<Library />);
  await link(/^Проекты \d+$/);
  expect(within(nav()).queryByRole("link", { name: /^Основной/ })).toBeNull();
  // the author filter is in the panel's foot now; with «Все» the library shows no mark
  expect(within(nav()).queryByRole("combobox")).toBeNull();
  expect(within(nav()).queryByRole("button", { name: /Убрать фильтр/ })).toBeNull();
});

test("with three crystals the crystals are the top level and hold their own folders", async () => {
  threeCrystals();
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  await link(/^Основной \d+$/);
  await link(/^Работа 1$/);
  // a team crystal says how its exchange goes
  expect(await link(/^Команда Нет связи с сервером/)).toBeVisible();
  const names = nav().querySelectorAll(".crystal-branch > .folder-row [data-name]");
  expect(Array.from(names, (el) => el.textContent)).toEqual(["Основной", "Команда", "Работа"]);
  // folders sit inside their crystal
  expect(within(nav()).queryByRole("link", { name: /^Проекты \d+$/ })).toBeNull();
  await user.click(within(nav()).getByRole("button", { name: "Раскрыть «Работа»" }));
  expect(await link(/^Проекты 1$/)).toBeVisible();
  // a crystal with nothing in it cannot be expanded
  expect(within(nav()).queryByRole("button", { name: "Раскрыть «Команда»" })).toBeNull();
});

test("About an own crystal opens its settings over the page being read", async () => {
  threeCrystals();
  const open = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  try {
    const { router } = await renderWithApp(<Library />, "/documents");
    fireEvent.contextMenu(await link(/^Работа 1$/));
    await userEvent.click(await screen.findByRole("menuitem", { name: "О кристалле" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`storage/c-${WORK}`));
    expect(router.state.location.pathname).toBe("/documents");
  } finally {
    open.mockRestore();
  }
});

test("choosing a crystal in the tree is the choice of the screens, a folder is only an address", async () => {
  threeCrystals();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<Library />);
  await user.click(await link(/^Работа 1$/));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: WORK }));
  expect(await link(/^Работа 1$/)).toHaveAttribute("aria-current");
  expect(within(nav()).getByRole("link", { name: /^Основной \d+$/ })).not.toHaveAttribute("aria-current");
  expect(MAIN_CRYSTAL).not.toBe(WORK);
  expect(localStorage.getItem("amemo.crystal")).toBe(WORK);
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Основной»" }));
  await user.click(await link(/^Проекты \d+$/));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: MAIN_CRYSTAL }));
  expect(localStorage.getItem("amemo.crystal")).toBe(WORK);
});

test("a folder goes only to the folders of its own crystal", async () => {
  threeCrystals();
  const [, other] = db.records;
  if (!other) throw new Error("no sample record");
  db.folders.push("Проекты/Области"); // empty and seen in the main crystal only
  other.folder = "Области";
  db.placement[other.ref] = WORK;
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Работа»" }));
  fireEvent.contextMenu(await link(/^Области 1$/));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести" }));
  const tree = within(await screen.findByRole("treegrid", { name: "Куда" }));
  expect(await tree.findByRole("row", { name: "Работа, здесь" })).toHaveFocus();
  expect(tree.getByRole("row", { name: "Проекты, «Области» уже есть" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(tree.getByRole("row", { name: "Метеоплощадка" })).not.toHaveAttribute("aria-disabled");
  expect(tree.getAllByRole("row")).toHaveLength(3);
});

test("creating a root folder reveals its main crystal without opening unrelated branches", async () => {
  threeCrystals();
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  await link(/^Основной \d+$/);
  const tree = nav().querySelector(".ftree");
  if (!tree) throw new Error("Missing folder tree");
  fireEvent.contextMenu(tree);
  await user.click(await screen.findByRole("menuitem", { name: "Новая папка" }));
  await user.type(screen.getByRole("textbox", { name: "Имя новой папки" }), "Обходы{Enter}");
  expect(await link(/^Обходы$/)).toBeVisible();
  expect(within(nav()).getByRole("button", { name: "Раскрыть «Работа»" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("Catalyst's notes are one node under the tree, not among the owner's records", async () => {
  keeperNote();
  await renderWithApp(<Library />);
  const node = await link(/^Каталист 1$/);
  expect(node).toHaveAttribute("href", expect.stringContaining("author=memory"));
  // the records without a folder stand in the root; Catalyst's note is not one of them
  await within(nav()).findByRole("link", {
    name: db.records.find((r) => !r.folder && r.agent !== "model:keeper")?.label,
  });
  expect(within(nav()).queryByRole("link", { name: "Вывод Каталиста о датчиках" })).toBeNull();
});

test("with a crystal of Catalyst in the column his name stands there once", async () => {
  keeperNote();
  db.crystals.push({
    id: WORK,
    name: "Каталист",
    main: false,
    created_at: "2026-12-01T10:00:00Z",
    purpose: "catalyst",
  });
  await renderWithApp(<Library />);
  // his notes lie elsewhere here, as those of an older amemo: the one row counts and opens them all
  expect(await link(/^Каталист 1$/)).toHaveAttribute("href", expect.stringMatching(/\?author=memory$/));
  expect(within(nav()).getAllByRole("link", { name: /^Каталист/ })).toHaveLength(1);
  fireEvent.click(within(nav()).getByRole("button", { name: "Раскрыть «Каталист»" }));
  expect(await link(/^Вывод Каталиста о датчиках/)).toBeVisible();
});

test("with «Каталист» chosen its own notes stay in their node, not in the tree", async () => {
  keeperNote();
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <Library />
      <AuthorFilter />
    </>,
  );
  await link(/^Каталист 1$/);
  screen.getByRole("button", { name: "Чьи записи: Все" }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Каталист" }));
  await user.keyboard("{Escape}");
  const everything = await link(/^Все записи/);
  await waitFor(() =>
    expect(everything).toHaveAttribute("href", expect.stringContaining("author=library%2Ckeeper")),
  );
  await link(/^Проекты$/);
  expect(await link(/^Каталист 1$/)).toBeVisible();
  expect(within(nav()).queryByRole("link", { name: "Вывод Каталиста о датчиках" })).toBeNull();
  // the choice outlives a test
  await user.click(within(nav()).getByRole("button", { name: "Убрать фильтр «Каталист»" }));
});

test("the author choice changes the folder counts and hides Catalyst's node for other authors", async () => {
  keeperNote();
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <Library />
      <AuthorFilter />
    </>,
  );
  const all = Number((await link(/^Проекты \d+$/)).textContent?.match(/\d+$/)?.[0]);
  // the filter in the panel's foot: an icon button named by the choice, its menu with the keyboard
  const filter = screen.getByRole("button", { name: "Чьи записи: Все" });
  filter.focus();
  await user.keyboard("{Enter}");
  // several at once: the menu stays open, a tick is taken off where it was set
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Агенты" }));
  await user.click(screen.getByRole("menuitemcheckbox", { name: "Другие" }));
  expect(screen.getByRole("menuitemcheckbox", { name: "Агенты" })).toBeChecked();
  expect(localStorage.getItem("amemo.library.author")).toBe('"agents,others"');
  await user.click(screen.getByRole("menuitemcheckbox", { name: "Другие" }));
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("button", { name: "Чьи записи: Агенты" })).toHaveAttribute("data-active");
  await waitFor(async () => {
    const agents = Number((await link(/^Проекты \d+$/)).textContent?.match(/\d+$/)?.[0]);
    expect(agents).toBeLessThan(all);
  });
  expect(within(nav()).queryByRole("link", { name: /^Каталист/ })).toBeNull();
  // the filter acts on the lists too: «Все записи» opens the records of the same authors
  const everything = within(nav()).getByRole("link", { name: /^Все записи/ });
  expect(everything).toHaveAttribute("href", expect.stringContaining("author=agents"));
  // the library heading shows the choice as a small removable mark; removing it brings «Все» back
  const mark = within(nav()).getByRole("button", { name: "Убрать фильтр «Агенты»" });
  expect(mark).toHaveTextContent("Агенты");
  await user.click(mark);
  expect(screen.getByRole("button", { name: "Чьи записи: Все" })).not.toHaveAttribute("data-active");
  // the mark is gone, the keyboard stays in the library
  expect(within(nav()).getByRole("link", { name: /^Все записи/ })).toHaveFocus();
  expect(within(nav()).queryByRole("button", { name: /Убрать фильтр/ })).toBeNull();
});
