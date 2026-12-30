import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { problem } from "../../mocks/documents";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose } from "../../test/select";
import JobResult, { Result } from "./JobResult";
import "./dialogue-i18n/CatalystTexts";

const step = (attempt: number, state: string, reason: string | null, client = "claude-code") => ({
  step: "dialectician",
  attempt_id: `0193b7c2-0000-7000-8000-00000000000${attempt}`,
  attempt,
  role: "dialectician",
  label: "Оппонент",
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
  confirmed: true,
  alternative: "",
  limitations: "",
  action: "",
  evidence: [],
  unverified: false,
};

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
  expect(await screen.findByRole("button", { description: /^Продолжить сейчас за деньги/ })).toBeVisible();
  expect(screen.queryByText(/добавьте ключ API/)).toBeNull();
});

test("проверенный ответ без имён шагов и полей, у спорного вывода одна помета", async () => {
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
        result: {
          findings: [
            finding,
            { ...finding, claim: "Может быть", kind: "гипотеза", confirmed: false },
            { ...finding, claim: "Спорно", kind: "comparison", status: "disputed", confirmed: false },
          ],
        },
      },
    ],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Замеры утром точнее", { selector: "p" })).toBeVisible();
  expect(screen.getAllByText("Не подтверждено")).toHaveLength(2);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  expect(document.body.textContent).not.toMatch(/Готово|Оппонент|Рецензент|dialectician|reviewer/);
  expect(screen.getByRole("button", { name: "Спросить ещё раз" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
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
  const status = await screen.findByRole("status");
  expect(status).toHaveTextContent("Нет ответа");
  const retry = screen.getByRole("button", { name: "Повторить" });
  expect(retry).toHaveClass("button--outline");
  expect(status.parentElement).toContainElement(retry);
  await user.click(retry);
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
  expect(await screen.findAllByText(/Лимит Claude кончился/)).toHaveLength(1);
  expect(document.body.textContent).not.toMatch(/ключ API/);
});

test("после остановки на двух лимитах нет имени последней программы", async () => {
  const steps = ["claude-code", "codex"].map((client, i) => ({
    ...step(i + 1, "failed", "provider_limit", client),
    state: "failed" as const,
  }));
  const { job } = asked(JOB, "cancelled", steps);
  await renderWithApp(<Result job={job} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Лимит модели кончился")).toBeVisible();
});

test("проверить некому: ответ не проверен", async () => {
  const failed = step(1, "failed", "independence_unavailable");
  const { job } = asked(JOB, "partial", [{ ...failed, state: "failed" }]);
  await renderWithApp(<Result job={job} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Ответ не проверен: нужна вторая модель")).toBeVisible();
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
  ["subscription", "provider_limit", "Лимит модели кончился"],
  ["retry", "provider_failed", "Повторит сам"],
  ["subscription", "runs_limit", "Запуски за сутки кончились"],
  ["subscription", "provider_refused", "Ждёт входа в Claude Code или Codex"],
  ["subscription", "provider_failed", "Ждёт ответа Claude Code или Codex"],
  ["budget", "key_budget", "Ожидает бюджета"],
  [null, null, "Ожидает бюджета"],
] as const)("состояние ожидания по причине: %s / %s", async (waiting, reason, text) => {
  const { stateText } = await import("./jobState");
  const t = (await import("i18next")).default.t;
  await renderWithApp(<p>{stateText(t, "waiting_budget", { waiting, switch: reason })}</p>);
  expect(await screen.findByText(text)).toBeInTheDocument();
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
  expect(await screen.findByText(/Лимит Claude кончился/)).toBeInTheDocument();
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

function revert(reverted: string, atom: string, ok: boolean): components["schemas"]["RevertResult"] {
  const ref = "atm:" + atom;
  return {
    changeset_id: crypto.randomUUID(),
    reverted,
    retired: [],
    restored: ok ? [ref] : [],
    declined: [],
    skipped: ok ? [] : [{ ref, why: "changed_later" }],
    links: 0,
    undoable: ok,
  };
}

test.each(["back", "settled", "refused"])("отмена правки сохраняет ссылку, %s", async (how) => {
  const ok = how !== "refused";
  const write = {
    id: crypto.randomUUID(),
    fingerprint: "kept",
    finding: 0,
    mode: "edit" as const,
    atom: crypto.randomUUID(),
    changeset: crypto.randomUUID(),
    name: "Из разговора",
    gone: false,
  };
  const reviewed = { ...step(1, "completed", null), step: "reviewer", role: "reviewer" };
  const evidence = [{ atom: write.atom, field: "body", quote: "Слово", number: 2 }];
  const result = { findings: [{ ...FINDING, evidence, claim: "Первое\n\nВторое" }] };
  const job = {
    id: JOB,
    state: "completed",
    version: 3,
    proposal: null,
    steps: [{ ...reviewed, result }],
    writes: [write],
  };
  const response = { ...revert(write.changeset, write.atom, ok), undoable: how === "back" };
  server.use(http.post("/api/v1/changesets/:id/revert", () => HttpResponse.json(response)));
  const view = await renderWithApp(<Result job={job as Job} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Второе", { selector: "p" })).toBeVisible();
  for (const name of ["Копировать", "Спросить ещё раз", "Искать в сети"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Отменить" }));
  if (ok) {
    expect(await screen.findByRole("link", { name: "Отменено" })).toBeVisible();
    expect(screen.queryByText("Убрано")).toBeNull();
    if (how === "settled") {
      expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
      view.unmount();
      const next = { ...job, writes: [{ ...write, gone: true, changeset: undefined }] };
      await renderWithApp(<Result job={next as Job} thread="t" refresh={() => {}} />);
      expect(await screen.findByRole("link", { name: "Отменено" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
    } else {
      expect(screen.getByRole("button", { name: "Вернуть" })).toBeVisible();
    }
    expect(screen.getByRole("button", { name: "Записать" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Предложить правку" })).toBeVisible();
  } else {
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Запись уже изменена$/);
    expect(screen.getByRole("link", { name: "Записано в «Из разговора»" })).toBeVisible();
  }
});

test("после открытия разговора убранная запись возвращается по прежнему отпечатку", async () => {
  const write = {
    id: crypto.randomUUID(),
    fingerprint: "kept",
    finding: 0,
    mode: "create" as const,
    atom: crypto.randomUUID(),
    changeset: crypto.randomUUID(),
    name: "Из разговора",
    gone: true,
  };
  const reviewed = { ...step(1, "completed", null), step: "reviewer", role: "reviewer" };
  const result = { findings: [{ ...FINDING, claim: "Слово" }] };
  const job = {
    id: JOB,
    state: "completed",
    version: 3,
    proposal: null,
    steps: [{ ...reviewed, result }],
    writes: [write],
  };
  const sent: unknown[] = [];
  let refused = true;
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/confirm", async ({ request }) => {
      if (refused) return problem(409, "record_changed");
      sent.push(await request.json());
      const revision = crypto.randomUUID();
      return HttpResponse.json({ atom: write.atom, revision, changeset: write.changeset });
    }),
  );
  await renderWithApp(<Result job={job as Job} thread="t" refresh={() => {}} />);
  expect(await screen.findByText("Убрано")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Запись уже изменена$/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Вернуть" })).toHaveFocus());
  refused = false;
  await userEvent.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByRole("link", { name: "Записано в «Из разговора»" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Отменить" })).toBeVisible();
  expect(sent).toEqual([{ id: write.id, fingerprint: "kept", confirm: true }]);
});

test("один клик записывает по отпечатку, отмена не затирает более позднюю правку", async () => {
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
  const sent: unknown[] = [];
  const id = "0193b7c2-0000-7000-8000-00000000f001";
  const changeset = crypto.randomUUID();
  let stale = true;
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/proposal", async ({ request }) => {
      const body = (await request.json()) as { mode: string };
      sent.push(body);
      return HttpResponse.json({
        id,
        fingerprint: "checked",
        before: body.mode === "edit" ? source.quote : "",
        after: stale && body.mode === "create" ? "Другой текст" : finding.claim,
        destination: source.crystal,
        dependencies: ["atm:" + source.atom],
        destination_name: "От агентов",
      });
    }),
    http.post("/api/v1/catalyst/dialogue/:job/confirm", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ atom: JOB, revision: crypto.randomUUID(), changeset });
    }),
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      sent.push(params.id);
      return HttpResponse.json(revert(changeset, JOB, false));
    }),
  );
  await renderWithApp(<Result job={job as Job} thread="t" refresh={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Предложить правку" }));
  const edit = within(await screen.findByRole("region", { name: "Предложить правку" }));
  expect(sent).toHaveLength(1);
  await waitFor(() => expect(edit.getByRole("button", { name: "Подтвердить запись" })).toHaveFocus());
  await user.click(edit.getByRole("button", { name: "Отмена" }));
  expect(screen.getByRole("button", { name: "Предложить правку" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Записать" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Предложение изменилось");
  await waitFor(() => expect(screen.getByRole("button", { name: "Записать" })).toHaveFocus());
  expect(sent).toHaveLength(2);
  stale = false;
  await user.click(screen.getByRole("button", { name: "Записать" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Записано в «От агентов»");
  await waitFor(() => expect(screen.getByRole("button", { name: "Отменить" })).toHaveFocus());
  expect(sent).toEqual([
    { mode: "edit", finding: 0, source: 0, text: finding.claim },
    { mode: "create", finding: 0, source: 0, text: finding.claim },
    { mode: "create", finding: 0, source: 0, text: finding.claim },
    { id, fingerprint: "checked", confirm: true },
  ]);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Запись уже изменена/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Отменить" })).toHaveFocus());
  expect(sent.at(-1)).toBe(changeset);
  expect(screen.getByRole("link", { name: "Записано в «От агентов»" })).toBeVisible();
  expect(screen.getByText(finding.claim, { selector: "p" })).toBeVisible();
});

test("отказ прошлого нажатия уходит со следующим: источник не открылся, правка записана", async () => {
  const user = userEvent.setup();
  const source = (n: number, quote: string) => ({
    atom: `0193b7c2-0000-7000-8000-0000000000a${n}`,
    revision: `0193b7c2-0000-7000-8000-0000000000b${n}`,
    crystal: "0193b7c2-0000-7000-8000-0000000000c1",
    number: 1,
    field: "body",
    language: "ru",
    start: 0,
    end: quote.length,
    quote,
  });
  const evidence = [source(1, "Утром"), source(2, "Днём")];
  const finding = { ...FINDING, claim: "Замеры утром точнее", evidence };
  const reviewed = { ...step(2, "completed", null), step: "reviewer", role: "reviewer", label: "Рецензент" };
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000ea",
    state: "completed",
    version: 3,
    proposal: null,
    steps: [step(1, "completed", null), { ...reviewed, result: { findings: [finding] } }],
  };
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/proposal", async ({ request }) => {
      const { source: from } = (await request.json()) as { source: number };
      if (from) return problem(409, "selection_changed");
      return HttpResponse.json({
        id: "0193b7c2-0000-7000-8000-00000000f002",
        fingerprint: "checked",
        before: "Утром",
        after: finding.claim,
        destination: source(1, "").crystal,
        dependencies: [],
        destination_name: "Дом",
      });
    }),
    http.post("/api/v1/catalyst/dialogue/:job/confirm", () =>
      HttpResponse.json({ atom: JOB, revision: crypto.randomUUID(), changeset: crypto.randomUUID() }),
    ),
  );
  await renderWithApp(<Result job={job as unknown as Job} thread="t" refresh={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Предложить правку" }));
  await choose(user, "Источник", "Днём");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Выделенный текст изменился/);
  await user.click(screen.getByRole("button", { name: "Подтвердить запись" }));
  expect(await screen.findByText("Записано в «Дом»")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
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
  const pages = await screen.findByText(/Отчёт.pdf · Прочитано страниц/);
  expect(pages.textContent).toBe("Отчёт.pdf · Прочитано страниц: 12\u00a0из\u00a080");
  expect(screen.getByText("Записка.md · Страницы прочитаны не целиком")).toBeInTheDocument();
  expect(screen.getByText("Скан.pdf · В файле нет текста")).toBeInTheDocument();
  expect(screen.queryByText(/Полный\.txt/)).toBeNull();
  expect(screen.getByText("Сокращено записей: 2")).toBeInTheDocument();
  // an answer of one model is not saved: a button asks the two whose answer can be
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
  let body: unknown;
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/again", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ thread: JOB, id: JOB, state: "queued", version: 1 });
    }),
  );
  const check = screen.getByRole("button", { name: "Проверить и сохранить" });
  expect(check).toHaveClass("iconbtn");
  const file = screen.getByText(/^Скан.pdf/);
  expect(file.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await userEvent.setup().click(check);
  await waitFor(() => expect(body).toEqual({ client_key: expect.any(String), check: true }));
});

type Items = components["schemas"]["DialogueHistory"]["items"];
type Job = Items[number]["job"];

const FIRST = "0193b000-0000-7000-8000-0000000000c4";
const SECOND = "0193b000-0000-7000-8000-0000000000c5";
/** One question: its state and the steps that answered it. */
const asked = (id: string, state: Job["state"], steps: Job["steps"] = []): Items[number] => ({
  message: "О чём эта запись?",
  job: { id, version: 2, state, proposal: null, steps },
});
const answered = (name: string, role: string): Job["steps"][number] => ({
  step: name,
  role,
  attempt_id: "0193b000-0000-7000-8000-0000000000d2",
  attempt: 1,
  state: "completed",
  reason: null,
  connection: { id: "signin", client: "claude-code", model: "m", effort: null },
  observed_model: "m",
  usage: { cost: 0, tokens: null, calls: 1 },
  result: { findings: [{ ...FINDING, claim: "Мачту переставили" }] },
});
/** The jobs of a talk, one under another. */
const talk = (items: Items) =>
  renderWithApp(
    <>
      {items.map((item) => (
        <JobResult
          key={item.job.id}
          item={item}
          jobs={items}
          owner="base/person:ann"
          thread="t"
          refresh={() => {}}
          onEdit={() => {}}
        />
      ))}
    </>,
  );

test("запись изменилась после ответа: ответ остаётся, под ним одна строка", async () => {
  const steps = [answered("reviewer", "reviewer")];
  await talk([
    { ...asked(FIRST, "completed", steps), stale_atoms: ["0193b7c2-5e1a-7d40-9f2e-0000000000a1"] },
  ]);
  expect(await screen.findByText("Мачту переставили", { selector: "p" })).toBeInTheDocument();
  expect(screen.getByText("Источник изменился после этого ответа")).toBeInTheDocument();
});

test("повтор вопроса с пропавшим файлом объясняет отказ по-русски", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/again", () =>
      problem(404, "file_gone", { detail: "the file is not on this computer" }),
    ),
  );
  await talk([asked(FIRST, "completed")]);
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Файла нет на этом компьютере");
});

test("вопрос задан ещё раз ниже: «Повторить» есть только у последнего", async () => {
  await talk([asked(FIRST, "completed"), { ...asked(SECOND, "completed"), again: [FIRST] }]);
  expect(await screen.findAllByText("Нет ответа")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Повторить" })).toHaveLength(1);
});

const CHECK = { name: "Проверить и сохранить" };

test("те же слова о другой записи: «Проверить и сохранить» есть у обоих ответов", async () => {
  const one = [answered("answer", "catalyst")];
  await talk([asked(FIRST, "completed", one), asked(SECOND, "completed", one)]);
  expect(await screen.findAllByRole("button", CHECK)).toHaveLength(2);
});

test.each([
  ["идёт", "running", [], 0],
  ["остановлена", "cancelled", [], 1],
  ["остановлена до рецензента", "partial", [answered("dialectician", "dialectician")], 1],
  ["готова", "completed", [answered("reviewer", "reviewer")], 0],
] as const)("проверка ответа %s: кнопка возвращается, если её нет ниже", async (_, state, steps, n) => {
  await talk([
    asked(FIRST, "completed", [answered("answer", "catalyst")]),
    { ...asked(SECOND, state, [...steps]), again: [FIRST] },
  ]);
  expect((await screen.findAllByRole("article")).length).toBe(2);
  expect(screen.queryAllByRole("button", CHECK)).toHaveLength(n);
});

test("обзор литературы без ответа повторяется обзором: с его записями, словами и адресом", async () => {
  const sent: unknown[] = [];
  const research = {
    action: "literature_review" as const,
    words: "mast height",
    url: "https://example.org/a",
  };
  const job = { ...asked(FIRST, "completed").job, intent: "research" };
  server.use(
    http.get("*/api/v1/catalyst/research/browser", () =>
      HttpResponse.json({ enabled: true, allowed: [], denied: [], generation: 0, dynamic: false }),
    ),
    http.post("*/api/v1/catalyst/research/offers", async ({ request }) => {
      sent.push(await request.json());
      return new HttpResponse(null, { status: 503 });
    }),
  );
  await talk([{ message: "Как меняли высоту мачты?", research, job }]);
  const user = userEvent.setup();
  const retry = await screen.findByRole("button", { name: "Повторить" });
  expect(retry).toHaveClass("button--outline");
  await user.click(retry);
  const card = within(await screen.findByRole("region", { name: "Обзор литературы" }));
  // everything that will leave stands in sight, the address too
  expect(card.getByLabelText("Слова, которые уйдут в Europe PMC")).toHaveValue(research.words);
  expect(card.getByLabelText("Адрес страницы")).toBeVisible();
  await user.click(card.getByRole("button", { name: "Найти" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ ...research, topic: "Как меняли высоту мачты?", again: FIRST });
  expect(sent[0]).not.toHaveProperty("context");
});

test("отчёт сравнивают с другими проверками разговора; удалён — разговор читают заново", async () => {
  const report = "0193b7c2-0000-7000-8000-0000000000a1";
  const item = asked(FIRST, "completed");
  const before = asked(SECOND, "completed");
  const check = { ...item, job: { ...item.job, report } };
  const read = vi.fn();
  server.use(
    http.get(`*/api/v1/catalyst/reports/${report}`, () =>
      HttpResponse.json({
        id: report,
        created: "2026-12-21T10:00:00Z",
        finished: "2026-12-21T10:05:00Z",
        mode: "full",
        method: "local-review-1",
        state: "completed",
        independent: true,
        stopped: null,
        skip_reasons: {},
        coverage: {
          atoms: 0,
          structural: 0,
          model: 0,
          reused: 0,
          skipped: 0,
          pending: 0,
          uncertain: 0,
          completed_checks: 0,
        },
        findings: [],
        job: item.job,
      }),
    ),
    http.delete(`*/api/v1/catalyst/reports/${report}`, () => HttpResponse.json({ deleted: true })),
  );
  await renderWithApp(
    <JobResult
      item={check}
      jobs={[
        {
          ...before,
          created_at: "2026-12-20T10:00:00Z",
          job: { ...before.job, report: "0193b7c2-0000-7000-8000-0000000000a0" },
        },
        check,
      ]}
      owner="base/person:ann"
      thread="t"
      refresh={read}
      onEdit={() => {}}
    />,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Подробнее" }));
  expect(screen.getByRole("button", { name: /Сравнить с проверкой$/ })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить проверку" }));
  await user.click(screen.getByRole("button", { name: "Удалить проверку" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
});
