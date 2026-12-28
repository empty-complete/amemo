import { screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { changeLocale } from "../../app/i18n";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { LinkEvidence } from "./LinkEvidence";

const A = "atm:0193b000-0000-7000-8000-00000000aa01";
const B = "atm:0193b000-0000-7000-8000-00000000bb02";
const LINK = "0193b000-0000-7000-8000-0000000011aa";

const link = {
  id: LINK,
  rel: "answers",
  direction: "in",
  other: { ref: B, label: "Два слова на закладке" },
  note: null,
  confidence: null,
  agent: "model:amemo-link-review",
  created_at: "2026-12-04T03:35:00+00:00",
  review_class: "accepted",
} satisfies components["schemas"]["LinkView"];

const proposal = {
  proposal_id: "0193b000-0000-7000-8000-0000000033cc",
  rel: "answers",
  src: { ref: B, revision: 2, quote: "по ним нашёл нужный абзац", start: 30, end: 55 },
  dst: { ref: A, revision: 1, quote: "Как найти вечером место", start: 0, end: 23 },
  reason: "наблюдение отвечает на вопрос",
  rules_version: "2026-12-04",
  origin: "linker",
  parent_id: null,
  state: "published",
  pending_reason: null,
  link_id: LINK,
  proposer_model: "claude-opus-5-5",
  proposer_model_source: "observed",
  created_at: "2026-12-04T03:30:00+00:00",
  decided_at: "2026-12-04T03:35:00+00:00",
  reviews: [
    {
      verdict: "accept",
      reason: "результат закрывает вопрос",
      outcome: "applied",
      void_reason: null,
      reviewer_model: "claude-sonnet-5-5",
      reviewer_model_source: "observed",
      counter_id: null,
      link_id: LINK,
      created_at: "2026-12-04T03:33:00+00:00",
      finalized_at: "2026-12-04T03:35:00+00:00",
    },
  ],
};

const serve = (items: object[]) =>
  server.use(
    http.get("/api/v1/link-proposals", ({ request }) => {
      expect(new URL(request.url).searchParams.get("atom")).toBe(A);
      return HttpResponse.json({ items, total: items.length });
    }),
  );
const show = (changed: Partial<components["schemas"]["LinkView"]> = {}) =>
  renderWithApp(<LinkEvidence recordRef={A} link={{ ...link, ...changed }} />);

afterEach(async () => {
  await changeLocale("ru");
});

test("почему связаны: статус, цитаты обеих версий, основание, кто предложил и кто проверил", async () => {
  serve([proposal]);
  await show();
  const panel = await screen.findByRole("region", { name: "История связи с «Два слова на закладке»" });
  expect(within(panel).getByText(/Установлена: проверена другой моделью/)).toBeInTheDocument();
  expect(await within(panel).findByText("Как найти вечером место")).toBeInTheDocument();
  expect(within(panel).getByText("по ним нашёл нужный абзац")).toBeInTheDocument();
  expect(within(panel).getByText("Эта запись · версия 1")).toBeInTheDocument();
  expect(within(panel).getByText("Другая запись · версия 2")).toBeInTheDocument();
  expect(within(panel).getByText("наблюдение отвечает на вопрос")).toBeInTheDocument();
  expect(within(panel).getByText("claude-opus-5-5")).toBeInTheDocument();
  expect(within(panel).getByText("claude-sonnet-5-5")).toBeInTheDocument();
  expect(within(panel).getByText("принял")).toBeInTheDocument();
});

test("машинная связь без проверки показана как неизвестная, а не установленная; проверка той же моделью — своими словами", async () => {
  serve([]);
  await show({ review_class: "unknown" });
  expect(await screen.findByText(/Статус неизвестен/)).toBeInTheDocument();
  await show({ review_class: "reviewed" });
  expect(
    await screen.findByText("Установлена: Каталист проверил оба текста. Другая модель не проверяла."),
  ).toBeInTheDocument();
});

test("a link that was not made says why, and not that the owner removed it", async () => {
  const closed = (id: string, pending_reason: string) => ({
    ...proposal,
    proposal_id: id,
    state: "withdrawn",
    pending_reason,
    link_id: null,
    reviews: [],
  });
  serve([
    closed("cloud", "cloud_record"),
    closed("owner", "owner_withdrawn"),
    { ...closed("other", "external_link"), state: "pending" },
  ]);
  await show();
  const cloud = (await screen.findByText("Не установлена")).closest("li");
  expect(cloud).toHaveTextContent("Запись облачного кристалла: Каталист её не меняет.");
  expect(screen.getByText("Убрана владельцем").closest("li")).toHaveTextContent("вы её убрали");
  expect(screen.getByText("Ожидает").closest("li")).toHaveTextContent("уже есть связь другого приложения");
});

test("по-английски", async () => {
  await changeLocale("en");
  serve([proposal]);
  await show();
  expect(await screen.findByText(/Established: checked by another model/)).toBeInTheDocument();
  expect(await screen.findByText("This note · version 1")).toBeInTheDocument();
  expect(screen.getByText("accepted")).toBeInTheDocument();
});
