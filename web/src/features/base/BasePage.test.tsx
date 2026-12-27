import { fireEvent, screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import base from "../../mocks/fixtures/base.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { BasePage } from "./BasePage";

async function openDetails() {
  fireEvent.click(await screen.findByText("Служебные сведения"));
}

test.each([
  [{ atoms: 0, entities: 0, objects: 0, links: 0 }, ["0", "0", "0"]],
  [{ atoms: 0, links: 12345 }, ["0", "Нет данных", (12345).toLocaleString("ru")]],
  [undefined, Array(3).fill("Нет данных")],
])("preserves reported counts and missing fields: %j", async (counts, expected) => {
  server.use(http.get("/api/v1/base", () => HttpResponse.json({ ...base, counts })));
  await renderWithApp(<BasePage />, "/base");
  expect((await screen.findAllByRole("definition")).map((e) => e.textContent)).toEqual(expected);
  expect(screen.queryByRole("link", { name: "Открыть очередь" })).not.toBeInTheDocument();
});

test.each(["backups", "review/stats"])(
  "secondary failure at %s keeps composition and other reads",
  async (path) => {
    server.use(http.get(`/api/v1/${path}`, () => problem(503, "Тестовая ошибка", "Тестовая ошибка")));
    await renderWithApp(<BasePage />, "/base");
    await openDetails();
    expect(await screen.findByRole("alert")).toHaveTextContent("Тестовая ошибка");
    expect((await screen.findAllByRole("definition"))[0]).toHaveTextContent("31");
    expect(await screen.findByRole("table", { name: "Пакеты" })).toHaveTextContent("meteo");
    const caption = path === "backups" ? "Записи по статусам" : "Бэкапы";
    expect(await screen.findByRole("table", { name: caption })).toBeVisible();
    expect(screen.getByRole("link", { name: "Открыть очередь" })).toHaveAttribute("href", "/review");
  },
);

test("secondary tables distinguish a partial service response and an empty backup list", async () => {
  server.use(
    http.get("/api/v1/backups", () => HttpResponse.json([])),
    http.get("/api/v1/review/stats", () =>
      HttpResponse.json({
        queue: { edit: { queued: 3, claimed: 0 } },
        records: { atoms: { verified: 2 } },
      }),
    ),
  );
  await renderWithApp(<BasePage />, "/base");
  await openDetails();
  const statuses = await screen.findByRole("table", { name: "Записи по статусам" });
  expect(within(statuses).getByRole("row", { name: /Проверено/ })).toHaveTextContent("2");
  expect(await screen.findByRole("table", { name: "Очередь по причинам" })).toHaveTextContent("правка30");
  expect(await screen.findByRole("table", { name: "Сверка источников" })).toHaveTextContent("Нет данных");
  expect(await screen.findByText("Бэкапов пока нет")).toBeVisible();
});

test("the open notice of the backup and the line under it do not say the same number twice", async () => {
  localStorage.removeItem("amemo.remember.backup-notice");
  server.use(http.get("/api/v1/backups/outside", () => HttpResponse.json({ outside_files: 3 })));
  await renderWithApp(<BasePage />, "/base");
  await openDetails();
  expect(await screen.findByText("Бэкап без файлов: 3.")).toBeVisible();
  expect(screen.queryByText("Файлов вне бэкапа: 3")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Понятно" }));
  expect(await screen.findByText("Файлов вне бэкапа: 3")).toBeVisible();
  expect(screen.queryByText("Бэкап без файлов: 3.")).not.toBeInTheDocument();
});

test("a failed base read offers a retry without displaying zero counts", async () => {
  server.use(http.get("/api/v1/base", () => problem(503, "Сбой", "Сбой")));
  await renderWithApp(<BasePage />, "/base");
  expect(await screen.findByRole("alert")).toHaveTextContent("Сбой");
  expect(screen.queryByRole("definition")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "О кристалле" })).toBeVisible();
  server.resetHandlers();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect((await screen.findAllByRole("definition"))[0]).toHaveTextContent("31");
});

test("the ordinary sample overview reports all three stored categories", async () => {
  await renderWithApp(<BasePage />, "/base");
  expect((await screen.findAllByRole("definition")).map((e) => e.textContent)).toEqual(["31", "2", "10"]);
});

test("slow diagnostics leave primary counts and independent technical details readable", async () => {
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get("/api/v1/review/stats", async () => {
      await waiting;
      return HttpResponse.json({ queue: {} });
    }),
  );
  try {
    await renderWithApp(<BasePage />, "/base");
    await openDetails();
    const diagnostics = await screen.findByRole("region", { name: "Диагностика проверки" });
    expect(within(diagnostics).getByRole("status")).toBeVisible();
    expect((await screen.findAllByRole("definition"))[0]).toHaveTextContent("31");
    expect(await screen.findByRole("table", { name: "Бэкапы" })).toHaveTextContent(
      "amemo-2026-11-07T03-00.dump",
    );
  } finally {
    finish();
  }
  expect(await screen.findByRole("table", { name: "Очередь по причинам" })).toBeVisible();
});
