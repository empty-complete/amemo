import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
import { keyChords, SettingsView } from "./SettingsView";
import { MY_KINDS, settingsWindow } from "./store";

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
  expect(within(profile).getByRole("combobox", { name: "Язык" })).toBeInTheDocument();
  expect(await within(profile).findByRole("region", { name: "Версия и обновления" })).toBeInTheDocument();
  expect(await within(profile).findByText("Вы вошли как")).toBeInTheDocument();
});

test("the name is the service's: saved on Enter, it signs records and is not kept in the browser", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  const profile = screen.getByRole("region", { name: "Профиль" });
  const field = within(profile).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.clear(field);
  await user.type(field, "  Анна Петрова {Enter}");
  await vi.waitFor(() => expect(db.person.name).toBe("Анна Петрова"));
  expect(field).toHaveValue("Анна Петрова");
  // «Вы вошли как» shows the name records are signed with
  expect(await within(profile).findByText("Анна Петрова", { selector: "dd" })).toBeInTheDocument();
  expect(Object.keys(localStorage).some((k) => k.startsWith("amemo.profile.name"))).toBe(false);
});

test("a name typed before is sent to the service once, over the default name", async () => {
  localStorage.setItem(
    `amemo.profile.name:${JSON.stringify(["0193b000-0000-7000-8000-000000000001", "person:anna"])}`,
    "Аня",
  );
  await renderWithApp(<SettingsView />);
  await vi.waitFor(() => expect(db.person.name).toBe("Аня"));
  await vi.waitFor(() =>
    expect(Object.keys(localStorage).some((k) => k.startsWith("amemo.profile.name"))).toBe(false),
  );
});

test("an old link to General opens Profile", async () => {
  await renderWithApp(<SettingsView initial="general" />);
  expect(screen.getByRole("region", { name: "Профиль" })).toBeInTheDocument();
});

test("Files: a short label and placeholder, no explanation under it", async () => {
  const { container } = await renderWithApp(<SettingsView initial="files" />);
  expect(screen.getByRole("combobox", { name: "Папка для новых записей" })).toHaveAttribute(
    "placeholder",
    "Корень",
  );
  expect(container.querySelector(".settings__row small")).toBeNull();
  expect(screen.queryByText(/Obsidian/)).toBeNull();
});

test("Core plugins: switches with labels only", async () => {
  await renderWithApp(<SettingsView initial="core" />);
  expect(screen.getByRole("switch", { name: "Карта памяти" })).toBeInTheDocument();
  expect(screen.queryByText(/Показывать карту/)).toBeNull();
});

test("atom kinds are listed in place: note first, no table button, no empty pack kinds", async () => {
  for (const r of db.records)
    if (r.target === "atom" && r.kind_or_class === "decision") r.kind_or_class = "fact";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды атомов" });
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
  const region = screen.getByRole("region", { name: "Виды атомов" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toHaveTextContent(
    "1 запись",
  );
});

test("«Мои виды» is a page inside Settings with the way back to «Виды атомов»", async () => {
  const user = userEvent.setup();
  const close = vi.spyOn(settingsWindow, "close");
  await renderWithApp(<SettingsView initial="kinds" />);
  await user.click(await screen.findByRole("button", { name: "Мои виды" }));
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(within(page).getByRole("button", { name: "Виды атомов" }));
  expect(await screen.findByRole("region", { name: "Виды атомов" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Мои виды" })).toBeNull();
});

test("Settings can open straight on «Мои виды», as «Настроить виды» in the kind picker does", async () => {
  await renderWithApp(<SettingsView initial={MY_KINDS} />);
  const page = await screen.findByRole("region", { name: "Мои виды" });
  expect(await within(page).findByRole("button", { name: "Вид" })).toBeInTheDocument();
  expect(within(page).getByRole("button", { name: "Виды атомов" })).toBeInTheDocument();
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

test("«Это я на другой машине» takes the id after a confirmation and refuses another person's id", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  const profile = screen.getByRole("region", { name: "Профиль" });
  expect(await within(profile).findByText(db.person.uid)).toBeInTheDocument();
  await user.click(within(profile).getByRole("button", { name: "Это я на другой машине" }));
  const form = within(profile).getByRole("form", { name: "Это я на другой машине" });
  const field = within(form).getByRole("textbox", { name: "id с другой машины" });
  await user.type(field, "anna");
  expect(within(form).getByRole("alert")).toHaveTextContent("Это не id");
  expect(within(form).getByRole("button", { name: "Дальше" })).toBeDisabled();
  await user.clear(field);
  await user.type(field, "0193b000-0000-7000-8000-0000000000b0");
  await user.click(within(form).getByRole("button", { name: "Дальше" }));
  expect(within(form).getByText(/Заменить ваш id здесь/)).toBeInTheDocument();
  await user.click(within(form).getByRole("button", { name: "Заменить id" }));
  expect(await within(form).findByText("Этот id здесь принадлежит другому человеку.")).toBeInTheDocument();
  expect(db.person.uid).toBe("0193b000-0000-7000-8000-0000000000a0");
  const mine = "0193c111-0000-7000-8000-0000000000c1";
  await user.clear(field);
  await user.type(field, mine);
  await user.click(within(form).getByRole("button", { name: "Дальше" }));
  await user.click(within(form).getByRole("button", { name: "Заменить id" }));
  await vi.waitFor(() => expect(db.person.uid).toBe(mine));
  expect(await within(profile).findByText(mine)).toBeInTheDocument();
  expect(within(profile).getByText(/Готово: здесь вы тот же человек/)).toBeInTheDocument();
});
