import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { type MaintenanceStatus, pollEvery, reasonBase } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";
import { SettingsView } from "../settings/SettingsView";
import { KeeperSettings } from "./KeeperSettings";

const DIARY = "0193b000-0000-7000-8000-000000000201";

function serve() {
  const calls: { path: string; body: unknown }[] = [];
  const status = structuredClone(synthetic.off) as unknown as MaintenanceStatus;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("/api/v1/maintenance", () => HttpResponse.json(status)),
    http.put("/api/v1/maintenance", async ({ request }) => {
      const body = (await request.json()) as Partial<MaintenanceStatus>;
      calls.push({ path: "/maintenance", body });
      Object.assign(status, body);
      status.state = status.paused ? "paused" : status.enabled ? "idle" : "off";
      return HttpResponse.json(status);
    }),
    http.post("/api/v1/maintenance/stop", () => {
      calls.push({ path: "/maintenance/stop", body: null });
      return HttpResponse.json(status);
    }),
    http.post("/api/v1/maintenance/run", () => {
      calls.push({ path: "/maintenance/run", body: null });
      return HttpResponse.json(status, { status: 202 });
    }),
    http.put("/api/v1/chat/agents", async ({ request }) => {
      const body = await request.clone().json();
      calls.push({ path: "/chat/agents", body });
      return undefined; // the default chat handler answers
    }),
  );
  return { calls, status };
}

async function chooseProvider(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole("button", { name: /Провайдер/ }));
  await user.click(await screen.findByRole("option", { name }));
}

async function chooseModel(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(await screen.findByRole("button", { name: /Модель/ }));
  await user.click(await screen.findByRole("option", { name: new RegExp(label) }));
}

test("выбор провайдера: значки, один OpenAI вместо двух, неустановленного нет", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  await user.click(await screen.findByRole("button", { name: /Провайдер/ }));
  expect(screen.queryByRole("option", { name: "OpenCode" })).toBeNull(); // не установлен
  expect(screen.queryByRole("option", { name: /ChatGPT|OpenAI API/ })).toBeNull();
  const openai = await screen.findByRole("option", { name: "OpenAI" });
  expect(openai.querySelector(".provmark[data-provider='openai'] svg")).not.toBeNull();
  await user.click(openai);
  const trigger = screen.getByRole("button", { name: /Провайдер/ });
  expect(trigger).toHaveTextContent("OpenAI");
  expect(trigger.querySelector(".provmark[data-provider='openai']")).not.toBeNull();
});

test("список моделей: имя и точная версия в одной строке, у модели по умолчанию тихая пометка, без псевдонимов", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "Claude");
  await user.click(await screen.findByRole("button", { name: /Модель/ }));
  const opus = await screen.findByRole("option", { name: /Opus 5\.5/ });
  expect(opus).toHaveTextContent("claude-opus-5-5");
  expect(opus).toHaveTextContent("по умолчанию");
  expect(opus).not.toHaveTextContent("opus,");
  const fable = screen.getByRole("option", { name: /Fable 5\.2/ });
  expect(fable).toHaveTextContent("claude-fable-5-2");
  expect(fable).not.toHaveTextContent("по умолчанию");
  await user.click(fable);
  // сохраняется точный ID, и поле показывает его
  await waitFor(() =>
    expect(calls).toContainEqual({
      path: "/chat/agents",
      body: { slot: "linker", profile: "claude-code:claude-fable-5-2", effort: null },
    }),
  );
  expect(await screen.findByRole("button", { name: /Модель/ })).toHaveTextContent("claude-fable-5-2");
  expect(within(screen.getByRole("region", { name: "Модель" })).queryByRole("textbox")).toBeNull();
});

test("усилие: только уровни модели, по умолчанию клиента отмечено, выбор уходит вместе с моделью", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "OpenAI");
  await chooseModel(user, "GPT-6\\.2-Sol");
  // строка пересобирается, когда служба сохранила модель: поле берётся заново
  await waitFor(() => expect(selectTrigger("Усилие")).toBeEnabled());
  await user.click(selectTrigger("Усилие"));
  expect(await screen.findByRole("option", { name: "По умолчанию: Низкое" })).toBeInTheDocument();
  expect(
    [...document.querySelectorAll('[role="option"] [data-value]')].map((o) => o.getAttribute("data-value")),
  ).toEqual(["default", "low", "medium", "high", "xhigh", "max"]);
  const high = document.querySelector('[role="option"] [data-value="high"]')?.closest('[role="option"]');
  await user.click(high as HTMLElement);
  await waitFor(() =>
    expect(calls).toContainEqual({
      path: "/chat/agents",
      body: { slot: "linker", profile: "codex:gpt-6.2-sol", effort: "high" },
    }),
  );
  await waitFor(() => expect(selectTrigger("Усилие")).toHaveTextContent("Высокое"));
});

