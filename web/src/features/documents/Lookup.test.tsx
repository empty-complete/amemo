// «В сети» (lit-28): П5.27 on the screen — a set of 40 cards shows one line per recipient and one button; no request
// with search goes out before «Искать»; the result is a list with ticks, sure matches ticked, and one «Принять».
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { Leaving } from "../../ui/Leaving";
import { Lookup } from "./Lookup";

const JOB = "0193b7c2-5e1a-7d40-9f2e-0000000000b1";
const card = (i: number) => `0193b7c2-5e1a-7d40-9f2e-${String(i).padStart(12, "0")}`;
const CARDS = Array.from({ length: 40 }, (_, i) => card(i + 1));
const job = (state: string) => ({
  id: JOB,
  kind: "lookup",
  state,
  total: 40,
  done: 40,
  failed: 0,
  started_at: "2026-12-26T10:00:00Z",
  stopped_at: null,
  finished_at: null,
});
const candidate = (i: number, isSure: boolean) => ({
  csl: { title: `Work ${i}` },
  line: `Author A. Work ${i}. Journal. 2020.`,
  score: isSure ? 100 : 40,
  sure: isSure,
});

function mock(asked: unknown[], refused: string[] = []) {
  server.use(
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [] })),
    http.post("/api/v1/documents/lookup", async ({ request }) => {
      const body = (await request.json()) as { cards?: string[]; search?: boolean; job?: string };
      asked.push(body);
      if (body.job || body.search)
        return HttpResponse.json({
          job: job("done"),
          results: CARDS.map((c, i) => ({
            card: c,
            label: { ru: `Работа ${i}` },
            state: i < 38 ? "found" : "nothing",
            to: i < 34 ? "doi" : i < 37 ? "arxiv" : "title",
            candidates: i < 38 ? [candidate(i, i % 2 === 0)] : [],
          })),
        });
      return HttpResponse.json({
        recipients: [
          { to: "doi", count: 34 },
          { to: "arxiv", count: 3 },
          { to: "title", count: 3 },
        ],
        cards: 40,
      });
    }),
    http.post("/api/v1/documents/lookup/apply", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ written: 19, proposals: 0, skipped: 0, cards: [], refused });
    }),
  );
}

test("p5_27 a set names one line per recipient, sends nothing before Search and accepts the ticked rows", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const closed = vi.fn();
  renderWithApp(<Lookup cards={CARDS} onClose={closed} />);
  expect(await screen.findByText("34 DOI уйдут на doi.org и в его реестр.")).toBeInTheDocument();
  expect(screen.getByText("3 номера уйдут в arXiv.")).toBeInTheDocument();
  expect(screen.getByText("3 названия уйдут в Crossref.")).toBeInTheDocument();
  expect(screen.queryByText(/OpenLibrary/)).toBeNull();
  expect(asked).toEqual([{ cards: CARDS }]);
  await userEvent.click(screen.getByRole("button", { name: "Искать" }));
  const accept = await screen.findByRole("button", { name: "Принять" });
  expect(screen.getAllByRole("checkbox")).toHaveLength(38);
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(19);
  await userEvent.click(accept);
  await waitFor(() => expect(closed).toHaveBeenCalled());
  // the mocked close keeps the window: it asks its set once more after the press
  const apply = asked.find((a) => "picks" in (a as object)) as {
    job: string;
    picks: { card: string; candidate: number }[];
  };
  expect(apply.job).toBe(JOB);
  expect(apply.picks).toHaveLength(19);
  expect(apply.picks[0]).toEqual({ card: card(1), candidate: 0 });
});

