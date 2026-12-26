import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ExportForm } from "./ExportForm";

test("антология: статусы зафиксированы на «проверено», после сборки — zip и отчёт", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ExportForm />, "/bundles");
  // отчёт для чтения (антология) — под раскрывашкой «Отчёт для чтения»
  await user.click(await screen.findByText("Отчёт для чтения"));
  await user.click(screen.getByRole("checkbox", { name: /^Отчёт для чтения \(HTML\)/ }));
  expect(screen.getByRole("checkbox", { name: "Ждёт проверки" })).toBeDisabled();
  await user.type(screen.getByRole("textbox", { name: "Название отчёта" }), "Датчики");
  await user.click(screen.getByRole("button", { name: "Собрать подборку" }));
  expect(await screen.findByRole("heading", { name: /Подборка собрана/ })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Скачать zip" })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/download$/),
  );
  // отчёт — в окне приложения (в настольном приложении нового окна нет), HTML в изолированной рамке
  await user.click(screen.getByRole("button", { name: "Открыть отчёт" }));
  const dlg = await screen.findByRole("dialog", { name: "Отчёт подборки" });
  const frame = dlg.querySelector("iframe");
  expect(frame?.getAttribute("sandbox")).toBe("");
  expect(frame?.getAttribute("srcdoc")).toContain("Датчики");
});

test("пустой отбор — словами", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ExportForm />, "/bundles");
  await user.type(await screen.findByRole("textbox", { name: "Теги" }), "нет-такого");
  await user.click(screen.getByRole("button", { name: "Собрать подборку" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Подборка пуста");
});

test("по умолчанию — подборка amemo без файлов («Приложить файлы» выключено); «Для Obsidian» — заметки .md, без отчёта", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ExportForm />, "/bundles");
  expect(await screen.findByRole("checkbox", { name: "Приложить файлы" })).not.toBeChecked();
  const obsidian = screen.getByRole("checkbox", { name: /^Для Obsidian/ });
  expect(obsidian).not.toBeChecked();
  await user.click(obsidian);
  expect(screen.queryByText("Отчёт для чтения")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Собрать подборку" }));
  expect(await screen.findByText(/заметок · \d+ объектов · \d+ файлов/)).toBeInTheDocument();
});

test("files left out of the bundle are named under the numbers", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/bundles/export", () =>
      HttpResponse.json({
        id: "b1",
        summary: {
          format: "amem.bundle/1",
          counts: { atoms: 2, links: 0, objects: 1 },
          warnings: ["1 files are not here and are left out: отчёт.pdf v1"],
          missing_files: 1,
        },
        download: "/api/v1/bundles/b1/download",
        report: null,
      }),
    ),
  );
  await renderWithApp(<ExportForm />, "/bundles");
  await user.click(await screen.findByRole("button", { name: "Собрать подборку" }));
  expect(await screen.findByText("Предупреждения")).toBeInTheDocument();
  expect(screen.getByText("1 files are not here and are left out: отчёт.pdf v1")).toBeInTheDocument();
  expect(screen.getByText("Не найдено: 1")).toBeInTheDocument(); // lit-31, under «Приложить файлы»
});
