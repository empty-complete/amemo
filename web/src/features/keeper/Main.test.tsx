// The first page of «Каталист»: who answers, by which model and account, and one line with at most one button when
// something is wrong.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { vi } from "vitest";
import { api } from "../../api/client";
import type { components } from "../../api/schema";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { sampleTalk, type Talk } from "../../mocks/talk";
import { catalyst, catalystPage, ownModel, rowOf, working } from "../../test/catalyst";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { ownerKey, rememberRetry } from "../chat/results";
import type { MaintenanceStatus } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";
import { SettingsView } from "../settings/SettingsView";

type Provider = components["schemas"]["AgentProvider"];

const DIARY = "0193b000-0000-7000-8000-000000000201";
const problem = (status: number, code: string, more = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code, ...more },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
/** The line over the rows: what is wrong, and the one button that helps. */
const line = () => document.querySelector<HTMLElement>(".catalyst__me");
const way = (name: RegExp) => screen.findByRole("button", { name });

test("all is well: who answers, the model, the account and the six pages, and no line", async () => {
  const user = userEvent.setup();
  catalyst({ remembers: { notes: ["Короткие ответы"] } });
  const { go } = await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  expect(selectTrigger("Отвечает")).toHaveTextContent("Claude");
  expect(selectTrigger("Аккаунт")).toHaveTextContent("owner@example.com");
  await way(/^Ответы\s*Коротко$/);
  await way(/^Память\s*1$/);
  await way(/^Расходы\s*≈\s4\s%\sлимита за неделю$/);
  await way(/^Кристаллы/);
  // the one who compares does not work: it is switched off with the comparing
  await way(/^Помощники\s*9 из 10$/);
  expect(line()).toBeNull();
  expect(document.body).not.toHaveTextContent("Готов");
  await user.click(await way(/^Работа в фоне\s*Раз в день$/));
  expect(go).toHaveBeenCalledWith("background");
});

test("another provider starts with its first model, another model is taken at once", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  await choose(user, "Отвечает", "OpenAI");
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("GPT-6.2-Sol"));
  await choose(user, "Модель", "GPT-5.5 Codex");
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent).toEqual([
    ["PUT /chat/agents", { slot: "linker", profile: "codex:gpt-6.2-sol", effort: null }],
    ["PUT /chat/agents", { slot: "linker", profile: "codex:gpt-5.5-codex", effort: null }],
  ]);
});

test("a model that did not start stays chosen, with the reason and [Повторить]", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  let tries = 0;
  let release = () => {};
  const hold = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  let held = hold();
  server.use(
    http.put("/api/v1/chat/agents", async () => {
      await held;
      tries += 1;
      // the second time the usual answer comes
      if (tries > 1) return;
      return problem(503, "agent_failed", { client_output: "out of memory", exit_code: 3 });
    }),
  );
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  await choose(user, "Модель", "Fable 5.2");
  const check = await screen.findByText("Проверяем модель");
  expect(rowOf(check)).toContainElement(selectTrigger("Отвечает"));
  release();
  expect(await screen.findByText("Модель «Fable 5.2» не запустилась")).toBeInTheDocument();
  expect(line()).toHaveTextContent(/Ошибка программы.*out of memory.*Код выхода 3/);
  expect(selectTrigger("Модель")).toHaveTextContent("Fable 5.2");
  const failed = line();
  held = hold();
  try {
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByText("Проверяем модель");
    expect(line()).toBe(failed);
  } finally {
    release();
  }
  await waitFor(() => expect(line()).toBeNull());
  expect(selectTrigger("Модель")).toHaveTextContent("Fable 5.2");
  expect(sent).toEqual([
    ["PUT /chat/agents", { slot: "linker", profile: "claude-code:claude-fable-5-2", effort: null }],
  ]);
});

