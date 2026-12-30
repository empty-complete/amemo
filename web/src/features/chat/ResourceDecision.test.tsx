import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { settingsWindow } from "../settings/store";
import { ResourceDecision } from "./ResourceDecision";

// the page reads the time of the next try against the clock: the tests run at 10:00 on 22 December 2026
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 10, 0));
});
afterEach(async () => {
  vi.useRealTimers();
  await i18n.changeLanguage("ru");
});

type Proposal = components["schemas"]["CatalystJob"]["proposal"];

const job = (proposal: Proposal, state = "waiting_user", extra = {}) =>
  ({
    id: "0193b7c2-0000-7000-8000-0000000000c1",
    state,
    version: 4,
    steps: [],
    proposal,
    ...extra,
  }) as unknown as components["schemas"]["CatalystJob"];
const at = (...parts: [number, number, number, number]) =>
  Math.floor(new Date(2026, 11, parts[0], parts[1], parts[2] ?? 0).getTime() / 1000) + parts[3];

const question: NonNullable<Proposal> = {
  id: "0193b7c2-0000-7000-8000-0000000000d1",
  step: "dialectician",
  switch: "provider_limit",
  clients: ["codex-api"],
  cost: 28,
};

const PAY = { description: /^Продолжить сейчас за деньги/ };

test.each([
  ["Повторить", "resume"],
  ["Продолжить", "confirm"],
])("при лимите платная кнопка отдельно, только она разрешает оплату: %s", async (name, action) => {
  const sent: string[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(((await request.json()) as { action: string }).action);
      return HttpResponse.json({ id: job(null).id, state: "queued", version: 5 });
    }),
  );
  await renderWithApp(<ResourceDecision job={job(question)} refresh={() => {}} />);
  expect(await screen.findByText("Лимит модели кончился")).toBeInTheDocument();
  const buttons = screen.getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["Остановить", "Повторить", "Продолжить"]);
  for (const button of buttons) {
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("button--outline");
  }
  expect(document.body.textContent).not.toMatch(/0193b7c2|signin|gpt-|dialectician/);
  const price = screen.getByText(/^Продолжить сейчас за деньги, до 0,28\s\$ за шаг\?$/);
  const pay = screen.getByRole("button", PAY);
  expect(price.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sent).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(sent).toEqual([action]));
});

test.each([
  [{ total_cost: 56 }, /^Продолжить сейчас за деньги, до 0,56\s\$\?$/],
  [{ cost: null }, "Продолжить сейчас за деньги, если цена неизвестна?"],
] as const)("цена в вопросе, под ним «Остановить» и «Продолжить»: %j", async (more, text) => {
  const proposal = { ...question, switch: "independent_review" as const, ...more };
  await renderWithApp(<ResourceDecision job={job(proposal)} refresh={() => {}} />);
  expect(await screen.findByText(text)).toBeVisible();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить", "Продолжить"]);
  expect(screen.getByRole("button", PAY)).toHaveTextContent("Продолжить");
});

const refusedStep = (client: string, reason: string) => ({
  step: "dialectician",
  role: "dialectician",
  attempt_id: "0193b7c2-0000-7000-8000-0000000000a1",
  attempt: 1,
  state: "failed",
  reason,
  connection: { id: null, client, model: null, effort: null },
});

test("в разговоре предупреждение об оплате называет шаг без модели", async () => {
  const step = {
    ...refusedStep("codex-api", "unconfirmed_dispatch"),
    label: "Оппонент",
    connection: { client: "codex-api", model: "Sample-Model" },
  };
  await renderWithApp(
    <ResourceDecision job={job(null, "waiting_user", { steps: [step] })} refresh={() => {}} />,
  );
  expect(await screen.findByText(/Оплата могла пройти/)).toHaveTextContent("Оппонент");
  expect(document.body).not.toHaveTextContent("Sample-Model");
});

