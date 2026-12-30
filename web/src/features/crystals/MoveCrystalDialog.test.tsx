import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RecordList } from "../records/RecordList";
import { UndoToasts } from "../write/UndoToast";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const LAB = "0193b7c2-0000-7000-8000-00000000c002";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

function seed() {
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    { id: LAB, name: "Лаборатория", main: false, created_at: "2026-12-02T10:00:00Z" },
  );
}

test("one record: its own crystal stands dimmed; a refused move says so and can be tried again", async () => {
  seed();
  db.placement[A3] = WORK;
  server.use(
    http.post(
      "*/api/v1/crystals/:id/atoms",
      () =>
        HttpResponse.json(
          { type: "about:blank", title: "Conflict", status: 409, code: "needs_connection" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        ),
      { once: true },
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <RecordList folder={null} title="Все записи" onFilter={() => {}} />
      <UndoToasts />
    </>,
    "/records",
  );
  await user.click(
    await screen.findByRole("checkbox", { name: "Выбрать «Погрешность влажности В-2: ±2 %»" }),
  );
  const bar = screen.getByRole("toolbar", { name: "Выбранные записи" });
  await user.click(within(bar).getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести в кристалл…" }));
  const dialog = await screen.findByRole("dialog", { name: "Перенести в кристалл" });
  const options = within(dialog).getAllByRole("radio");
  expect(options.map((o) => o.closest("label")?.textContent)).toEqual([
    "Основной",
    "Лаборатория",
    "Работа сейчас здесь",
  ]);
  expect(options.map((o) => (o as HTMLInputElement).disabled)).toEqual([false, false, true]);
  const confirm = within(dialog).getByRole("button", { name: "Перенести" });
  expect(confirm).toBeDisabled();
  expect(dialog.querySelectorAll(".mv__tree .mv__row")).toHaveLength(3);
  await user.click(within(dialog).getByText("Лаборатория"));
  expect(dialog.querySelector(".mv__row[data-selected] .mv__tick")).toBeInTheDocument();
  await user.click(confirm);
  const line = await screen.findByText("Не перенесено: нет связи");
  const refused = line.closest("[role=alert]") as HTMLElement;
  expect(screen.queryByText("Запись перенесена в «Лаборатория»")).toBeNull();
  expect(db.placement[A3]).toBe(WORK);
  await user.click(within(refused).getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Запись перенесена в «Лаборатория»")).toBeInTheDocument();
  await waitFor(() => expect(db.placement[A3]).toBe(LAB));
  expect(screen.queryByText("Не перенесено: нет связи")).toBeNull();
});

test("one heading for current counts and a confirmation for records actually moved", async () => {
  seed();
  const station = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";
  const sensor = "atm:0193b7c2-5e1a-7d40-9f2e-000000000002";
  const humidity = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
  db.placement[station] = WORK;
  db.placement[sensor] = WORK;
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <RecordList folder={null} title="Все записи" onFilter={() => {}} />
      <UndoToasts />
    </>,
    "/records",
  );
  for (const label of ["Метеостанция МС-1", "Датчик температуры Т-1", "Датчик влажности В-2"])
    await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${label}»` }));
  const bar = screen.getByRole("toolbar", { name: "Выбранные записи" });
  await user.click(within(bar).getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести в кристалл…" }));
  const dialog = await screen.findByRole("dialog", { name: "Перенести 3 записи в кристалл" });
  const options = within(dialog).getAllByRole("radio");
  expect(within(dialog).getAllByText("сейчас здесь")).toHaveLength(1);
  const labels = options.map((o) => o.closest("label")?.textContent);
  expect(labels).toEqual(["Основной 1", "Лаборатория", "Работа 2"]);
  await user.click(within(dialog).getByText("Работа"));
  await user.click(within(dialog).getByRole("button", { name: "Перенести" }));
  expect(await screen.findByText("1 запись перенесена в «Работа»")).toBeInTheDocument();
  await waitFor(() => expect(db.placement[humidity]).toBe(WORK));
  expect(screen.queryByRole("toolbar", { name: "Выбранные записи" })).not.toBeInTheDocument();
});

test("from the list: a record of a cloud crystal is not offered «В кристалл»", async () => {
  seed();
  db.session.local = true;
  const TEAM = "0193b7c2-0000-7000-8000-00000000c003";
  db.crystals.push({
    id: TEAM,
    name: "Метеостанция",
    main: false,
    created_at: "2026-12-03T10:00:00Z",
    remote: {
      name: "team",
      url: "https://team.example",
      role: "member",
      sync: true,
      busy: false,
      state: "in_sync",
      error: null,
      unsent: 0,
      rejected: 0,
      diverged: 0,
      parked: 0,
      parked_reasons: [],
      incomplete: [],
      lost: 0,
      member: null,
      device: null,
      synced_at: null,
    },
  });
  db.placement["atm:0193b7c2-5e1a-7d40-9f2e-000000000001"] = TEAM;
  const user = userEvent.setup();
  await renderWithApp(<RecordList folder={null} title="Все записи" onFilter={() => {}} />, "/records");
  await user.click(await screen.findByRole("checkbox", { name: "Выбрать «Датчик температуры Т-1»" }));
  const bar = await screen.findByRole("toolbar", { name: "Выбранные записи" });
  await user.click(within(bar).getByRole("button", { name: "Ещё" }));
  expect(await screen.findByRole("menuitem", { name: "Перенести в кристалл…" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("checkbox", { name: "Выбрать «Метеостанция МС-1»" }));
  await user.click(within(bar).getByRole("button", { name: "Ещё" }));
  await screen.findByRole("menu");
  expect(screen.queryByRole("menuitem", { name: "Перенести в кристалл…" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Убрать записи" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(within(bar).getByRole("button", { name: "В папку" })).toBeInTheDocument();
});
