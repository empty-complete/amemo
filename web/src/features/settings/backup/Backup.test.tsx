import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../../app/i18n";
import { autobackupMock } from "../../../mocks/autobackup";
import { db } from "../../../mocks/db";
import { problem } from "../../../mocks/documents";
import { needsMock } from "../../../mocks/needs";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { choose, selectTrigger } from "../../../test/select";
import type { Need } from "../../news/kinds";
import { openSettings } from "../../news/NeedRow";
import { resetQueue } from "../../write/submitQueue";
import { UndoToasts } from "../../write/UndoToast";
import { SettingsView } from "../SettingsView";
import SettingsWindow from "../SettingsWindow";
import { settingsWindow } from "../store";
import { Backup } from "./Backup";
import { backupFault } from "./words";

test("every folder refusal and every failed copy has its own words in both languages", () => {
  for (const lang of ["ru", "en"]) {
    const t = i18n.getFixedT(lang);
    const reasons = [
      "path",
      "no_folder",
      "no_right",
      "folder_taken",
      "away",
      "folder_needed",
      "full",
      "check",
      "full_here",
      "store",
      "database",
      "no_tool",
      "not_written",
      "state_unavailable",
    ];
    const words = reasons.map((code) => backupFault(t, code, "sample.pdf"));
    expect(new Set(words).size).toBe(reasons.length);
    expect(words).not.toContain(t("autoBackup.failed"));
    expect(words.join(" ")).toContain("sample.pdf");
    for (const text of words) expect(/[а-яё]/i.test(text)).toBe(lang === "ru");
  }
});

