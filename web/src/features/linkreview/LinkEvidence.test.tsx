import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  renderWithApp(<LinkEvidence recordRef={A} name="Закладка" link={{ ...link, ...changed }} />);

afterEach(async () => {
  await changeLocale("ru");
});

test("причина, две цитаты под названиями и короткая дата", async () => {
  serve([{ ...proposal, reason: "Одна фраза. Ещё фраза." }]);
  await show();
  const panel = await screen.findByRole("region", { name: "История связи с «Два слова на закладке»" });
  expect(await within(panel).findByText("Одна фраза.")).toBeInTheDocument();
  expect(within(panel).getByText("Закладка").closest("figure")).toHaveTextContent(proposal.dst.quote);
  expect(within(panel).getByText(link.other.label).closest("figure")).toHaveTextContent(proposal.src.quote);
  expect(panel).toHaveTextContent(/Каталист · 4 дек/);
  expect(panel).not.toHaveTextContent(/claude|версия|2026/);
  const rest = within(panel).getByText("Ещё фраза.");
  expect(rest).not.toBeVisible();
  await userEvent.click(within(panel).getByText("Одна фраза."));
  expect(rest).toBeVisible();
});

test("сокращение, номер и строчная буква не обрывают причину", async () => {
  const full = "См. рис. А в п. 5.2. Ответ дан в тексте. см. приложение.";
  serve([{ ...proposal, reason: full }]);
  await show();
  expect(await screen.findByText(full)).toBeVisible();
});

test("не относим отклонённую подсказку к непроверенной связи", async () => {
  serve([{ ...proposal, state: "withdrawn", link_id: null }]);
  await show({ review_class: "unknown" });
  expect(await screen.findByText(/Не проверена/)).toBeInTheDocument();
  expect(screen.queryByText(proposal.reason)).toBeNull();
});

test("по-английски", async () => {
  await changeLocale("en");
  serve([proposal]);
  await show();
  expect(await screen.findByText(/Catalyst · 4 Dec/)).toBeInTheDocument();
  expect(await screen.findByText(proposal.src.quote)).toBeInTheDocument();
});
