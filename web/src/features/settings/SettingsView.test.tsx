import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { keyChords } from "./pages/GeneralPage";
import { SettingsView } from "./SettingsView";
import SettingsWindow from "./SettingsWindow";
import { MY_KINDS, settingsWindow, teamOf } from "./store";

afterEach(() => {
  vi.restoreAllMocks();
  act(() => settingsWindow.close());
});

const menu = () => within(screen.getByRole("navigation", { name: "Разделы настроек" }));
const asLocalPerson = () =>
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true, person: db.person })),
  );

/** What a phone answers to the media query of the settings (turn.ts); undone by restoreAllMocks. */
const phone = () => {
  const real = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.assign(real(query), { matches: query === "(max-width: 40rem)" }),
  );
};

test("the menu: seven places in their order, the open one is marked", async () => {
  await renderWithApp(<SettingsView />);
  await waitFor(() =>
    expect(
      menu()
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Профиль", "Кристаллы", "Атомы", "Документы", "Приложения", "Каталист", "Общие"]),
  );
  expect(menu().getByRole("button", { name: "Профиль" })).toHaveAttribute("aria-current", "page");
  await userEvent.setup().click(menu().getByRole("button", { name: "Общие" }));
  expect(screen.getByRole("region", { name: "Общие" })).toBeInTheDocument();
  expect(menu().getByRole("button", { name: "Общие" })).toHaveAttribute("aria-current", "page");
  expect(menu().getByRole("button", { name: "Профиль" })).not.toHaveAttribute("aria-current");
});

test("«Профиль» is the person: the name and who is signed in; no language and no version", async () => {
  await renderWithApp(<SettingsView />);
  const profile = within(screen.getByRole("region", { name: "Профиль" }));
  expect(profile.getByRole("textbox", { name: "Имя" })).toBeInTheDocument();
  expect(await profile.findByText("Вы вошли как")).toBeInTheDocument();
  expect(profile.queryByRole("button", { name: /Язык$/ })).toBeNull();
  expect(profile.queryByText("Версия")).toBeNull();
});

test("«Общие»: three groups — the look, the search and the voice, the program", async () => {
  await renderWithApp(<SettingsView initial="general" />);
  const page = screen.getByRole("region", { name: "Общие" });
  const group = (name: string) => within(page).getByRole("group", { name });
  for (const name of ["Язык", "Тема", "Эффекты"])
    expect(selectTrigger(name, group("Вид"))).toBeInTheDocument();
  // only a switch something reads: the map on the home screen
  expect(
    within(group("Вид"))
      .getAllByRole("switch")
      .map((x) => x.closest("label")?.textContent),
  ).toEqual(["Карта на главной"]);
  expect(
    await within(group("Поиск и голос")).findByRole("switch", { name: "Поиск по смыслу" }),
  ).toBeInTheDocument();
  expect(
    await within(group("Поиск и голос")).findByRole("button", { name: /^Диктовка\s*Русский$/ }),
  ).toBeInTheDocument();
  expect(within(group("Программа")).getByRole("button", { name: "Клавиши" })).toBeInTheDocument();
  expect(await within(group("Программа")).findByText("0.1.0a1")).toBeInTheDocument();
});

test("«Атомы»: the tags and the kinds behind «›» with their numbers, the folder and «@» in place", async () => {
  const { container } = await renderWithApp(<SettingsView initial="files" />);
  const place = within(screen.getByRole("region", { name: "Атомы" }));
  expect(await place.findByRole("button", { name: /^Теги\s*\d+$/ })).toBeInTheDocument();
  expect(await place.findByRole("button", { name: /^Виды\s*\d+$/ })).toBeInTheDocument();
  expect(place.getByRole("combobox", { name: "Папка для новых" })).toHaveAttribute(
    "placeholder",
    "Без папки",
  );
  expect(selectTrigger("@ отмечает")).toBeInTheDocument();
  // the rows say it all: no line under them
  expect(container.querySelector(".settings__row small")).toBeNull();
});

test("a row with «›» opens its page, «‹» leads back to the same row", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="atoms" />);
  await user.click(await screen.findByRole("button", { name: /^Теги/ }));
  expect(screen.getByRole("region", { name: "Теги" })).toBeInTheDocument();
  // the place stays marked in the menu, and the focus is on the way back
  expect(menu().getByRole("button", { name: "Атомы" })).toHaveAttribute("aria-current", "page");
  const back = within(screen.getByRole("region", { name: "Теги" })).getByRole("button", { name: "Атомы" });
  expect(back).toHaveFocus();
  await user.click(back);
  expect(screen.getByRole("region", { name: "Атомы" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Теги/ })).toHaveFocus();
});

