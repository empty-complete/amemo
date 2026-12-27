import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { keyChords, SettingsView } from "./SettingsView";
import { MY_KINDS, settingsWindow, teamOf } from "./store";

afterEach(() => {
  vi.restoreAllMocks();
});

test("Profile holds what General had: name, language, updates and who is signed in", async () => {
  await renderWithApp(<SettingsView />);
  const nav = screen.getByRole("navigation", { name: "Разделы настроек" });
  expect(within(nav).queryByRole("button", { name: "Общие" })).toBeNull();
  expect(within(nav).getByRole("button", { name: "Профиль" })).toHaveAttribute("aria-current", "page");
  const profile = screen.getByRole("region", { name: "Профиль" });
  expect(within(profile).getByRole("textbox", { name: "Имя" })).toBeInTheDocument();
  expect(selectTrigger("Язык", profile)).toBeInTheDocument();
  expect(await within(profile).findByRole("region", { name: "Версия и обновления" })).toBeInTheDocument();
  expect(await within(profile).findByText("Вы вошли как")).toBeInTheDocument();
});

test("an old link to General opens Profile", async () => {
  await renderWithApp(<SettingsView initial="general" />);
  expect(screen.getByRole("region", { name: "Профиль" })).toBeInTheDocument();
});

test("Files: a short label and placeholder, no explanation under it", async () => {
  const { container } = await renderWithApp(<SettingsView initial="files" />);
  expect(screen.getByRole("combobox", { name: "Папка для новых записей" })).toHaveAttribute(
    "placeholder",
    "Верхний уровень",
  );
  expect(container.querySelector(".settings__row small")).toBeNull();
  expect(screen.queryByText(/Obsidian/)).toBeNull();
});

test("Core plugins: switches with labels only", async () => {
  await renderWithApp(<SettingsView initial="core" />);
  expect(screen.getByRole("switch", { name: "Карта памяти" })).toBeInTheDocument();
  expect(screen.queryByText(/Показывать карту/)).toBeNull();
  // only switches something reads: the map on the home screen and next to a record (no object page any more)
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  expect(screen.queryByRole("switch", { name: "Карта на странице объекта" })).toBeNull();
});

test("atom kinds are listed in place: note first, no table button, no empty pack kinds", async () => {
  for (const r of db.records)
    if (r.target === "atom" && r.kind_or_class === "decision") r.kind_or_class = "fact";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды записей" });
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
  const region = screen.getByRole("region", { name: "Виды записей" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toHaveTextContent(
    "1 запись",
  );
});

test("«Мои виды» is a page inside Settings with the way back to «Виды записей»", async () => {
  const user = userEvent.setup();
  const close = vi.spyOn(settingsWindow, "close");
  await renderWithApp(<SettingsView initial="kinds" />);
  await user.click(await screen.findByRole("button", { name: "Мои виды" }));
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(within(page).getByRole("button", { name: "Виды записей" }));
  expect(await screen.findByRole("region", { name: "Виды записей" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Мои виды" })).toBeNull();
});

test("Settings can open straight on «Мои виды», as «Настроить виды» in the kind picker does", async () => {
  await renderWithApp(<SettingsView initial={MY_KINDS} />);
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(within(page).getByRole("button", { name: "Виды записей" })).toBeInTheDocument();
});

test("Settings can open straight on «Команда» of a cloud crystal, as «Тот же id» of a person does", async () => {
  connectTeam({ role: "admin" });
  act(() => settingsWindow.open(teamOf(TEAM)));
  await renderWithApp(<SettingsView initial={teamOf(TEAM)} />);
  expect(await screen.findByRole("region", { name: "Участники" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Команда" })).toHaveAttribute("aria-expanded", "true");
  act(() => settingsWindow.close());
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
  const save = within(region).getByText("Сохранить запись").closest("tr");
  expect(save?.querySelectorAll("kbd")).toHaveLength(2);
});

test("Tags sit between atom kinds and styles, before crystals, and the settings search finds them by hashtag and merge", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  const nav = screen.getByRole("navigation", { name: "Разделы настроек" });
  const names = within(nav)
    .getAllByRole("button")
    .map((b) => b.textContent);
  const at = names.indexOf("Теги");
  expect(at).toBeGreaterThan(0);
  expect(names[at - 1]).toBe("Виды записей");
  expect(names.slice(at + 1, at + 3)).toEqual(["Стили", "Кристаллы"]);
  const search = within(nav).getByRole("searchbox", { name: "Поиск по настройкам" });
  for (const word of ["хэштег", "объединить"]) {
    await user.clear(search);
    await user.type(search, word);
    expect(await screen.findByRole("region", { name: "Теги" })).toBeInTheDocument();
  }
});
