import { screen, within } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { SettingsView } from "./SettingsView";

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