test("signed out: «Не подключён» [Войти], the command, and nothing more once it is done", async () => {
  const user = userEvent.setup();
  catalyst();
  const claude = (state: Provider["account"]["state"]): Provider => ({
    id: "claude",
    name: "Claude",
    client: "claude-code",
    installed: true,
    account: { state, label: null, note: state === "signed_out" ? "settings_key" : undefined },
    accounts: [{ id: "system", kind: "system", label: null, hint: null, active: true }],
    api_keys: true,
    login: "claude /login",
  });
  let providers = [claude("signed_out")];
  server.use(http.get("/api/v1/chat/providers", () => HttpResponse.json({ providers })));
  const { client } = await catalystPage();
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  expect(line()).toHaveTextContent("Ключ из настроек Claude Code не используется.");
  // nobody answers: there is no model to choose
  expect(screen.queryByText("Модель")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Войти" }));
  expect(await screen.findByText("claude /login")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(await navigator.clipboard.readText()).toBe("claude /login");
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await user.click(await screen.findByRole("button", { name: "Войти" }));
  await screen.findByText("claude /login");
  providers = [claude("signed_in")];
  await client.refetchQueries({ queryKey: ["chat-providers-watch"] });
  await waitFor(() => expect(line()).toBeNull());
  expect(selectTrigger("Аккаунт")).toHaveTextContent("Вход Claude Code");
});

test("signed out, a key is enough: he answers by it", async () => {
  const user = userEvent.setup();
  catalyst({ signedOut: ["claude"] });
  await catalystPage();
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  await choose(user, "Аккаунт", "Добавить ключ…");
  const dialog = within(await screen.findByRole("dialog", { name: "Новый ключ" }));
  await user.type(dialog.getByLabelText("Название"), "Рабочий");
  await user.type(dialog.getByLabelText("Ключ модели"), "sk-ant-test-key-1234");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(line()).toBeNull());
  expect(selectTrigger("Аккаунт")).toHaveTextContent("Рабочий");
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
});

test("another provider without a sign-in answers by the key it has", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ signedOut: ["openai"] });
  const params = { path: { provider: "openai" } };
  await api.POST("/chat/providers/{provider}/accounts", {
    params,
    body: { label: "Рабочий", key: "sk-test-key-1234" },
  });
  await api.PUT("/chat/providers/{provider}/accounts", { params, body: { active: "system" } });
  sent.length = 0;
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  await choose(user, "Отвечает", "OpenAI");
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await choose(user, "Аккаунт", /^Рабочий/);
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("GPT-6.2-Sol"));
  expect(line()).toBeNull();
  expect(sent).toHaveLength(2);
  expect(sent[0]?.[0]).toBe("PUT /chat/providers/openai/accounts");
  expect(sent[1]).toEqual([
    "PUT /chat/agents",
    { slot: "linker", profile: "codex:gpt-6.2-sol", effort: null },
  ]);
});

test("a program that is not there: its page opens, and [Отменить] gives the one before back", async () => {
  const user = userEvent.setup();
  catalyst();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  await choose(user, "Отвечает", /OpenCode/);
  expect(await screen.findByText("OpenCode не установлен")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Скачать" }));
  expect(await screen.findByText("Поставьте программу в открытом окне")).toBeInTheDocument();
  expect(open).toHaveBeenCalledWith("https://opencode.ai/docs/", "_blank", "noopener,noreferrer");
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("Claude"));
  open.mockRestore();
});

