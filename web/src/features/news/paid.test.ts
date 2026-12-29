import { QueryClient } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import { needsMock } from "../../mocks/needs";
import { server } from "../../mocks/node";
import { dayText } from "../../ui/format";
import { settingsWindow } from "../settings/store";
import { decide } from "./actions";
import { describeNeed, type Need, outcome, values } from "./kinds";
import { Visit } from "./state";
import "./i18n/load";

function paid(reason?: string) {
  needsMock.show("paid");
  const row = needsMock.rows[0] as Need;
  if (reason) row.values = { ...row.values, reason };
  const visit = new Visit();
  const client = new QueryClient();
  const act = (action: "right" | "left" | "undo") =>
    decide(client, visit, row, action, new AbortController().signal);
  return { act, row, visit, id: values(row, "paid").id };
}

test("the price covers the job and older offers name a step", () => {
  const { row } = paid();
  const price = () => describeNeed(row, i18n.t, "ru").facts.at(-1)?.text;
  expect(price()).toMatch(/^до 0,80\s\$$/);
  row.values = { ...row.values, total_cost: null };
  expect(price()).toMatch(/^до 0,40\s\$ за шаг$/);
});

test.each([
  ["cancelled", false, "stopped"],
  ["completed", false, "finished"],
  ["partial", false, "finished"],
  ["partial", true, "stopped"],
] as const)("stop uses the receipt even without read access (%s, %s)", async (state, stopped, action) => {
  const { act, row, visit, id } = paid();
  let reads = 0;
  const sent: unknown[] = [];
  server.use(
    http.get("*/api/v1/catalyst/jobs/:id", () => {
      reads++;
      return problem(403, "scope_changed");
    }),
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      const body = (await request.json()) as { action: string };
      sent.push(body);
      if (body.action === "confirm") return HttpResponse.json({ id, state: "queued", version: 5 });
      return HttpResponse.json({ id, state, version: 10, stopped });
    }),
  );
  await act("right");
  await act("undo");
  expect(reads).toBe(0);
  expect(sent).toEqual([
    {
      action: "confirm",
      action_key: expect.any(String),
      expected_version: 4,
      proposal_id: values(row, "paid").proposal,
    },
    { action: "cancel", action_key: expect.any(String) },
  ]);
  expect(visit.answers[row.key]).toEqual({ action });
});

test.each([
  ["independent_review", "Проверка возможна только по ключу. Продолжить за деньги?"],
  ["amount_spent", "Утверждённой суммы не хватит. Продолжить за деньги?"],
  ["key_changed", "Ключ или цены изменились. Продолжить за деньги?"],
])("a paid question without a free option offers a stop (%s)", async (reason, question) => {
  const { act, row, visit, id } = paid(reason);
  const view = describeNeed(row, i18n.t, "ru");
  expect(view.question).toBe(question);
  expect(view.buttons.map((b) => b.label)).toEqual(["Остановить", "Продолжить"]);
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ id, state: "cancelled", version: 5 });
    }),
  );
  await act("left");
  expect(sent).toEqual([{ action: "cancel", action_key: expect.any(String) }]);
  expect(outcome(row, visit.answers[row.key]?.action ?? null, i18n.t, "ru")).toBe("Остановлено");
});

