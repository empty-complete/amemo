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
  [{ atoms: 0, entities: 0, objects: 0, links: 0 }, ["0", "0", "0"]],
  [{ atoms: 0, links: 12345 }, ["0", "Нет данных", (12345).toLocaleString("ru")]],
  [undefined, Array(3).fill("Нет данных")],
])("preserves reported counts and missing fields: %j", async (counts, expected) => {
  server.use(http.get("/api/v1/base", () => HttpResponse.json({ ...base, counts })));
  await renderWithApp(<ServiceDetails />, "/base");
  expect((await screen.findAllByRole("definition")).slice(0, 3).map((e) => e.textContent)).toEqual(expected);
});

test("the service data: number, version, packs, one copy of them; a failed backup list hides none of it", async () => {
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
  await screen.findByText(base.base_id);
  expect(screen.getAllByRole("definition").map((e) => e.textContent)).toEqual([
    "31",
    "2",
    "10",
    base.base_id,
    "0.1.0.dev0",
    "core 1.2.0, meteo 1.0.0",
  ]);
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(await screen.findByText("Скопировано")).toBeVisible();
  // the digests are only in the copy
  expect(await navigator.clipboard.readText()).toBe(
    [
      `Номер: ${base.base_id}`,
      "Версия amemo: 0.1.0.dev0",
      "Пакеты:",
      "core 1.2.0 sha256-c1:core",
      "meteo 1.0.0 sha256-c1:meteo",
    ].join("\n"),
  );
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

test("the open notice of the backup and the line under it do not say the same number twice", async () => {
  localStorage.removeItem("amemo.remember.backup-notice");
  server.use(http.get("/api/v1/backups/outside", () => HttpResponse.json({ outside_files: 3 })));
  await renderWithApp(<ServiceDetails />, "/base");
  await openDetails();
  expect(await screen.findByText("Бэкап без файлов: 3.")).toBeVisible();
  expect(screen.queryByText("Файлов вне бэкапа: 3")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Понятно" }));
  expect(await screen.findByText("Файлов вне бэкапа: 3")).toBeVisible();
  expect(screen.queryByText("Бэкап без файлов: 3.")).not.toBeInTheDocument();
});

test("a failed base read offers a retry without displaying zero counts", async () => {
  server.use(http.get("/api/v1/base", () => problem(503, "Сбой", "Сбой")));
  await renderWithApp(<ServiceDetails />, "/base");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось прочитать");
  expect(screen.queryByRole("definition")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Бэкапы" })).toBeVisible();
  server.resetHandlers();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect((await screen.findAllByRole("definition"))[0]).toHaveTextContent("31");
});

test("the ordinary sample overview reports all three stored categories", async () => {
  await renderWithApp(<ServiceDetails />, "/base");
  const counts = (await screen.findAllByRole("definition")).slice(0, 3);
  expect(counts.map((e) => e.textContent)).toEqual(["31", "2", "10"]);
});
