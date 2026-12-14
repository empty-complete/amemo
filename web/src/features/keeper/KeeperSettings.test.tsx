import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { type MaintenanceStatus, pollEvery, reasonBase } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";
import { SettingsView } from "../settings/SettingsView";
import { KeeperSettings } from "./KeeperSettings";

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
    http.put("/api/v1/chat/agents", async ({ request }) => {
      const body = await request.clone().json();
      calls.push({ path: "/chat/agents", body });
      return undefined; // the default chat handler answers
    }),
  );
  return { calls };
}

test("владелец выбирает агента и модель из списка провайдера, без ручного ввода", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const agent = await screen.findByRole("combobox", { name: "Агент по умолчанию" });
  expect(within(agent).queryByRole("option", { name: "OpenCode" })).toBeNull(); // не установлен
  await user.selectOptions(agent, "chatgpt");
  const model = await screen.findByRole("combobox", { name: "Модель" });
  await waitFor(() =>
    expect(within(model).getByRole("option", { name: "GPT-5.5 Codex" })).toBeInTheDocument(),
  );
  await user.selectOptions(model, "gpt-5.5-codex");
  await waitFor(() =>
    expect(calls).toContainEqual({
      path: "/chat/agents",
      body: { slot: "linker", profile: "codex:gpt-5.5-codex" },
    }),
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  const claude = screen.getByRole("region", { name: "Claude" });
  expect(within(claude).getByText("owner@example.com · Max")).toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "OpenCode" })).getByText("Не установлен"),
  ).toBeInTheDocument();
});

test("карточка провайдера: системный вход первым, ключ API добавляется отдельной учётной записью", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  const claude = await screen.findByRole("region", { name: "Claude" });
  expect(
    within(claude).getByText("Claude Code: по подписке Claude или по ключу API Anthropic."),
  ).toBeInTheDocument();
  // the accounts are under «Ещё»
  await user.click(within(claude).getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Показать учётные записи" }));
  const system = within(claude).getByText("Системный вход").closest("li") as HTMLElement;
  expect(within(system).getByText("Активна")).toBeInTheDocument();
  // у ChatGPT ключей API нет: «Добавить аккаунт или ключ» есть только там, где можно войти или добавить ключ
  expect(
    within(screen.getByRole("region", { name: "OpenCode" })).getByRole("button", {
      name: "Добавить аккаунт или ключ",
    }),
  ).toBeDisabled();
  await user.click(within(claude).getByRole("button", { name: "Добавить аккаунт или ключ" }));
  await user.type(within(claude).getByLabelText("Название"), "Рабочий");
  await user.type(within(claude).getByLabelText("Ключ API"), "sk-ant-test-key-1234");
  await user.click(within(claude).getByRole("button", { name: "Сохранить" }));
  const added = (await within(claude).findByText("Рабочий")).closest("li") as HTMLElement;
  expect(within(added).getByText("Ключ API …1234")).toBeInTheDocument();
  expect(within(added).getByText("Активна")).toBeInTheDocument();
  expect(screen.queryByText(/sk-ant-test-key/)).toBeNull();
  // системный вход снова можно выбрать; удаление ключа возвращает его
  const again = within(claude).getByText("Системный вход").closest("li") as HTMLElement;
  expect(within(again).getByRole("button", { name: "Выбрать" })).toBeInTheDocument();
  await user.click(within(claude).getByRole("button", { name: "Удалить «Рабочий»" }));
  await waitFor(() => expect(within(claude).queryByText("Рабочий")).toBeNull());
  expect(within(claude).getByText("Активна")).toBeInTheDocument();
});

test("без входа карточка так и говорит и даёт «Войти»: команда для терминала", async () => {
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
  expect(within(claude).queryByText("Активна")).toBeNull();
  // the first row action signs in while there is no sign-in
  await user.click(within(claude).getByRole("button", { name: "Войти" }));
  expect(await within(claude).findByText("claude /login")).toBeInTheDocument();
  await user.click(within(claude).getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Показать учётные записи" }));
  // пояснение — за «i», не строкой
  expect(within(claude).getByRole("tooltip", { hidden: true })).toHaveTextContent("ANTHROPIC_API_KEY");
});

test("«Катализ может записывать своё» включено по умолчанию и выключается переключателем", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const writes = await screen.findByRole("switch", { name: "Катализ может записывать своё" });
  expect(writes).toBeChecked();
  await user.click(writes);
  await waitFor(() => expect(calls).toContainEqual({ path: "/maintenance", body: { keeper_writes: false } }));
});

test("Claude предлагает псевдонимы и говорит, что точная версия определится при сохранении", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  await user.selectOptions(await screen.findByRole("combobox", { name: "Агент по умолчанию" }), "claude");
  expect(await screen.findByRole("option", { name: "Opus" })).toBeInTheDocument();
  // пояснение за «i»: текст в DOM, связан с кнопкой
  expect(screen.getByText("Точная версия определится при сохранении.")).toHaveAttribute("role", "tooltip");
});

test("проверка другой моделью выключена по умолчанию; включение открывает выбор второй модели", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<KeeperSettings />);
  const toggle = await screen.findByRole("switch", { name: "Проверять другой моделью" });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByRole("combobox", { name: "Агент для проверки" })).toBeNull();
  await user.click(toggle);
  await waitFor(() =>
    expect(calls).toContainEqual({ path: "/maintenance", body: { independent_review: true } }),
  );
});

test("подписи не повторяют заголовки, «Обновить» — кнопка-значок", async () => {
  serve();
  await renderWithApp(<KeeperSettings />);
  expect(await screen.findByText("Агент и модель")).toBeInTheDocument();
  expect(await screen.findByText("Включена")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Обновить" }).querySelector("svg")).not.toBeNull();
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
  expect(screen.getByRole("switch", { name: "Исправлять опечатки и неясные места" })).not.toBeChecked();
  expect(screen.queryByText(/Cowork|облачн/)).toBeNull();
});

test("в настройках один раздел «Катализ», раздела «Фоновое связывание» нет", async () => {
  serve();
  await renderWithApp(<SettingsView initial="keeper" />);
  expect(await screen.findByRole("heading", { name: "Катализ", level: 2 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Фоновое связывание" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Катализ" })).toHaveLength(1);
});

test("опрос чаще во время прохода, подпись причины — по основе кода", () => {
  expect(pollEvery({ state: "running" } as MaintenanceStatus)).toBe(3_000);
  expect(pollEvery({ state: "idle" } as MaintenanceStatus)).toBe(60_000);
  expect(reasonBase("exit_3")).toBe("exit");
  expect(reasonBase("timeout:linker")).toBe("timeout");
});
