import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { RecordList } from "../records/RecordList";
import { rememberCrystal, sortCrystals } from "./choice";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const ARCHIVE = "0193b7c2-0000-7000-8000-00000000c002";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";

function seed() {
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    { id: ARCHIVE, name: "Архив проекта", main: false, created_at: "2026-12-02T10:00:00Z" },
  );
  db.placement[STATION] = WORK;
}

afterEach(() => {
  rememberCrystal(null);
  localStorage.clear();
});

test("the list: «Все кристаллы», the main crystal, then the others by name", () => {
  const list = [
    { id: "b", name: "работа", main: false, atoms: 0, created_at: "" },
    { id: "m", name: "Яблоко", main: true, atoms: 0, created_at: "" },
    { id: "a", name: "Архив", main: false, atoms: 0, created_at: "" },
  ];
  expect(sortCrystals(list, "ru").map((c) => c.id)).toEqual(["m", "a", "b"]);
});

test("choosing a crystal narrows the records, writes ?crystal= and is remembered", async () => {
  seed();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  expect((await screen.findAllByText("Датчик температуры Т-1")).length).toBeGreaterThan(0);
  const trigger = screen.getByRole("button", { name: /Все кристаллы/ });
  await user.click(trigger);
  const options = within(await screen.findByRole("listbox")).getAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual(["Все кристаллы", "Основной", "Архив проекта", "Работа"]);
  expect(options[0]).toHaveAttribute("aria-selected", "true");
  await user.click(options[3] as HTMLElement);
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect((await screen.findAllByText("Метеостанция МС-1")).length).toBeGreaterThan(0);
  expect((router.state.location.search as { crystal?: string }).crystal).toBe(WORK);
  expect(localStorage.getItem("amemo.crystal")).toBe(WORK);
  expect(screen.getByRole("button", { name: /Работа/ })).toBeInTheDocument();
});

test("without ?crystal= the remembered choice applies; an unknown crystal counts as all", async () => {
  seed();
  rememberCrystal(WORK);
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  rememberCrystal("0193b7c2-0000-7000-8000-00000000dead");
  expect((await screen.findAllByText("Датчик температуры Т-1")).length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: /Все кристаллы/ })).toBeInTheDocument();
});

test("a link with ?crystal= shows its crystal and leaves the remembered choice as it was", async () => {
  seed();
  rememberCrystal(ARCHIVE);
  await renderWithApp(<RecordList folder={null} title="Все записи" />, `/records?crystal=${WORK}`);
  expect(await screen.findByRole("button", { name: /Работа/ })).toBeInTheDocument();
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(localStorage.getItem("amemo.crystal")).toBe(ARCHIVE);
});

test("the switcher works with the keyboard", async () => {
  seed();
  const user = userEvent.setup();
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  await screen.findAllByText("Датчик температуры Т-1");
  screen.getByRole("button", { name: /Все кристаллы/ }).focus();
  await user.keyboard("{ArrowDown}");
  const list = await screen.findByRole("listbox");
  expect(list).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
});

test("a choice made with the pointer leaves no ring on the trigger; the keyboard keeps it", async () => {
  seed();
  const user = userEvent.setup();
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  await screen.findAllByText("Датчик температуры Т-1");
  await user.click(screen.getByRole("button", { name: /Все кристаллы/ }));
  await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Работа" }));
  const trigger = await screen.findByRole("button", { name: /Работа/ });
  await waitFor(() => expect(trigger).toHaveAttribute("data-pointer"));
  await user.keyboard("{ArrowDown}");
  await within(await screen.findByRole("listbox")).findByRole("option", { name: "Все кристаллы" });
  await user.keyboard("{Home}{Enter}");
  const again = await screen.findByRole("button", { name: /Все кристаллы/ });
  expect(again).not.toHaveAttribute("data-pointer");
});

