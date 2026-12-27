import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Result } from "./DialogueHistory";
import "./dialogue-i18n/CatalystTexts";

const step = (attempt: number, state: string, reason: string | null, client = "claude-code") => ({
  step: "dialectician",
  attempt_id: `0193b7c2-0000-7000-8000-00000000000${attempt}`,
  attempt,
  role: "dialectician",
  label: "Диалектик",
  state,
  result: state === "completed" ? { findings: [] } : null,
  reason,
  connection: { id: client === "claude-code" ? "signin" : "key", client, model: "m", effort: null },
  observed_model: null,
  usage: { cost: 0, tokens: null, calls: 0 },
});

const JOB = "0193b7c2-0000-7000-8000-0000000000eb";
const FINDING = {
  kind: "hypothesis",
  status: "supported",
  alternative: "",
  limitations: "",
  action: "",
  evidence: [],
  unverified: false,
};

test("шаг выполнен через другое подключение: это сказано под «Подробнее», без совета", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e1",
    state: "completed",
    version: 5,
    proposal: null,
    steps: [step(1, "failed", "provider_limit"), step(2, "completed", null, "codex-api")],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  const note = await screen.findByText("Диалектик · шаг выполнен через другое подключение");
  expect(note.closest(".cat-more")).not.toBeNull();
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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findAllByText(/шаг выполнен повторной попыткой/)).toHaveLength(1);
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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByRole("button", { name: /^Продолжить за деньги/ })).toBeInTheDocument();
  expect(screen.queryByText(/добавьте ключ API/)).toBeNull();
});

test("над ответом нет строки «Готово»; кто работал, сказано под «Подробнее» словами, не кодом", async () => {
  const finding = { ...FINDING, claim: "Замеры утром точнее" };
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e4",
    state: "completed",
    version: 2,
    proposal: null,
    steps: [
      { ...step(1, "completed", null), label: "dialectician" },
      {
        ...step(2, "completed", null),
        step: "reviewer",
        role: "reviewer",
        label: "reviewer",
        result: { findings: [finding] },
      },
    ],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  // the folded actions keep the same words in the field of the future record
  expect(await screen.findByText("Замеры утром точнее", { selector: "p" })).toBeInTheDocument();
  expect(screen.queryByRole("status")).toBeNull();
  for (const name of ["Диалектик", "Рецензент"])
    expect(screen.getByText(name).closest(".cat-more")).not.toBeNull();
  expect(document.body.textContent).not.toMatch(/Готово|dialectician|reviewer/);
  // an answer is there: nothing to ask again
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
});

test("ответа нет: одна строка и «Повторить», которое задаёт тот же вопрос один раз", async () => {
  const user = userEvent.setup();
  const asked: { path: string; body: unknown }[] = [];
  let lost = true;
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/again", async ({ request }) => {
      asked.push({ path: new URL(request.url).pathname, body: await request.json() });
      if (lost) return HttpResponse.error();
      return HttpResponse.json({ thread: JOB, id: JOB, state: "queued", version: 1 });
    }),
  );
  const refresh = vi.fn();
  const job = {
    id: JOB,
    state: "completed",
    version: 2,
    proposal: null,
    steps: [step(1, "completed", null)],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={refresh} />);
  expect(await screen.findByRole("status")).toHaveTextContent("Ответа нет");
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  lost = false;
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  // a press after a lost answer names the same request: the service asks once
  expect(asked[0]).toEqual({
    path: `/api/v1/catalyst/dialogue/${JOB}/again`,
    body: { client_key: expect.any(String), check: false },
  });
  expect(asked[1]).toEqual(asked[0]);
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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Срок задачи вышел. Запустите снова.")).toBeInTheDocument();
});

test.each([
  ["subscription", "provider_limit", "Ждёт подписку"],
  ["retry", "provider_failed", "Повторит сам"],
  ["subscription", "runs_limit", "Ждёт новых запусков"],
  ["subscription", "provider_refused", "Ждёт входа в Claude Code или Codex"],
  ["subscription", "provider_failed", "Ждёт ответа Claude Code или Codex"],
] as const)("состояние ожидания по причине: %s / %s", async (waiting, reason, text) => {
  const { stateText } = await import("./jobState");
  const t = (await import("i18next")).default.t;
  await renderWithApp(<p>{stateText(t, "waiting_budget", { waiting, switch: reason })}</p>);
  expect(await screen.findByText(text)).toBeInTheDocument();
  await renderWithApp(<p>{stateText(t, "waiting_budget", null)}</p>);
  expect(await screen.findByText("Ожидает бюджета")).toBeInTheDocument();
});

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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText(/Лимит подписки исчерпан/)).toBeInTheDocument();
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
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText(/На ключ API сегодня нет бюджета/)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/добавьте ключ API/);
});

