// Settings → «Стили» (literature 8.7): П8.21 on the screen — the last style keeps no «Убрать», a removal shows «Стиль
// убран.» with «Вернуть»; styles-5 — after a change of the table an open «Список» asks for its lines again.

import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { UndoToasts } from "../write/UndoToast";
import StylesSection from "./StylesSection";

const style = (id: string, name: string) => ({
  id,
  origin: "added" as const,
  name,
  name_en: name,
  updated: "2026-12-26",
  purpose: null,
  sorts: false,
  own_locale: false,
  example: "[1] A. Smith. Example.",
});

// stands for an open «Список»: its lines live under the key ["reference-list", …]
function OpenList({ ask }: { ask: () => string }) {
  const list = useQuery({
    queryKey: ["reference-list", { folder: "Статья" }, { style: "nature" }],
    queryFn: async () => ask(),
  });
  return <p>{list.data}</p>;
}

test("removing the chosen style names its replacement and refreshes the open list", async () => {
  let table = [style("nature", "Nature"), style("ieee", "IEEE")];
  let asked = 0;
  server.use(
    http.get("*/api/v1/references/styles", () => HttpResponse.json({ styles: table, last: "ieee" })),
    http.delete("*/api/v1/references/styles/:id", ({ params }) => {
      const removed = table.find((s) => s.id === params.id);
      table = table.filter((s) => s.id !== params.id);
      return HttpResponse.json({ styles: table, last: table[0]?.id ?? "", removed });
    }),
    http.post("*/api/v1/references/styles/:id/undo", () => {
      table = [style("nature", "Nature"), style("ieee", "IEEE")];
      return HttpResponse.json({ styles: table, last: "nature" });
    }),
  );
  const ask = () => {
    asked += 1;
    return `[1] A ${asked}`;
  };
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <StylesSection />
      <UndoToasts />
      <OpenList ask={ask} />
    </>,
  );
  expect(await screen.findByText("[1] A 1")).toBeInTheDocument();
  const choice = await screen.findByRole("radio", { name: /IEEE.*Example/ });
  const menu = screen.getAllByRole("button", { name: "Ещё" })[1];
  if (!menu) throw new Error("Missing style menu");
  await user.click(menu);
  await user.click(await screen.findByRole("menuitem", { name: "Удалить" }));
  await waitFor(() => expect(choice).not.toBeInTheDocument());
  expect(await screen.findByText("Стиль удалён, выбран Nature")).toBeInTheDocument();
  await waitFor(() => expect(asked).toBe(2));
  expect(screen.queryByRole("button", { name: "Ещё" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByRole("radio", { name: /IEEE/ })).toBeInTheDocument();
}, 15_000);

test.each(["example", "", "  "])("an invalid style shows its error under the filename: %j", async (text) => {
  const submitted = vi.fn();
  server.use(
    http.get("*/api/v1/references/styles", () =>
      HttpResponse.json({ styles: [style("nature", "Nature")], last: "nature" }),
    ),
    http.post("*/api/v1/references/styles", () => {
      submitted();
      return HttpResponse.json(
        { type: "about:blank", status: 422, code: "style_broken", title: "Invalid style" },
        { status: 422, headers: { "Content-Type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<StylesSection />);
  const file = new File([text], "example.csl");
  Object.defineProperty(file, "text", { value: async () => text });
  await userEvent.upload(await screen.findByLabelText("Выбрать", { selector: "input" }), file);
  const error = await screen.findByText("Это не файл стиля");
  expect(submitted).toHaveBeenCalledTimes(text.trim() ? 1 : 0);
  expect(error).toHaveClass("fielderr");
  expect(error.previousElementSibling).toHaveTextContent("example.csl");
  const row = screen.getByRole("button", { name: "Выбрать" }).closest(".settings__row");
  expect(row?.nextElementSibling).toContainElement(error);
});