test.each([
  ["ru", {}, "Лимит Claude кончился, ответ в 14:45"],
  ["en", {}, "Claude limit used up, answer at 14:45"],
  ["ru", { retry_estimated: true }, "Лимит Claude кончился. Каталист попробует снова в 14:45"],
  ["en", { retry_estimated: true }, "Claude limit used up. Catalyst will try again at 14:45"],
] as const)("час ответа или новой попытки: %s %j", async (language, marks, words) => {
  await i18n.changeLanguage(language);
  const steps = [{ ...refusedStep("claude-code", "provider_limit"), step: "earlier" }];
  const proposal = { ...question, ...marks, waiting: "subscription" as const, retry: at(22, 14, 45, 0) };
  await renderWithApp(
    <ResourceDecision job={job(proposal, "waiting_budget", { steps })} refresh={() => {}} />,
  );
  expect(await screen.findByText(words)).toBeVisible();
  const stop = language === "ru" ? "Остановить" : "Stop";
  expect(screen.getByRole("button", { name: stop })).toBeEnabled();
});

test.each(["dialectician", "reviewer"])("час для двух лимитов не назван часом одного: %s", async (step) => {
  const steps = [
    refusedStep("claude-code", "provider_limit"),
    { ...refusedStep("codex", "provider_limit"), step, attempt: 2 },
  ];
  const proposal = { ...question, step, waiting: "subscription" as const, retry: at(22, 17, 0, 0) };
  await renderWithApp(
    <ResourceDecision job={job(proposal, "waiting_budget", { steps })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Лимит модели кончился, ответ в 17:00")).toBeVisible();
});

test("молчащая программа названа по имени из шага", async () => {
  const steps = [refusedStep("codex", "provider_failed")];
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "provider_failed" }, "waiting_user", { steps })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Codex не отвечает")).toBeInTheDocument();
});

