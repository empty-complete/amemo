import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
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
        alternative: "Мачту переносили.",
        limitations: "Нет паспорта.",
        action: "verify",
        evidence: [],
        unverified: false,
        primary_count: 3,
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

test("находка: утверждение и одна причина", async () => {
  await show(true);
  const claim = await screen.findByText("Две записи называют разную высоту мачты.");
  expect(claim).toHaveClass("cat-finding__claim");
  const lines = claim.parentElement?.querySelectorAll("p");
  expect(lines).toHaveLength(2);
  expect(lines?.[1]).toHaveTextContent("Нет паспорта.");
  expect(lines?.[1]).toHaveClass("muted");
});

test.each([
  [true, "Вторая модель не подтвердила"],
  [false, "Не подтверждено"],
] as const)("неподтверждённая находка: отдельная модель — %s", async (independent, reason) => {
  const value = report(independent);
  value.findings = value.findings.map((item) => ({ ...item, unverified: true }));
  server.use(http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(value)));
  await renderWithApp(<RevisionReport id={ID} owner="owner-unverified" />);
  expect(await screen.findByText(reason)).toHaveClass("muted");
  expect(screen.queryByText("Нет паспорта.")).toBeNull();
});

test("подробности проверки без способа и счётчиков", async () => {
  const user = userEvent.setup();
  await show(false);
  expect(await screen.findByRole("heading", { name: /^Проверка 21 декабря/ })).toBeVisible();
  expect(screen.getByRole("status").textContent).toBe("Прочитано 2\u00a0из\u00a02");
  const more = screen.getByRole("button", { name: "Подробнее" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  await user.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  const details = within(more.closest(".cat-more") as HTMLElement);
  expect(details.queryByText(/Модели читали/)).toBeNull();
  expect(details.queryByRole("definition")).toBeNull();
  expect(details.queryByText("полная проверка")).toBeNull();
  expect(details.getByText("Читается только начало записи или выбранный фрагмент.")).toBeInTheDocument();
});

test("ревизия остановилась: отчёт говорит почему", async () => {
  await show(true, "provider_limit");
  expect(await screen.findByText("Лимит модели кончился")).toBeInTheDocument();
});

test("отклонённая находка остаётся свёрнутой после перезагрузки", async () => {
  let declined = false;
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      return HttpResponse.json({ ...value, findings: value.findings.map((f) => ({ ...f, declined })) });
    }),
    http.post(`*/api/v1/catalyst/reports/${ID}/declined`, async ({ request }) => {
      const body = (await request.json()) as {
        topic: string;
        declined: boolean;
      };
      sent.push(body);
      declined = body.declined;
      return HttpResponse.json(body);
    }),
  );
  const first = await renderWithApp(<RevisionReport id={ID} owner="owner-decline" />);
  (await screen.findByRole("button", { name: "Скрыть" })).click();
  expect(await screen.findByRole("button", { name: "Показать скрытое" })).toBeInTheDocument();
  expect(sent).toEqual([{ topic: "t1", declined: true }]);
  first.unmount();
  await renderWithApp(<RevisionReport id={ID} owner="owner-decline-reload" />);
  expect(await screen.findByRole("button", { name: "Показать скрытое" })).toBeInTheDocument();
  expect(screen.queryByText("Две записи называют разную высоту мачты.")).toBeNull();
});

test("структурная находка: без пустых строк модели", async () => {
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      const item = {
        ...value.findings[0],
        kind: "duplicate",
        status: "structural",
        structural: true,
        limitations: "",
        alternative: "",
      };
      return HttpResponse.json({ ...value, findings: [item] });
    }),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-structural" />);
  expect(await screen.findByText("Дубль")).toBeInTheDocument();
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
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => {
      const value = report(true);
      return HttpResponse.json({ ...value, findings: [{ ...value.findings[0], evidence: [cite, cite] }] });
    }),
  );
  await renderWithApp(<RevisionReport id={ID} owner="owner-map" />);
  const link = await screen.findByRole("link", { name: "Показать на карте" });
  const url = new URL(link.getAttribute("href") ?? "", "http://x");
  expect(url.pathname).toBe("/");
  expect(url.searchParams.get("view")).toBe("map");
  expect(JSON.stringify(Object.fromEntries(url.searchParams))).toContain(`atm:${atom}`);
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

test("прошлое учтено один раз, причина пропуска без счётчика, цитата без версии", async () => {
  const value = report(true);
  // one page read anew together with its neighbour, which was itself taken from the earlier check
  value.coverage = { ...value.coverage, atoms: 3, model: 2, reused: 1, skipped: 1 };
  value.skip_reasons = { source_unavailable: 1, input_limit: 1 };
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
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () => HttpResponse.json(value)),
  );
  renderWithApp(<RevisionReport id={ID} owner="owner-counters" />);
  expect(await screen.findByText("Прочитано 2 из 3")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Подробнее" }));
  expect(screen.queryByText("Пропущено")).toBeNull();
  expect(screen.getByText("Источник не открылся")).toBeInTheDocument();
  expect(screen.getByText("Длинные записи пропущены")).toBeInTheDocument();
  expect(screen.queryByText(/Читается только начало/)).toBeNull();
  expect(screen.getByRole("link", { name: "Датчик влажности В-2" })).toBeInTheDocument();
  expect(screen.queryByText(/v1|\[0, 20\)/)).toBeNull();
});