test("a new key: a wrong one is said in the window, no word is lost, and it can be taken back", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  const accounts = "/api/v1/chat/providers/:provider/accounts";
  server.use(http.post(accounts, () => problem(400, "invalid_key"), { once: true }));
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Аккаунт")).toHaveTextContent("owner@example.com"));
  await choose(user, "Аккаунт", "Добавить ключ…");
  const dialog = within(await screen.findByRole("dialog", { name: "Новый ключ" }));
  await user.type(dialog.getByLabelText("Название"), "Рабочий");
  await user.type(dialog.getByLabelText("Ключ модели"), "sk-ant-test-key-1234");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  expect(await dialog.findByText("Ключ не подошёл.")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Отмена" }));
  expect(dialog.getByText("Набранное пропадёт.")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Назад" }));
  expect(dialog.getByLabelText("Ключ модели")).toHaveValue("sk-ant-test-key-1234");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText("Теперь отвечает по ключу")).toBeInTheDocument();
  await waitFor(() => expect(selectTrigger("Аккаунт")).toHaveTextContent("Рабочий"));
  expect(document.body).not.toHaveTextContent("sk-ant-test-key");
  sent.length = 0;
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toEqual(["PUT /chat/providers/claude/accounts", { active: "system" }]);
  expect(sent[1]?.[0]).toMatch(/^DELETE \/chat\/providers\/claude\/accounts\//);
});

test("taking back another provider's key restores the previous agent before removing the key", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ signedOut: ["openai"] });
  const before = { slot: "linker", profile: "claude-code:claude-sonnet-5-5", effort: "high" } as const;
  await api.PUT("/chat/agents", { body: before });
  sent.length = 0;
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Sonnet 5.5"));
  await choose(user, "Отвечает", "OpenAI");
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  await choose(user, "Аккаунт", "Добавить ключ…");
  const dialog = within(await screen.findByRole("dialog", { name: "Новый ключ" }));
  await user.type(dialog.getByLabelText("Ключ модели"), "sk-test-key-1234");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("GPT-6.2-Sol"));
  expect(sent[1]).toEqual([
    "PUT /chat/agents",
    { slot: "linker", profile: "codex:gpt-6.2-sol", effort: null },
  ]);
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(sent).toHaveLength(5));
  expect(sent[2]).toEqual(["PUT /chat/agents", before]);
  expect(sent[3]).toEqual(["PUT /chat/providers/openai/accounts", { active: "system" }]);
  expect(sent[4]?.[0]).toMatch(/^DELETE \/chat\/providers\/openai\/accounts\//);
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("Claude"));
  expect(selectTrigger("Модель")).toHaveTextContent("Sonnet 5.5");
  expect(line()).toBeNull();
});

test("a refused key offers the same new key window beside the fault", async () => {
  const user = userEvent.setup();
  catalyst({
    pass: { profile: "claude-code:claude-opus-5-5", state: "background_error", reason: "auth_required" },
  });
  await api.POST("/chat/providers/{provider}/accounts", {
    params: { path: { provider: "claude" } },
    body: { label: "Рабочий", key: "sk-ant-test-key-1234" },
  });
  await catalystPage();
  const fault = rowOf(await screen.findByText("Ключ не подошёл"));
  await user.click(within(fault).getByRole("button", { name: "Новый ключ" }));
  const dialog = await screen.findByRole("dialog", { name: "Новый ключ" });
  expect(within(dialog).getByLabelText("Ключ модели")).toHaveValue("");
});

test("a key is deleted after a question, and he goes back to the sign-in", async () => {
  const user = userEvent.setup();
  catalyst();
  await api.POST("/chat/providers/{provider}/accounts", {
    params: { path: { provider: "claude" } },
    body: { label: "Рабочий", key: "sk-ant-test-key-1234" },
  });
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Аккаунт")).toHaveTextContent("Рабочий"));
  // a key has no limit: the page says how much went, not a part of a limit of somebody else
  await way(/^Расходы\s*\d.*токенов за неделю$/);
  await choose(user, "Аккаунт", "Удалить этот ключ…");
  const ask = within(await screen.findByRole("alertdialog", { name: "Удалить ключ «Рабочий»?" }));
  await user.click(ask.getByRole("button", { name: "Удалить" }));
  expect(await screen.findByText("Ключ удалён")).toBeInTheDocument();
  await waitFor(() => expect(selectTrigger("Аккаунт")).toHaveTextContent("owner@example.com"));
});

