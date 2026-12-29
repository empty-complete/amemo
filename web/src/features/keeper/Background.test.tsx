// «Работа в фоне» and its «Журнал»: whether, when and what Catalyst does by himself, and what each run brought.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { catalyst, catalystPage, ownModel, rowOf, working } from "../../test/catalyst";
import { choose, selectTrigger } from "../../test/select";
import { type MaintenanceStatus, pollEvery, reasonBase } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";

const toggle = (name: string) => screen.findByRole("switch", { name });
const press = (name: string) => screen.findByRole("button", { name });

test("each switch and «Когда» send their own field; switched off, all of it is grey", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  const { go } = await catalystPage("background");
  for (const [name, on] of [
    ["Сравнивать с документами", true],
    ["Исправлять опечатки", true],
    ["Объединять явные повторы", false],
    ["Прибирать записи", true],
  ] as const) {
    const row = await toggle(name);
    await user.click(row);
    await waitFor(() => expect(row).toHaveAttribute("aria-checked", String(on)));
  }
  expect(rowOf(selectTrigger("Когда"))).toHaveTextContent("Работа идёт в тихую минуту, пока amemo открыт.");
  await choose(user, "Когда", "Раз в неделю");
  await user.click(await toggle("Работать в фоне"));
  await waitFor(() => expect(sent).toHaveLength(6));
  expect(sent.map(([, body]) => body)).toEqual([
    { catalyst_verifies: true },
    { allow_clarity: true },
    { auto_merge: false },
    { tidies: true },
    { when: "week" },
    { enabled: false },
  ]);
  for (const name of ["Сравнивать с документами", "Прибирать записи", "Вторая модель проверяет"])
    expect(await toggle(name)).toBeDisabled();
  await user.click(await press("Журнал"));
  expect(go).toHaveBeenCalledWith("background/log");
});

test("beside an own model it is chosen who works, and the own one goes on answering", async () => {
  const user = userEvent.setup();
  catalyst();
  const first = await catalystPage("background");
  await press("Запустить");
  expect(screen.queryByText("Кто работает")).toBeNull();
  first.unmount();

  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  working({ executors });
  const sent = catalyst({ model: ownModel() });
  server.use(
    http.put("/api/v1/chat/agents", () => {
      executors.linker.client = "codex";
    }),
  );
  await catalystPage("background");
  const row = rowOf(await screen.findByText("Кто работает"));
  expect(row).toHaveTextContent("Своя модель отвечает только на вопросы.");
  await waitFor(() => expect(selectTrigger("Кто работает")).toHaveTextContent("Claude"));
  await choose(user, "Кто работает", "OpenAI");
  const body = { slot: "linker", profile: "codex:gpt-6.2-sol", effort: null, background: true };
  await waitFor(() => expect(sent).toEqual([["PUT /chat/agents", body]]));
  expect(selectTrigger("Кто работает")).toHaveTextContent("OpenAI");
  expect((await api.GET("/chat/agents")).data?.agents[0]?.client).toBe("own");
});

test("the last run says when and what it brought, [Запустить] starts another one", async () => {
  const user = userEvent.setup();
  working();
  const sent = catalyst();
  await catalystPage("background");
  const last = rowOf(await screen.findByText("Последний раз"));
  await waitFor(() => expect(last).toHaveTextContent(/Вчера, 09:15\s*4 новые связи/));
  await user.click(await press("Запустить"));
  expect(await screen.findByText("Начинает работу")).toBeInTheDocument();
  expect(sent).toEqual([["POST /maintenance/run", null]]);
});

test("while he works the row says what he does, [Пауза] stops the run", async () => {
  const user = userEvent.setup();
  working({}, "running");
  const sent = catalyst();
  await catalystPage("background");
  expect(await screen.findByText("Ищет связи")).toBeInTheDocument();
  await user.click(await press("Пауза"));
  expect(await screen.findByText("На паузе")).toBeInTheDocument();
  expect(sent).toEqual([
    ["PUT /maintenance", { paused: true }],
    ["POST /maintenance/stop", null],
  ]);
});

