import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { personPage } from "../people/store";
import { settingsWindow, useSettingsWindow } from "../settings/store";
import { CommandField } from "./CommandField";

test("записи по запросу; выбор открывает запись", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  const box = screen.getByRole("combobox", { name: "Найти в памяти" });
  await user.type(box, "погрешность");
  await user.click(await screen.findByRole("option", { name: /Погрешность влажности В-2/ }));
  expect(decodeURIComponent(router.state.location.pathname)).toMatch(/^\/atom\/atm:.*0b$/);
});

test("a pasted query that matches no command still shows the records found after it", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CommandField />);
  await user.click(screen.getByRole("combobox", { name: "Найти в памяти" }));
  await user.paste("погрешность");
  expect(await screen.findByRole("option", { name: /Погрешность влажности В-2/ })).toBeVisible();
});

test("hits for a query already sent with Enter do not cover the results page", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  await user.click(screen.getByRole("combobox", { name: "Найти в памяти" }));
  await user.paste("погрешность");
  await user.keyboard("{Enter}");
  expect(router.state.location.pathname).toBe("/search");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(screen.queryByRole("option", { name: /Погрешность влажности В-2/ })).not.toBeInTheDocument();
});

test("команды реестра по названию", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  await user.type(screen.getByRole("combobox", { name: "Найти в памяти" }), "проверк");
  await user.click(await screen.findByRole("option", { name: /Открыть проверку/ }));
  expect(router.state.location.pathname).toBe("/review");
});

test("Enter без выбора — страница результатов", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  await user.type(screen.getByRole("combobox", { name: "Найти в памяти" }), "мачта{Enter}");
  expect(router.state.location.pathname).toBe("/search");
  expect((router.state.location.search as { q?: string }).q).toBe("мачта");
});

test("a leading ! searches Mine: the scope is shown and goes to the results page", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  const box = screen.getByRole("combobox", { name: "Найти в памяти" });
  await user.type(box, "!мачта");
  expect(box).toHaveValue("мачта");
  expect(screen.getByRole("button", { name: "Мои: убрать" })).toBeInTheDocument();
  await user.keyboard("{Enter}");
  expect(router.state.location.pathname).toBe("/search");
  expect(router.state.location.search).toMatchObject({ q: "мачта", author: "mine" });
});

test("a quoted or trailing ! stays in the query, and Backspace on an empty field drops Mine", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<CommandField />);
  const box = screen.getByRole("combobox", { name: "Найти в памяти" });
  await user.type(box, "!");
  expect(screen.getByRole("button", { name: "Мои: убрать" })).toBeInTheDocument();
  await user.keyboard("{Backspace}");
  expect(screen.queryByRole("button", { name: "Мои: убрать" })).not.toBeInTheDocument();
  await user.type(box, "Работает!{Enter}");
  expect(router.state.location.search).toMatchObject({ q: "Работает!" });
  expect(router.state.location.search).not.toHaveProperty("author", "mine");
});

function Settings() {
  return <span data-testid="settings">{useSettingsWindow() ?? ""}</span>;
}

test("«Люди» opens the section, and only for the person of their own app", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <CommandField />
      <Settings />
    </>,
  );
  const box = screen.getByRole("combobox", { name: "Найти в памяти" });
  await user.type(box, "люд");
  expect(screen.queryByRole("option", { name: "Люди" })).toBeNull();
  act(() => personPage.enable(true));
  await user.type(box, "и");
  await user.click(await screen.findByRole("option", { name: "Люди" }));
  expect(screen.getByTestId("settings").textContent).toBe("people");
  act(() => {
    settingsWindow.close();
    personPage.enable(false);
  });
});