test("предложение называет кристалл, показывает связи по названиям с галочками и даёт выбрать вопрос", async () => {
  const user = userEvent.setup();
  const source = {
    atom: "0193b7c2-0000-7000-8000-0000000000a1",
    crystal: "0193b7c2-0000-7000-8000-0000000000c1",
    number: 2,
    field: "body",
    language: "ru",
    start: 0,
    end: 5,
    quote: "Утром",
  };
  const finding = {
    kind: "hypothesis",
    claim: "Замеры утром точнее",
    status: "supported",
    alternative: "",
    limitations: "",
    action: "",
    evidence: [source],
    unverified: false,
  };
  const reviewed = { ...step(2, "completed", null), step: "reviewer", role: "reviewer", label: "Рецензент" };
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e9",
    state: "completed",
    version: 3,
    proposal: null,
    steps: [step(1, "completed", null), { ...reviewed, result: { findings: [finding] } }],
  };
  const morning = "atm:0193b7c2-0000-7000-8000-0000000000a1";
  const evening = "atm:0193b7c2-0000-7000-8000-0000000000a2";
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/proposal", async ({ request }) => {
      const body = (await request.json()) as { links?: string[]; kind?: string };
      bodies.push(body);
      const kept = body.links ?? [morning, evening];
      return HttpResponse.json({
        id: `0193b7c2-0000-7000-8000-00000000f00${bodies.length}`,
        fingerprint: `fp${bodies.length}`,
        before: "",
        after: finding.claim,
        destination: "0193b7c2-0000-7000-8000-0000000000c2",
        destination_name: "От агентов",
        dependencies: kept,
        links: [
          { ref: morning, title: "Утренний замер", kept: kept.includes(morning) },
          { ref: evening, title: "Вечерний замер", kept: kept.includes(evening) },
        ],
        kinds: ["note", "question"],
        record_kind: body.kind ?? "note",
      });
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  await user.click(await screen.findByText("Действия с выводом"));
  await user.click(screen.getByRole("button", { name: "Новая запись" }));
  // only the name of the crystal, never its id
  expect(await screen.findByText(/От агентов/)).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("0000000000c2");
  const links = screen.getByRole("list", { name: "Связи" });
  expect(within(links).getByRole("checkbox", { name: "Утренний замер" })).toBeChecked();
  await user.click(within(links).getByRole("checkbox", { name: "Вечерний замер" }));
  await waitFor(() => expect(bodies.at(-1)).toMatchObject({ mode: "create", links: [morning] }));
  expect(await within(links).findByRole("checkbox", { name: "Вечерний замер" })).not.toBeChecked();
  // a note or a question: the offer is made again with the kept links
  await user.click(screen.getByRole("button", { name: /Вид записи/ }));
  await user.click(await screen.findByRole("option", { name: "Вопрос" }));
  await waitFor(() => expect(bodies.at(-1)).toMatchObject({ kind: "question", links: [morning] }));
});

test("ответ одной модели называет каждый файл, прочитанный не целиком или без текста, сокращённые записи и как сохранить", async () => {
  const finding = {
    kind: "hypothesis",
    claim: "Ветер района II",
    status: "supported",
    alternative: "",
    limitations: "",
    action: "",
    evidence: [],
    unverified: false,
  };
  const answer = {
    ...step(1, "completed", null),
    step: "answer",
    role: "catalyst",
    label: "Каталист",
    result: {
      findings: [finding],
      cut: 2,
      read: [
        { name: "Отчёт.pdf", pages: 12, total: 80, cut: false },
        { name: "Записка.md", pages: 1, total: 1, cut: true },
        { name: "Скан.pdf", pages: 0, total: 0, cut: false },
        { name: "Полный.txt", pages: 1, total: 1, cut: false },
      ],
    },
  };
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000ea",
    state: "completed",
    version: 2,
    proposal: null,
    steps: [answer],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Отчёт.pdf: Прочитано страниц: 12 из 80")).toBeInTheDocument();
  expect(screen.getByText("Записка.md: Страницы прочитаны не целиком")).toBeInTheDocument();
  expect(screen.getByText("Скан.pdf: В файле нет текста")).toBeInTheDocument();
  expect(screen.queryByText(/Полный\.txt/)).toBeNull();
  expect(screen.getByText("Сокращено записей: 2")).toBeInTheDocument();
  // an answer of one model is not saved: a button asks the two whose answer can be
  expect(screen.queryByText("Действия с выводом")).toBeNull();
  let body: unknown;
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/again", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ thread: JOB, id: JOB, state: "queued", version: 1 });
    }),
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Проверить и сохранить" }));
  await waitFor(() => expect(body).toEqual({ client_key: expect.any(String), check: true }));
});