// Everything the service can make a job wait for or ask, and what the card shows: the words, then the buttons
// in their order. S stops, L signs in, R retries, P approves the price. See also WAYS in
// tests/test_catalyst_connections.py for what stands in «Новое» and what wakes each.
const KEY = ["codex-api"] as const;
const NO = [] as const;
const FREE = "Claude Code или Codex";
const LIMIT = "Лимит модели кончился, ответ в 14:30";
const SILENT = `Продолжится в 14:30: ${FREE} не отвечает`;
const SIGN = `Повторит в 14:30: нужен вход в ${FREE}`;
const SPENT = "сумма ключа на сутки истрачена";
const BUDGET = "На ключ API сегодня нет бюджета. Поднять: «Каталист → Расходы».";
test.each([
  // it waits by itself, and the time is known
  ["provider_timeout", NO, { waiting: "retry" }, SILENT, "S"],
  ["provider_limit", KEY, { waiting: "subscription" }, LIMIT, "SP"],
  ["provider_limit", NO, { waiting: "subscription" }, LIMIT, "S"],
  ["runs_limit", KEY, { waiting: "subscription" }, "Продолжится в 14:30: запуски за сутки кончились", "SP"],
  ["amount_spent", KEY, { waiting: "subscription" }, "Продолжится в 14:30", "SP"],
  ["key_changed", KEY, { waiting: "subscription" }, "Продолжится в 14:30", "SP"],
  ["provider_refused", KEY, { waiting: "subscription" }, SIGN, "SLRP"],
  ["provider_refused", NO, { waiting: "subscription" }, SIGN, "SLR"],
  ["provider_failed", KEY, { waiting: "subscription" }, SILENT, "SP"],
  ["provider_failed", NO, { waiting: "subscription" }, SILENT, "S"],
  ["key_budget", NO, { waiting: "budget" }, `Продолжится в 14:30: ${SPENT}`, "S"],
  // nobody agreed to this key: at that time the job only asks
  ["key_budget", NO, { waiting: "budget", will_ask: true }, `Спросит в 14:30: ${SPENT}`, "S"],
  // left by 0.1.0a19: a sign-in later than its deadline, and a wait for the sum without a question
  ["provider_refused", NO, { waiting: "subscription", late: true }, SIGN, "SLR"],
  [null, NO, { waiting: "budget" }, "Ожидает бюджета", "S"],
  // it asks, and only an answer or a change moves it
  ["provider_refused", KEY, {}, `Нужен вход в ${FREE}`, "SLP"],
  ["provider_refused", NO, {}, `Нужен вход в ${FREE}`, "SL"],
  ["provider_timeout", KEY, {}, `${FREE} не отвечает`, "SRP"],
  ["provider_failed", NO, { manual: true }, `${FREE} не отвечает`, "SR"],
  ["provider_limit", KEY, { manual: true }, "Лимит модели кончился", "SRP"],
  ["provider_limit", NO, { manual: true }, "Лимит модели кончился", "SR"],
  ["provider_refused", KEY, { manual: true }, `Нужен вход в ${FREE}`, "SLRP"],
  ["provider_refused", NO, { manual: true }, `Нужен вход в ${FREE}`, "SLR"],
  ["provider_refused", KEY, { manual: true, signed_in: true }, "Сейчас продолжится", "SR"],
  ["amount_spent", KEY, { manual: true }, "Утверждённой суммы не хватит", "SRP"],
  ["key_changed", KEY, {}, "Подключения изменились", "SP"],
  ["independent_review", KEY, {}, "Ответ не проверен: нужна вторая модель", "SP"],
  ["independent_review", NO, { manual: true }, "Ответ не проверен: нужна вторая модель", "SR"],
  ["runs_limit", KEY, { manual: true }, "Запуски за сутки кончились", "SP"],
  ["runs_limit", NO, { manual: true }, "Запуски за сутки кончились", "S"],
  ["key_budget", NO, { manual: true }, BUDGET, "S"],
  // the answer of a paid step did not come: it is never sent again
  [null, NO, {}, "Оплата могла пройти", "S"],
] as const)("у ожидания всегда есть выход: %s %j %j", async (reason, clients, more, words, buttons) => {
  const waits = "waiting" in more;
  const proposal = reason && {
    ...question,
    switch: reason,
    clients: [...clients],
    ...more,
    ...(waits && { retry: at(22, 14, 30, 0) }),
  };
  const steps = reason || waits ? [] : [refusedStep("codex-api", "unconfirmed_dispatch")];
  await renderWithApp(
    <ResourceDecision
      job={job(proposal, waits ? "waiting_budget" : "waiting_user", { steps })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(words, { exact: !!reason || waits })).toBeVisible();
  const paid = buttons.includes("P");
  const names: Record<string, string> = {
    S: "Остановить",
    L: "Войти",
    R: paid ? "Повторить" : "Продолжить",
    P: "Продолжить",
  };
  const actions = screen.getAllByRole("button");
  expect(actions.map((b) => b.textContent)).toEqual([...buttons].map((letter) => names[letter]));
  expect(screen.queryByRole("button", PAY)).toBe(paid ? actions.at(-1) : null);
});

test("пока ждём подписку, отдельно видна причина нового предложения", async () => {
  const p = { ...question, switch: "amount_spent" as const, waiting: "subscription" as const };
  const steps = [refusedStep("claude-code", "provider_limit")];
  const waiting = job({ ...p, retry: at(22, 14, 30, 0) }, "waiting_budget", { steps });
  await renderWithApp(<ResourceDecision job={waiting} refresh={() => {}} />);
  expect(await screen.findByText("Лимит Claude кончился, ответ в 14:30")).toBeVisible();
  expect(screen.getByText("Утверждённой суммы не хватит")).toBeVisible();
  expect(screen.getByRole("button", PAY)).toBeVisible();
});

test.each([
  ["первый вопрос", {}],
  ["попытки кончились", { manual: true }],
] as const)("нет входа, %s: «Войти» открывает настройки Каталиста, а задача ждёт", async (_, more) => {
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(((await request.json()) as { action: string }).action);
      return HttpResponse.json({
        id: "0193b7c2-0000-7000-8000-0000000000c1",
        state: "waiting_budget",
        version: 5,
      });
    }),
  );
  server.use(http.get("*/api/v1/chat/providers", () => HttpResponse.json({ providers: [] })));
  const open = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "provider_refused", ...more }, "waiting_user", {
        steps: [refusedStep("claude-code", "provider_refused")],
      })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Нужен вход в Claude Code")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Войти" }));
  expect(open).toHaveBeenCalledWith("keeper");
  await waitFor(() => expect(sent).toEqual(["wait"]));
  open.mockRestore();
});

