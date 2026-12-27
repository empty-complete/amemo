// read-5 pages-1: «Ещё документ» under a file names that file, so a card of two files binds the range rightly.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../../api/schema";
import objects from "../../../mocks/fixtures/objects-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { waitingSave } from "../../../test/waitingSave";
import { resetQueue } from "../../write/submitQueue";
import ru from "../i18n/ru.json";
import { Parts } from "./Parts";

const base = (
  Array.isArray(objects) ? objects[0] : Object.values(objects)[0]
) as components["schemas"]["ObjectView"];
const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";
afterEach(resetQueue);

test("«Ещё документ» sends the file of its block", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post(`/api/v1/documents/${CARD}/parts`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ card: CARD });
    }),
  );
  const o = { ...base, cards: [{ id: `atm:${CARD}`, label: "proc", part: null, short: "proc" }] };
  await renderWithApp(<Parts o={o} />);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.file.do.another_document }));
  await userEvent.type(screen.getByLabelText(ru.docs.parts.pages), "3-5");
  await userEvent.click(screen.getByRole("button", { name: ru.docs.do.create }));
  await waitFor(() => expect(sent).toEqual([{ pages: "3-5", object: base.id }]));
});

test("two cards of the whole file stand side by side, each with its own «Страницы»", async () => {
  const SECOND = "0193b7c2-5e1a-7d40-9f2e-0000000000c2";
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/:id/parts", async ({ params, request }) => {
      sent.push([params.id, await request.json()]);
      return HttpResponse.json({ card: SECOND });
    }),
  );
  const o = {
    ...base,
    cards: [
      { id: `atm:${CARD}`, label: "Первый доклад", part: null, short: "Иванов, 2020" },
      { id: `atm:${SECOND}`, label: "Второй доклад", part: null, short: "Петров, 2020" },
    ],
  };
  await renderWithApp(<Parts o={o} />);
  const list = await screen.findByRole("region", { name: ru.docs.title });
  expect(
    within(list)
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual(["Первый доклад", "Второй доклад"]);
  await userEvent.click(within(list).getByRole("button", { name: "Страницы: Второй доклад" }));
  await userEvent.type(within(list).getByLabelText(ru.docs.parts.pages), "6–9");
  await userEvent.click(within(list).getByRole("button", { name: ru.docs.card.do.save }));
  await waitFor(() => expect(sent).toEqual([[SECOND, { pages: "6-9", object: base.id, own: true }]]));
});

test("a card of a cloud crystal is listed without a button; the buttons go to the own card", async () => {
  const SECOND = "0193b7c2-5e1a-7d40-9f2e-0000000000c2";
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/:id/parts", async ({ params, request }) => {
      sent.push([params.id, await request.json()]);
      return HttpResponse.json({ card: SECOND });
    }),
  );
  const theirs = { id: `atm:${CARD}`, label: "Доклад Анны", part: null, short: "Доклад", cloud: true };
  const second = { ...theirs, id: `atm:${SECOND}`, label: "Второй доклад" };
  const cloud = await renderWithApp(<Parts o={{ ...base, cards: [theirs, second] }} />);
  expect(await screen.findByRole("link", { name: "Доклад Анны" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Страницы|Ещё/ })).toBeNull();
  cloud.unmount();
  await renderWithApp(<Parts o={{ ...base, cards: [theirs, { ...second, cloud: false }] }} />);
  expect(await screen.findByRole("button", { name: "Страницы: Второй доклад" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Страницы: Доклад Анны" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: ru.docs.file.do.another_document }));
  await userEvent.type(screen.getByLabelText(ru.docs.parts.pages), "3-5");
  await userEvent.click(screen.getByRole("button", { name: ru.docs.do.create }));
  await waitFor(() => expect(sent).toEqual([[SECOND, { pages: "3-5", object: base.id }]]));
});

test("a file with only cards of pages still lists them", async () => {
  const o = { ...base, cards: [{ id: `atm:${CARD}`, label: "Доклад", part: "3-5", short: "Доклад" }] };
  await renderWithApp(<Parts o={o} />);
  expect(await screen.findByRole("link", { name: "Доклад" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.docs.file.do.another_document })).not.toBeInTheDocument();
});

test("«Ещё файл» of a card says how many quotes of its lost files stand in the new one", async () => {
  const OTHER = "0190a000-0000-7000-8000-00000000f1d2";
  server.use(
    http.get("/api/v1/documents", () =>
      HttpResponse.json({
        items: [
          {
            id: OTHER,
            card: null,
            object: OTHER,
            version: 1,
            label: "Скан",
            name: "скан.pdf",
            type: null,
            author: null,
            year: null,
            status: null,
            state: "in_place",
            kind: "file",
            size: 1200,
            pages: 1,
            records: 0,
            proposals: 0,
          },
        ],
        cursor: null,
        no_card: null,
      } satisfies components["schemas"]["DocumentRows"]),
    ),
    http.post(`/api/v1/documents/${CARD}/files`, () =>
      HttpResponse.json({ added: true, quotes: { found: 1, total: 2 } }),
    ),
  );
  const o = { ...base, cards: [{ id: `atm:${CARD}`, label: "proc", part: null, short: "proc" }] };
  await renderWithApp(<Parts o={o} />);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.file.do.another_file }));
  await userEvent.type(screen.getByRole("searchbox", { name: ru.docs.title }), "скан");
  await userEvent.click(await screen.findByRole("button", { name: "скан.pdf" }));
  expect(await screen.findByText("Цитаты: 1 из 2")).toBeInTheDocument();
});

test("a refused save of the text of the card stops its pages and its other file", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.post(`/api/v1/documents/${CARD}/:what`, ({ params }) => {
      sent.push(params.what);
      return HttpResponse.json({ added: true });
    }),
  );
  const whole = { id: `atm:${CARD}`, label: "Первый доклад", part: null, short: "Иванов, 2020" };
  const second = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000c2";
  await renderWithApp(<Parts o={{ ...base, cards: [whole, { ...whole, id: second, label: "Второй" }] }} />);
  const pages = waitingSave(whole.id, true);
  await user.click(await screen.findByRole("button", { name: "Страницы: Первый доклад" }));
  await user.type(screen.getByLabelText(ru.docs.parts.pages), "6-9");
  await user.click(screen.getByRole("button", { name: ru.docs.card.do.save }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeInTheDocument();
  expect(pages).toHaveLength(1);
  const file = waitingSave(whole.id, true);
  await user.click(screen.getByRole("button", { name: ru.docs.file.do.another_file }));
  await user.type(screen.getByRole("searchbox", { name: ru.docs.title }), "meteo");
  await user.click(await screen.findByRole("button", { name: "meteo.pdf" }));
  await waitFor(() => expect(file).toHaveLength(1));
  expect(sent).toEqual([]);
});