test("the limit is gone: when it starts anew, and [Другая модель] opens the list", async () => {
  const user = userEvent.setup();
  catalyst();
  const resets_at = new Date(Date.now() + 3 * 3_600_000).toISOString();
  const windows = [{ kind: "session", percent: 100, resets_at, minutes: 300, scope: null }];
  const claude = { provider: "claude", name: "Claude", client: "claude-code", state: "ok", windows };
  const providers = [{ ...claude, read_at: new Date().toISOString() }];
  server.use(http.get("/api/v1/chat/usage", () => HttpResponse.json({ providers })));
  await catalystPage();
  expect(await screen.findByText("Лимит кончился, сброс через 3 ч")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Другая модель" }));
  expect(await screen.findByRole("option", { name: "Haiku 5.5" })).toBeInTheDocument();
});

test("the last answer did not come: [Повторить] asks the same question again", async () => {
  const user = userEvent.setup();
  const { thread } = sampleTalk();
  const created_at = new Date().toISOString();
  const question = { id: crypto.randomUUID(), thread: thread.id, question: "Что нового?", created_at };
  const unanswered: Talk["unanswered"] = [
    { ...question, task: "ask", state: "failed", stage: null, reason: "timeout" },
  ];
  catalyst({}, { unanswered });
  const again = vi.fn().mockResolvedValue(true);
  const person = ownerKey(session.base, session.agent);
  rememberRetry(person, "claude-code:claude-opus-5-5", again);
  await catalystPage();
  expect(await screen.findByText("Последний ответ не пришёл")).toBeInTheDocument();
  expect(line()).toHaveTextContent("Claude Code не ответил вовремя. Вопрос остался в панели.");
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(again).toHaveBeenCalledOnce());
  rememberRetry(person, "claude-code:claude-opus-5-5");
});

test("signed in but without an agent, turning on chooses the first model", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: null } });
  sent.length = 0;
  await catalystPage();
  expect(await screen.findByText("Каталист выключен")).toBeInTheDocument();
  expect(screen.queryByText("Модель")).toBeNull();
  expect(sent).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Включить" }));
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
  expect(sent).toEqual([
    ["PUT /chat/agents", { slot: "linker", profile: "claude-code:claude-opus-5-5", effort: null }],
  ]);
});

test("turning on an own model needs no account and keeps that model", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ model: ownModel(), signedOut: ["claude", "openai"] });
  await api.PUT("/catalyst/settings", { body: { enabled: false } });
  sent.length = 0;
  await catalystPage();
  expect(await screen.findByText("Каталист выключен")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Включить" }));
  await waitFor(() => expect(line()).toBeNull());
  expect(sent).toEqual([["PUT /catalyst/settings", { enabled: true }]]);
  expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b");
});

/** Who goes on in the background while an own model answers. */
const behind = (part: Partial<MaintenanceStatus["executors"]["linker"]>) => {
  const executors = structuredClone(synthetic.idle.executors) as MaintenanceStatus["executors"];
  Object.assign(executors.linker, part);
  working({ executors });
};

test("an own model stands under its name with its address and has no rows of a provider", async () => {
  catalyst({ model: ownModel() });
  // from another computer it is only named
  const first = await catalystPage();
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  expect(screen.queryByText("Адрес модели")).toBeNull();
  first.unmount();
  db.session.local = true;
  await catalystPage();
  const row = rowOf(await screen.findByText("Адрес модели"));
  await waitFor(() => expect(row).toHaveTextContent("localhost:11434"));
  expect(within(row).getByRole("button", { name: "Изменить" })).toBeInTheDocument();
  expect(screen.queryByText("Модель")).toBeNull();
  expect(screen.queryByText("Аккаунт")).toBeNull();
  expect(line()).toBeNull();
  // the part of the limit is of the one who works in the background
  await way(/^Расходы\s*≈\s4\s%\sлимита за неделю$/);
});

test("back from an own model the one of the background comes with its model, and the own one is kept", async () => {
  const user = userEvent.setup();
  db.session.local = true;
  behind({ model: "claude-fable-5-2", effort: "high" });
  const sent = catalyst({ model: ownModel() });
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  await way(/^Работа в фоне\s*Раз в день$/);
  await choose(user, "Отвечает", "Claude");
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Fable 5.2"));
  await waitFor(() => expect(line()).toBeNull());
  await choose(user, "Отвечает", /^local:8b\s*своя модель$/);
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  expect(sent).toEqual([
    ["PUT /chat/agents", { slot: "linker", profile: "claude-code:claude-fable-5-2", effort: "high" }],
    ["PUT /chat/agents", { slot: "linker", profile: "own:local:8b", effort: null }],
  ]);
});