test("a set whose card is gone is written for the others and the window names what stayed", async () => {
  // documents-pages-7: the press answered 404 for all and wrote nothing after the card that was gone
  const asked: unknown[] = [];
  mock(asked, [card(3)]);
  const closed = vi.fn();
  renderWithApp(<Lookup cards={CARDS} onClose={closed} />);
  await userEvent.click(await screen.findByRole("button", { name: "Искать" }));
  await userEvent.click(await screen.findByRole("button", { name: "Принять" }));
  expect(await screen.findByText("Не записано: 1.")).toBeInTheDocument();
  expect(screen.getByText(/не записано$/)).toBeInTheDocument();
  expect(closed).not.toHaveBeenCalled();
  expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
});

/** The window of a set from the bar, gone after it closes. */
function OfJob() {
  const [open, setOpen] = useState(true);
  return <Leaving>{open && <Lookup cards={[]} job={JOB} onClose={() => setOpen(false)} />}</Leaving>;
}

test("an accepted set opened again is read anew, and the press names how many rows were shown", async () => {
  // read-13 live-8, live-11: the window came back with the old ticks from the cache
  const asked: unknown[] = [];
  mock(asked);
  const { client } = await renderWithApp(<OfJob />);
  const dialog = await screen.findByRole("dialog");
  const accept = await screen.findByRole("button", { name: "Принять" });
  await waitFor(() => expect(accept).toBeEnabled());
  const leave = holdLeaving();
  await userEvent.click(accept);
  await waitFor(() => expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert"));
  expect(client.isFetching({ queryKey: ["lookup", JOB] })).toBe(0);
  expect(client.getQueryData(["lookup", JOB])).toBeUndefined();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  expect(asked).toHaveLength(2);
  expect(asked).toContainEqual(expect.objectContaining({ job: JOB, shown: 40 }));
  expect(client.getQueryData(["lookup", JOB])).toBeUndefined();
});

test("one card with one sure match shows the reference line with Correct and Not this", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/lookup", async ({ request }) => {
      const body = (await request.json()) as { search?: boolean; job?: string };
      asked.push(body);
      if (!body.search && !body.job)
        return HttpResponse.json({ recipients: [{ to: "doi", count: 1 }], cards: 1 });
      return HttpResponse.json({
        job: { ...job("done"), total: 1, done: 1 },
        results: [
          {
            card: card(1),
            label: {},
            state: "found",
            to: "doi",
            candidates: [{ ...candidate(1, true), retracted: "10.1/n" }],
          },
        ],
      });
    }),
  );
  renderWithApp(<Lookup cards={[card(1)]} onClose={() => {}} />);
  expect(await screen.findByText("DOI уйдёт на doi.org и в его реестр.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Искать" }));
  expect(await screen.findByRole("button", { name: "Верно" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Не то" })).toBeInTheDocument();
  expect(screen.getByText("Отозвана")).toBeInTheDocument();
});

test("one card starts with no radio selected and accepts only the last choice", async () => {
  const sent: unknown[] = [];
  const candidates = [candidate(1, true), candidate(2, false)];
  server.use(
    http.post("/api/v1/documents/lookup", () =>
      HttpResponse.json({
        job: { ...job("done"), total: 1, done: 1 },
        results: [{ card: card(1), label: {}, state: "found", to: "title", candidates }],
      }),
    ),
    http.post("/api/v1/documents/lookup/apply", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ written: 1, proposals: 0, skipped: 0, cards: [card(1)], refused: [] });
    }),
  );
  await renderWithApp(<Lookup cards={[card(1)]} job={JOB} onClose={() => {}} />);
  expect(await screen.findByRole("dialog", { name: "Какая это работа?" })).toBeVisible();
  const accept = screen.getByRole("button", { name: "Принять" });
  expect(accept).toBeDisabled();
  expect(accept.querySelector("svg")).toBeNull();
  expect(screen.getAllByRole("radio", { checked: false })).toHaveLength(2);
  const first = screen.getByRole("radio", { name: /Work 1/ });
  await userEvent.click(first);
  expect(first).toBeChecked();
  await userEvent.click(screen.getByRole("radio", { name: /Work 2/ }));
  expect(first).not.toBeChecked();
  await userEvent.click(accept);
  const picks = [{ card: card(1), candidate: 1 }];
  await waitFor(() => expect(sent).toEqual([{ job: JOB, picks, shown: 1 }]));
});

