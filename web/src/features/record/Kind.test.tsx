import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RecordPage } from "./RecordPage";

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
            { level: 1, severity: "violation", code: "field_required", ref: A3, message: "values needed" },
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
  await i18n.changeLanguage("ru");
});

async function section() {
  return screen.findByRole("region", { name: "Вид" });
}

test("the card shows the kind, its pin state and the agents' suggestion with withdraw", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  expect(within(kind).getByText("Факт")).toBeInTheDocument();
  expect(within(kind).getByText(/агенты могут предложить/)).toBeInTheDocument();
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
  await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Вид" }), "question");
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(puts).toEqual([{ kind: "question", revision: 1 }]);
  expect(await within(kind).findByText("Вопрос")).toBeInTheDocument();
  expect(within(kind).getByText(/закреплён вами/)).toBeInTheDocument();
  expect(within(kind).getByRole("list", { name: "История вида" })).toBeInTheDocument();
  await userEvent.click(within(kind).getByRole("button", { name: "Разрешить предложения агентов" }));
  expect(await within(kind).findByRole("button", { name: "Закрепить вид" })).toBeInTheDocument();
});

test("a kind whose template the record does not meet keeps the current kind and says why", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  await userEvent.click(within(kind).getByRole("button", { name: "Изменить вид…" }));
  const dialog = await screen.findByRole("dialog", { name: "Изменить вид" });
  await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Вид" }), "parameter");
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("вид остался прежним");
  expect(alert).toHaveTextContent("values needed");
  expect(state.kind).toBe("fact");
});

test("a reader who is not the owner sees the kind but no actions or suggestions", async () => {
  state = { ...state, can_change: false };
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const kind = await section();
  expect(within(kind).getByText("Факт")).toBeInTheDocument();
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
  const option = within(dialog).getByRole("option", { name: "Заметка — Мысль" });
  await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Вид" }), option);
  await userEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(puts).toEqual([{ kind: "note", revision: 1 }]));
});
