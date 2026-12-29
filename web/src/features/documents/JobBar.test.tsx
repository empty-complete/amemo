// documents-pages-3: a finished look up of a set stays in the bar with its answers until «Принять» or «Убрать».
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { UndoToasts } from "../write/UndoToast";
import { JobBar } from "./JobBar";

const JOB = "0193b7c2-5e1a-7d40-9f2e-0000000000b2";
const job = (state: string, total: number) => ({
  id: JOB,
  kind: "lookup",
  state,
  total,
  done: total,
  failed: 0,
  started_at: "2026-12-26T10:00:00Z",
  stopped_at: null,
  finished_at: "2026-12-26T10:05:00Z",
});

test("a finished look up of a set opens its answers from the bar and goes away by «Убрать»", async () => {
  const asked: unknown[] = [];
  server.use(
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [job("done", 300)] })),
    http.post("/api/v1/documents/lookup", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ job: job("done", 300), results: [] });
    }),
  );
  await renderWithApp(<JobBar />);
  const opener = await screen.findByRole("button", { name: /Спрошено 300 из 300/ });
  await userEvent.click(opener);
  const dialog = await screen.findByRole("dialog");
  const leave = holdLeaving();
  await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Убрать" }));
  expect(asked).toContainEqual({ job: JOB, close: true });
});

test.each(["done", "stopped"])("a %s folder offers undo for only the new cards", async (state) => {
  const item = { ...job(state, 2), kind: "folder", added: 1 };
  const undo = vi.fn();
  server.use(
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [item] })),
    http.post(`/api/v1/documents/jobs/${JOB}/undo`, () => {
      undo();
      return HttpResponse.json(item);
    }),
  );
  await renderWithApp(
    <>
      <JobBar folder={JOB} />
      <UndoToasts />
    </>,
  );
  expect(await screen.findByText("Добавлено 1 документ")).toBeInTheDocument();
  expect(screen.queryByText("Продолжить")).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(undo).toHaveBeenCalledOnce());
});

test("adding the same folder again offers no undo", async () => {
  const item = { ...job("done", 48), kind: "folder", added: 0 };
  server.use(http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [item] })));
  await renderWithApp(
    <>
      <JobBar folder={JOB} />
      <UndoToasts />
    </>,
  );
  expect(await screen.findByText("Уже есть")).toBeInTheDocument();
  expect(screen.queryByText("Отменить")).toBeNull();
});

test("a finished look up of one card is not in the bar", async () => {
  server.use(http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [job("done", 1)] })));
  const { container } = await renderWithApp(<JobBar />);
  await new Promise((r) => setTimeout(r, 50));
  expect(container.querySelector(".job-bar")).toBeNull();
});
