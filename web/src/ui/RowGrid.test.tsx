import { Link } from "@tanstack/react-router";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { recordPath } from "../features/record/ref";
import { renderWithApp } from "../test/render";
import { type GridRow, RowGrid } from "./RowGrid";

const names = ["Как мерить прогиб", "Завод", "Прогиб стойки", "Старая станция"];
const rows: GridRow[] = names.map((title, i) => ({ id: `atm:${i + 1}`, title }));

function List({ given = rows, seen }: { given?: GridRow[]; seen: (ids: string[]) => void }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  return (
    <>
      <RowGrid
        aria-label="Записи"
        rows={given}
        selected={selected}
        onSelect={(ids) => {
          seen([...ids].sort());
          setSelected(ids);
        }}
        open={(r, props) => <Link {...props} {...recordPath(r.id)} />}
      />
      <button type="button" onClick={() => setSelected(new Set())}>
        снять
      </button>
    </>
  );
}

test("one Tab stop, arrows move, Space chooses, Shift extends and a modified click keeps the choice", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<List seen={seen} />);
  const links = screen.getAllByRole("link");
  await user.tab();
  expect(links[0]).toHaveFocus();
  await user.keyboard("{ArrowDown} {End}{Shift>} {/Shift}");
  expect(links[3]).toHaveFocus();
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:3", "atm:4"]);
  await user.keyboard("{Control>}");
  await user.click(links[2] as HTMLElement);
  await user.keyboard("{/Control}");
  expect(seen).toHaveBeenCalledTimes(2);
  await user.click(links[2] as HTMLElement);
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:4"]);
  expect(router.state.location.pathname).toBe("/");
  await user.tab();
  expect(screen.getByRole("button", { name: "снять" })).toHaveFocus();
  await user.keyboard("{Enter}{Shift>}{Tab}{/Shift}{Home}{Enter}");
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:1"));
});

test("title first, a need instead of a status, one value instead of kind and no Tab stop for the menu", async () => {
  const menu = vi.fn();
  const full: GridRow = {
    id: "atm:9",
    title: "Кампус",
    kind: { code: "project", word: "Проект" },
    about: "Архив",
    state: "auto_verified",
    need: "Есть правка",
    at: new Date().toISOString(),
  };
  await renderWithApp(
    <RowGrid
      aria-label="Полный"
      rows={[full, { ...full, id: "atm:8", title: "Длина", value: "25 м" }]}
      open={(_, props) => <button type="button" {...props} />}
      menu={(r) => (
        <button type="button" onClick={() => menu(r.id)}>
          ещё {r.title}
        </button>
      )}
      drag={(r) => [{ "text/plain": r.title }]}
      wait={2}
    />,
  );
  const list = screen.getByRole("list", { name: "Полный" });
  const [first, second] = within(list).getAllByRole("listitem");
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(first).toHaveTextContent(/^КампусЕсть правкаАрхивПроект/);
  expect(list).not.toHaveTextContent("Проверено");
  expect(first).toHaveAttribute("draggable", "true");
  expect(second).toHaveTextContent("25 м");
  expect(second).not.toHaveTextContent("Проект");
  expect(list.querySelectorAll("button:not([tabindex='-1'])")).toHaveLength(1);
  const user = userEvent.setup();
  await user.tab();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(menu).toHaveBeenCalledWith("atm:9");
  await user.pointer({ target: screen.getByText("Длина"), keys: "[MouseRight]" });
  expect(menu).toHaveBeenCalledWith("atm:8");
});