test("у модели без уровней усилия поля «Усилие» нет", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "Claude");
  await chooseModel(user, "Haiku 4\\.5");
  await screen.findByText("claude-haiku-4-5-20251001");
  expect(screen.queryByRole("button", { name: /Усилие$/ })).toBeNull();
});

test("список моделей не пришёл: причина словами amemo, без английской подробности службы", async () => {
  const user = userEvent.setup();
  serve();
  server.use(
    http.get("/api/v1/chat/providers/claude/models", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "models_unavailable",
          detail: "the provider answered 500",
        },
        { status: 503, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "Claude");
  expect(await screen.findByText("Провайдер не отдал список моделей.")).toBeInTheDocument();
});

test("список, который клиент не обновил, так и подписан", async () => {
  const user = userEvent.setup();
  serve();
  server.use(
    http.get("/api/v1/chat/providers/claude/models", () =>
      HttpResponse.json({
        provider: "claude",
        client: "claude-code",
        source: "fallback",
        stale: true,
        checked: "2026-12-14",
        models: [
          {
            id: "claude-opus-5-5",
            label: "Opus 5.5",
            exact: true,
            aliases: ["opus"],
            efforts: ["low", "high"],
            default_effort: null,
          },
        ],
      }),
    ),
  );
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "Claude");
  expect(await screen.findByText("Список от 14 декабря 2026 г. не обновлён.")).toBeInTheDocument();
});

test("провайдер: значок, имя, одна строка; аккаунты строками, вход программы первым, поля — только после «Добавить аккаунт»", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  const claude = await screen.findByRole("region", { name: "Claude" });
  expect(within(claude).getByText("Модели Anthropic через Claude Code.")).toBeInTheDocument();
  const [first] = within(within(claude).getByRole("list", { name: "Аккаунты Claude" })).getAllByRole(
    "listitem",
  ) as [HTMLElement];
  expect(first).toHaveTextContent("Вход Claude Code");
  // the address alone: no name of a plan that amemo cannot be sure of
  expect(within(first).getByText("owner@example.com")).toBeInTheDocument();
  expect(within(first).getByText("Активен")).toBeInTheDocument();
  // OpenAI: вход Codex, ключи добавляются в тот же раздел
  const openai = screen.getByRole("region", { name: "OpenAI" });
  expect(within(openai).getByText("Вход Codex")).toBeInTheDocument();
  expect(within(openai).getByRole("button", { name: "Добавить аккаунт" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /ChatGPT|OpenAI API/ })).toBeNull();
  // программа не установлена: одна строка, без аккаунтов и без кнопки
  const opencode = screen.getByRole("region", { name: "OpenCode" });
  expect(within(opencode).getByText("Не установлен")).toBeInTheDocument();
  expect(within(opencode).queryByRole("list")).toBeNull();
  expect(within(opencode).queryByRole("button")).toBeNull();
  // полей нет, пока их не попросили
  expect(screen.queryByLabelText("Ключ API")).toBeNull();
  await user.click(within(claude).getByRole("button", { name: "Добавить аккаунт" }));
  await user.type(within(claude).getByLabelText("Название"), "Рабочий");
  await user.type(within(claude).getByLabelText("Ключ API"), "sk-ant-test-key-1234");
  await user.click(within(claude).getByRole("button", { name: "Сохранить" }));
  const added = (await within(claude).findByText("Рабочий")).closest("li") as HTMLElement;
  expect(within(added).getByText("Ключ API …1234")).toBeInTheDocument();
  expect(within(added).getByText("Активен")).toBeInTheDocument();
  expect(within(claude).queryByLabelText("Ключ API")).toBeNull();
  expect(screen.queryByText(/sk-ant-test-key/)).toBeNull();
  // вход программы снова можно выбрать; удаление ключа возвращает его
  const again = within(claude).getByText("Вход Claude Code").closest("li") as HTMLElement;
  expect(within(again).getByRole("button", { name: "Выбрать" })).toBeInTheDocument();
  await user.click(within(claude).getByRole("button", { name: "Удалить аккаунт «Рабочий»" }));
  await waitFor(() => expect(within(claude).queryByText("Рабочий")).toBeNull());
  expect(within(claude).getByText("Активен")).toBeInTheDocument();
});

