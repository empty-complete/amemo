import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { atButton, FrameMenu, type MenuPlace, type MenuRows } from "./FrameMenu";

function Menu({ rows, onClosed }: { rows: MenuRows; onClosed?: () => void }) {
  const [place, setPlace] = useState<MenuPlace | null>(null);
  return (
    <>
      <button type="button" onClick={(e) => setPlace(atButton(e))}>
        Открыть
      </button>
      <FrameMenu
        place={place}
        label="Меню"
        rows={rows}
        onClose={() => {
          setPlace(null);
          onClosed?.();
        }}
      />
    </>
  );
}

test("a row is run after the menu is gone, a grey one is only reached, one that stays leaves the menu open", async () => {
  const user = userEvent.setup();
  const told: string[] = [];
  const run = (what: string) => () => told.push(what);
  render(
    <Menu
      onClosed={run("closed")}
      rows={[
        { id: "big", label: "Крупнее", stays: true, run: run("big") },
        { id: "gone", label: "Обычный размер", off: true, run: run("gone") },
        "-",
        { id: "set", label: "Настройки", run: run("set") },
      ]}
    />,
  );
  const button = screen.getByRole("button", { name: "Открыть" });
  button.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("menuitem", { name: "Крупнее" })).toHaveFocus();
  await user.keyboard("{Enter}{ArrowDown}");
  const grey = screen.getByRole("menuitem", { name: "Обычный размер" });
  expect(grey).toHaveFocus();
  expect(grey).toHaveAttribute("aria-disabled", "true");
  await user.keyboard("{Enter}");
  expect(told).toEqual(["big"]);
  // a letter goes to the row that begins with it, and the focus comes back to the button
  await user.keyboard("н{Enter}");
  expect(told).toEqual(["big", "closed", "set"]);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(button).toHaveFocus();
});

test("Delete closes a row and the focus goes to its neighbour", async () => {
  const user = userEvent.setup();
  function Tabs() {
    const [names, setNames] = useState(["Мачта", "Зима", "Кабель"]);
    const rows = names.map((name) => ({
      id: name,
      label: name,
      current: name === "Зима",
      close: () => setNames(names.filter((n) => n !== name)),
      run: () => {},
    }));
    return <Menu rows={rows} />;
  }
  render(<Tabs />);
  screen.getByRole("button", { name: "Открыть" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("menuitemradio", { name: "Зима", checked: true })).toHaveFocus();
  await user.keyboard("{Delete}");
  expect(screen.queryByRole("menuitemradio", { name: "Зима" })).toBeNull();
  expect(screen.getByRole("menuitemradio", { name: "Кабель" })).toHaveFocus();
});
