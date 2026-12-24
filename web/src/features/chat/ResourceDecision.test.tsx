import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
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
  Math.floor(
    new Date(2026, 11, parts[0], parts[1], parts[2] ?? 0).getTime() / 1000,
  ) + parts[3];

const question: NonNullable<Proposal> = {
  id: "0193b7c2-0000-7000-8000-0000000000d1",
  step: "dialectician",
  switch: "provider_limit",
  clients: ["codex-api"],
  cost: 28,
};

test("подписка упёрлась в лимит: один вопрос на задачу — ключ API или подождать, двумя отдельными кнопками", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"] })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText(
      "Лимит подписки исчерпан. Продолжить на ключе API или подождать?",
    ),
  ).toBeInTheDocument();
  const wait = screen.getByRole("button", { name: "Подождать" });
  const paid = screen.getByRole("button", { name: "На ключе API" });
  expect(wait).not.toBe(paid);
  expect(
    screen.getByRole("button", { name: "Остановить" }),
  ).toBeInTheDocument();
  // the connection by name and the dearest step left; no model, no step code, no number
  expect(
    screen.getByText(/^Ключ API OpenAI · до 0,28\s\$ за шаг$/),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(
    /0193b7c2|signin|gpt-|dialectician/,
  );
});

test.each([
  ["provider_refused", /Нет входа в Claude Code или Codex/],
  ["provider_failed", /Claude Code или Codex не отвечает\. Продолжить/],
  ["runs_limit", /Запусков Каталиста за сутки больше нет/],
] as const)("причина %s — свой короткий текст", async (reason, text) => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"], switch: reason })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подождать" })).toBeInTheDocument();
  if (reason === "provider_failed")
    expect(document.body.textContent).not.toMatch(/вош/);
});

test("ожидание подписки: время следующей попытки, ключ API и остановка", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 14, 30).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, clients: ["codex-api"], waiting: "subscription", retry },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Ждёт подписку, следующая попытка в 14:30"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "На ключе API" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Остановить" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("временный сбой повторяется сам: ключ API не предлагается", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 10, 5).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job(
        {
          ...question,
          switch: "provider_failed",
          clients: [],
          waiting: "retry",
          retry,
        },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(/повторю в 10:05/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "На ключе API" })).toBeNull();
});

test.each([
  [
    "завтра",
    at(23, 9, 0, 0),
    "Ждёт подписку, следующая попытка завтра в 09:00",
  ],
  [
    "дата",
    at(25, 9, 0, 0),
    "Ждёт подписку, следующая попытка 25 декабря в 09:00",
  ],
  ["уже прошло", at(22, 9, 30, 0), "Ждёт подписку, попытка вот-вот начнётся"],
] as const)(
  "время следующей попытки говорит день (%s) и никогда не стоит в прошлом",
  async (_, retry, text) => {
    await renderWithApp(
      <ResourceDecision
        job={job(
          { ...question, waiting: "subscription", retry },
          "waiting_budget",
        )}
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
        {
          ...question,
          waiting: "subscription",
          retry: at(25, 9, 0, 0),
          late: true,
        },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Лимит сбросится 25 декабря, позже срока задачи"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "На ключе API" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Остановить" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("свои запуски Каталиста кончились: заголовок про запуски, а не про подписку", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        {
          ...question,
          switch: "runs_limit",
          waiting: "subscription",
          retry: at(22, 14, 30, 0),
        },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Запуски за сутки кончились, проверка в 14:30"),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/подписк/);
});

test("независимой проверке остался только ключ: свой вопрос, без «Подождать»", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "independent_review" })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText(
      "Независимой проверке нужна другая модель. Сейчас это только Ключ API OpenAI.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "На ключе API" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("ключ уже выбран для задачи: ожидание не предлагает его снова", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, waiting: "subscription", retry: at(22, 14, 30, 0) },
        "waiting_budget",
        {
          switch: "paid",
        },
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Остановить" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "На ключе API" })).toBeNull();
  expect(document.body.textContent).not.toMatch(/центов/);
});