test("без входа строка так и говорит и даёт «Войти»: команда для терминала", async () => {
  const user = userEvent.setup();
  serve();
  server.use(
    http.get("/api/v1/chat/providers", () =>
      HttpResponse.json({
        providers: [
          {
            id: "claude",
            name: "Claude",
            client: "claude-code",
            installed: true,
            account: { state: "signed_out", label: null },
            accounts: [{ id: "system", kind: "system", label: null, hint: null, active: true }],
            api_keys: true,
            login: "claude /login",
          },
        ],
      }),
    ),
  );
  await renderWithApp(<KeeperSettings />);
  const claude = await screen.findByRole("region", { name: "Claude" });
  expect(within(claude).getByText("Вход не выполнен")).toBeInTheDocument();
  expect(within(claude).queryByText("Активен")).toBeNull();
  await user.click(within(claude).getByRole("button", { name: "Войти" }));
  expect(await within(claude).findByText("claude /login")).toBeInTheDocument();
});

test("«Каталист записывает свои заметки» включено по умолчанию и выключается переключателем", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const writes = await screen.findByRole("switch", { name: "Каталист записывает свои заметки" });
  expect(writes).toBeChecked();
  await user.click(writes);
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { keeper_writes: false } }));
});

test("«Каталист объединяет явные дубликаты» включается переключателем", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const merges = await screen.findByRole("switch", { name: "Каталист объединяет явные дубликаты" });
  expect(merges).not.toBeChecked();
  await user.click(merges);
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { auto_merge: true } }));
});

test("«Прибирать записи» выключено, включается переключателем; без модели его нет", async () => {
  const user = userEvent.setup();
  const { calls, status } = serve();
  const { unmount } = await renderWithApp(<KeeperSettings />);
  const tidies = await screen.findByRole("switch", { name: "Прибирать записи" });
  expect(tidies).not.toBeChecked();
  await user.click(tidies);
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { tidies: true } }));
  unmount();
  status.executors.linker.available = false;
  await renderWithApp(<KeeperSettings />);
  expect(await screen.findByRole("switch", { name: "Исправлять опечатки" })).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: "Прибирать записи" })).toBeNull();
});

test("проверка другой моделью выключена по умолчанию; включение открывает выбор второй модели", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const toggle = await screen.findByRole("switch", { name: "Проверять другой моделью" });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByRole("button", { name: /Провайдер проверки/ })).toBeNull();
  await user.click(toggle);
  await waitFor(() =>
    expect(calls).toContainEqual({ path: "/maintenance", body: { independent_review: true } }),
  );
});

test("заголовки разделов, «Обновить аккаунты» — кнопка-значок с подсказкой", async () => {
  serve();
  await renderWithApp(<KeeperSettings />);
  expect(await screen.findByRole("heading", { name: "Модель" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Проверка" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Аккаунты" })).toBeInTheDocument();
  expect(await screen.findByText("Работать в фоне")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Обновить аккаунты" }).querySelector("svg")).not.toBeNull();
});

test("фоновая работа, пауза и опечатки — переключатели в той же вкладке", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  await user.click(await screen.findByRole("switch", { name: "Фоновая работа" }));
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { enabled: true } }));
  expect(await screen.findByText("Ждёт следующего прохода")).toBeInTheDocument();
  await user.click(screen.getByRole("switch", { name: "Пауза" }));
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { paused: true } }));
  await screen.findByText("На паузе");
  expect(screen.getByText("Последний раз").closest(".settings__row")).toHaveTextContent("На паузе");
  const run = screen.getByRole("button", { name: "Запустить" });
  await waitFor(() => expect(run).toBeEnabled());
  await user.click(run);
  await waitFor(() =>
    expect(calls.slice(-4)).toEqual([
      { path: "/maintenance", body: { paused: true } },
      { path: "/maintenance/stop", body: null },
      { path: "/maintenance", body: { paused: false } },
      { path: "/maintenance/run", body: null },
    ]),
  );
  expect(screen.getByRole("switch", { name: "Исправлять опечатки" })).not.toBeChecked();
  expect(screen.queryByText(/Cowork|облачн/)).toBeNull();
});

