import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import Export from "./Export";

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
  await screen.findByRole("dialog");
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