test("в списке настроек каждый блок говорит, какая это задача", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"] })}
      title="Сравнение · 22 дек., 09:12"
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByRole("group", { name: "Сравнение · 22 дек., 09:12" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Сравнение · 22 дек., 09:12")).toBeInTheDocument();
});

test("ждёт, потому что нет входа: текст говорит войти, а не «ждёт подписку»", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        {
          ...question,
          switch: "provider_refused",
          waiting: "subscription",
          retry: at(22, 14, 30, 0),
        },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Войдите в Claude Code или Codex, попытка в 14:30"),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/Ждёт подписку/);
});

test("после трёх сбоев ожидание говорит, что программа не отвечает", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(
        {
          ...question,
          switch: "provider_failed",
          waiting: "subscription",
          retry: at(22, 14, 30, 0),
        },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText(
      "Claude Code или Codex не отвечает, попытка в 14:30",
    ),
  ).toBeInTheDocument();
});

test("время на открытой странице идёт: прошедшее время сменяется на «вот-вот»", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(2026, 11, 22, 10, 0));
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, waiting: "subscription", retry: at(22, 10, 0, 30) },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(
    screen.getByText("Ждёт подписку, следующая попытка в 10:00"),
  ).toBeInTheDocument();
  await act(async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 10, 1));
    vi.advanceTimersByTime(21_000);
  });
  expect(
    screen.getByText("Ждёт подписку, попытка вот-вот начнётся"),
  ).toBeInTheDocument();
});

test("подключения изменились после ответа: вопрос задаётся снова, с ключом по имени", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, switch: "key_changed" }, "waiting_user", {
        switch: "ask",
      })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Подключения изменились. Продолжить на ключе API?"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "На ключе API" }),
  ).toBeInTheDocument();
  // nothing is left to wait for
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("задачу держит сервис: причина и только остановка", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(null, "paused", { held: "input_changed" })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText(
      "Подключения или источники изменились. Задача ждёт.",
    ),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Остановить",
  ]);
});

test("пауза, которую поставил человек, вопроса не показывает", async () => {
  const { container } = await renderWithApp(
    <ResourceDecision
      job={job(null, "paused", { held: null })}
      refresh={() => {}}
    />,
  );
  expect(container.querySelector(".resource-decision")).toBeNull();
});

test("вопрос без предложения, задачу держит сервис: причина и остановка", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job(null, "waiting_user", { held: "connection_required" })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText(/Нет модели. Подключите её/),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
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
      <ResourceDecision
        job={job(question, "waiting_user", { version })}
        refresh={() => {}}
      />
      <input aria-label="Сообщение" />
    </div>
  );
}

test("ответ с клавиатуры убрал задачу из списка: фокус на следующей задаче или заголовке, а не на странице", async () => {
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", () =>
      HttpResponse.json({
        id: "0193b7c2-0000-7000-8000-0000000000c1",
        state: "queued",
        version: 5,
      }),
    ),
  );
  await renderWithApp(<SettingsList />);
  (await screen.findByRole("button", { name: "На ключе API" })).focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      document.getElementById("jobs-heading"),
    ),
  );
});

test("неудачный ответ забыт: позже сменившаяся задача не забирает фокус из поля, где человек пишет", async () => {
  server.use(
    http.post(
      "*/api/v1/catalyst/jobs/:id/actions",
      () => new HttpResponse(null, { status: 503 }),
    ),
  );
  await renderWithApp(<ChatTurn />);
  (await screen.findByRole("button", { name: "На ключе API" })).focus();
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
    <ResourceDecision
      job={job(null, "queued", { session: false })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Начнётся, когда откроется приложение amemo."),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Остановить" }),
  ).toBeInTheDocument();
  view.unmount();
  await renderWithApp(
    <ResourceDecision
      job={job(null, "queued", { session: true })}
      refresh={() => {}}
    />,
  );
  expect(
    screen.queryByText("Начнётся, когда откроется приложение amemo."),
  ).toBeNull();
});