test.each([
  [503, "state_unavailable", "Не удалось записать настройки бэкапа"],
  [403, "person_required", "Это делают в amemo на своём компьютере."],
] as const)("a refused manual copy reports the reason for %s", async (status, code, words) => {
  autobackupMock.show("paused");
  server.use(http.post("*/api/v1/autobackup/run", () => problem(status, code)));
  await renderWithApp(<Backup shown={false} />);
  await userEvent.click(await screen.findByRole("button", { name: "Сделать сейчас" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
});

test("cancel stays off, Enter tries the folder, manual copies work with the switch off", async () => {
  db.session.local = true;
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="general" />);
  const button = await screen.findByRole("switch", { name: "Автобэкап" });
  expect(button).not.toBeChecked();
  const group = within(screen.getByRole("group", { name: "Бэкап" }));
  expect(group.queryByText("Папка")).toBeNull();
  await user.click(button);
  await user.keyboard("/discard{Escape}");
  expect(group.queryByRole("textbox")).toBeNull();
  expect(button).not.toBeChecked();
  await user.click(button);
  autobackupMock.refuse = "path";
  const path = group.getByRole("textbox");
  await user.type(path, "архив{Enter}");
  expect(await group.findByRole("alert")).toHaveTextContent("Нужен полный путь");
  expect(button).not.toBeChecked();
  autobackupMock.refuse = null;
  await user.clear(path);
  await user.type(path, "/архив{Enter}");
  expect(await group.findByText("Делаем…")).toBeVisible();
  expect(button).toBeChecked();
  await choose(user, "Как часто", "Раз в месяц");
  await waitFor(() => expect(selectTrigger("Как часто")).toHaveTextContent("Раз в месяц"));
  await choose(user, "Хранить бэкапов", "5");
  await waitFor(() => expect(selectTrigger("Хранить бэкапов")).toHaveTextContent("5"));
  await user.click(button);
  await waitFor(() => expect(button).not.toBeChecked());
  await user.click(group.getByRole("button", { name: "Сделать сейчас" }));
  expect(await group.findByText("Только что", {}, { timeout: 4000 })).toBeVisible();
  expect(button).not.toBeChecked();
});

test("cancelling the desktop picker leaves backups off until a folder is chosen", async () => {
  const invoke = vi.fn(async (): Promise<string | null> => "C:\\Copies");
  invoke.mockResolvedValueOnce(null).mockRejectedValueOnce("unavailable");
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<Backup shown={false} />);
    const button = await screen.findByRole("switch", { name: "Автобэкап" });
    await user.click(button);
    expect(invoke).toHaveBeenCalledWith("pick_folder", { initial: null });
    expect(button).not.toBeChecked();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(button);
    const input = await screen.findByRole("textbox");
    await user.click(input);
    await user.keyboard("{Escape}");
    await user.click(button);
    expect(await screen.findByText("Делаем…")).toBeVisible();
    expect(autobackupMock.view.folder).toBe("C:\\Copies");
    expect(button).toBeChecked();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an unchanged poll replaces Just now with the time of the last backup", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2026, 11, 27, 14, 5));
    autobackupMock.show("idle");
    autobackupMock.view = { ...autobackupMock.view, last: new Date().toISOString() };
    const { client } = await renderWithApp(<Backup shown={false} />);
    expect(await screen.findByText("Только что")).toBeVisible();
    vi.setSystemTime(new Date(2026, 11, 27, 14, 6));
    await act(() => client.refetchQueries({ queryKey: ["autobackup"] }));
    expect(await screen.findByText("Сегодня, 14:05")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

test("a new folder gets a first copy even while the schedule stays off", async () => {
  db.session.local = true;
  autobackupMock.show("paused");
  await renderWithApp(<SettingsView initial="general" />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Выбрать" }));
  const path = screen.getByRole("textbox", { name: "Путь к папке" });
  await user.clear(path);
  await user.type(path, "/another");
  await user.tab();
  expect(await screen.findByText("Делаем…")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Автобэкап" })).not.toBeChecked();
});

test("removing the field without a blur saves the typed folder and starts the first backup", async () => {
  const { unmount } = await renderWithApp(<Backup shown={false} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("switch", { name: "Автобэкап" }));
  await user.type(screen.getByRole("textbox"), " /copies ");
  unmount();
  await waitFor(() => expect(autobackupMock.view).toMatchObject({ folder: "/copies", on: true }));
});

test("a folder refused after closing settings leaves backups off and reports the reason", async () => {
  db.session.local = true;
  autobackupMock.refuse = "path";
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <SettingsWindow />
      <UndoToasts />
    </>,
  );
  try {
    act(() => settingsWindow.open("general"));
    await user.click(await screen.findByRole("switch", { name: "Автобэкап" }));
    await user.type(screen.getByRole("textbox", { name: "Путь к папке" }), "part");
    act(() => settingsWindow.close());
    expect(await screen.findByRole("alert")).toHaveTextContent("Бэкап: Нужен полный путь");
    expect(autobackupMock.view).toMatchObject({ folder: null, on: false });
  } finally {
    act(() => {
      settingsWindow.close();
      resetQueue();
    });
  }
});

test("leaving while a folder is tried still starts its first copy with the schedule off", async () => {
  autobackupMock.show("paused");
  const saved = { ...autobackupMock.view, folder: "/another" };
  const run = vi.fn();
  let release: (() => void) | undefined;
  server.use(
    http.put("*/api/v1/autobackup", async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return HttpResponse.json(saved);
    }),
    http.post("*/api/v1/autobackup/run", () => {
      run();
      return HttpResponse.json({ ...saved, state: "running" }, { status: 202 });
    }),
  );
  const { unmount } = await renderWithApp(<Backup shown={false} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Выбрать" }));
  const path = screen.getByRole("textbox", { name: "Путь к папке" });
  await user.clear(path);
  await user.type(path, "/another{Enter}");
  await waitFor(() => expect(release).toBeDefined());
  unmount();
  expect(run).not.toHaveBeenCalled();
  release?.();
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
});

test("News opens General at the failure and a change of folder keeps the last good time", async () => {
  db.session.local = true;
  needsMock.show("backup");
  autobackupMock.show("away");
  const last = autobackupMock.view.last;
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  try {
    act(() => openSettings(needsMock.rows[0] as Need));
    expect(await screen.findByText("Папка недоступна")).toBeVisible();
    await waitFor(() => expect(document.querySelector('[data-need="autobackup"]')).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Выбрать" }));
    const path = screen.getByRole("textbox", { name: "Путь к папке" });
    await user.clear(path);
    await user.type(path, "/another{Enter}");
    await screen.findByText("Делаем…");
    expect(autobackupMock.view.last).toBe(last);
    expect(screen.queryByText("Папка недоступна")).toBeNull();
  } finally {
    act(() => settingsWindow.close());
  }
});