test("the limit is near: the work waits, and [Запустить] asks before the rest of it goes", async () => {
  const user = userEvent.setup();
  const until = new Date(Date.now() + 10 * 86_400_000);
  working({ held: { reason: "week_full", until: until.toISOString() } });
  const sent = catalyst();
  await catalystPage("background");
  const day = until.toLocaleDateString("ru", { day: "numeric", month: "long" }).replace(/\s/g, " ");
  expect(await screen.findByText(`Ждёт до ${day}`)).toBeInTheDocument();
  await screen.findByText("осталось 67 %");
  await user.click(await press("Запустить"));
  const ask = within(await screen.findByRole("alertdialog", { name: "Потратить остаток лимита?" }));
  expect(ask.getByText(`До ${day} осталось 67 %. Ответам может не хватить.`)).toBeInTheDocument();
  expect(sent).toEqual([]);
  await user.click(ask.getByRole("button", { name: "Запустить" }));
  await waitFor(() => expect(sent).toEqual([["POST /maintenance/run", null]]));
});

test("signed in without an agent, the background row turns him on without starting a pass", async () => {
  const user = userEvent.setup();
  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  Object.assign(executors.linker, { client: "", available: false, reason: "agent_not_connected" });
  working({ executors });
  const sent = catalyst();
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: null } });
  await api.PUT("/catalyst/settings", { body: { enabled: false } });
  sent.length = 0;
  await catalystPage("background");
  const now = rowOf(await screen.findByText("Каталист выключен"));
  expect(now).toHaveTextContent("Сейчас");
  await user.click(within(now).getByRole("button", { name: "Включить" }));
  await waitFor(() => expect(screen.queryByText("Каталист выключен")).toBeNull());
  expect(sent).toEqual([
    ["PUT /chat/agents", { slot: "linker", profile: "claude-code:claude-opus-5-5", effort: null }],
    ["PUT /catalyst/settings", { enabled: true }],
  ]);
});

test("an own model needs no sign-in when the background worker has not been chosen", async () => {
  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  Object.assign(executors.linker, { client: "", available: false, reason: "agent_not_connected" });
  working({ executors });
  catalyst({ model: ownModel() });
  await catalystPage("background");
  await waitFor(() => expect(selectTrigger("Кто работает")).toHaveTextContent("Никто"));
  await screen.findByText("Последний раз");
  expect(screen.queryByText("Не подключён")).toBeNull();
  expect(screen.queryByRole("button", { name: "Войти" })).toBeNull();
});

