import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import { waitingSave } from "../../test/waitingSave";
import { resetQueue } from "../write/submitQueue";
import { KindWidget } from "./Kind";
import { RecordPage } from "./RecordPage";
import { TitleProposal } from "./TitleProposal";
import { SimilarWidget } from "./Widgets";

vi.mock("../source/PdfPage", () => ({ default: () => <div>PDF</div> }));

type KindState = components["schemas"]["KindState"];
type Proposal = components["schemas"]["EnrichProposal"];

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const AT = "2026-12-04T10:00:00+00:00";

const problem = (status: number, code: string, extra: object = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code, ...extra },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

function suggestion(over: Partial<Proposal> = {}): Proposal {
  return {
    id: "01a24210-5f2e-7146-ae48-cb0f85e85cbb",
    op: "classify",
    state: "pending",
    pending_reason: null,
    inputs: [{ atom: A3, revision: 1 }],
    body: { items: [{ atom: A3, revision: 1, before: "fact", kind: "question", reason: "asks" }] },
    result: null,
    proposer_run_id: "r1",
    proposer_model: "claude-opus-5-5",
    created_at: AT,
    decided_at: null,
    reviews: [],
    review: null,
    ...over,
  };
}

let state: KindState;
let proposals: Proposal[];
let puts: unknown[];

beforeEach(() => {
  state = {
    ref: A3,
    kind: "fact",
    revision: 1,
    status: "accepted",
    pin: null,
    history: [],
    proposals: [],
    can_change: true,
  };
  proposals = [suggestion()];
  puts = [];
  server.use(
    http.get("/api/v1/records/:ref/kind", () => HttpResponse.json(state)),
    http.put("/api/v1/records/:ref/kind", async ({ request }) => {
      const body = (await request.json()) as { kind: string; revision: number };
      puts.push(body);
      if (body.kind === "parameter")
        return problem(409, "template_unmet", {
          issues: [
            { level: 1, severity: "violation", code: "unit_required", ref: A3, message: "unit is required" },
          ],
        });
      state = {
        ...state,
        kind: body.kind,
        revision: 2,
        pin: { kind: body.kind, revision: 2, agent: "person:ann", reason: null, pinned_at: AT },
        history: [
          { action: "set", before: "fact", after: body.kind, revision: 2, agent: "person:ann", at: AT },
          { action: "pin", before: "fact", after: body.kind, revision: 2, agent: "person:ann", at: AT },
        ],
      };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/records/:ref/kind/unpin", () => {
      state = { ...state, pin: null };
      return HttpResponse.json(state);
    }),
    http.get("/api/v1/enrichment/proposals", () => HttpResponse.json({ items: proposals })),
    http.post("/api/v1/enrichment/proposals/:id/withdraw", () => {
      proposals = [suggestion({ state: "withdrawn", pending_reason: "owner_withdrawn", decided_at: AT })];
      return HttpResponse.json(proposals[0]);
    }),
  );
});

afterEach(async () => {
  resetQueue();
  await i18n.changeLanguage("ru");
});

async function section() {
  return screen.findByRole("region", { name: "Вид" });
}

test("the card shows the kind once, its pin state and the agents' suggestion with withdraw", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  // the kind stands once, in the properties at the top (the record of the mock base is a parameter)
  await waitFor(() => expect(document.querySelector(".pill.kind")).toHaveTextContent("Параметр"));
  expect(within(kind).queryByText("Факт")).toBeNull();
  expect(within(kind).queryByText(/закреплён/)).toBeNull();
  const list = await within(kind).findByRole("list", { name: "Предложения агентов" });
  expect(within(list).getByText("Вид: Факт → Вопрос")).toBeInTheDocument();
  await userEvent.click(within(list).getByRole("button", { name: "Отозвать" }));
  await waitFor(() => expect(within(list).getByText("отозвано")).toBeInTheDocument());
  expect(within(list).getByText(/вы отозвали предложение/)).toBeInTheDocument();
});

test("owner changes the kind of the revision shown; the choice is pinned and recorded", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  await userEvent.click(within(kind).getByRole("button", { name: "Изменить вид…" }));
  const dialog = await screen.findByRole("dialog", { name: "Изменить вид" });
  await chooseValue(userEvent.setup(), "Вид", "question", dialog);
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(puts).toEqual([{ kind: "question", revision: 1 }]);
  expect(await within(kind).findByText("Вид закреплён")).toBeInTheDocument();
  await userEvent.click(within(kind).getByRole("button", { name: "История вида" }));
  const history = within(kind).getByRole("list", { name: "История вида" });
  expect(within(history).getByText(/Факт → Вопрос/)).toBeInTheDocument();
  await userEvent.click(within(kind).getByRole("button", { name: "Разрешить предложения агентов" }));
  expect(await within(kind).findByRole("button", { name: "Закрепить вид" })).toBeInTheDocument();
});

test("a new kind goes after my save that still waits, over the revision it made", async () => {
  const user = userEvent.setup();
  const sent = waitingSave(A3);
  const page = () => HttpResponse.json({ ...views[A3], revision: 1 + sent.length });
  server.use(http.get("/api/v1/records/:ref", page));
  await renderWithApp(<KindWidget recordRef={A3} />, `/atom/${A3}`);
  await user.click(within(await section()).getByRole("button", { name: "Изменить вид…" }));
  const dialog = await screen.findByRole("dialog", { name: "Изменить вид" });
  await chooseValue(user, "Вид", "question", dialog);
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(puts).toEqual([{ kind: "question", revision: 2 }]));
  expect(sent).toHaveLength(1);
});

