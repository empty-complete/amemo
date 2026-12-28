// Links and values of a thing written with its text: they wait in the draft, and every end of the writing sends them.
import { useLocation } from "@tanstack/react-router";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { N1, typedService } from "../../test/typedService";
import { draftKey, loadDraft } from "../write/drafts";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";

const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const TERM = "atm:0193b7c2-5e1a-7d40-9f2e-000000000014";
const METHOD = "atm:0193b7c2-5e1a-7d40-9f2e-000000000021";

function Site() {
  const { pathname } = useLocation();
  return (
    <>
      <RecordPage recordRef={decodeURIComponent(pathname.replace("/atom/", ""))} />
      <UndoToasts />
    </>
  );
}
async function open(ref: string) {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<Site />, `/atom/${ref}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await screen.findByRole("textbox", { name: "Заголовок" });
  return { user, router };
}
const link = (id: string, ref: string, label: string, kind: string) => ({
  id,
  rel: "see_also",
  direction: "out",
  other: { ref, label, kind },
  note: null,
  confidence: null,
});

afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
  window.localStorage.clear();
});

test("связи пишутся вместе с текстом: убранная зачёркнута, новая сразу в строке, конец отправляет обе", async () => {
  const seen = typedService();
  const calls: string[] = [];
  let now = [link("l-1", TERM, "Точка росы", "term")];
  server.use(
    http.get("/api/v1/records/:ref/links", () => HttpResponse.json(now)),
    http.get("/api/v1/suggest", () =>
      HttpResponse.json([
        { ref: TERM, target: "atom", kind_or_class: "term", label: "Точка росы" },
        { ref: METHOD, target: "atom", kind_or_class: "method", label: "Точка росы по формуле Магнуса" },
      ]),
    ),
    http.post("/api/v1/links/:id/withdraw", ({ params }) => {
      calls.push(String(params.id));
      now = [link("l-2", METHOD, "Точка росы по формуле Магнуса", "method")];
      return HttpResponse.json({ veto_id: "v-1", retired_link_id: String(params.id), withdrawn: 1 });
    }),
  );
  const { user } = await open(N1);
  const row = async (name: string) =>
    (await screen.findByRole("link", { name })).closest("dd") as HTMLElement;
  await user.click(within(await row("Точка росы")).getByRole("button", { name: "Убрать связь" }));
  expect((await row("Точка росы")).querySelector("del")).toHaveTextContent("Точка росы");
  // the way back stands in the same place
  await user.click(within(await row("Точка росы")).getByRole("button", { name: "Вернуть" }));
  expect((await row("Точка росы")).querySelector("del")).toBeNull();
  expect(loadDraft(draftKey("edit", N1))?.untied).toBeUndefined();
  await user.click(within(await row("Точка росы")).getByRole("button", { name: "Убрать связь" }));

  await user.click(screen.getByRole("button", { name: "Связать с…" }));
  const found = await screen.findAllByRole("menuitem");
  // one that is linked already is not offered
  expect(found).toHaveLength(1);
  expect(found[0]).toHaveTextContent("Точка росы по формуле Магнуса");
  expect(found[0]?.querySelector(".firstline")).not.toBeEmptyDOMElement();
  const search = screen.getByPlaceholderText("Найти запись");
  await user.type(search, "росы");
  await user.click(await screen.findByRole("button", { name: "Стереть" }));
  expect(search).toHaveValue("");
  await user.click(await screen.findByRole("menuitem", { name: /Точка росы по формуле Магнуса/ }));
  const added = await screen.findByRole("link", { name: "Точка росы по формуле Магнуса" });
  await waitFor(() => expect(added).toHaveFocus());

  await user.click(screen.getByRole("button", { name: "Готово" }));
  // in reading the page has them at once; nothing has gone out within the time to undo
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
  expect(await screen.findByRole("link", { name: "Точка росы по формуле Магнуса" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Точка росы" })).toBeNull();
  expect(calls).toEqual([]);
  act(flushAll);
  await waitFor(() => expect(calls).toEqual(["l-1"]));
  expect(seen.packets).toHaveLength(1);
  expect(seen.packets[0]).toMatchObject({
    proposals: [], // links alone are no version of the record
    links: [{ src: N1, dst: METHOD, rel: "see_also" }],
  });
  await waitFor(() => expect(loadDraft(draftKey("edit", N1))).toBeNull());
});

test("пустое значение вещи пишут под «Все поля»: оно уходит записью о ней", async () => {
  const sent: { proposals: { record_id: unknown; payload: object }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as (typeof sent)[0]);
      return HttpResponse.json({ changeset_id: "c", complete: true, records: [], queued: [], report: {} });
    }),
  );
  const { user } = await open(SENSOR);
  await user.click(await screen.findByRole("button", { name: "Все поля" }));
  await user.type(await screen.findByRole("textbox", { name: "Интервал опроса" }), "90");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  // it is one of the values from now on
  expect(await screen.findByText("90 с")).toBeInTheDocument();
  act(flushAll);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals).toMatchObject([
    {
      record_id: null,
      payload: {
        kind: "parameter",
        label: { ru: expect.stringMatching(/^Интервал опроса: 90.с$/) },
        about: [SENSOR],
        basis: "author",
        content: { values: [{ property: "poll_interval", amount: 90, unit: "s" }] },
      },
    },
  ]);
});

test("значение вещи, нажатое в письме, открывает свою запись уже в письме, с кареткой в значении", async () => {
  const { user, router } = await open(SENSOR);
  await user.click(await screen.findByRole("link", { name: /^±2.%$/ }));
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${A3}`));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Значение" })).toHaveFocus());
});
