// The grid of the lists: one stop of Tab, the box, Space and Shift choose rows and never open them, Ctrl leaves a row to
// the tabs, a column that no row needs is not there.
import { Link } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { recordPath } from "../features/record/ref";
import { watchPlays } from "../test/played";
import { renderWithApp } from "../test/render";
import { type GridRow, RowGrid } from "./RowGrid";

const names = ["Как мерить прогиб", "Завод", "Прогиб стойки", "Старая станция"];
const rows: GridRow[] = names.map((title, i) => ({ id: `atm:${i + 1}`, title }));

test("the unit stays with its number on screen and the row keeps its original title", async () => {
  const row = { id: "atm:1", title: "Длина 1 800 мм, ±2 %" };
  await renderWithApp(<List given={[row]} seen={vi.fn()} />);
  expect(screen.getByRole("link").textContent).toBe("Длина 1\u00a0800\u00a0мм, ±2\u00a0%");
  expect(row.title).toBe("Длина 1 800 мм, ±2 %");
});

test("the kind takes the value column when the title already ends with the value", async () => {
  const kind = { code: "parameter", word: "Параметр" };
  const row = { id: "atm:1", title: "Допуск: ±2 %", value: "±2 %", kind };
  await renderWithApp(<List given={[row]} seen={vi.fn()} />);
  const link = screen.getByRole("link");
  expect(link).toHaveTextContent(/^Допуск: ±2 %Параметр$/);
  expect(within(link).getByText("Параметр")).not.toHaveAttribute("data-value");
});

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

test("one Tab stop, Space chooses, Shift extends and Ctrl leaves the row to the tabs", async () => {
  const seen = vi.fn();
  // the page that Ctrl opens beside is the work of the tabs, or of the browser
  const beside = vi.fn((e: Event) => e.preventDefault());
  const user = userEvent.setup();
  const { router } = await renderWithApp(<List seen={seen} />);
  const links = screen.getAllByRole("link");
  await user.tab();
  expect(links[0]).toHaveFocus();
  await user.keyboard("{ArrowDown} {End}{Shift>} {/Shift}");
  expect(links[3]).toHaveFocus();
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:3", "atm:4"]);
  document.addEventListener("click", beside, { once: true });
  await user.keyboard("{Control>}");
  await user.click(links[2] as HTMLElement);
  await user.keyboard("{/Control}");
  expect(beside).toHaveBeenCalled();
  expect(seen).toHaveBeenCalledTimes(2);
  await user.click(links[2] as HTMLElement);
  expect(seen).toHaveBeenLastCalledWith(["atm:2", "atm:4"]);
  expect(router.state.location.pathname).toBe("/");
  await user.tab();
  expect(screen.getByRole("button", { name: "снять" })).toHaveFocus();
  await user.keyboard("{Enter}{Shift>}{Tab}{/Shift}{Home}{Enter}");
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:1"));
});

test("title first, need and value, a menu outside the Tab order", async () => {
  const menu = vi.fn();
  const save = vi.fn();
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
        <>
          <button type="button" onClick={save}>
            сохранить {r.title}
          </button>
          <button type="button" aria-haspopup="menu" onClick={() => menu(r.id)}>
            ещё {r.title}
          </button>
        </>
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
  const opener = screen.getByRole("button", { name: /^Кампус/ });
  await waitFor(() => expect(opener).toHaveAttribute("data-mark", "thing"));
  expect(screen.getByRole("button", { name: "сохранить Кампус" }).tabIndex).toBe(0);
  expect(screen.getByRole("button", { name: "ещё Кампус" }).tabIndex).toBe(-1);
  const user = userEvent.setup();
  await user.tab();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(menu).toHaveBeenCalledWith("atm:9");
  await user.pointer({ target: screen.getByText("Длина"), keys: "[MouseRight]" });
  expect(menu).toHaveBeenCalledWith("atm:8");
  fireEvent.keyDown(opener, { key: "ContextMenu" });
  expect(menu).toHaveBeenCalledTimes(3);
  await user.pointer({ target: opener, keys: "[TouchA>]" });
  await waitFor(() => expect(menu).toHaveBeenCalledTimes(4));
  await user.pointer("[/TouchA]");
  expect(save).not.toHaveBeenCalled();
});

/** jsdom lays nothing out: every row is 40 px high here. */
function layOut() {
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect");
  spy.mockImplementation(function (this: Element) {
    const n = this.matches("li") ? [...(this.parentElement?.children ?? [])].indexOf(this) : 0;
    return new DOMRect(0, n * 40, 600, 40);
  });
  onTestFinished(() => spy.mockRestore());
}

/** The list with other rows whenever the test gives them. */
function Changing({ first, hand }: { first: GridRow[]; hand: (give: (next: GridRow[]) => void) => void }) {
  const [given, set] = useState(first);
  useEffect(() => hand(set), [hand]);
  return <List given={given} seen={() => {}} />;
}

test("a row goes at once, those under it slide, a new one rises; at most ten move", async () => {
  layOut();
  const played = watchPlays();
  const many = [...Array(16).keys()].map((n) => ({ id: `atm:${n}`, title: `Запись ${n}` }));
  let give: (next: GridRow[]) => void = () => {};
  const hand = (set: typeof give) => {
    give = set;
  };
  await renderWithApp(<Changing first={many} hand={hand} />);
  const moves = (next: GridRow[]) => {
    played.length = 0;
    act(() => give(next));
    return played.map(({ el, from }) => [el.dataset.row ?? el.localName, from.translate ?? "opacity"]);
  };
  const less = many.filter((r) => r.id !== "atm:2");
  expect(played).toEqual([]);
  // the thirteenth stands already where the twelfth would slide from
  const slid = [3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => [`atm:${n}`, "0px 40px"]);
  expect(moves(less)).toEqual([...slid, ["atm:12", "opacity"]]);
  expect(moves([...less, { id: "atm:new", title: "Новая" }])).toEqual([["atm:new", "0 6px"]]);
  // other rows altogether come as one list
  expect(moves([{ id: "atm:other", title: "Другая" }])).toEqual([["ul", "opacity"]]);
});
