import { screen } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { Result } from "./DialogueHistory";
import "./dialogue-i18n/CatalystTexts";

const step = (
  attempt: number,
  state: string,
  reason: string | null,
  client = "claude-code",
) => ({
  step: "dialectician",
  attempt_id: `0193b7c2-0000-7000-8000-00000000000${attempt}`,
  attempt,
  role: "dialectician",
  label: "Диалектик",
  state,
  result: state === "completed" ? { findings: [] } : null,
  reason,
  connection: {
    id: client === "claude-code" ? "signin" : "key",
    client,
    model: "m",
    effort: null,
  },
  observed_model: null,
  usage: { cost: 0, tokens: null, calls: 0 },
});

test("шаг выполнен через другое подключение: отказ первой попытки — тихая строка без совета", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e1",
    state: "completed",
    version: 5,
    proposal: null,
    steps: [
      step(1, "failed", "provider_limit"),
      step(2, "completed", null, "codex-api"),
    ],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findByText(/шаг выполнен через другое подключение/),
  ).toHaveClass("muted");
  expect(screen.queryByText(/Лимит Claude Code или Codex исчерпан/)).toBeNull();
});

test("после ожидания тот же Claude Code выполнил шаг: одна тихая строка «со второй попытки», не «другое подключение»", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e2",
    state: "completed",
    version: 7,
    proposal: null,
    steps: [
      step(1, "failed", "provider_limit"),
      step(2, "failed", "provider_limit"),
      step(3, "completed", null),
    ],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findAllByText(/шаг выполнен повторной попыткой/),
  ).toHaveLength(1);
  expect(screen.queryByText(/другое подключение/)).toBeNull();
});

test("пока открыт вопрос о ключе, строка отказа с советом не показывается", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e3",
    state: "waiting_user",
    version: 3,
    proposal: {
      id: "0193b7c2-0000-7000-8000-0000000000f1",
      step: "dialectician",
      switch: "provider_limit",
      clients: ["codex-api"],
      cost: 28,
    },
    steps: [step(1, "failed", "provider_limit")],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findByText(/Продолжить на ключе API или подождать/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/добавьте ключ API/)).toBeNull();
});

test("готовый шаг назван ролью словами, а не кодом", async () => {
  const done = { ...step(1, "completed", null), label: "dialectician" };
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e4",
    state: "completed",
    version: 2,
    proposal: null,
    steps: [done],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Готово · Диалектик",
  );
  expect(document.body.textContent).not.toMatch(/dialectician/);
});

test("задача остановлена после пяти отказов: одна строка на шаг, и без совета подключить уже выбранный ключ", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e5",
    state: "cancelled",
    version: 12,
    proposal: null,
    switch: "wait",
    steps: [1, 2, 3, 4, 5].map((n) => step(n, "failed", "provider_limit")),
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(await screen.findAllByText(/Лимит подписки исчерпан/)).toHaveLength(1);
  expect(document.body.textContent).not.toMatch(/ключ API/);
});

test("задача закрыта сроком: так и сказано", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e6",
    state: "failed",
    version: 9,
    proposal: null,
    ended: "job_deadline",
    steps: [],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findByText("Задача закрыта: прошли сутки. Запустите снова."),
  ).toBeInTheDocument();
});

test.each([
  ["subscription", "provider_limit", "Ждёт подписку"],
  ["retry", "provider_failed", "Повторит сам"],
  ["subscription", "runs_limit", "Ждёт новых запусков"],
  ["subscription", "provider_refused", "Ждёт входа в Claude Code или Codex"],
  ["subscription", "provider_failed", "Ждёт ответа Claude Code или Codex"],
] as const)(
  "состояние ожидания по причине: %s / %s",
  async (waiting, reason, text) => {
    const { stateText } = await import("./jobState");
    const t = (await import("i18next")).default.t;
    await renderWithApp(
      <p>{stateText(t, "waiting_budget", { waiting, switch: reason })}</p>,
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
    await renderWithApp(<p>{stateText(t, "waiting_budget", null)}</p>);
    expect(await screen.findByText("Ожидает бюджета")).toBeInTheDocument();
  },
);

test("ключ предлагали, но задачу остановили: строка отказа без совета подключить ключ", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e7",
    state: "cancelled",
    version: 6,
    proposal: null,
    switch: null,
    offered: true,
    steps: [step(1, "failed", "provider_limit")],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findByText(/Лимит подписки исчерпан/),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/ключ API/);
});

test("ключ подключён, но бюджет 0: сказано поднять бюджет, а не подключить ключ", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e8",
    state: "failed",
    version: 3,
    proposal: null,
    switch: null,
    offered: false,
    ended: "key_budget",
    steps: [step(1, "failed", "provider_limit")],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(
    <Result job={job as any} thread="t" refresh={() => {}} />,
  );
  expect(
    await screen.findByText(/На ключ API сегодня нет бюджета/),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/добавьте ключ API/);
});
