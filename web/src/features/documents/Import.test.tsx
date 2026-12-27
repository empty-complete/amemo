// «Импорт» (literature 8.2, lit-27): the button says how many cards come, a zero is not said, and the menu
// «Кодировка» stands only where the letters can be wrong.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import Import from "./Import";

const PREVIEW = {
  format: "bibtex",
  encoding: "UTF-8",
  entries: 3,
  new: 3,
  known: 0,
  files: 0,
  files_found: 0,
  unread: [],
  unread_count: 0,
  first: [{ line: 1, title: "Мостики холода", authors: ["Иванов"], year: 2019, type: "article-journal" }],
};
const DONE = {
  id: "0190f5d3-3333-7000-8000-000000000001",
  format: "bibtex",
  encoding: "UTF-8",
  added: 0,
  proposals: 0,
  known: 0,
  files: 0,
  unread: [],
  unread_count: 0,
};

/** The service: what it finds in the file by the encoding asked for, and what the import does. */
function service(found: (encoding: string | null) => object, done: object = {}) {
  server.use(
    http.post("*/api/v1/references/import/inspect", ({ request }) =>
      HttpResponse.json({ ...PREVIEW, ...found(new URL(request.url).searchParams.get("encoding")) }),
    ),
    http.post("*/api/v1/references/import", () => HttpResponse.json({ ...DONE, ...done })),
  );
}
const window_ = () =>
  renderWithApp(<Import initial={new File(["@article{a}"], "references.bib")} onClose={() => {}} />);

test("three new entries: «Новых 3», «Добавить 3», and no word about what there is none of", async () => {
  service(() => ({}), { added: 3 });
  const user = userEvent.setup();
  await window_();
  expect(await screen.findByText("Новых 3")).toBeInTheDocument();
  expect(screen.queryByText(/Уже есть|Кодировка/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Добавить 3" }));
  expect(await screen.findByText("Добавлено 3")).toBeInTheDocument();
  expect(screen.queryByText(/Уже есть|Предложений/)).toBeNull();
  expect(screen.getByRole("button", { name: "Отменить" })).toBeInTheDocument();
});

test("a file of known works fills in their cards, which can be taken back; nothing is «added»", async () => {
  service(() => ({ entries: 2, new: 0, known: 2 }), { known: 2 });
  const user = userEvent.setup();
  await window_();
  expect(await screen.findByText("Уже есть 2")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Дополнить 2" }));
  expect(await screen.findByRole("button", { name: "Отменить" })).toBeInTheDocument();
  expect(screen.queryByText(/Новых|Добавлено/)).toBeNull();
});

test("«Кодировка» stands where it was guessed, and stays after another is chosen", async () => {
  service((encoding) => ({ encoding: encoding ?? "Windows-1251" }));
  const user = userEvent.setup();
  await window_();
  await screen.findByText("Новых 3");
  expect(selectTrigger("Кодировка")).toHaveTextContent("Windows-1251");
  await chooseValue(user, "Кодировка", "UTF-8");
  await screen.findByText("Новых 3");
  expect(selectTrigger("Кодировка")).toHaveTextContent("UTF-8");
});