test("a kind whose template the record does not meet keeps the current kind and says why", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  await userEvent.click(within(kind).getByRole("button", { name: "Изменить вид…" }));
  const dialog = await screen.findByRole("dialog", { name: "Изменить вид" });
  await chooseValue(userEvent.setup(), "Вид", "parameter", dialog);
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("Вид не изменён");
  expect(alert).toHaveTextContent("Укажите единицу; для безразмерной величины — 1");
  expect(state.kind).toBe("fact");
});

test("a reader who is not the owner sees that the kind is pinned but no actions or suggestions", async () => {
  state = {
    ...state,
    can_change: false,
    pin: { kind: "fact", revision: 1, agent: "person:ann", reason: null, pinned_at: AT },
  };
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  expect(within(kind).getByText("Вид закреплён")).toBeInTheDocument();
  expect(within(kind).queryByRole("button")).not.toBeInTheDocument();
  expect(within(kind).queryByRole("list", { name: "Предложения агентов" })).not.toBeInTheDocument();
});

test("a reviewed alias is offered under the kind it names; the kind code is what is saved", async () => {
  const { kindChoice } = await import("../records/kindChoice");
  const vocab = [
    {
      code: "note",
      label: { ru: "заметка", en: "note" },
      aliases: [{ code: "thought", label: { ru: "Мысль" } }],
    },
    { code: "fact", label: { ru: "факт", en: "fact" }, aliases: [] },
  ];
  expect(kindChoice(vocab, "note", "ru")).toBe("Заметка — Мысль");
  expect(kindChoice(vocab, "fact", "ru")).toBe("Факт");
  server.use(http.get("/api/v1/vocab/kind", () => HttpResponse.json(vocab)));
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  await userEvent.click(within(kind).getByRole("button", { name: "Изменить вид…" }));
  const dialog = await screen.findByRole("dialog", { name: "Изменить вид" });
  await userEvent.click(selectTrigger("Вид", dialog));
  await userEvent.click(await screen.findByRole("option", { name: "Заметка — Мысль" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(puts).toEqual([{ kind: "note", revision: 1 }]));
});

const title = (over: Partial<Proposal> = {}) =>
  suggestion({
    id: "01a24210-5f2e-7146-ae48-cb0f85e85ccc",
    op: "clarify",
    body: {
      atom: A3,
      revision: 1,
      field: "label",
      lang: "ru",
      before: "Привычки",
      variants: ["Регулярность важнее объёма", "Привычка держится на малом шаге"],
      reason: "A thought reads best as a claim.",
    },
    ...over,
  });

test("a proposed title waits under the record's title; the owner takes one variant", async () => {
  proposals = [title()];
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/enrichment/proposals/:id/accept", async ({ request }) => {
      sent.push(await request.json());
      proposals = [
        title({
          state: "applied",
          decided_at: AT,
          result: {
            atom: A3,
            revision: 2,
            choice: 1,
            label: "Привычка держится на малом шаге",
          } as unknown as Proposal["result"],
        }),
      ];
      return HttpResponse.json(proposals[0]);
    }),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const box = await screen.findByRole("region", { name: "Каталист предлагает заголовок" });
  expect(within(box).getByText("Регулярность важнее объёма")).toBeInTheDocument();
  // the pending title is not repeated among the kind suggestions
  const kind = await section();
  expect(within(kind).queryByText(/Заголовок:/)).toBeNull();
  await userEvent.click(
    within(box).getByRole("button", { name: "Взять заголовок «Привычка держится на малом шаге»" }),
  );
  expect(sent).toEqual([{ choice: 1 }]);
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Каталист предлагает заголовок" })).toBeNull(),
  );
  expect(await within(kind).findByText("Заголовок: Привычка держится на малом шаге")).toBeInTheDocument();
});

test("a refused save of mine stops a proposed title: it is not taken past it", async () => {
  proposals = [title()];
  let taken = 0;
  server.use(
    http.post("/api/v1/enrichment/proposals/:id/accept", () => {
      taken += 1;
      return HttpResponse.json(proposals[0]);
    }),
  );
  const sent = waitingSave(A3, true);
  await renderWithApp(<TitleProposal recordRef={A3} />, `/atom/${A3}`);
  await userEvent.click(
    await screen.findByRole("button", { name: "Взять заголовок «Привычка держится на малом шаге»" }),
  );
  expect(await screen.findByText("Не записалось, текст у вас")).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  expect(taken).toBe(0);
});

test("«Похожие» names the kind of a record in words, not by its code", async () => {
  await renderWithApp(<SimilarWidget recordRef={A3} />, `/atom/${A3}`);
  await userEvent.click(await screen.findByRole("button", { name: "Похожие" }));
  expect((await screen.findAllByText("Параметр")).length).toBeGreaterThan(0);
  expect(screen.queryByText("parameter")).toBeNull();
});

test("the owner keeps the title as it is", async () => {
  proposals = [title()];
  let rejected = 0;
  server.use(
    http.post("/api/v1/enrichment/proposals/:id/reject", () => {
      rejected += 1;
      proposals = [title({ state: "rejected", pending_reason: "owner_rejected", decided_at: AT })];
      return HttpResponse.json(proposals[0]);
    }),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const box = await screen.findByRole("region", { name: "Каталист предлагает заголовок" });
  await userEvent.click(within(box).getByRole("button", { name: "Оставить как есть" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Каталист предлагает заголовок" })).toBeNull(),
  );
  expect(rejected).toBe(1);
  expect(await within(await section()).findByText(/вы оставили как есть/)).toBeInTheDocument();
});