const BUDGET = "На ключ API сегодня нет бюджета. Поднять: «Каталист → Расходы».";
// Every question of a job that waits (WAYS in tests/test_catalyst_connections.py): the reason, the time of its
// own next try, a ready key; then the words and the buttons.
test.each<[string, number | null, boolean, string, string[]]>([
  ["provider_limit", 1, true, "Лимит кончился. Продолжить за деньги?", ["Подождать", "Продолжить"]],
  ["provider_limit", null, true, "Лимит кончился. Продолжить за деньги?", ["Подождать", "Продолжить"]],
  ["provider_limit", null, false, "Лимит кончился. Продолжить?", ["Остановить", "Продолжить"]],
  ["provider_failed", null, false, "Codex не отвечает. Продолжить?", ["Остановить", "Продолжить"]],
  ["provider_refused", null, true, "Нужен вход в Codex. Продолжить за деньги?", ["Войти", "Продолжить"]],
  ["provider_refused", null, false, "Нужен вход в Codex", ["Остановить", "Войти"]],
  ["runs_limit", 1, true, "Запуски за сутки кончились. Продолжить за деньги?", ["Подождать", "Продолжить"]],
  ["runs_limit", null, true, "Запуски за сутки кончились. Продолжить за деньги?", ["Остановить", "Продолжить"]],
  ["runs_limit", null, false, "Запуски за сутки кончились", ["Остановить"]],
  ["key_budget", null, false, BUDGET, ["Остановить"]],
  ["lost", null, false, "Ответ потерян, оплата могла пройти", ["Остановить"]],
  // held by the service, which tries it each minute
  ["replan_limit", null, false, "Записи изменились. Продолжить?", ["Остановить", "Продолжить"]],
  ["connection_required", null, false, "Каталист не подключён", ["Остановить", "Войти"]],
  ["method_changed", null, false, "Настройки изменились. Посмотрите новую оценку.", ["Остановить"]],
  ["ready", null, false, "Настройки снова прежние. Продолжить проверку?", ["Остановить", "Продолжить"]],
])("a job that waits has a way on in the news (%s, %s, %s)", (reason, retry, key, question, buttons) => {
  const { row } = paid(reason);
  row.who = { uid: null, name: null, agent: null, client: "Codex" };
  row.values = { ...row.values, retry, ...(key ? {} : { clients: [], cost: null, total_cost: null }) };
  const view = describeNeed(row, i18n.t, "ru");
  expect(view.question).toBe(question);
  expect(view.buttons.map((b) => b.label)).toEqual(buttons);
  expect(view.facts).toHaveLength(key ? 3 : 1);
});

test.each<[string, boolean, "left" | "right", string, string]>([
  ["provider_refused", true, "left", "wait", "Ждём вход"],
  ["provider_refused", false, "right", "wait", "Ждём вход"],
  ["provider_limit", false, "right", "resume", "Продолжается"],
  ["runs_limit", false, "left", "cancel", "Остановлено"],
  // it is held already: the service looks each minute whether a program is connected
  ["connection_required", false, "right", "", "Ждём вход"],
])("the answer reaches the job (%s, %s, %s)", async (reason, key, side, action, said) => {
  const { act, row, visit, id } = paid(reason);
  if (!key) row.values = { ...row.values, clients: [] };
  const open = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ id, state: action === "cancel" ? "cancelled" : "queued", version: 5 });
    }),
  );
  await act(side);
  expect(sent).toEqual(action ? [expect.objectContaining({ action })] : []);
  expect(outcome(row, visit.answers[row.key]?.action ?? null, i18n.t, "ru")).toBe(said);
  // the place to sign in opens by the press itself
  expect(open.mock.calls).toEqual(said === "Ждём вход" ? [["keeper"]] : []);
  open.mockRestore();
});

test("a job without words of its own is named by its kind", () => {
  const { row } = paid("lost");
  row.values = { ...row.values, text: null, intent: "deep_revision", clients: [] };
  expect(describeNeed(row, i18n.t, "ru").facts.map((f) => f.text)).toEqual(["Проверка"]);
});

async function waitForLimit(date?: Date, late = false) {
  const { act, row, visit, id } = paid();
  const proposal = {
    id: values(row, "paid").proposal,
    step: "dialectician",
    switch: "provider_limit",
    clients: ["codex-api"],
    cost: 28,
    waiting: "subscription",
    retry: date && date.getTime() / 1000,
    late,
  };
  const receipt = { id, state: "waiting_budget", version: 5 };
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", () => HttpResponse.json(receipt)),
    http.get("*/api/v1/catalyst/jobs/:id", () => HttpResponse.json({ ...receipt, steps: [], proposal })),
  );
  await act("left");
  return outcome(row, "left", i18n.t, "ru", visit.answers[row.key]?.wait);
}

test("waiting for a subscription shows the day only for a later date", async () => {
  const date = new Date();
  date.setHours(18, 40, 0, 0);
  expect(await waitForLimit(date)).toBe("Ждёт до 18:40");
  date.setDate(date.getDate() + 1);
  expect(await waitForLimit(date)).toBe(`Ждёт до ${dayText(date, "ru")}, 18:40`);
});

test("a limit beyond the deadline never promises another try", async () => {
  const date = new Date();
  date.setDate(date.getDate() + 3);
  date.setHours(18, 40, 0, 0);
  expect(await waitForLimit(date, true)).toBe(
    `Лимит вернётся ${dayText(date, "ru")}, 18:40, работа столько не ждёт`,
  );
  expect(await waitForLimit(undefined, true)).toBe("Лимит вернётся слишком поздно");
});
