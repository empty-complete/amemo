import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { ExportForm } from "./ExportForm";

test("антология берёт записи человека и сравнённые с источником", async () => {
  const user = userEvent.setup();
  const refs = db.records.filter((r) => r.status === "verified").map((r) => r.ref);
  await renderWithApp(<ExportForm refs={refs} />, "/bundles");
  await choose(user, "Для чего", "Чтение");
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: `Выгрузить ${refs.length}` }));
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
  expect(frame?.getAttribute("srcdoc")).toContain("Антология");
});

test("пустой отбор — словами", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ExportForm refs={["atm:missing"]} />, "/bundles");
  await user.click(screen.getByRole("button", { name: "Выгрузить 1" }));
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
  await renderWithApp(<ExportForm refs={["atm:one"]} />, "/bundles");
  await user.click(await screen.findByRole("button", { name: "Выгрузить 1" }));
  // the text of the code is a whole sentence: no «.: target ontology changed» after it
  expect(await screen.findByRole("alert")).toHaveTextContent(/Добавьте их в настройках кристалла\.$/);
  server.use(http.post("/api/v1/bundles/export", () => HttpResponse.error()));
  await user.click(screen.getByRole("button", { name: "Выгрузить 1" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("amemo не отвечает"));
});

test("the picked records use the export rows, with documents off until requested", async () => {
  const user = userEvent.setup();
  const refs = db.records.slice(0, 5).map((r) => r.ref);
  await renderWithApp(<ExportForm refs={refs} />, "/bundles");
  expect(await screen.findByText("Выбрано: 5")).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole("switch", { name: "Вместе с документами" })).not.toBeChecked();
  expect(selectTrigger("Для чего")).toHaveTextContent("amemo");
  await choose(user, "Для чего", "Obsidian");
  await user.click(screen.getByRole("button", { name: "Выгрузить 5" }));
  expect(await screen.findByText("5 записей · 0 файлов")).toBeInTheDocument();
});

test("an empty selection cannot export the entire base", async () => {
  await renderWithApp(<ExportForm refs={[]} />, "/bundles");
  expect(await screen.findByRole("button", { name: "Выгрузить 0" })).toBeDisabled();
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
  await renderWithApp(<ExportForm refs={["atm:one"]} />, "/bundles");
  await user.click(screen.getByRole("switch", { name: "Вместе с документами" }));
  await user.click(screen.getByRole("button", { name: "Выгрузить 1" }));
  expect(await screen.findByText("Предупреждения")).toBeInTheDocument();
  expect(screen.getByText("Нет на месте, не вошли: отчёт.pdf v1")).toBeInTheDocument();
  expect(screen.getByText("Не найдено: 1")).toBeInTheDocument();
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
  await userEvent.click(await screen.findByRole("button", { name: "Выгрузить 1" }));
  await screen.findByRole("alert");
  expect(selection).toEqual({
    refs,
    statuses: ["draft", "needs_review", "auto_verified", "verified", "superseded", "deprecated", "rejected"],
  });
});
