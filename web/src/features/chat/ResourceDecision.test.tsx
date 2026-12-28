import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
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
afterEach(() => vi.useRealTimers());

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

test("лимит подписки: одна фраза и три кнопки — подождать, за деньги с ценой, остановить", async () => {
  await renderWithApp(
    <ResourceDecision job={job({ ...question, clients: ["codex-api"] })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Лимит подписки исчерпан")).toBeInTheDocument();
  // цена стоит в самой кнопке: нажатие, которое тратит деньги, называет сумму
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Подождать",
    expect.stringMatching(/^Продолжить за деньги, до 0,28\s\$ за шаг$/),
    "Остановить",
  ]);
  expect(document.body.textContent).not.toMatch(/0193b7c2|signin|gpt-|dialectician/);
});

test("цена всей оставшейся работы стоит в кнопке вместо цены шага", async () => {
  await renderWithApp(<ResourceDecision job={job({ ...question, total_cost: 56 })} refresh={() => {}} />);
  expect(await screen.findByRole("button", { name: /^Продолжить за деньги, до 0,56\s\$$/ })).toBeVisible();
});

test("цена шага неизвестна: так и сказано в кнопке", async () => {
  await renderWithApp(<ResourceDecision job={job({ ...question, cost: null })} refresh={() => {}} />);
  expect(
    await screen.findByRole("button", { name: "Продолжить за деньги, цена неизвестна" }),
  ).toBeInTheDocument();
});

const PAY = /^Продолжить за деньги/;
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
    label: "Диалектик",
    connection: { client: "codex-api", model: "Sample-Model" },
  };
  await renderWithApp(
    <ResourceDecision job={job(null, "waiting_user", { steps: [step] })} refresh={() => {}} />,
  );
  expect(await screen.findByText(/Оплата могла пройти/)).toHaveTextContent("Диалектик");
  expect(document.body).not.toHaveTextContent("Sample-Model");
});

test.each([
  ["provider_failed", "Codex не отвечает"],
  ["provider_timeout", "Codex не отвечает"],
  ["runs_limit", "Запуски на сегодня кончились"],
] as const)("причина %s — своя короткая фраза", async (reason, text) => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: reason }, "waiting_user", { steps: [refusedStep("codex", reason)] })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подождать" })).toBeInTheDocument();
});

test("нет входа: «Войти» открывает настройки Каталиста, а задача ждёт и больше не спрашивает", async () => {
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
  const open = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "provider_refused" }, "waiting_user", {
        steps: [refusedStep("claude-code", "provider_refused")],
      })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Нужен вход в Claude Code")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
  expect(screen.getByRole("button", { name: PAY })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Войти" }));
  expect(open).toHaveBeenCalledWith("keeper");
  await waitFor(() => expect(sent).toEqual(["wait"]));
  open.mockRestore();
});

test("ожидание подписки: время следующей попытки, ключ API и остановка", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 14, 30).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"], waiting: "subscription", retry }, "waiting_budget")}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Продолжится в 14:30: лимит исчерпан")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: PAY })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("временный сбой повторяется сам: ключ API не предлагается", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 10, 5).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, switch: "provider_failed", clients: [], waiting: "retry", retry },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Продолжится в 10:05: Claude Code или Codex не отвечает"),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: PAY })).toBeNull();
});

test.each([
  ["завтра", at(23, 9, 0, 0), "Продолжится завтра в 09:00: лимит исчерпан"],
  ["дата", at(25, 9, 0, 0), "Продолжится 25 декабря в 09:00: лимит исчерпан"],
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

test("лимит сбросится позже срока задачи: так и сказано, остаются только ключ и остановка", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, waiting: "subscription", retry: at(25, 9, 0, 0), late: true },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Лимит сбросится 25 декабря, позже срока задачи")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: PAY })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("свои запуски Каталиста кончились: заголовок про запуски, а не про подписку", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, switch: "runs_limit", waiting: "subscription", retry: at(22, 14, 30, 0) },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Продолжится в 14:30: запуски на сегодня кончились")).toBeInTheDocument();
});

test("независимой проверке остался только ключ: свой вопрос, без «Подождать»", async () => {
  await renderWithApp(
    <ResourceDecision job={job({ ...question, switch: "independent_review" })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Для независимой проверки нужна другая модель")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: PAY })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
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
  expect(screen.queryByRole("button", { name: PAY })).toBeNull();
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

test("ждёт, потому что нет входа: «Войти» и «Продолжить» после входа, а не время попытки", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, switch: "provider_refused", waiting: "subscription", retry: at(22, 14, 30, 0) },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Нужен вход в Claude Code или Codex")).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Войти",
    "Продолжить",
    expect.stringMatching(PAY),
    "Остановить",
  ]);
  expect(document.body.textContent).not.toMatch(/Продолжится/);
});

test("после трёх сбоев ожидание говорит, что программа не отвечает", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, switch: "provider_failed", waiting: "subscription", retry: at(22, 14, 30, 0) },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Продолжится в 14:30: Claude Code или Codex не отвечает"),
  ).toBeInTheDocument();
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
  expect(screen.getByText("Продолжится в 10:00: лимит исчерпан")).toBeInTheDocument();
  await act(async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 10, 1));
    vi.advanceTimersByTime(21_000);
  });
  expect(screen.getByText("Сейчас продолжится")).toBeInTheDocument();
});

test("подключения изменились после ответа: вопрос задаётся снова, ждать нечего", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "key_changed" }, "waiting_user", { switch: "ask" })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Подключения изменились")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: PAY })).toBeInTheDocument();
  // nothing is left to wait for
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test.each([
  ["selection_changed", "Записи изменились"],
  ["settings_changed", "Подключения изменились"],
])("задачу держит сервис: продолжить без предложения, отказ остаётся на карточке (%s)", async (held, why) => {
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      sent.push(await request.json());
      return problem(409, "selection_changed");
    }),
  );
  await renderWithApp(<ResourceDecision job={job(null, "paused", { held })} refresh={() => {}} />);
  expect(await screen.findByText(why)).toBeVisible();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить", "Продолжить"]);
  await userEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Выделенный текст изменился/);
  expect(sent).toEqual([{ action: "resume", action_key: expect.any(String), expected_version: 4 }]);
});

test("первые страницы перестали помещаться: видны причина и остановка", async () => {
  await renderWithApp(
    <ResourceDecision job={job(null, "queued", { held: "file_input_limit" })} refresh={() => {}} />,
  );
  expect(await screen.findByText("Первые страницы не помещаются в запрос")).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Остановить"]);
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
  expect(await screen.findByText("Нет подключения для задачи")).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Подключить модель",
    "Остановить",
  ]);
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
  (await screen.findByRole("button", { name: PAY })).focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById("jobs-heading")));
});

test("неудачный ответ забыт: позже сменившаяся задача не забирает фокус из поля, где человек пишет", async () => {
  server.use(http.post("*/api/v1/catalyst/jobs/:id/actions", () => new HttpResponse(null, { status: 503 })));
  await renderWithApp(<ChatTurn />);
  (await screen.findByRole("button", { name: PAY })).focus();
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
