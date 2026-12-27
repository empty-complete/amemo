// «Экспорт» (literature 8.1, lit-26): П8.20 — the last program chosen stands at the next opening; the paths only for
// .bib and .ris; «Обновлять файл в папке…» opens the path; a remembered file changed elsewhere asks «Заменить» or
// «Сохранить рядом».
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import Export from "./Export";
import ExportAll from "./more/export";

const FILE = {
  id: "0190f5d3-2222-7000-8000-000000000001",
  name: "references.bib",
  folder: "/home/u/article",
  format: "bibtex",
  paths: false,
  source: { refs: ["atm:1"] },
  written_at: "2026-12-26T10:00:00+00:00",
  reachable: true,
};

test("П8.20: the window opens on «LaTeX · .bib», then on the last program; paths only for .bib and .ris", async () => {
  localStorage.clear();
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/v1/references/files", () => HttpResponse.json({ items: [] })),
    http.post("*/api/v1/references/export", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({
        text: "@article{a}",
        name: "references.json",
        mime: "application/json",
        count: 1,
      });
    }),
  );
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  const user = userEvent.setup();
  const first = await renderWithApp(<Export source={{ refs: ["atm:1"] }} onClose={() => {}} />);
  await screen.findByRole("dialog");
  expect(selectTrigger("Формат")).toHaveTextContent("LaTeX · .bib");
  expect(screen.getByRole("switch", { name: "Указать, где лежат файлы" })).not.toBeChecked();
  await choose(user, "Формат", "Zotero · .json");
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Сохранить файл" }));
  await waitFor(() => expect(asked).toEqual([{ source: { refs: ["atm:1"] }, format: "csl", paths: false }]));
  first.unmount();
  await renderWithApp(<Export source={{ refs: ["atm:1"] }} onClose={() => {}} />);
  await screen.findByRole("dialog");
  expect(selectTrigger("Формат")).toHaveTextContent("Zotero · .json");
});

test("«Экспорт» в «Ещё» берёт все карточки; запомненные файлы видны без выбора строк", async () => {
  localStorage.clear();
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/v1/references/files", () => HttpResponse.json({ items: [FILE] })),
    http.post("*/api/v1/references/export", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ text: "", name: "references.bib", mime: "application/x-bibtex", count: 0 });
    }),
  );
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  const user = userEvent.setup();
  await renderWithApp(<ExportAll />);
  await user.click(await screen.findByRole("button", { name: "Экспорт" }));
  expect(await screen.findByText("references.bib")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Обновить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Сохранить файл" }));
  await waitFor(() => expect(asked).toEqual([{ source: { all: true }, format: "bibtex", paths: false }]));
});

test("«Сохранить файл», «В папку» and «Обновить» name what is not in the file; else no line", async () => {
  localStorage.clear();
  let apart: object = {};
  server.use(
    http.get("*/api/v1/references/files", () => HttpResponse.json({ items: [FILE] })),
    http.post("*/api/v1/references/export", () =>
      HttpResponse.json({
        text: "",
        name: "references.bib",
        mime: "application/x-bibtex",
        count: 4,
        ...apart,
      }),
    ),
    http.post("*/api/v1/references/files", () => HttpResponse.json({ ...FILE, ...apart })),
    http.post("*/api/v1/references/files/:id/refresh", () => HttpResponse.json({ ...FILE, ...apart })),
  );
  const saved = vi.fn(() => "blob:x");
  URL.createObjectURL = saved;
  URL.revokeObjectURL = () => {};
  const user = userEvent.setup();
  await renderWithApp(<Export source={{ all: true }} onClose={() => {}} />);
  const save = await screen.findByRole("button", { name: "Сохранить файл" });
  await user.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.queryByText(/Не вошли|Без пути/)).toBeNull();
  apart = { left: ["proc.pdf"], no_path: 3 };
  await user.click(save);
  expect(await screen.findByText("Не вошли: proc.pdf")).toBeInTheDocument();
  expect(screen.getByText("Без пути: 3")).toBeInTheDocument();
  apart = { missing: ["smith2020"], no_path: 2 };
  // the folder is another deed: its field stands only after its button, and goes when the file is remembered
  expect(screen.queryByLabelText("Путь")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Обновлять файл в папке…" }));
  expect(screen.getByLabelText("Путь")).toHaveFocus();
  await user.type(screen.getByLabelText("Путь"), "/home/u/article");
  await user.click(screen.getByRole("button", { name: "В папку" }));
  expect(await screen.findByText("Не вошли: @smith2020")).toBeInTheDocument();
  expect(screen.getByText("Без пути: 2")).toBeInTheDocument();
  expect(screen.queryByLabelText("Путь")).toBeNull();
  apart = { no_path: 1 };
  await user.click(screen.getByRole("button", { name: "Обновить" }));
  expect(await screen.findByText("Без пути: 1")).toBeInTheDocument();
});

test("a remembered file changed elsewhere asks «Заменить» or «Сохранить рядом»", async () => {
  const how: unknown[] = [];
  server.use(
    http.get("*/api/v1/references/files", () => HttpResponse.json({ items: [FILE] })),
    http.post("*/api/v1/references/files/:id/refresh", async ({ request }) => {
      const body = (await request.json()) as { how?: string };
      how.push(body.how ?? null);
      if (!body.how)
        return HttpResponse.json(
          {
            type: "about:blank",
            title: "Conflict",
            status: 409,
            code: "export_changed",
            detail: "the file was changed elsewhere",
          },
          { status: 409, headers: { "Content-Type": "application/problem+json" } },
        );
      return HttpResponse.json(FILE);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<Export source={{ refs: ["atm:1"] }} onClose={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Обновить" }));
  expect(await screen.findByText("Файл изменён не amemo.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Сохранить рядом" }));
  await waitFor(() => expect(how).toEqual([null, "beside"]));
  await waitFor(() => expect(screen.queryByText("Файл изменён не amemo.")).not.toBeInTheDocument());
});