test("the search finds a setting by its old name and says where it is now", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  await menu().findByRole("button", { name: "Приложения" });
  const field = menu().getByRole("searchbox", { name: "Поиск по настройкам" });
  const found = () => within(screen.getByRole("region", { name: "Поиск по настройкам" }));
  for (const [old, path] of [
    ["стили", "Документы › Библиография"],
    ["zotero", "Документы › Библиография"],
    ["подключения", "Приложения"],
    ["хэштег", "Атомы › Теги"],
    ["объединить", "Атомы › Теги"],
    ["виды записей", "Атомы › Виды"],
    ["смысловой", "Общие › Поиск по смыслу"],
    ["версия и", "Общие › Версия"],
  ] as const) {
    await user.clear(field);
    await user.type(field, old);
    expect(found().getByRole("button", { name: path }), old).toBeInTheDocument();
  }
  // a short setting is changed in place
  await user.clear(field);
  await user.type(field, "оформление тема");
  expect(selectTrigger("Тема")).toBeInTheDocument();
  await user.clear(field);
  await user.type(field, "нет такой");
  expect(screen.getByRole("status")).toHaveTextContent("Такой настройки нет");
  // the way there opens the page and empties the search
  await user.clear(field);
  await user.type(field, "хэштег");
  await user.click(found().getByRole("button", { name: "Атомы › Теги" }));
  expect(screen.getByRole("region", { name: "Теги" })).toBeInTheDocument();
  expect(field).toHaveValue("");
});

test("«Люди» is a page of «Профиль», for the person of their own amemo", async () => {
  asLocalPerson();
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  await user.click(await screen.findByRole("button", { name: /^Люди/ }));
  expect(await screen.findByRole("region", { name: "Люди" })).toBeInTheDocument();
});

test("the window: the search has the focus, Esc empties it first and closes the window next", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open());
  const field = await screen.findByRole("searchbox", { name: "Поиск по настройкам" });
  await waitFor(() => expect(field).toHaveFocus());
  await user.keyboard("теги{Escape}");
  expect(field).toHaveValue("");
  expect(screen.getByRole("dialog", { name: "Настройки" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the window opened on a place: its heading has the focus", async () => {
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("connections"));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Приложения", level: 2 })).toHaveFocus());
});

test("the open window: a place asked for again is shown again, Ctrl+, changes nothing", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("styles"));
  await user.click(await screen.findByRole("button", { name: "Общие" }));
  act(() => settingsWindow.open());
  expect(screen.getByRole("region", { name: "Общие" })).toBeInTheDocument();
  act(() => settingsWindow.open("styles"));
  expect(screen.getByRole("region", { name: "Библиография" })).toBeInTheDocument();
});

test("a phone: the list first, then the place alone, «‹ Настройки» brings the list back", async () => {
  phone();
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open());
  await screen.findByRole("dialog", { name: "Настройки" });
  const view = () => document.querySelector(".setview") as HTMLElement;
  expect(view()).toHaveAttribute("data-menu");
  // the keyboard of a phone does not jump out by itself
  expect(menu().getByRole("searchbox")).not.toHaveFocus();
  expect(screen.queryByRole("button", { name: "Настройки" })).toBeNull();
  await user.click(menu().getByRole("button", { name: "Общие" }));
  expect(view()).not.toHaveAttribute("data-menu");
  expect(screen.getByRole("heading", { name: "Общие", level: 2 })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Настройки" }));
  expect(view()).toHaveAttribute("data-menu");
  expect(menu().getByRole("button", { name: "Общие" })).toHaveFocus();
});

test("a phone: an address of a place opens the place, not the list", async () => {
  phone();
  await renderWithApp(<SettingsView initial="hotkeys" />);
  expect(document.querySelector(".setview")).not.toHaveAttribute("data-menu");
  expect(screen.getByRole("region", { name: "Клавиши" })).toBeInTheDocument();
});