test("a connected team crystal shows its exchange state in the list and on the trigger", async () => {
  seed();
  connectTeam({ state: "offline", unsent: 1 });
  const user = userEvent.setup();
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  await screen.findAllByText("Датчик температуры Т-1");
  await user.click(screen.getByRole("button", { name: /Все кристаллы/ }));
  const option = within(await screen.findByRole("listbox")).getByRole("option", {
    name: new RegExp(TEAM_NAME),
  });
  const mark = within(option).getByRole("img");
  expect(mark).toHaveAttribute("data-state", "offline");
  expect(mark).toHaveAccessibleName(/.+/);
  // a personal crystal has no state icon
  const own = within(screen.getByRole("listbox")).getByRole("option", { name: /Работа/ });
  expect(within(own).queryByRole("img")).toBeNull();
  await user.click(option);
  await waitFor(() => expect(localStorage.getItem("amemo.crystal")).toBe(TEAM));
  const trigger = screen.getByRole("button", { name: new RegExp(TEAM_NAME) });
  expect(within(trigger).getByRole("img")).toHaveAttribute("data-state", "offline");
  // the state is part of the trigger's name; one tooltip: the trigger's Tip, no title on its icon
  const said = mark.getAttribute("aria-label") ?? "";
  expect(mark).toHaveAttribute("data-tip", said);
  expect(trigger).toHaveAccessibleName(new RegExp(`${TEAM_NAME}.*${said}`));
  expect(within(trigger).getByRole("img")).not.toHaveAttribute("data-tip");
});

// --- a crystal kept in brief: its page «О кристалле» stands in place of the list ---

function inBrief() {
  connectTeam({ sync: false, state: null });
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/about`, () =>
      HttpResponse.json({
        crystal: { id: TEAM, name: TEAM_NAME },
        about: "Ножи и рецепты",
        chosen: ["ножи"],
        topics: [{ name: "ножи", tag: "ножи", n: 38 }],
        records: 412,
        owner: { uid: "u", name: "Анна" },
        neighbours: [],
        role: "member",
        url: "https://team.example.org",
        kept: true,
        brief: true,
        fetched_at: "2026-12-21T10:00:00Z",
      }),
    ),
    http.get(`/api/v1/crystals/${TEAM}/far/recent`, () => HttpResponse.json({ items: [] })),
  );
}

test("a crystal kept in brief shows its page, not «Пока пусто», and the switcher stays", async () => {
  inBrief();
  const user = userEvent.setup();
  await renderWithApp(
    <RecordList folder={null} title="Все записи" onFilter={() => {}} />,
    `/records?crystal=${TEAM}`,
  );
  expect(await screen.findByText("Записей: 412")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "ножи · 38" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/Пока пусто/)).toBeNull());
  expect(screen.queryByText("0 записей")).toBeNull();
  await user.click(screen.getByRole("button", { name: new RegExp(TEAM_NAME) }));
  await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Все кристаллы" }));
  expect((await screen.findAllByText("Датчик температуры Т-1")).length).toBeGreaterThan(0);
  expect(screen.queryByText("Записей: 412")).toBeNull();
});

test("records of a crystal in brief that stayed on this computer are listed under its page", async () => {
  inBrief();
  db.placement[STATION] = TEAM;
  await renderWithApp(<RecordList folder={null} title="Все записи" />, `/records?crystal=${TEAM}`);
  expect(await screen.findByText("Записей: 412")).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "На этом компьютере" })).toBeInTheDocument();
  expect(screen.getByText("1 запись")).toBeInTheDocument();
});

test("a filter in a crystal in brief lists the records as usual", async () => {
  inBrief();
  await renderWithApp(
    <RecordList folder={null} title="Все записи" filter={{ tag: ["ножи"] }} onFilter={() => {}} />,
    `/records?crystal=${TEAM}`,
  );
  expect(await screen.findByRole("heading", { name: "Все записи" })).toBeInTheDocument();
  expect(screen.queryByText("Записей: 412")).toBeNull();
});
