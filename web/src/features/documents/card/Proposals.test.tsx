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

test("each field has a row, with one pair of buttons per proposal and the old value struck out", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  await renderWithApp(<Proposals card={CARD} code="book" />);
  const title = await screen.findByText("Название", { selector: "dt" });
  expect(title.closest("dl")).toHaveClass("facts");
  expect(title.nextElementSibling).toHaveTextContent("wind-2019 Wind loads");
  expect(screen.getByText("wind-2019").tagName).toBe("DEL");
  const year = screen.getByText("Год", { selector: "dt" });
  expect(year.nextElementSibling).toHaveTextContent("2019 Zotero");
  expect(screen.getByText("Zotero")).toHaveClass("muted");
  const second = screen.getByText("Издатель", { selector: "dt" }).nextElementSibling as HTMLElement;
  expect(second).toHaveTextContent("Стройиздат Агент");
  expect(screen.getAllByRole("button", { name: "Принять" })).toHaveLength(2);
  expect(within(second).getByRole("button", { name: "Принять" })).toHaveClass("iconbtn");
  expect(within(second).getByRole("button", { name: "Нет" })).toHaveClass("iconbtn");
  // another value is typed in its field on the page
  expect(screen.queryByRole("button", { name: "Править" })).toBeNull();
  await userEvent.click(within(second).getByRole("button", { name: "Принять" }));
  expect(asked).toEqual([{ path: "accept", body: { items: [{ id: P2 }] } }]);
});

test("«Нет» closes one proposal; «Принять все» takes every open one", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<Proposals card={CARD} code="book" />);
  const first = await screen.findByText("Год", { selector: "dt" });
  await user.click(within(first.nextElementSibling as HTMLElement).getByRole("button", { name: "Нет" }));
  expect(asked.at(-1)).toEqual({ path: "decline", body: { ids: [P1] } });
  const all = screen.getByRole("button", { name: "Принять все" });
  expect(all.closest("dd")).toBeInTheDocument();
  await user.click(all);
  expect(asked.at(-1)).toEqual({ path: "accept", body: { items: [{ id: P1 }, { id: P2 }] } });
});

test("a refused save of the text of the card stops «Принять»: nothing is written past it", async () => {
  const asked: { path: string; body: unknown }[] = [];
  mock(asked);
  const sent = waitingSave(`atm:${CARD}`, true);
  await renderWithApp(<Proposals card={CARD} code="book" />);
  await userEvent.click(await screen.findByRole("button", { name: "Принять все" }));
  expect(await screen.findByText("Не записалось")).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  expect(asked).toEqual([]);
});

test("proposed tags are named before one takes them", async () => {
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
            tags: ["ветер", "снег"],
          },
        ],
      }),
    ),
  );
  await renderWithApp(<Proposals card={CARD} code="book" />);
  const tags = await screen.findByText("Теги", { selector: "dt" });
  expect(tags.nextElementSibling).toHaveTextContent("ветер, снег");
  expect(screen.queryByRole("button", { name: "Принять все" })).toBeNull();
});
