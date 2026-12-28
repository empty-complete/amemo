// The grid of the lists: the box and Shift choose rows and never open them, Ctrl leaves a row to the tabs, a column
// that no row needs is not there, the state is an icon with its word for a screen reader.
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

test("the box and Shift with a click choose the rows; Ctrl chooses nothing, a plain press opens one", async () => {
  const seen = vi.fn();
  // the page that Ctrl opens beside is the work of the tabs, or of the browser
  const beside = vi.fn((e: Event) => e.preventDefault());
  const user = userEvent.setup();
  const { router } = await renderWithApp(<List seen={seen} />);
  const box = (name: string) => screen.getByRole("checkbox", { name: `Выбрать «${name}»` });
  const link = (name: string) => screen.getByRole("link", { name });
  await user.click(box("Завод"));
  await user.keyboard("{Shift>}");
  await user.click(box("Старая станция"));
  await user.keyboard("{/Shift}");
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:3", "atm:4"]);
  document.addEventListener("click", beside, { once: true });
  await user.keyboard("{Control>}");
  await user.click(link("Прогиб стойки"));
  await user.keyboard("{/Control}");
  expect(beside).toHaveBeenCalled();
  expect(seen).toHaveBeenCalledTimes(2);
  await user.click(box("Прогиб стойки"));
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:4"]);
  // after the choice is taken away a range has no first row
  await user.click(screen.getByRole("button", { name: "снять" }));
  await user.keyboard("{Shift>}");
  await user.click(link("Как мерить прогиб"));
  await user.keyboard("{/Shift}");
  expect(seen).toHaveBeenLastCalledWith(["atm:1"]);
  box("Завод").focus();
  await user.keyboard(" ");
  expect(seen).toHaveBeenLastCalledWith(["atm:1", "atm:2"]);
  expect(box("Завод")).toBeChecked();
  expect(router.state.location.pathname).toBe("/");
  await user.click(link("Завод"));
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:2"));
  expect(seen).toHaveBeenCalledTimes(5);
});

test("a row says its kind, its place and its state; a column that no row needs is not there", async () => {
  const full: GridRow = {
    id: "atm:9",
    title: "Кампус",
    kind: { code: "project", word: "Проект" },
    place: (
      <>
        {null}
        <span>Архив</span>
      </>
    ),
    state: "auto_verified",
    at: new Date().toISOString(),
  };
  await renderWithApp(
    <>
      <RowGrid
        aria-label="Полный"
        rows={[full, { id: "atm:8", title: "Без места" }]}
        open={(_, props) => <button type="button" {...props} />}
        menu={(r) => <button type="button">ещё {r.title}</button>}
        drag={(r) => [{ "text/plain": r.title }]}
        wait={2}
      />
      <RowGrid
        aria-label="Пустой"
        rows={[{ id: "atm:8", title: "Без места" }]}
        open={(_, props) => <button type="button" {...props} />}
      />
    </>,
  );
  const list = screen.getByRole("list", { name: "Полный" });
  // the grey rows of the next page are only for the eye
  const [first, second] = within(list).getAllByRole("listitem");
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(first).toHaveTextContent("Проект");
  expect(first).toHaveTextContent("Архив");
  expect(first).toHaveTextContent("Проверено автоматически");
  expect(first).toHaveAttribute("draggable", "true");
  await waitFor(() => expect(within(list).getByTitle("Проект")).toHaveAttribute("data-family", "object"));
  // the menu stands beside the part that opens the row, not in it
  const menu = within(second as HTMLElement).getByRole("button", { name: "ещё Без места" });
  expect(menu.closest(".rowgrid__open")).toBeNull();
  for (const column of ["kind", "state", "time", "menu"]) expect(list).toHaveAttribute(`data-${column}`);
  expect(list).not.toHaveAttribute("data-tick");
  expect(within(list).queryByRole("checkbox")).toBeNull();
  const bare = screen.getByRole("list", { name: "Пустой" });
  for (const column of ["tick", "kind", "state", "time", "menu"])
    expect(bare).not.toHaveAttribute(`data-${column}`);
});