test("проверка ждёт: одна фраза, одно действие после остановки — ни строки счёта, ни паузы", async () => {
  const waiting = {
    id: "0193b7c2-0000-7000-8000-0000000000d1",
    step: "analyst",
    switch: "provider_limit" as "provider_limit" | "provider_refused",
    clients: ["codex-api" as const],
    cost: 28,
    waiting: "subscription" as const,
    retry: Math.floor(Date.now() / 1000) - 60,
  };
  const value = report(true);
  const job = { ...value.job, state: "waiting_budget" as const, proposal: waiting };
  const sent: unknown[] = [];
  let given: Partial<typeof waiting> = {};
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () =>
      HttpResponse.json({
        ...value,
        state: "waiting_budget",
        waiting: "subscription",
        cause: "provider_limit",
        job: { ...job, proposal: { ...waiting, ...given } },
      }),
    ),
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(((await request.json()) as { action: string }).action);
      return HttpResponse.json({ id: job.id, state: "queued", version: 4 });
    }),
  );
  const names = () => {
    const ask = screen.getByRole("group", { name: "Как продолжить задачу" });
    return within(ask)
      .getAllByRole("button")
      .map((b) => b.textContent);
  };
  const first = await renderWithApp(<RevisionReport id={ID} owner="owner-waits" />);
  expect(await screen.findByText("Сейчас продолжится")).toBeInTheDocument();
  expect(names()).toEqual(["Остановить", "Продолжить"]);
  const paid = screen.getByRole("button", { name: "Продолжить" });
  expect(paid).toHaveAccessibleDescription(/до 0,28\s\$ за шаг/);
  expect(screen.queryByText(/Прочитано/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Подробнее" })).toBeNull();
  first.unmount();
  // без ключа API единственный способ — попробовать снова сейчас
  given = { clients: [] };
  const second = await renderWithApp(<RevisionReport id={ID} owner="owner-waits-free" />);
  await userEvent.click(await screen.findByRole("button", { name: "Продолжить" }));
  expect(names()).toEqual(["Остановить", "Продолжить"]);
  await waitFor(() => expect(sent).toEqual(["resume"]));
  second.unmount();
  given = { clients: [], switch: "provider_refused" };
  await renderWithApp(<RevisionReport id={ID} owner="owner-waits-signin" />);
  expect(await screen.findByRole("button", { name: "Войти" })).toBeVisible();
  expect(names()).toEqual(["Остановить", "Войти", "Продолжить"]);
});

// what a check says while it stands, and its buttons
const HOUR = Math.floor(Date.now() / 1000) + 3600;
const DAY = { id: ID, step: "analyst", switch: "key_budget", clients: [], cost: null, waiting: "budget" };
const ASK = { ...DAY, retry: HOUR, will_ask: true };
const LIMIT = { ...DAY, switch: "provider_limit", waiting: "subscription" };

async function heldReport(name: string, state: string, more: object) {
  const value = report(true);
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, () =>
      HttpResponse.json({ ...value, state, job: { ...value.job, state, ...more } }),
    ),
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      const { action } = (await request.json()) as { action: string };
      sent.push(action);
      const next = action === "cancel" ? "cancelled" : "queued";
      return HttpResponse.json({ id: value.job.id, state: next, version: 4 });
    }),
  );
  await renderWithApp(<RevisionReport id={ID} owner={`owner-${name}`} />);
  return sent;
}

test.each([
  ["ru", false, "Лимит модели кончился. Проверка продолжится в 14:45"],
  ["en", false, "Model limit used up. The check goes on at 14:45"],
  ["ru", true, "Лимит модели кончился. Каталист попробует снова в 14:45"],
  ["en", true, "Model limit used up. Catalyst will try again at 14:45"],
] as const)("лимит при проверке: %s, расчётная попытка — %s", async (lang, estimated, words) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 10));
  onTestFinished(async () => {
    vi.useRealTimers();
    await i18n.changeLanguage("ru");
  });
  await i18n.changeLanguage(lang);
  const retry = new Date(2026, 11, 22, 14, 45).getTime() / 1000;
  const proposal = { ...LIMIT, retry, ...(estimated ? { retry_estimated: true } : {}) };
  const sent = await heldReport("limit", "waiting_budget", { proposal });
  const name = lang === "ru" ? "Как продолжить задачу" : "How to continue the job";
  const ask = within(await screen.findByRole("group", { name }));
  expect(ask.getByText(words)).toBeVisible();
  const [stop, resume] = lang === "ru" ? ["Остановить", "Продолжить"] : ["Stop", "Continue"];
  expect(ask.getAllByRole("button").map((b) => b.textContent)).toEqual([stop, resume]);
  await userEvent.click(ask.getByRole("button", { name: estimated ? stop : resume }));
  await waitFor(() => expect(sent).toEqual([estimated ? "cancel" : "resume"]));
});

