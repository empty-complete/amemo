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
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () =>
      HttpResponse.json(report(independent, stopped)),
    ),
  );
  return renderWithApp(
    <RevisionReport id={ID} owner={`owner-${independent}-${stopped}`} />,
  );
}

test("находка: вид и состояние словами, без кодов", async () => {
  await show(true);
  expect(
    await screen.findByText(/Противоречие · нужен контекст/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/contradiction|needs_context/)).toBeNull();
});

test("рецензент на той же модели: отчёт не называет проверку независимой", async () => {
  await show(false);
  expect(
    await screen.findByText(/Другая модель выводы не проверяла/),
  ).toBeInTheDocument();
});

test("ревизия остановилась: отчёт говорит почему", async () => {
  await show(true, "provider_limit");
  expect(
    await screen.findByText(/Лимит Claude Code или Codex исчерпан/),
  ).toBeInTheDocument();
});

test("отклонённая находка остаётся свёрнутой после перезагрузки", async () => {
  let declined = false;
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      return HttpResponse.json({
        ...value,
        findings: value.findings.map((f) => ({ ...f, declined })),
      });
    }),
    http.post(
      `*/api/v1/catalyst/reports/${ID}/declined`,
      async ({ request }) => {
        const body = (await request.json()) as {
          topic: string;
          declined: boolean;
        };
        sent.push(body);
        declined = body.declined;
        return HttpResponse.json(body);
      },
    ),
  );
  const first = await renderWithApp(
    <RevisionReport id={ID} owner="owner-decline" />,
  );
  (await screen.findByRole("button", { name: "Отклонить находку" })).click();
  expect(
    await screen.findByRole("button", { name: "Показать отклонённую находку" }),
  ).toBeInTheDocument();
  expect(sent).toEqual([{ topic: "t1", declined: true }]);
  first.unmount();
  await renderWithApp(<RevisionReport id={ID} owner="owner-decline-reload" />);
  expect(
    await screen.findByRole("button", { name: "Показать отклонённую находку" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Две записи называют разную высоту мачты."),
  ).toBeNull();
});

test("структурная находка: без пустых строк модели", async () => {
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      const item = {
        ...value.findings[0],
        kind: "duplicate",
        status: "structural",
        structural: true,
      };
      return HttpResponse.json({ ...value, findings: [item] });
    }),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-structural" />);
  expect(await screen.findByText(/Дубль · без модели/)).toBeInTheDocument();
  // no model looked for primary sources
  expect(screen.queryByText(/Проверенные первоисточники/)).toBeNull();
});

test("точный граф находки открывается на карте", async () => {
  const atom = "0193b7c2-0000-7000-8000-0000000000c3";
  const cite = {
    atom,
    crystal: "0193b7c2-0000-7000-8000-0000000000c4",
    number: 1,
    revision: "0193b7c2-0000-7000-8000-0000000000c5",
    field: "body" as const,
    language: "ru" as const,
    start: 0,
    end: 4,
    quote: "Мачта",
  };
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      return HttpResponse.json({
        ...value,
        findings: [{ ...value.findings[0], evidence: [cite, cite] }],
      });
    }),
  );
  await renderWithApp(<RevisionReport id={ID} owner="owner-map" />);
  const link = await screen.findByRole("link", { name: "Показать на карте" });
  const url = new URL(link.getAttribute("href") ?? "", "http://x");
  expect(url.pathname).toBe("/");
  expect(url.searchParams.get("view")).toBe("map");
  expect(JSON.stringify(Object.fromEntries(url.searchParams))).toContain(
    `atm:${atom}`,
  );
});

test("новая редакция документа: находка просит проверить заново", async () => {
  const value = report(true);
  value.findings = value.findings.map((f) => ({
    ...f,
    document_changed: true,
  }));
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(value)),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-changed" />);
  expect(
    await screen.findByText(/Есть новая редакция документа/),
  ).toBeInTheDocument();
});

test("счётчики: первые два всегда, нулевые не видны, остальные под «Подробнее»; цитата без версии и диапазона", async () => {
  const value = report(true);
  value.coverage = { ...value.coverage, model: 0, skipped: 3 };
  value.findings = value.findings.map((f) => ({
    ...f,
    evidence: [
      {
        atom: "0193b7c2-0000-7000-8000-0000000000c3",
        crystal: "0193b7c2-0000-7000-8000-0000000000c4",
        number: 1,
        revision: "0193b7c2-0000-7000-8000-0000000000c5",
        field: "body" as const,
        language: "ru" as const,
        start: 0,
        end: 20,
        quote: "Датчик влажности В-2",
      },
    ],
  }));
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, owner: true }),
    ),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(value)),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-counters" />);
  expect(await screen.findByText("Записей всего")).toBeVisible();
  expect(screen.getByText("Прочитано")).toBeVisible();
  // zero counters are not shown at all; a non-zero one waits under «Подробнее»
  expect(screen.queryByText("Осталось")).toBeNull();
  expect(screen.getByRole("button", { name: "Подробнее" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(
    screen.getByRole("link", { name: "Датчик влажности В-2" }),
  ).toBeInTheDocument();
  expect(screen.queryByText(/v1|\[0, 20\)/)).toBeNull();
});
