import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import Export from "./Export";

afterEach(() => resetQueue());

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
  const first = await renderWithApp(<Export count={1} source={{ refs: ["atm:1"] }} onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector(".setgroup__rows")).toHaveAttribute("data-dense");
  expect(selectTrigger("Для чего")).toHaveTextContent("LaTeX · .bib");
  expect(screen.getByRole("switch", { name: "Пути к файлам" })).not.toBeChecked();
  await choose(user, "Для чего", "Zotero · .json");
  expect(screen.getByRole("switch")).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(asked).toEqual([{ source: { refs: ["atm:1"] }, format: "csl", paths: false }]));
  first.unmount();
  await renderWithApp(<Export count={1} source={{ refs: ["atm:1"] }} onClose={() => {}} />);
  await screen.findByRole("dialog");
  expect(selectTrigger("Для чего")).toHaveTextContent("Zotero · .json");
});

test("a whole-library export reports documents omitted without a list of missing cards", async () => {
  localStorage.clear();
  server.use(
    http.post("*/api/v1/references/export", () =>
      HttpResponse.json({ text: "@article{a}", name: "documents.bib", mime: "text/plain", count: 88 }),
    ),
  );
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  await renderWithApp(
    <>
      <Export count={264} source={{ all: true }} onClose={() => {}} />
      <UndoToasts />
    </>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText(/Не вошли 176/)).toBeInTheDocument();
});
