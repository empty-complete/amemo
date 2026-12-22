import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RevisionReport } from "./RevisionReport";
import "./dialogue-i18n/CatalystTexts";

const ID = "0193b7c2-0000-7000-8000-0000000000a1";

function report(
  independent: boolean,
  stopped: string | null = null,
): components["schemas"]["RevisionReport"] {
  return {
    id: ID,
    created: "2026-12-21T10:00:00Z",
    finished: "2026-12-21T10:05:00Z",
    mode: "full",
    state: "completed",
    independent,
    stopped,
    method: "m",
    skip_reasons: {},
    coverage: {
      atoms: 2,
      structural: 2,
      model: 2,
      reused: 0,
      skipped: 0,
      pending: 0,
      uncertain: 0,
      completed_checks: 2,
    },
    findings: [
      {
        topic: "t1",
        kind: "contradiction",
        claim: "Две записи называют разную высоту мачты.",
        status: "needs_context",
        alternative: "",
        limitations: "",
        action: "",
        evidence: [],
        unverified: false,
        primary_count: 0,
        edges: [],
        documents: [],
      },
    ],
    job: {
      id: "0193b7c2-0000-7000-8000-0000000000b2",
      state: "completed",
      version: 3,
      proposal: null,
      steps: [],
    },
  } as components["schemas"]["RevisionReport"];
}

async function show(independent: boolean, stopped: string | null = null) {
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(report(independent, stopped))),
  );
  return renderWithApp(<RevisionReport id={ID} owner={`owner-${independent}-${stopped}`} />);
}

test("находка: вид и состояние словами, без кодов", async () => {
  await show(true);
  expect(await screen.findByText(/Противоречие · нужен контекст/)).toBeInTheDocument();
  expect(screen.queryByText(/contradiction|needs_context/)).toBeNull();
});

test("рецензент на той же модели: отчёт не называет проверку независимой", async () => {
  await show(false);
  expect(await screen.findByText(/Рецензент на той же модели/)).toBeInTheDocument();
});

test("ревизия остановилась: отчёт говорит почему", async () => {
  await show(true, "provider_limit");
  expect(await screen.findByText(/Claude Code или Codex исчерпал лимит подписки/)).toBeInTheDocument();
});

test("новая редакция документа: находка просит проверить заново", async () => {
  const value = report(true);
  value.findings = value.findings.map((f) => ({ ...f, document_changed: true }));
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(value)),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-changed" />);
  expect(await screen.findByText(/Есть новая редакция документа/)).toBeInTheDocument();
});
