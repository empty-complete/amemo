// A title Catalyst offers: the last words of the grey line open its variants. One is taken at once and can be
// taken back; «Оставить как есть» goes out after the time to undo, for the service has no way back from it.
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";

type S = components["schemas"];

const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const OFFER = "0193b7c2-5e1a-7d40-9f2e-000000000101";
const batch = (n: number) => `0193b7c2-5e1a-7d40-9f2e-00000000020${n}`;
const WORDS = "Каталист предлагает заголовок";
const FIRST = "Мачта держится на хомутах";
const SECOND = "Хомуты подтягивают после ветра";

const offer: S["EnrichProposal"] = {
  id: OFFER,
  op: "clarify",
  state: "pending",
  inputs: [{ atom: N1, revision: 1 }],
  body: { field: "label", lang: "ru", before: "Мачта", variants: [FIRST, SECOND], reason: "Утверждение" },
  reviews: [],
  created_at: "2026-12-04T10:00:00+00:00",
};
/** The wording of a text, which another agent judges: never offered here. */
const wording = { ...offer, id: batch(9), body: { lang: "ru", before: "бы бы", after: "бы" } };

let waiting: S["EnrichProposal"][];
/** What the service was asked to do, in order. */
let asked: string[];

beforeEach(() => {
  waiting = [wording, offer];
  asked = [];
  server.use(
    http.get("/api/v1/enrichment/proposals", () => HttpResponse.json({ items: waiting })),
    http.post("/api/v1/enrichment/proposals/:id/accept", async ({ params, request }) => {
      const { choice } = (await request.json()) as { choice: number };
      asked.push(`accept ${params.id} ${choice}`);
      waiting = [wording];
      return HttpResponse.json({ ...offer, state: "applied", result: { changeset_id: batch(1) } });
    }),
    http.post("/api/v1/enrichment/proposals/:id/reject", ({ params }) => {
      asked.push(`reject ${params.id}`);
      waiting = [wording];
      return HttpResponse.json({ ...offer, state: "rejected" });
    }),
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      asked.push(`revert ${params.id}`);
      return HttpResponse.json({
        changeset_id: batch(asked.length),
        reverted: String(params.id),
        retired: [],
        restored: [N1],
        declined: [],
        skipped: [],
        links: 0,
      } satisfies S["RevertResult"]);
    }),
  );
});

afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
});

const page = () =>
  renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <UndoToasts />
    </>,
    `/atom/${N1}`,
  );
const words = () => screen.findByRole("button", { name: WORDS });
const gone = () => expect(screen.queryByRole("button", { name: WORDS })).toBeNull();
const press = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await screen.findByRole("button", { name }));

test("предложенный заголовок берут сразу; «Отменить» и «Вернуть» отменяют последний пакет", async () => {
  const user = userEvent.setup();
  await page();
  await user.click(await words());
  const rows = await screen.findAllByRole("menuitem");
  expect(rows.map((row) => row.textContent)).toEqual([FIRST, SECOND, "Оставить как есть"]);
  await user.click(screen.getByRole("menuitem", { name: SECOND }));
  expect(await screen.findByText("Изменено")).toBeInTheDocument();
  gone();
  await press(user, "Отменить");
  await press(user, "Вернуть");
  const all = [`accept ${OFFER} 1`, `revert ${batch(1)}`, `revert ${batch(2)}`];
  await waitFor(() => expect(asked).toEqual(all));
});

test("«Оставить как есть» уходит после времени на отмену; «Отменить» возвращает предложение", async () => {
  const user = userEvent.setup();
  await page();
  await user.click(await words());
  await user.click(await screen.findByRole("menuitem", { name: "Оставить как есть" }));
  expect(await screen.findByText("Заголовок прежний")).toBeInTheDocument();
  gone();
  await press(user, "Отменить");
  expect(await words()).toBeInTheDocument();
  expect(asked).toEqual([]);
  await press(user, "Вернуть");
  expect(await screen.findByText("Заголовок прежний")).toBeInTheDocument();
  act(flushAll);
  await waitFor(() => expect(asked).toEqual([`reject ${OFFER}`]));
  gone();
});

test("запись успели изменить: заголовок не меняется, и об этом сказано", async () => {
  server.use(
    http.post("/api/v1/enrichment/proposals/:id/accept", () => {
      waiting = [wording];
      const code = "stale_revision";
      return HttpResponse.json(
        { type: "about:blank", title: code, status: 409, code },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  const user = userEvent.setup();
  await page();
  await user.click(await words());
  await user.click(await screen.findByRole("menuitem", { name: FIRST }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Запись изменилась");
  expect(screen.queryByText("Изменено")).toBeNull();
  gone();
});

test("пока запись ждёт самого человека, заголовок не предлагается", async () => {
  const question = { ...views[N1], payload: { kind: "question", label: { ru: "Какой хомут взять?" } } };
  server.use(http.get("/api/v1/records/:ref", () => HttpResponse.json(question)));
  const { client } = await page();
  expect(await screen.findByRole("button", { name: "Ответить" })).toBeInTheDocument();
  await waitFor(() => expect(client.getQueryData(["titles", N1])).toEqual([offer]));
  gone();
});
