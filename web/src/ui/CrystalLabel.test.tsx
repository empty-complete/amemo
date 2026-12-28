import { render, screen, waitFor, within } from "@testing-library/react";
import { rememberCrystal } from "../features/crystals/choice";
import { RecordList } from "../features/records/RecordList";
import { db } from "../mocks/db";
import { renderWithApp } from "../test/render";
import { CrystalLabel } from "./CrystalLabel";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";

afterEach(() => rememberCrystal(null));

test("a label names the crystal for readers too and keeps the full name in the hint", () => {
  const name = "Метеоплощадка: полевые наблюдения 2024–2026";
  render(<CrystalLabel name={name} />);
  const label = screen.getByText(name).closest(".crylabel");
  expect(label).toHaveAttribute("data-tip", "");
  expect(label).toHaveTextContent(`Кристалл: ${name}`);
});

test("with every crystal shown, list rows name their crystal; with one crystal chosen, they do not", async () => {
  db.crystals.push({ id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
  db.placement[STATION] = WORK;
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  const row = (await screen.findByText("Метеостанция МС-1", { selector: ".rowgrid__title" })).closest(
    "li",
  ) as HTMLElement;
  await waitFor(() => expect(within(row).getByText("Работа")).toBeInTheDocument());
  const sensor = "Датчик температуры Т-1";
  const other = screen.getByText(sensor, { selector: ".rowgrid__title" }).closest("li") as HTMLElement;
  expect(within(other).getByText("Основной")).toBeInTheDocument();
  rememberCrystal(WORK);
  await waitFor(() => expect(screen.queryByText(sensor, { selector: ".rowgrid__title" })).toBeNull());
  expect(screen.queryByText("Работа", { selector: ".crylabel__name" })).not.toBeInTheDocument();
});

test("with a single crystal the rows carry no label", async () => {
  await renderWithApp(<RecordList folder={null} title="Все записи" />, "/records");
  await screen.findByText("30 записей");
  expect(screen.queryByText("Основной", { selector: ".crylabel__name" })).not.toBeInTheDocument();
});