test.each<[string, string, object, string | RegExp, boolean]>([
  ["сумма ключа на сутки", "waiting_budget", { proposal: { ...DAY, retry: HOUR } }, /: сумма ключа/, true],
  ["она же, но ключ ещё не выбран", "waiting_budget", { proposal: ASK }, /^Спросит .+: сумма ключа/, false],
  ["она же без вопроса, от 0.1.0a19", "waiting_budget", {}, "Ожидает бюджета", true],
  // its steps are not shown, so the job itself says it
  ["ответ потерян", "waiting_user", { held: "unconfirmed_dispatch" }, /Оплата могла пройти/, false],
  // the service holds it and tries again by itself
  ["другие настройки", "paused", { held: "method_changed" }, /^Настройки изменились/, false],
  // the settings are back, and a key can be spent: only the press goes on
  ["прежние настройки", "paused", { held: "ready" }, "Настройки снова прежние. Продолжить проверку?", true],
])("проверка стоит, и видно почему: %s", async (name, state, more, words, goes) => {
  const sent = await heldReport(name, state, more);
  expect(await screen.findByText(words)).toBeVisible();
  const ask = screen.getByRole("group", { name: "Как продолжить задачу" });
  const names = within(ask).getAllByRole("button");
  expect(names.map((b) => b.textContent)).toEqual(goes ? ["Остановить", "Продолжить"] : ["Остановить"]);
  if (!goes) return;
  // the free sign-in is tried again before the key spends more
  await userEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  await waitFor(() => expect(sent).toEqual(["resume"]));
});

test("отчёт сравнивается с прошлым под «Подробнее»; удаление спрашивает", async () => {
  const user = userEvent.setup();
  // the earlier checks, and what became of the findings since each of them
  const since: Record<string, string[]> = {
    "0193b7c2-0000-7000-8000-0000000000a0": ["new", "persistent", "resolved", "changed"],
    "0193b7c2-0000-7000-8000-00000000009f": ["new", "persistent"],
    "0193b7c2-0000-7000-8000-00000000009e": ["new"],
  };
  const value = report(true);
  let deleted = false;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get(`*/api/v1/catalyst/reports/${ID}`, ({ request }) => {
      const against = new URL(request.url).searchParams.get("against");
      if (!against) return HttpResponse.json(value);
      const [found] = value.findings;
      const comparison = since[against]?.map((change) => ({
        topic: change,
        finding: { ...found, claim: `Находка ${change}` },
        change,
      }));
      return HttpResponse.json({ ...value, comparison });
    }),
    http.delete(`*/api/v1/catalyst/reports/${ID}`, () => {
      deleted = true;
      return HttpResponse.json({ deleted: true });
    }),
  );
  const gone = vi.fn();
  await renderWithApp(
    <RevisionReport
      id={ID}
      owner="owner-compare"
      others={Object.keys(since).map((id, i) => ({ id, created: `2026-12-${20 - i}T10:00:00Z` }))}
      onDeleted={gone}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Подробнее" }));
  await user.click(screen.getByRole("button", { name: /Сравнить с проверкой$/ }));
  await user.click(await screen.findByRole("option", { name: /^Сравнить с 20 дек/ }));
  // what is new or stayed stands above already: only what went or changed is told
  expect(await screen.findByText("Разрешение подтверждено · Находка resolved")).toBeInTheDocument();
  expect(screen.getByText("Изменилась · Находка changed")).toBeInTheDocument();
  const choice = screen.getByRole("button", { name: /Сравнить с проверкой$/ });
  expect(choice).toHaveTextContent("Сравнить с 20 дек");
  expect(screen.queryByText(/Находка (new|persistent)/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /Сравнить с проверкой$/ }));
  await user.click(await screen.findByRole("option", { name: /19 дек/ }));
  expect(await screen.findByText("Прежние находки без изменений")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Сравнить с проверкой$/ }));
  await user.click(await screen.findByRole("option", { name: /18 дек/ }));
  expect(await screen.findByText("Прежних находок нет")).toBeInTheDocument();
  const remove = () => screen.getByRole("button", { name: "Удалить проверку" });
  await user.click(remove());
  const cancel = screen.getByRole("button", { name: "Отмена" });
  expect(cancel.nextElementSibling).toBe(remove());
  expect(remove()).toHaveClass("button--danger");
  await user.click(cancel);
  await user.click(remove());
  expect(deleted).toBe(false);
  await user.click(remove());
  await waitFor(() => expect(gone).toHaveBeenCalled());
  expect(deleted).toBe(true);
});
