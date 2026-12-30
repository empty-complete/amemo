import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { settingsWindow } from "../settings/store";
import { KindPicker } from "./KindPicker";

afterEach(() => vi.restoreAllMocks());

async function open(value: string) {
  const user = userEvent.setup();
  await renderWithApp(<KindPicker value={value} onChange={() => {}} />);
  const field = await screen.findByRole("button", { name: /^Вид: / });
  expect(field).toHaveClass("fld", "kindbtn");
  await user.click(field);
  const list = within(await screen.findByRole("dialog", { name: "Вид" }));
  await list.findByRole("button", { name: "Заметка" });
  return { user, list };
}

test("the kinds stand in one list by name, «Заметка» first; the search leaves the found ones", async () => {
  const { user, list } = await open("decision");
  const names = () => list.getAllByRole("button").map((x) => x.textContent ?? "");
  const [first, ...rest] = names();
  expect(first).toBe("Заметка");
  expect(rest.pop()).toBe("Настроить виды");
  expect(rest).toEqual(rest.toSorted(new Intl.Collator("ru").compare));
  // of the core and of another pack side by side, without a heading over them
  expect(rest).toEqual(expect.arrayContaining(["Решение", "Показание датчика", "Формула"]));
  for (const pack of ["Ядро", "meteo"]) expect(list.queryByText(pack)).toBeNull();
  await user.type(list.getByRole("textbox", { name: "Найти вид" }), "датчик");
  expect(names()).toEqual(["Показание датчика", "Настроить виды"]);
});

test.each([
  ["decision", "atoms/kinds/decision"],
  ["", "kinds"],
])("«Настроить виды» opens the page of the chosen kind, without one the list (%s)", async (value, place) => {
  const settings = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  const { user, list } = await open(value);
  await user.click(list.getByRole("button", { name: "Настроить виды" }));
  expect(settings).toHaveBeenCalledWith(place);
});
