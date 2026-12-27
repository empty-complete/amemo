import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Top } from "./top/Request";

const A = "0193b7c2-5e1a-7d40-9f2e-0000000000f1";
const B = "0193b7c2-5e1a-7d40-9f2e-0000000000f2";

function mock(asked: string[]) {
  server.use(
    http.get("/api/v1/documents/requests", () =>
      HttpResponse.json({
        items: [
          {
            id: A,
            name: "paper.pdf",
            path: "/home/ann/Загрузки/paper.pdf",
            client: "Claude Code",
            asked: "2026-12-26T10:00:00Z",
          },
          {
            id: B,
            name: "СП 20.pdf",
            path: "C:\\Docs\\СП 20.pdf",
            client: null,
            asked: "2026-12-26T10:01:00Z",
          },
        ],
      }),
    ),
    http.post("/api/v1/documents/requests/:id/:what", ({ params }) => {
      asked.push(`${params.what} ${params.id}`);
      return HttpResponse.json(params.what === "decline" ? { declined: 1 } : { added: [], refused: [] });
    }),
  );
}

test("П6.26: the request names the program and the file, shows the path; Добавить and Нет answer it", async () => {
  const asked: string[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<Top noCard={0} />);
  expect(await screen.findByText("Claude Code просит: paper.pdf")).toBeInTheDocument();
  expect(screen.getByText("Агент просит: СП 20.pdf")).toBeInTheDocument();
  expect(screen.getByText("/home/ann/Загрузки/paper.pdf")).toBeInTheDocument();
  const [add] = screen.getAllByRole("button", { name: "Добавить" }) as [HTMLElement];
  await user.click(add);
  const no = screen.getAllByRole("button", { name: "Нет" })[1] as HTMLElement;
  await user.click(no);
  expect(asked).toEqual([`accept ${A}`, `decline ${B}`]);
});

test("no request, no line", async () => {
  server.use(http.get("/api/v1/documents/requests", () => HttpResponse.json({ items: [] })));
  await renderWithApp(<Top noCard={0} />);
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("region", { name: "Запросы файлов" })).toBeNull();
});
