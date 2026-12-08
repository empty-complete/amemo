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
  expect(screen.getByText("Вход: owner@example.com")).toBeInTheDocument();
  expect(screen.getByText("Не установлен")).toBeInTheDocument();
});

test("Claude предлагает псевдонимы и говорит, что точная версия определится при сохранении", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<KeeperSettings />);
  await user.selectOptions(await screen.findByRole("combobox", { name: "Агент по умолчанию" }), "claude");
  expect(await screen.findByRole("option", { name: "Opus" })).toBeInTheDocument();
  expect(screen.getByText("Точная версия определится при сохранении.")).toBeInTheDocument();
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

test("в настройках один раздел «Хранитель», раздела «Фоновое связывание» нет", async () => {
  serve();
  await renderWithApp(<SettingsView initial="keeper" />);
  expect(await screen.findByRole("heading", { name: "Хранитель", level: 2 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Фоновое связывание" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Хранитель" })).toHaveLength(1);
});

test("опрос чаще во время прохода, подпись причины — по основе кода", () => {
  expect(pollEvery({ state: "running" } as MaintenanceStatus)).toBe(3_000);
  expect(pollEvery({ state: "idle" } as MaintenanceStatus)).toBe(60_000);
  expect(reasonBase("exit_3")).toBe("exit");
  expect(reasonBase("timeout:linker")).toBe("timeout");
});