test.each(["provider", "own"])("a missing worker is told without a run: %s", async (who) => {
  const user = userEvent.setup();
  const own = who === "own";
  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  Object.assign(executors.linker, { available: false, reason: "executor_missing" });
  working({ executors });
  const sent = catalyst(own ? { model: ownModel() } : undefined);
  if (own) await api.PUT("/catalyst/settings", { body: { enabled: false } });
  sent.length = 0;
  const { providers } = data(await api.GET("/chat/providers"));
  const missing = providers.map((p) =>
    p.id === "claude" ? { ...p, installed: false, account: { state: "missing", label: null } } : p,
  );
  server.use(http.get("/api/v1/chat/providers", () => HttpResponse.json({ providers: missing })));
  const { back } = await catalystPage("background");
  // This switch appears only once the list of programs is in.
  await toggle("Вторая модель проверяет");
  if (own) {
    // switched off by the person: that is said first
    expect(rowOf(await screen.findByText("Каталист выключен"))).toBeVisible();
    expect(screen.queryByText("Программа не установлена")).toBeNull();
    await user.click(await press("Включить"));
  }
  const why = await screen.findByText("Программа не установлена");
  expect(rowOf(why)).toHaveTextContent("Последний раз");
  expect(screen.queryByRole("button", { name: "Войти" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Запустить" })).toBeNull();
  if (own) {
    // the worker is chosen on this very page; the page above holds the own model that answers
    expect(selectTrigger("Кто работает")).toHaveTextContent("Claude");
    expect(within(rowOf(why)).queryByRole("button")).toBeNull();
    expect(sent).toEqual([["PUT /catalyst/settings", { enabled: true }]]);
  } else {
    await user.click(await press("Выбрать программу"));
    expect(back).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
  }
});

test("signed out: the row says so, and after [Войти] and the way back the run is as before", async () => {
  const user = userEvent.setup();
  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  executors.linker.reason = "auth_required";
  working({ executors });
  catalyst();
  await catalystPage("background");
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  await waitFor(() =>
    expect(rowOf(screen.getByText("Сейчас"))).toHaveTextContent("Claude Code вышел из аккаунта."),
  );
  await user.click(await press("Войти"));
  expect(await screen.findByText("claude /login")).toBeInTheDocument();
  // the program called itself signed in all the time: only the person who comes back has done it
  fireEvent.focus(window);
  expect(await screen.findByText("Последний раз")).toBeInTheDocument();
});

test("the second model: only one whose program says which model has worked", async () => {
  const user = userEvent.setup();
  working();
  const sent = catalyst();
  const first = await catalystPage("background");
  const grey = await toggle("Вторая модель проверяет");
  await waitFor(() =>
    expect(rowOf(grey)).toHaveTextContent("Обе модели должны быть из Claude Code или OpenAI с ключом API."),
  );
  expect(grey).toBeDisabled();
  first.unmount();

  const { providers } = data(await api.GET("/chat/providers"));
  const byKey = providers.map((p) => (p.id === "openai" ? { ...p, client: "codex-api" } : p));
  server.use(http.get("/api/v1/chat/providers", () => HttpResponse.json({ providers: byKey })));
  await catalystPage("background");
  const second = await toggle("Вторая модель проверяет");
  await waitFor(() => expect(second).toBeEnabled());
  expect(screen.queryByText("Кто проверяет")).toBeNull();
  await user.click(second);
  await screen.findByText("Кто проверяет");
  await choose(user, "Кто проверяет", "GPT-5.5 Codex");
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent).toEqual([
    ["PUT /maintenance", { independent_review: true }],
    ["PUT /chat/agents", { slot: "reviewer", profile: "codex-api:gpt-6.2-sol", effort: null }],
    ["PUT /chat/agents", { slot: "reviewer", profile: "codex-api:gpt-5.5-codex", effort: null }],
  ]);
});

test("the journal: a row for each run, and a run that changed something leads to what he did", async () => {
  const user = userEvent.setup();
  catalyst();
  const { router } = await catalystPage("background/log");
  const list = await screen.findByRole("list", { name: "Журнал" });
  expect(list.closest("[data-short]")).toBeInTheDocument();
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(5);
  expect(rows[0]).toHaveTextContent(/^4 новые связи.*Вчера, 09:15 · 3 мин · 84 тыс. токенов/);
  expect(rows[1]).toHaveTextContent(/^Исправлено 5 опечаток/);
  expect(rows[2]).toHaveTextContent(/^Нового не было.*ничего не потрачено/);
  expect(rows[3]).toHaveTextContent(/^Остановлено вами/);
  await waitFor(() =>
    expect(rows[4]).toHaveTextContent(/^Работа не началась.*Claude Code вышел из аккаунта/),
  );
  expect(within(rows[2] as HTMLElement).queryByRole("button")).toBeNull();
  await user.click(within(list).getByRole("button", { name: "4 новые связи" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/news"));
  expect(router.state.location.search).toEqual({ done: true });
});

test("no run yet: the page says so in one line", async () => {
  const items: components["schemas"]["MaintenancePass"][] = [];
  catalyst();
  server.use(http.get("*/api/v1/maintenance/passes", () => HttpResponse.json({ items })));
  await catalystPage("background/log");
  expect(await screen.findByText("Каталист ещё не работал в фоне")).toBeInTheDocument();
});

test("a run is asked about often, the words of a reason go by its base", () => {
  expect(pollEvery({ state: "running" } as MaintenanceStatus)).toBe(3_000);
  expect(pollEvery({ state: "idle" } as MaintenanceStatus)).toBe(60_000);
  expect(reasonBase("exit_3")).toBe("exit");
  expect(reasonBase("timeout:linker")).toBe("timeout");
});
