import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { waitingSave } from "../../../test/waitingSave";
import { resetQueue } from "../../write/submitQueue";
import { Proposals } from "./Proposals";

const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";
const P1 = "0193b7c2-5e1a-7d40-9f2e-0000000000e1";
const P2 = "0193b7c2-5e1a-7d40-9f2e-0000000000e2";

function mock(asked: { path: string; body: unknown }[]) {
  server.use(
    http.get(`/api/v1/documents/${CARD}/proposals`, () =>
      HttpResponse.json({
        items: [
          {
            id: P1,
            card: CARD,
            origin: "zotero",
            created: "2026-12-26T10:00:00Z",
            fields: [
              { name: "title", value: "Wind loads", current: "wind-2019" },
              { name: "issued", value: { "date-parts": [[2019]] }, current: null },
            ],
          },
          {
            id: P2,
            card: CARD,
            origin: "agent",
            created: "2026-12-26T10:01:00Z",
            fields: [{ name: "publisher", value: "Стройиздат", current: null }],
          },
        ],
      }),
    ),
    http.post("/api/v1/documents/proposals/:what", async ({ request, params }) => {
      asked.push({ path: String(params.what), body: await request.json() });
      return HttpResponse.json(
        params.what === "decline" ? { declined: 1 } : { accepted: 1, stale: 0, cards: [CARD] },
      );
    }),
  );
}

afterEach(resetQueue);

test("П5.4: «Принять» without a change sends the proposal as it is; a value changed first goes as the person's edit", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<Proposals card={CARD} code="book" onChanged={() => {}} />);
  const [first, second] = (await screen.findAllByRole("listitem")) as [HTMLElement, HTMLElement];
  expect(within(first).getByText("Zotero")).toBeInTheDocument();
  expect(within(first).getByText("wind-2019")).toBeInTheDocument();
  expect(within(first).getByText("Wind loads")).toBeInTheDocument();

  await user.click(within(second).getByRole("button", { name: "Принять" }));
  expect(asked.at(-1)).toEqual({ path: "accept", body: { items: [{ id: P2 }] } });

  const year = within(first).getByText("2019").closest("dd") as HTMLElement;
  await user.click(within(year).getByRole("button", { name: "Править" }));
  await user.clear(within(first).getByLabelText("Год"));
  await user.type(within(first).getByLabelText("Год"), "2020");
  await user.click(within(first).getByRole("button", { name: "Принять" }));
  expect(asked.at(-1)).toEqual({
    path: "accept",
    body: { items: [{ id: P1, edit: { issued: { "date-parts": [[2020]] } } }] },
  });
});

test("«Нет» closes one proposal; «Принять все» takes every open one", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<Proposals card={CARD} code="book" onChanged={() => {}} />);
  const [first] = (await screen.findAllByRole("listitem")) as [HTMLElement];
  await user.click(within(first).getByRole("button", { name: "Нет" }));
  expect(asked.at(-1)).toEqual({ path: "decline", body: { ids: [P1] } });
  await user.click(screen.getByRole("button", { name: "Принять все" }));
  expect(asked.at(-1)).toEqual({ path: "accept", body: { items: [{ id: P1 }, { id: P2 }] } });
});

test("a refused save of the text of the card stops «Принять»: nothing is written past it", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  const sent = waitingSave(`atm:${CARD}`, true);
  await renderWithApp(<Proposals card={CARD} code="book" onChanged={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Принять все" }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  expect(asked).toEqual([]);
});

test("proposed tags from Zotero show as one line «Теги: 2»", async () => {
  server.use(
    http.get(`/api/v1/documents/${CARD}/proposals`, () =>
      HttpResponse.json({
        items: [
          {
            id: P1,
            card: CARD,
            origin: "zotero",
            created: "2026-12-26T10:00:00Z",
            fields: [],
            tags: ["a", "b"],
          },
        ],
      }),
    ),
  );
  await renderWithApp(<Proposals card={CARD} code="book" onChanged={() => {}} />);
  expect(await screen.findByText("Теги: 2")).toBeInTheDocument();
});