test("в настройках один раздел «Каталист», раздела «Фоновое связывание» нет", async () => {
  serve();
  await renderWithApp(<SettingsView initial="keeper" />);
  expect(await screen.findByRole("heading", { name: "Каталист", level: 2 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Фоновое связывание" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Каталист" })).toHaveLength(1);
  // the switch of the limits in the status bar is about Catalyst's providers: it is here
  expect(screen.getByRole("switch", { name: "Расход лимитов в строке состояния" })).toBeInTheDocument();
  // the specialists are a page behind their row
  const empty = { generation: 0, head: null, style: "scholar", language: "system" };
  const team = { ...empty, roles: [], styles: [], choices: [], history: [] };
  server.use(http.get("*/api/v1/catalyst/team", () => HttpResponse.json(team)));
  await userEvent.setup().click(await screen.findByRole("button", { name: "Команда" }));
  expect(await screen.findByRole("heading", { name: "Команда", level: 2 })).toBeInTheDocument();
  expect(await screen.findByRole("tab", { name: "Специалисты" })).toBeInTheDocument();
});

test("опрос чаще во время прохода, подпись причины — по основе кода", () => {
  expect(pollEvery({ state: "running" } as MaintenanceStatus)).toBe(3_000);
  expect(pollEvery({ state: "idle" } as MaintenanceStatus)).toBe(60_000);
  expect(reasonBase("exit_3")).toBe("exit");
  expect(reasonBase("timeout:linker")).toBe("timeout");
});

test("модель, которую служба не смогла запустить, остаётся выбранной: рядом причина, ответ программы и «Повторить»", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  let tries = 0;
  server.use(
    http.put("/api/v1/chat/agents", () => {
      tries += 1;
      if (tries > 1) return undefined; // второй раз отвечает обычный обработчик: модель подключена
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "agent_signed_out",
          detail: "Claude Code is not signed in on the computer where amemo runs.",
          client_output: "Not logged in · Please run /login",
          exit_code: 1,
        },
        { status: 503, headers: { "Content-Type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<KeeperSettings />);
  await chooseProvider(user, "Claude");
  await chooseModel(user, "Opus 5\\.5");
  const alert = await screen.findByText(/Модель «Opus 5\.5» не запустилась/);
  const box = alert.closest("[role='alert']") as HTMLElement;
  // выбор не сброшен к «Выберите модель»
  expect(screen.getByRole("button", { name: /Модель/ })).toHaveTextContent("claude-opus-5-5");
  expect(box).toHaveTextContent("Программа не вошла в аккаунт. Войдите на этом компьютере");
  expect(box).toHaveTextContent("не в WSL");
  expect(within(box).getByText("Not logged in · Please run /login")).toBeInTheDocument();
  expect(box).toHaveTextContent("код выхода 1");
  await user.click(within(box).getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(screen.queryByText(/не запустилась/)).toBeNull());
  expect(calls.filter((c) => c.path === "/chat/agents")).toHaveLength(1); // первый ответ дал тестовый обработчик
  expect(tries).toBe(2);
});

test("строка Claude говорит, что ключ из настроек Claude Code не используется", async () => {
  serve();
  server.use(
    http.get("/api/v1/chat/providers", () =>
      HttpResponse.json({
        providers: [
          {
            id: "claude",
            name: "Claude",
            client: "claude-code",
            installed: true,
            account: { state: "signed_out", label: null, note: "settings_key" },
            accounts: [{ id: "system", kind: "system", label: null, hint: null, active: true }],
            api_keys: true,
            login: "claude /login",
          },
        ],
      }),
    ),
  );
  await renderWithApp(<KeeperSettings />);
  const claude = await screen.findByRole("region", { name: "Claude" });
  expect(
    within(claude).getByText("Ключ из настроек Claude Code не используется. Войдите в Claude Code."),
  ).toBeInTheDocument();
});

test("без поля catalyst_verifies (служба старее) переключатель проверки выключен, как в спецификации", async () => {
  serve();
  const older = structuredClone(synthetic.off) as Record<string, unknown>;
  delete older.catalyst_verifies;
  server.use(http.get("/api/v1/maintenance", () => HttpResponse.json(older)));
  await renderWithApp(<KeeperSettings />);
  expect(await screen.findByRole("switch", { name: "Каталист проверяет записи" })).not.toBeChecked();
});

test("проход без новых записей не называет модель: она не запускалась", async () => {
  const user = userEvent.setup();
  serve();
  const idle = structuredClone(synthetic.idle) as unknown as MaintenanceStatus;
  const run = idle.runs[0];
  if (run) idle.runs = [{ ...run, flags: ["empty"], observed_model: null, model_source: "unknown" }];
  server.use(http.get("/api/v1/maintenance", () => HttpResponse.json(idle)));
  await renderWithApp(<KeeperSettings />);
  await user.click(await screen.findByRole("button", { name: "Журнал запусков" }));
  expect(screen.getByText("новых записей нет")).toBeInTheDocument();
  expect(screen.queryByText(/модель неизвестна/)).toBeNull();
});

test("«Каталист проверяет записи» включается переключателем; служебная память и заметки не по правилам — владельцу", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  const moved: string[] = [];
  server.use(
    http.post("/api/v1/maintenance/notes/:ref/move", ({ params }) => {
      moved.push(String(params.ref));
      return HttpResponse.json({ ref: params.ref, status: "deprecated" });
    }),
  );
  await renderWithApp(<KeeperSettings />);
  const verifies = await screen.findByRole("switch", { name: "Каталист проверяет записи" });
  expect(verifies).not.toBeChecked();
  await user.click(verifies);
  await waitFor(() =>
    expect(calls).toContainEqual({ path: "/maintenance", body: { catalyst_verifies: true } }),
  );
  expect(await screen.findByText("Заметки не по правилам: 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Перенести" }));
  await waitFor(() => expect(moved).toEqual(["atm:0193a000-0000-7000-8000-0000000000bb"]));
  await user.click(screen.getByText("Служебная память: 1"));
  expect(screen.getByText("Цитату давать текстом, без смещений.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Удалить урок" })).toBeInTheDocument();
});

