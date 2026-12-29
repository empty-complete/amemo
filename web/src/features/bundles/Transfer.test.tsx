import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import * as auth from "../../api/auth";
import { q } from "../../api/queries";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import ExportPage from "./ExportPage";
import ImportPage from "./ImportPage";

test("export counts records, includes private ones by choice and names omissions", async () => {
  const user = userEvent.setup();
  const saved = vi.spyOn(auth, "saveFile").mockResolvedValue(true);
  let body: unknown;
  server.use(
    http.post("/api/v1/bundles/count", async ({ request }) => {
      const { selection } = (await request.json()) as { selection: { include_private: boolean } };
      return HttpResponse.json(
        selection.include_private
          ? { records: 5, private: 0, outdated: 0 }
          : { records: 3, private: 1, outdated: 1 },
      );
    }),
    http.post("/api/v1/bundles/export", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        id: "b1",
        download: "/api/v1/bundles/b1/download",
        summary: {
          counts: { left_out: 2 },
          missing_names: ["lab.pdf"],
          left: [{ ref: "atm:1", label: "Пример", why: "rejected" }],
        },
      });
    }),
  );
  await renderWithApp(<ExportPage />);
  expect(await screen.findByRole("button", { name: "Выгрузить 3" })).toBeEnabled();
  expect(selectTrigger("Для чего")).toHaveTextContent("amemo");
  expect(selectTrigger("Для чего").querySelector(".brand")).toBeNull();
  expect(screen.getByText("Не войдут: 1 устаревшая, 1 личная")).toBeVisible();
  expect(body).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "Взять и их" }));
  await user.click(await screen.findByRole("button", { name: "Выгрузить 5" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(body).toMatchObject({ selection: { include_private: true }, with_files: false, leave_out: true });
  await user.click(await screen.findByRole("button", { name: "Показать" }));
  const dialog = screen.getByRole("dialog", { name: "Не вошли: 4" });
  expect(dialog).toBeVisible();
  expect(screen.getByText("Другая версия той же записи")).toBeVisible();
  expect(screen.getByText("lab.pdf")).toBeInTheDocument();
  expect(screen.getByText("Пример")).toBeInTheDocument();
  expect(screen.getByText("Ссылается на отклонённую запись")).toBeInTheDocument();
  const leave = holdLeaving();
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard("{Escape}");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  saved.mockRestore();
});

test("the project chip filters both the count and the file", async () => {
  const user = userEvent.setup();
  const project = "atm:0193b7c2-0000-7000-8000-0000000000c1";
  const saved = vi.spyOn(auth, "saveFile").mockResolvedValue(true);
  let body: unknown;
  server.use(
    http.get("/api/v1/records/counts", () =>
      HttpResponse.json({ project: { items: [{ id: project, name: "Кампус", n: 1 }], more: false } }),
    ),
    http.post("/api/v1/bundles/count", async ({ request }) => {
      const { selection } = (await request.json()) as { selection: { project?: string } };
      return HttpResponse.json({ records: selection.project === project ? 1 : 3, private: 0, outdated: 0 });
    }),
    http.post("/api/v1/bundles/export", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ id: "b2", summary: {}, download: "/archive" });
    }),
  );
  await renderWithApp(<ExportPage />);
  await user.type(screen.getByRole("combobox", { name: "Что выгрузить" }), "Кампус");
  await user.click(await screen.findByRole("option", { name: /Кампус/ }));
  await user.keyboard("{Escape}");
  await user.click(await screen.findByRole("button", { name: "Выгрузить 1" }));
  await waitFor(() => expect(body).toMatchObject({ selection: { project } }));
  saved.mockRestore();
});

test("Reading saves HTML alone or a single archive with the report and documents", async () => {
  const user = userEvent.setup();
  const saved = vi.spyOn(auth, "saveFile").mockResolvedValue(true);
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/bundles/count", () => HttpResponse.json({ records: 2, private: 0, outdated: 0 })),
    http.post("/api/v1/bundles/export", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ id: "b2", summary: {}, download: "/archive", report: "/page" });
    }),
  );
  await renderWithApp(<ExportPage />);
  expect(screen.queryByLabelText("Название отчёта")).toBeNull();
  await choose(user, "Для чего", "Чтение");
  const title = screen.getByLabelText("Название отчёта");
  expect(title).toHaveAttribute("placeholder", "Антология");
  expect(selectTrigger("Для чего").querySelector(".brand")).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Выгрузить 2" }));
  await screen.findByText("Сохранено: amemo-b2.html");
  expect(sent[0]).not.toHaveProperty("title");
  await user.type(title, " Измерения ");
  await user.click(screen.getByRole("switch", { name: "Вместе с документами" }));
  await user.click(await screen.findByRole("button", { name: "Выгрузить 2" }));
  await screen.findByText("Сохранено: amemo-b2.zip");
  expect(saved.mock.calls.map(([url]) => url)).toEqual(["/page", "/archive"]);
  expect(sent[1]).toMatchObject({ title: "Измерения", anthology: true });
  saved.mockRestore();
});

