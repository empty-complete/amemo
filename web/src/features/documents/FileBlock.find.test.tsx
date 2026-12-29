// lit-9: «Найти» binds a file that was not found, and the answer «Найдено 1 из 3»
// stays on the screen instead of going with the form. The second step offers files of the same work.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { FileBlock } from "./FileBlock";
import ru from "./i18n/ru.json";

type ObjectView = components["schemas"]["ObjectView"];

const view = (state: string) =>
  ({
    id: "0190a000-0000-7000-8000-00000000f1d0",
    kind: "file",
    versions: [
      {
        n: 1,
        digest: `sha256:${"b".repeat(64)}`,
        size: 400,
        recorded_at: "2026-12-21T10:00:00Z",
        cited_by: 0,
        state,
      },
    ],
    cited_by: [],
    logical_paths: [],
  }) as unknown as ObjectView;

/** The page of the file: the object is read again by bind, as after the find. */
let bind: (o: ObjectView) => void = () => {};
function Page() {
  const [o, setO] = useState(view("not_found"));
  bind = setO;
  return <FileBlock o={o} owner />;
}

test("the answer of «Найти» stays after the file it found is bound", async () => {
  server.use(http.post("*/api/v1/documents/find", () => HttpResponse.json({ bound: 1, found: 1, total: 3 })));
  await renderWithApp(<Page />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
  await user.click(await screen.findByRole("button", { name: ru.docs.file.do.find }));
  await user.type(screen.getByLabelText(ru.docs.path), "/home/me/far");
  await user.click(screen.getByRole("button", { name: ru.docs.file.do.find }));
  await screen.findByText("Найдено 1 из 3");
  // the object is read again: the file is in its place now
  act(() => bind(view("in_place")));
  expect(screen.getByText("Найдено 1 из 3")).toBeTruthy();
});

test("«Ещё файл» takes the first whole local card, even with several local cards", async () => {
  const joined: string[] = [];
  server.use(
    http.post("*/api/v1/documents/add", () =>
      HttpResponse.json({
        added: [
          { id: view("copy").id, version: 1, name: "b.pdf", created: true, changing: false, pages: null },
        ],
        refused: [],
      }),
    ),
    http.post("*/api/v1/documents/:id/files", ({ params }) => {
      joined.push(String(params.id));
      return HttpResponse.json({ added: true, quotes: { found: 0, total: 0 } });
    }),
    http.post("*/api/v1/objects/:id/versions/:n/place", () =>
      HttpResponse.json(
        { type: "about:blank", title: "other", status: 409, code: "other_file" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const cloud = {
    crystal: "Лаборатория",
    crystal_id: "0190a000-0000-7000-8000-000000000001",
    remote: "lab",
    stored: false,
    mine: true,
    sender: null,
    may_take_back: false,
    cached: false,
    taken: 0,
  };
  const id = "atm:0190a000-0000-7000-8000-0000000000c1";
  const card = { id, label: "Работа", part: null, short: "Работа" };
  const user = userEvent.setup();
  const locate = async (o: ObjectView) => {
    const page = await renderWithApp(<FileBlock o={o} owner />);
    await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
    await user.type(screen.getByLabelText(ru.docs.path), "/home/me/b.pdf");
    await user.click(screen.getByRole("button", { name: ru.docs.file.do.locate }));
    await screen.findByText(ru.docs.file.other);
    return page;
  };
  const own = await locate({
    ...view("not_found"),
    cloud,
    cards: [{ ...card, id: "atm:cloud", cloud: true }, card, { ...card, id: "atm:second" }],
  });
  await user.click(screen.getByRole("button", { name: ru.docs.file.do.another_file }));
  await vi.waitFor(() => expect(joined).toEqual([id.slice(4)]));
  own.unmount();
  await locate({ ...view("not_found"), cloud: { ...cloud, mine: false }, cards: [{ ...card, cloud: true }] });
  expect(screen.queryByRole("button", { name: ru.docs.file.do.another_file })).toBeNull();
});

const offer = (n: number, card: number, name: string) => ({
  id: `0190a000-0000-7000-8000-0000000000e${n}`,
  card: `0190a000-0000-7000-8000-0000000000c${card}`,
  label: `Работа ${card}`,
  name,
});

test.each(["Нет", "Да"])("one offer waits for a decision: %s", async (word) => {
  const calls: unknown[] = [];
  const file = offer(1, 1, "plan.pdf");
  server.use(
    http.post("*/api/v1/documents/find", () =>
      HttpResponse.json({ bound: 0, found: 0, total: 1, other: [file] }),
    ),
    http.post("*/api/v1/documents/find/apply", async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({ added: word === "Да" ? 1 : 0 });
    }),
  );
  const { container } = await renderWithApp(<Page />);
  const block = within(container);
  const user = userEvent.setup();
  await user.click(await block.findByRole("button", { name: ru.docs.file.choose }));
  await user.click(block.getByRole("button", { name: "Найти" }));
  await user.type(block.getByLabelText("Путь"), "/docs{Enter}");
  const question = await block.findByText("plan.pdf – это он?");
  expect(block.queryByRole("checkbox")).toBeNull();
  expect(calls).toEqual([]);
  await user.click(block.getByRole("button", { name: word }));
  await vi.waitFor(() => expect(question).not.toBeInTheDocument());
  expect(calls).toEqual([word === "Да" ? { ids: [file.id] } : { no: [file.id] }]);
  expect(block.queryByText("Добавлено: 0")).toBeNull();
});

test("several offers start empty and only the ticked files are added on «Да»", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/find", async ({ request }) => {
      asked.push(await request.json());
      const other = [offer(1, 1, "wind.pdf"), offer(2, 2, "snow.pdf"), offer(3, 2, "snow (1).pdf")];
      return HttpResponse.json({ bound: 0, found: 0, total: 2, cut: true, other });
    }),
    http.post("*/api/v1/documents/find/apply", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ added: 2, quotes: { found: 7, total: 9 } });
    }),
  );
  const { container } = await renderWithApp(<Page />);
  const block = within(container);
  const user = userEvent.setup();
  await user.click(await block.findByRole("button", { name: ru.docs.file.choose }));
  await user.click(await block.findByRole("button", { name: ru.docs.file.do.find }));
  await user.type(block.getByLabelText(ru.docs.path), "/home/me/far");
  await user.click(block.getByRole("button", { name: ru.docs.file.do.find }));
  const group = await block.findByRole("group", { name: "Другой файл той же работы" });
  expect(asked).toEqual([{ paths: ["/home/me/far"], object: view("not_found").id }]);
  expect(block.getByText(ru.docs.held.narrower)).toBeTruthy();
  const first = within(group).getByRole("checkbox", { name: "wind.pdf · Работа 1" });
  expect(first).not.toBeChecked();
  expect(within(group).getByRole("button", { name: "Да" })).toBeDisabled();
  await user.click(first);
  expect(within(group).getByRole("checkbox", { name: "snow (1).pdf · Работа 2" })).not.toBeChecked();
  await user.click(within(group).getByRole("checkbox", { name: "snow.pdf · Работа 2" }));
  await user.click(within(group).getByRole("button", { name: "Да" }));
  expect(await block.findByText("Добавлено: 2")).toBeTruthy();
  expect(block.getByText("Цитаты: 7 из 9")).toBeTruthy();
  expect(asked.at(-1)).toEqual({ ids: [offer(1, 1, "").id, offer(2, 2, "").id] });
  expect(block.queryByRole("group", { name: "Другой файл той же работы" })).toBeNull();
});