test("beside an own model an agent of the environment is the only other choice", async () => {
  const user = userEvent.setup();
  db.session.local = true;
  behind({ source: "env" });
  const sent = catalyst({ model: ownModel() });
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  await way(/^Работа в фоне\s*Раз в день$/);
  await user.click(selectTrigger("Отвечает"));
  expect(await screen.findByRole("option", { name: "OpenAI" })).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("option", { name: "Claude" }));
  await waitFor(() => expect(sent).toEqual([["PUT /chat/agents", { slot: "linker", profile: null }]]));
  await waitFor(() => expect(line()).toBeNull());
  expect(selectTrigger("Отвечает")).toHaveTextContent("Claude");
});

test("back from an own model by a new key, the one of the background keeps its model", async () => {
  const user = userEvent.setup();
  behind({ model: "claude-fable-5-2", effort: "high" });
  const sent = catalyst({ model: ownModel(), signedOut: ["claude"] });
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  await way(/^Работа в фоне\s*Раз в день$/);
  await choose(user, "Отвечает", "Claude");
  expect(await screen.findByText("Не подключён")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await choose(user, "Аккаунт", "Добавить ключ…");
  const dialog = within(await screen.findByRole("dialog", { name: "Новый ключ" }));
  await user.type(dialog.getByLabelText("Ключ модели"), "sk-ant-test-key-1234");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual([
    "PUT /chat/agents",
    { slot: "linker", profile: "claude-code:claude-fable-5-2", effort: "high" },
  ]);
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Fable 5.2"));
});

test("back from an own model by another account, an agent of the environment takes no name", async () => {
  const user = userEvent.setup();
  db.session.local = true;
  behind({ source: "env" });
  const sent = catalyst({ model: ownModel(), signedOut: ["claude"] });
  const params = { path: { provider: "claude" } };
  await api.POST("/chat/providers/{provider}/accounts", {
    params,
    body: { label: "Рабочий", key: "sk-ant-test-key-1234" },
  });
  await api.PUT("/chat/providers/{provider}/accounts", { params, body: { active: "system" } });
  sent.length = 0;
  await catalystPage();
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("local:8b"));
  await way(/^Работа в фоне\s*Раз в день$/);
  await choose(user, "Отвечает", "Claude");
  await choose(user, "Аккаунт", /^Рабочий/);
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]?.[0]).toBe("PUT /chat/providers/claude/accounts");
  expect(sent[1]).toEqual(["PUT /chat/agents", { slot: "linker", profile: null }]);
  await waitFor(() => expect(line()).toBeNull());
});

test("the last answer of an own model did not come: the line says why", async () => {
  catalyst({ model: ownModel(), fault: "own_silent" });
  await catalystPage();
  expect(await screen.findByText("Последний ответ не пришёл")).toBeInTheDocument();
  expect(line()).toHaveTextContent("Адрес не отвечает. Вопрос остался в панели.");
  expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("«Кристаллы»: the row says how many he sees, the page closes one, and so it stays", async () => {
  const user = userEvent.setup();
  catalyst();
  db.crystals.push({ id: DIARY, name: "Дневник", main: false, created_at: "2026-01-10T09:00:00Z" });
  const first = await renderWithApp(<SettingsView initial="keeper" />);
  await user.click(await way(/^Кристаллы\s*Все 2$/));
  const page = within(await screen.findByRole("region", { name: "Кристаллы" }));
  await page.findByRole("button", { name: /Свои$/ });
  await choose(user, "Отдельный кристалл", "Дневник");
  await user.click(await screen.findByRole("option", { name: "Нет" }));
  await waitFor(() => expect(rightsMock.state.version).toBe(1));
  first.unmount();
  await renderWithApp(<SettingsView initial="keeper" />);
  await way(/^Кристаллы\s*1 из 2$/);
});