test("including outdated records alone never grants access to private ones", async () => {
  const user = userEvent.setup();
  const counted: unknown[] = [];
  server.use(
    http.post("/api/v1/bundles/count", async ({ request }) => {
      const { selection } = (await request.json()) as { selection: { statuses: string[] } };
      counted.push(selection);
      const old = selection.statuses.includes("deprecated");
      return HttpResponse.json({ records: old ? 4 : 3, private: null, outdated: old ? 0 : 1 });
    }),
  );
  await renderWithApp(<ExportPage />);
  await user.click(await screen.findByRole("button", { name: "Взять и их" }));
  await screen.findByRole("button", { name: "Выгрузить 4" });
  expect(counted.at(-1)).toMatchObject({ include_private: false });
});

test("a repeat import offers Done and a failed trial never offers Add", async () => {
  const user = userEvent.setup();
  let requests = 0;
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({ upload_id: String(requests), report: { ok: true, format: "amem.bundle/3" } }),
    ),
    http.post("*/api/v1/bundles/import", () => {
      requests++;
      return HttpResponse.json(
        requests === 1
          ? { counts: { unchanged: 3 }, complete: true }
          : { counts: { created: 1 }, complete: false },
      );
    }),
  );
  await renderWithApp(<ImportPage />);
  const file = new File(["zip"], "a.zip", { type: "application/zip" });
  const pick = () => user.upload(screen.getByLabelText("Выбрать файл", { selector: "input" }), file);
  const drop = screen.getByRole("region", { name: "Перетащите файл сюда" });
  fireEvent.drop(drop, { dataTransfer: { files: [file] } });
  await screen.findByText("Уже есть все записи: 3");
  expect(screen.queryByText("Новых")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await pick();
  await screen.findByText("Не всё прошло проверку");
  expect(screen.queryByText("Уже есть")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Добавить/ })).toBeNull();
  expect(requests).toBe(2);
});

test("choosing a file and changing its destination run trials only, Add writes to the last one", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const work = "0193b7c2-0000-7000-8000-00000000c0b1";
  db.crystals.push({ id: work, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({ upload_id: "one", report: { ok: true, format: "amem.bundle/2" } }),
    ),
    http.post("*/api/v1/bundles/import", async ({ request }) => {
      const body = (await request.json()) as { crystal: string; dry_run: boolean };
      sent.push([body.crystal, body.dry_run]);
      const counts = { created: body.crystal === work ? 4 : 2, unchanged: 3, pending: 1 };
      return HttpResponse.json({ counts, complete: true });
    }),
  );
  const { client } = await renderWithApp(<ImportPage />);
  const file = new File(["zip"], "a.zip", { type: "application/zip" });
  await user.upload(screen.getByLabelText("Выбрать файл", { selector: "input" }), file);
  await screen.findByRole("button", { name: "Добавить 3" });
  await choose(user, "В кристалл", "Работа");
  const add = await screen.findByRole("button", { name: "Добавить 5" });
  expect(sent).toEqual([
    [MAIN_CRYSTAL, true],
    [work, true],
  ]);
  expect(add).toBeEnabled();
  const all = client.getQueryData(q.crystals().queryKey);
  if (!all) throw new Error("Missing crystals");
  await act(() => {
    client.setQueryData(q.crystals().queryKey, { ...all, crystals: all.crystals.filter((c) => c.main) });
  });
  expect(await screen.findByText("Кристалла больше нет")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Добавить/ })).toBeNull();
  await act(() => {
    client.setQueryData(q.crystals().queryKey, all);
  });
  await user.click(await screen.findByRole("button", { name: "Добавить 5" }));
  expect(await screen.findByText("Добавлено 4 записи в кристалл «Работа»")).toBeInTheDocument();
  expect(screen.getByText("Предложены как правки")).toBeVisible();
  expect(sent.at(-1)).toEqual([work, false]);
});