test("после обрыва платного вызова можно остановить задачу без повторной отправки", async () => {
  const user = userEvent.setup();
  serve();
  const job: components["schemas"]["CatalystJob"] = {
    id: "0193b000-0000-7000-8000-000000000022",
    version: 3,
    state: "waiting_user",
    proposal: null,
    steps: [
      {
        step: "analysis",
        attempt_id: "0193b000-0000-7000-8000-000000000023",
        reason: "unconfirmed_dispatch",
        attempt: 1,
        role: "analyst",
        state: "interrupted",
        result: null,
        connection: { id: "fixture", client: "codex-api", model: "fixture-model", effort: null },
        observed_model: null,
        usage: { calls: null, tokens: null, cost: null },
      },
    ],
  };
  const actions: unknown[] = [];
  server.use(
    http.get("/api/v1/catalyst/jobs", () =>
      HttpResponse.json({ jobs: actions.length ? [] : [job], active: 0 }),
    ),
    http.post(`/api/v1/catalyst/jobs/${job.id}/actions`, async ({ request }) => {
      actions.push(await request.json());
      return HttpResponse.json({ id: job.id, version: 4, state: "cancelled" });
    }),
  );
  await renderWithApp(<KeeperSettings />);
  const warning = await screen.findByText(/fixture-model.+Повтора не будет/);
  if (!warning.parentElement) throw new Error("Missing decision controls");
  const controls = within(warning.parentElement);
  expect(controls.getAllByRole("button")).toHaveLength(1);
  await user.click(controls.getByRole("button", { name: "Остановить" }));
  await waitFor(() => expect(warning).not.toBeInTheDocument());
  expect(actions).toEqual([{ action: "cancel", expected_version: 3, action_key: expect.any(String) }]);
});

test("«Кристаллы»: строка говорит, сколько он видит, страница закрывает, после перезагрузки так и есть", async () => {
  const user = userEvent.setup();
  serve();
  const made = { main: false, created_at: "2026-01-10T09:00:00Z" };
  db.crystals.push(
    { id: DIARY, name: "Дневник", ...made },
    // the first read of the destinations makes these three: they are there from the start, so the count stands still
    { id: DIARY.replace(/1$/, "2"), name: "Входящие", purpose: "inbox", ...made },
    { id: DIARY.replace(/1$/, "3"), name: "От агентов", purpose: "agent_inbox", ...made },
    { id: DIARY.replace(/1$/, "4"), name: "Каталист", purpose: "catalyst", ...made },
  );
  const first = await renderWithApp(<SettingsView initial="keeper" />);
  await user.click(await screen.findByRole("button", { name: /^Кристаллы\s*Все 5$/ }));
  const page = within(await screen.findByRole("region", { name: "Кристаллы" }));
  await page.findByRole("button", { name: /Свои$/ });
  await choose(user, "Ещё кристалл", "Дневник");
  await user.click(await screen.findByRole("option", { name: "Нет" }));
  await waitFor(() => expect(rightsMock.state.version).toBe(1));
  first.unmount();
  await renderWithApp(<SettingsView initial="keeper" />);
  expect(await screen.findByRole("button", { name: /^Кристаллы\s*4 из 5$/ })).toBeInTheDocument();
});