test.each([
  ["завтра", at(23, 9, 0, 0), "Лимит модели кончился, ответ завтра в 09:00"],
  ["дата", at(25, 9, 0, 0), "Лимит модели кончился, ответ 25 декабря в 09:00"],
  ["уже прошло", at(22, 9, 30, 0), "Сейчас продолжится"],
] as const)(
  "время следующей попытки говорит день (%s) и никогда не стоит в прошлом",
  async (_, retry, text) => {
    await renderWithApp(
      <ResourceDecision
        job={job({ ...question, waiting: "subscription", retry }, "waiting_budget")}
        refresh={() => {}}
      />,
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
  },
);

test("время вопроса о ключе прошло: задача сейчас спросит, а не продолжится", async () => {
  const p = { ...question, switch: "key_budget" as const, clients: [], waiting: "budget" as const };
  const asked = job({ ...p, retry: at(22, 9, 30, 0), will_ask: true }, "waiting_budget");
  await renderWithApp(<ResourceDecision job={asked} refresh={() => {}} />);
  expect(await screen.findByText("Сейчас спросит")).toBeVisible();
});

test.each([
  [at(25, 9, 0, 0), "Лимит модели кончился, вернётся 25 декабря в 09:00. Столько amemo не ждёт."],
  [undefined, "Лимит модели кончился. amemo не будет ждать, пока он вернётся."],
] as const)("amemo не ждёт лимита, остаются только ключ и остановка: %s", async (retry, text) => {
  const proposal = { ...question, waiting: "subscription" as const, retry, late: true };
  await renderWithApp(<ResourceDecision job={job(proposal, "waiting_budget")} refresh={() => {}} />);
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByRole("button", PAY)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  expect(screen.getAllByRole("button")).toHaveLength(2);
});

test.each([
  ["ru", 2027, "Лимит Claude кончился, вернётся 1 января в 09:00. Столько amemo не ждёт."],
  ["en", 2027, "Claude limit used up. It resets on January 1 at 09:00. amemo won’t wait that long."],
  ["en", 2028, "Claude limit used up. It resets on January 1, 2028 at 09:00. amemo won’t wait that long."],
] as const)("у ближайшего января год не нужен, у дальнего нужен: %s %i", async (language, year, text) => {
  await i18n.changeLanguage(language);
  const steps = [refusedStep("claude-code", "provider_limit")];
  const retry = new Date(year, 0, 1, 9).getTime() / 1000;
  const proposal = { ...question, waiting: "subscription" as const, retry, late: true };
  await renderWithApp(
    <ResourceDecision job={job(proposal, "waiting_budget", { steps })} refresh={() => {}} />,
  );
  expect(await screen.findByText(text)).toBeVisible();
});

test("ключ уже выбран для задачи: ожидание не предлагает его снова", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, waiting: "subscription", retry: at(22, 14, 30, 0) }, "waiting_budget", {
        switch: "paid",
      })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByRole("button", { name: "Остановить" })).toBeInTheDocument();
  expect(screen.queryByRole("button", PAY)).toBeNull();
});

test("в списке настроек каждый блок говорит, какая это задача", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"] })}
      title="Сравнение · 22 дек., 09:12"
      refresh={() => {}}
    />,
  );
  expect(await screen.findByRole("group", { name: "Сравнение · 22 дек., 09:12" })).toBeInTheDocument();
  expect(screen.getByText("Сравнение · 22 дек., 09:12")).toBeInTheDocument();
});

test("вход в программу подтверждает задача, даже если сама программа уже видит вход", async () => {
  const sent: string[] = [];
  server.use(
    // The shared providers fixture has an active Claude Code sign-in.
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(((await request.json()) as { action: string }).action);
      return HttpResponse.json({ id: job(null).id, state: "queued", version: 5 });
    }),
  );
  const proposal = {
    ...question,
    switch: "provider_refused" as const,
    signin_clients: ["claude-code"],
    waiting: "subscription" as const,
  };
  const page = await renderWithApp(
    <ResourceDecision job={job(proposal, "waiting_budget")} refresh={() => {}} />,
  );
  expect(await screen.findByText("Нужен вход в Claude Code")).toBeVisible();
  expect(screen.getByRole("button", { name: "Войти" })).toBeVisible();
  expect(screen.queryByText("Сейчас продолжится")).toBeNull();
  page.unmount();
  await renderWithApp(
    <ResourceDecision job={job({ ...proposal, signed_in: true }, "waiting_budget")} refresh={() => {}} />,
  );
  expect(await screen.findByText("Сейчас продолжится")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Продолжить" }));
  expect(screen.queryByText("Войти")).toBeNull();
  expect(screen.queryByRole("button", PAY)).toBeNull();
  await waitFor(() => expect(sent).toEqual(["resume"]));
});