test("«Верно» reads the open card and its proposals again (documents-pages-4)", async () => {
  server.use(
    http.post("/api/v1/documents/lookup", async ({ request }) => {
      const body = (await request.json()) as { search?: boolean; job?: string };
      if (!body.search && !body.job)
        return HttpResponse.json({ recipients: [{ to: "doi", count: 1 }], cards: 1 });
      return HttpResponse.json({
        job: { ...job("done"), total: 1, done: 1 },
        results: [{ card: card(1), label: {}, state: "found", to: "doi", candidates: [candidate(1, true)] }],
      });
    }),
    http.post("/api/v1/documents/lookup/apply", () =>
      HttpResponse.json({ written: 1, proposals: 0, skipped: 0, cards: [card(1)], refused: [] }),
    ),
  );
  const closed = vi.fn();
  const { client } = await renderWithApp(<Lookup cards={[card(1)]} onClose={closed} />);
  const asked = vi.spyOn(client, "invalidateQueries");
  await userEvent.click(await screen.findByRole("button", { name: "Искать" }));
  await userEvent.click(await screen.findByRole("button", { name: "Верно" }));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  const keys = asked.mock.calls.map(([f]) => JSON.stringify((f as { queryKey?: unknown })?.queryKey));
  expect(keys).toEqual(expect.arrayContaining(['["record"]', '["card-proposals"]']));
});

test("a running set opened by its job shows the count and «Стоп» in the window, and a press outside keeps it", async () => {
  // text-lookup-2: the count and «Стоп» were only in the job bar behind the window; a press there closed the
  // window, and the answers of the job could be reached no more
  let state = "running";
  const stopped: string[] = [];
  server.use(
    http.post("/api/v1/documents/lookup", () =>
      HttpResponse.json({ job: { ...job(state), done: 12 }, results: [] }),
    ),
    http.post("/api/v1/documents/jobs/:id/stop", ({ params }) => {
      stopped.push(String(params.id));
      state = "stopped";
      return HttpResponse.json({ ...job("stopped"), done: 12 });
    }),
  );
  const closed = vi.fn();
  renderWithApp(<Lookup cards={[]} job={JOB} onClose={closed} />);
  expect(await screen.findByText("Спрошено 12 из 40")).toBeInTheDocument();
  await userEvent.click(document.body);
  expect(closed).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Стоп" }));
  await waitFor(() => expect(stopped).toEqual([JOB]));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Стоп" })).toBeNull());
  await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(closed).toHaveBeenCalled();
});

/** Opens the window, and again after it closes. */
function Again() {
  const [open, setOpen] = useState(true);
  return open ? (
    <Lookup cards={[card(1)]} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" onClick={() => setOpen(true)}>
      again
    </button>
  );
}

test("the line before «Искать» is asked anew when the window opens again: an edited card names its new recipient", async () => {
  // text-lookup-4: the cached line still said the DOI goes to doi.org, while the press sent the title to Crossref
  let to = "doi";
  server.use(
    http.post("/api/v1/documents/lookup", async () => {
      const now = to;
      if (now === "title") await delay(200);
      return HttpResponse.json({ recipients: [{ to: now, count: 1 }], cards: 1 });
    }),
  );
  renderWithApp(<Again />);
  expect(await screen.findByText("DOI уйдёт на doi.org и в его реестр.")).toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  to = "title";
  await userEvent.click(await screen.findByRole("button", { name: "again" }));
  expect(screen.queryByText("DOI уйдёт на doi.org и в его реестр.")).toBeNull();
  expect(screen.getByRole("button", { name: "Искать" })).toBeDisabled();
  expect(await screen.findByText("Название уйдёт в Crossref.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Искать" })).toBeEnabled();
});