test("atom kinds are listed in place: note first, no table button, no empty pack kinds", async () => {
  for (const r of db.records)
    if (r.target === "atom" && r.kind_or_class === "decision") r.kind_or_class = "fact";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды" });
  const rows = await within(region).findAllByRole("link");
  expect(rows[0]).toHaveAccessibleName(/^Заметка/);
  expect(within(region).getByRole("link", { name: /^Вопрос/ })).toHaveAttribute(
    "href",
    expect.stringContaining("question"),
  );
  // core «decision» without records and the meteo pack's «sensor_reading» (0 records in the sample) are hidden
  expect(within(region).queryByRole("link", { name: /Решение/i })).toBeNull();
  expect(within(region).queryByRole("link", { name: /Показание датчика/i })).toBeNull();
  expect(screen.queryByRole("button", { name: "Открыть таблицу" })).toBeNull();
});

test("a pack kind in use is listed in sentence case with its count", async () => {
  const sensor = db.templates.find((x) => x.code === "sensor_reading");
  const fact = db.records.find((r) => r.target === "atom" && r.kind_or_class === "fact");
  if (!sensor || !fact) throw new Error("fixture");
  sensor.label = { ru: "показание датчика", en: "sensor reading" };
  fact.kind_or_class = "sensor_reading";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toHaveTextContent(
    "1 запись",
  );
});

test("«Мои виды» is a page inside Settings with the way back to «Виды»", async () => {
  const user = userEvent.setup();
  const close = vi.spyOn(settingsWindow, "close");
  await renderWithApp(<SettingsView initial="kinds" />);
  await user.click(await screen.findByRole("button", { name: "Мои виды" }));
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(within(page).getByRole("button", { name: "Виды" }));
  expect(await screen.findByRole("region", { name: "Виды" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Мои виды" })).toBeNull();
});

test("Settings can open straight on «Мои виды», as «Настроить виды» in the kind picker does", async () => {
  await renderWithApp(<SettingsView initial={MY_KINDS} />);
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(within(page).getByRole("button", { name: "Виды" })).toBeInTheDocument();
});

test("Settings can open straight on «Команда» of a cloud crystal, as «Тот же id» of a person does", async () => {
  connectTeam({ role: "admin" });
  act(() => settingsWindow.open(teamOf(TEAM)));
  await renderWithApp(<SettingsView initial={teamOf(TEAM)} />);
  expect(await screen.findByRole("region", { name: "Участники" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Команда" })).toHaveAttribute("aria-expanded", "true");
});

test("key chords split into keys, without a doubled plus", () => {
  expect(keyChords("Ctrl+E")).toEqual([["Ctrl", "E"]]);
  expect(keyChords("Ctrl+Enter")).toEqual([["Ctrl", "Enter"]]);
  expect(keyChords("Ctrl+,")).toEqual([["Ctrl", ","]]);
  expect(keyChords("⌘K")).toEqual([["⌘", "K"]]);
  expect(keyChords("G R")).toEqual([["G"], ["R"]]);
  expect(keyChords("Shift+C")).toEqual([["Shift", "C"]]);
});

test("Hotkeys: «Сохранить запись» for Ctrl+Enter, no «++»", async () => {
  await renderWithApp(<SettingsView initial="hotkeys" />);
  const region = screen.getByRole("region", { name: "Клавиши" });
  expect(region.textContent).not.toContain("++");
  const capture = within(region).getByRole("group", { name: "Быстрая запись" });
  expect(
    within(capture)
      .getAllByRole("img")
      .map((el) => el.getAttribute("aria-label")),
  ).toEqual(["Enter", "Shift+Enter", "@", "#", "[["]);
  expect(within(region).getByRole("group", { name: "Везде" })).toHaveTextContent("Свернуть панель");
  const save = within(region).getByText("Сохранить запись").closest("tr");
  expect(save?.querySelectorAll("kbd")).toHaveLength(2);
  // said here and nowhere on the page of a record
  const source = within(region).getByText("Исходник").closest("tr");
  expect(source?.querySelector("[role=img]")).toHaveAttribute("aria-label", "Ctrl+\\");
});
