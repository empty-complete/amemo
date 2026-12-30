import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import base from "../../mocks/fixtures/base.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import ServiceDetails from "./ServiceDetails";

async function openDetails() {
  fireEvent.click(await screen.findByText("Бэкапы"));
}

test.each([
  { counts: { atoms: 0, objects: 4, links: 1 }, expected: "0" },
  { counts: { atoms: 12345 }, expected: (12345).toLocaleString("ru") },
  { counts: undefined, expected: "Нет данных" },
])("preserves the record count and missing values: %j", async ({ counts, expected }) => {
  server.use(http.get("/api/v1/base", () => HttpResponse.json({ ...base, counts })));
  await renderWithApp(<ServiceDetails />, "/base");
  const row = (await screen.findByText("Записей")).closest(".settings__row");
  expect(row?.querySelector(".setvalue")?.textContent).toBe(expected);
});

test("the base number copies alone and a failed backup list hides neither group", async () => {
  let stats = 0;
  server.use(
    http.get("/api/v1/backups", () => problem(503, "Тестовая ошибка", "Тестовая ошибка")),
    http.get("/api/v1/review/stats", () => {
      stats += 1;
      return HttpResponse.json({ queue: {} });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ServiceDetails />, "/base");
  await openDetails();
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось прочитать");
  expect(await screen.findByRole("group", { name: "База" })).toHaveTextContent(base.base_id);
  const versions = screen.getByRole("group", { name: "Версии" });
  expect(versions).toHaveTextContent("amemo0.1.0.dev0");
  expect(versions).toHaveTextContent("Набор видовcore 1.2.0, meteo 1.0.0");
  expect(screen.queryByText("Источники")).toBeNull();
  expect(screen.queryByText("Все кристаллы")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(await screen.findByText("Скопировано")).toBeVisible();
  expect(await navigator.clipboard.readText()).toBe(base.base_id);
  // the tables of the check are gone, and their numbers are not asked for
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("link", { name: "Открыть очередь" })).toBeNull();
  expect(stats).toBe(0);
});

test("an empty backup list says so", async () => {
  server.use(http.get("/api/v1/backups", () => HttpResponse.json([])));
  await renderWithApp(<ServiceDetails />, "/base");
  await openDetails();
  expect(await screen.findByText("Бэкапов пока нет")).toBeVisible();
});

test("one backup heading, one file choice and the number of files left out", async () => {
  server.use(http.get("/api/v1/backups/outside", () => HttpResponse.json({ outside_files: 3 })));
  await renderWithApp(<ServiceDetails />, "/base");
  await openDetails();
  expect(await screen.findByText("Файлов вне бэкапа: 3")).toBeVisible();
  expect(screen.getAllByText("Бэкапы")).toHaveLength(1);
  expect(screen.getByRole("group", { name: "Бэкапы" })).toHaveTextContent("Файлов вне бэкапа: 3");
  expect(screen.getByRole("checkbox", { name: "С файлами" })).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "С файлами" })).toBeNull();
  expect(screen.getByRole("button", { name: "Сделать бэкап" })).toBeVisible();
});

test("a failed base read offers a retry without displaying zero counts", async () => {
  server.use(http.get("/api/v1/base", () => problem(503, "Сбой", "Сбой")));
  await renderWithApp(<ServiceDetails />, "/base");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось прочитать");
  expect(screen.queryByText("Записей")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Бэкапы" })).toBeVisible();
  server.resetHandlers();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect((await screen.findByText("Записей")).closest(".settings__row")).toHaveTextContent("31");
});
