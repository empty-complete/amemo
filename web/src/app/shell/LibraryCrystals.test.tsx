// The library tree by crystal and author (spec 2026-12-15-amemo-catalyst-review-design, section 6).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { rememberCrystal } from "../../features/crystals/choice";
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
  // folders sit inside their crystal
  expect(within(nav()).queryByRole("link", { name: /^Проекты \d+$/ })).toBeNull();
  await user.click(within(nav()).getByRole("button", { name: "Раскрыть «Работа»" }));
  expect(await link(/^Проекты 1$/)).toBeVisible();
  // a crystal with nothing in it cannot be expanded
  expect(within(nav()).queryByRole("button", { name: "Раскрыть «Команда»" })).toBeNull();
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

test("the menu of a folder opens its list in the crystal of its branch", async () => {
  threeCrystals();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<Library />);
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Работа»" }));
  fireEvent.contextMenu(await link(/^Проекты 1$/));
  await user.click(await screen.findByRole("menuitem", { name: "Открыть списком" }));
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ folder: "Проекты", crystal: WORK }),
  );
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
  expect(await link(/^Обходы 0$/)).toBeVisible();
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
  await user.click(await screen.findByRole("option", { name: "Каталист" }));
  const everything = await within(nav()).findByRole("link", { name: "Все записи" });
  await waitFor(() =>
    expect(everything).toHaveAttribute("href", expect.stringContaining("author=library%2Ckeeper")),
  );
  await link(/^Проекты 0$/);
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
  await user.click(await screen.findByRole("option", { name: "Агенты" }));
  expect(screen.getByRole("button", { name: "Чьи записи: Агенты" })).toHaveAttribute("data-active");
  await waitFor(async () => {
    const agents = Number((await link(/^Проекты \d+$/)).textContent?.match(/\d+$/)?.[0]);
    expect(agents).toBeLessThan(all);
  });
  expect(within(nav()).queryByRole("link", { name: /^Каталист/ })).toBeNull();
  // the filter acts on the lists too: «Все записи» opens the records of the same authors
  const everything = within(nav()).getByRole("link", { name: "Все записи" });
  expect(everything).toHaveAttribute("href", expect.stringContaining("author=agents"));
  // the library heading shows the choice as a small removable mark; removing it brings «Все» back
  const mark = within(nav()).getByRole("button", { name: "Убрать фильтр «Агенты»" });
  expect(mark).toHaveTextContent("Агенты");
  await user.click(mark);
  expect(screen.getByRole("button", { name: "Чьи записи: Все" })).not.toHaveAttribute("data-active");
  // the mark is gone, the keyboard stays in the library
  expect(within(nav()).getByRole("link", { name: "Все записи" })).toHaveFocus();
  expect(within(nav()).queryByRole("button", { name: /Убрать фильтр/ })).toBeNull();
});