test("время на открытой странице идёт: прошедшее время сменяется на «сейчас»", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(2026, 11, 22, 10, 0));
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, waiting: "subscription", retry: at(22, 10, 0, 30) }, "waiting_budget")}
      refresh={() => {}}
    />,
  );
  expect(screen.getByText("Лимит модели кончился, ответ в 10:00")).toBeInTheDocument();
  await act(async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 10, 1));
    vi.advanceTimersByTime(21_000);
  });
  expect(screen.getByText("Сейчас продолжится")).toBeInTheDocument();
});

// the service tries these again itself, each minute: a press could only be refused
test.each([
  ["selection_changed", "Записи изменились"],
  ["settings_changed", "Подключения изменились"],
  ["role_unavailable", "Этот помощник выключен или удалён"],
  ["file_input_limit", "Первые страницы не помещаются в запрос"],
])("задачу держит сервис: видны причина и остановка (%s)", async (held, why) => {
  await renderWithApp(<ResourceDecision job={job(null, "paused", { held })} refresh={() => {}} />);
  expect(await screen.findByText(why)).toBeVisible();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить"]);
});

test("записи менялись слишком часто: продолжить без предложения, отказ остаётся на карточке", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(await request.json());
      return problem(409, "selection_changed");
    }),
  );
  const held = "replan_limit";
  await renderWithApp(<ResourceDecision job={job(null, "paused", { held })} refresh={() => {}} />);
  expect(await screen.findByText("Записи изменились")).toBeVisible();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить", "Продолжить"]);
  await userEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Выделенный текст изменился/);
  expect(sent).toEqual([{ action: "resume", action_key: expect.any(String), expected_version: 4 }]);
});

test("пауза, которую поставил человек, вопроса не показывает", async () => {
  const { container } = await renderWithApp(
    <ResourceDecision job={job(null, "paused", { held: null })} refresh={() => {}} />,
  );
  expect(container.querySelector(".resource-decision")).toBeNull();
});

test("задаче не на чем идти: причина, подключение модели и остановка", async () => {
  await renderWithApp(
    <ResourceDecision job={job(null, "waiting_user", { held: "connection_required" })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Каталист не подключён")).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить", "Войти"]);
});

/** A Settings-like list: the answered job leaves it, as GET /catalyst/jobs drops it. */
function SettingsList() {
  const [jobs, setJobs] = useState([job(question)]);
  return (
    <section>
      <h3 id="jobs-heading">Задачи</h3>
      {jobs.map((j) => (
        <ResourceDecision
          key={j.id}
          job={j}
          refresh={() => setJobs([])}
          after={() => document.getElementById("jobs-heading")}
        />
      ))}
    </section>
  );
}

/** A chat turn with the message field; the job's version moves when the test says so. */
let nextVersion = () => {};
function ChatTurn() {
  const [version, setVersion] = useState(4);
  nextVersion = () => setVersion(5);
  return (
    <div>
      <ResourceDecision job={job(question, "waiting_user", { version })} refresh={() => {}} />
      <input aria-label="Сообщение" />
    </div>
  );
}

test("ответ с клавиатуры убрал задачу из списка: фокус на следующей задаче или заголовке, а не на странице", async () => {
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", () =>
      HttpResponse.json({ id: "0193b7c2-0000-7000-8000-0000000000c1", state: "queued", version: 5 }),
    ),
  );
  await renderWithApp(<SettingsList />);
  (await screen.findByRole("button", PAY)).focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById("jobs-heading")));
});

test("неудачный ответ забыт: позже сменившаяся задача не забирает фокус из поля, где человек пишет", async () => {
  server.use(http.post("*/api/v1/catalyst/jobs/:id/actions", () => new HttpResponse(null, { status: 503 })));
  await renderWithApp(<ChatTurn />);
  (await screen.findByRole("button", PAY)).focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  const field = screen.getByRole("textbox", { name: "Сообщение" });
  field.focus();
  act(() => nextVersion());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement).toBe(field);
});

test("задача в очереди без открытого приложения: простая фраза и «Остановить»; с приложением — ничего", async () => {
  const view = await renderWithApp(
    <ResourceDecision job={job(null, "queued", { session: false })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Начнётся, когда откроете приложение amemo.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  view.unmount();
  await renderWithApp(<ResourceDecision job={job(null, "queued", { session: true })} refresh={() => {}} />);
  expect(screen.queryByText("Начнётся, когда откроете приложение amemo.")).toBeNull();
});
