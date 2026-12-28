import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ExportForm } from "./ExportForm";

test("антология берёт записи человека и сравнённые с источником", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ExportForm />, "/bundles");
  // отчёт для чтения (антология) — под раскрывашкой «Отчёт для чтения»
  await user.click(await screen.findByText("Отчёт для чтения"));
  await user.click(screen.getByRole("checkbox", { name: /^Отчёт для чтения \(HTML\)/ }));
  expect(screen.getByText(/^Ваши записи и сравнённые с источником/)).toBeInTheDocument();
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
  expect(await screen.findByRole("alert")).toHaveTextContent("Под условия отбора не подошла ни одна запись");
});

test("отказ экспорта — словами, как везде; без связи нет слов браузера", async () => {
  const user = userEvent.setup();
  const body = { type: "about:blank", title: "Conflict", status: 409, detail: "target ontology changed" };
  server.use(
    http.post("/api/v1/bundles/export", () =>
      HttpResponse.json(
        { ...body, code: "bundle_ontology_mismatch" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<ExportForm />, "/bundles");
  await user.click(await screen.findByRole("button", { name: "Собрать подборку" }));
  // the text of the code is a whole sentence: no «.: target ontology changed» after it
  expect(await screen.findByRole("alert")).toHaveTextContent(/Добавьте их в настройках кристалла\.$/);
  server.use(http.post("/api/v1/bundles/export", () => HttpResponse.error()));
  await user.click(screen.getByRole("button", { name: "Собрать подборку" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("amemo не отвечает"));
});

test("по умолчанию — подборка amemo без файлов («Приложить файлы» выключено); «Для Obsidian» — заметки .md, без отчёта", async () => {
  const user = userEvent.setup();
  const refs = db.records.slice(0, 5).map((r) => r.ref);
  await renderWithApp(<ExportForm refs={refs} />, "/bundles");
  expect(await screen.findByText("В подборке 5 записей и те, о которых они.")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Приложить файлы" })).not.toBeChecked();
  const obsidian = screen.getByRole("checkbox", { name: /^Для Obsidian/ });
  expect(obsidian).not.toBeChecked();
  await user.click(obsidian);
  expect(screen.queryByText("Отчёт для чтения")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Собрать подборку" }));
  expect(await screen.findByText("5 записей · 0 файлов")).toBeInTheDocument();
});

test("без статусов сказано, что войдёт; «Изменённые с» — день по языку программы, с полуночи этого места", async () => {
  const user = userEvent.setup();
  let sent: { selection?: { statuses?: string[]; since?: string } } = {};
  server.use(
    http.post("/api/v1/bundles/export", async ({ request }) => {
      sent = (await request.json()) as typeof sent;
      return HttpResponse.error();
    }),
  );
  await renderWithApp(<ExportForm />, "/bundles");
  expect(screen.queryByRole("group", { name: "Статусы" })).toBeNull();
  const since = screen.getByRole("textbox", { name: "Изменённые с" });
  const build = screen.getByRole("button", { name: "Собрать подборку" });
  await user.type(since, "31.02.2026");
  await user.click(build);
  expect(screen.getByRole("alert")).toHaveTextContent(/^Такой даты нет/);
  expect(since).toBeInvalid();
  expect(sent).toEqual({}); // без дня в подборку вошли бы все записи
  await user.clear(since);
  await user.type(since, "05.12.2026");
  await user.click(build);
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("amemo не отвечает"));
  expect(sent.selection).toMatchObject({
    statuses: ["draft", "needs_review", "auto_verified", "verified"],
    since: new Date(2026, 11, 5).toISOString(),
  });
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
  expect(screen.getByText("Нет на месте, не вошли: отчёт.pdf v1")).toBeInTheDocument();
  expect(screen.getByText("Не найдено: 1")).toBeInTheDocument(); // lit-31, under «Приложить файлы»
});

test("an explicit selection includes put-away records too", async () => {
  const refs = ["atm:0193b7c2-0000-7000-8000-0000000000c1"];
  let selection: unknown;
  server.use(
    http.post("/api/v1/bundles/export", async ({ request }) => {
      selection = ((await request.json()) as { selection: unknown }).selection;
      return HttpResponse.error();
    }),
  );
  await renderWithApp(<ExportForm refs={refs} />, "/bundles");
  await userEvent.click(await screen.findByRole("button", { name: "Собрать подборку" }));
  await screen.findByRole("alert");
  expect(selection).toEqual({
    refs,
    statuses: ["draft", "needs_review", "auto_verified", "verified", "superseded", "deprecated", "rejected"],
  });
});
