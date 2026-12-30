import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { ownFetch } from "../../api/renew";
import { changeLocale } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import updates from "../../mocks/fixtures/updates.json";
import { resetUpdates } from "../../mocks/handlers-u";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SettingsMessage } from "../settings/Message";
import { ReloadBanner } from "./ReloadBanner";
import { UpdatesSection } from "./UpdatesSection";
import { pollEvery, readMessage, resetOpened } from "./updates";

afterEach(async () => {
  await changeLocale("ru");
  resetUpdates();
  resetOpened();
});

const problem409 = (code: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title: "Конфликт", status: 409, detail, code },
    { status: 409, headers: { "content-type": "application/problem+json" } },
  );

const unchecked = {
  state: "idle",
  latest: null,
  checked_at: null,
  message: "Updates have not been checked yet.",
};
const ready = {
  state: "ready",
  can_restart: true,
  message: "Update 0.1.0a2 installed. The service will restart when idle.",
};
const reason = "In-place installation failed: no space left.\nReinstalled the previous version (0.1.0a1).";
const rolled = {
  state: "failed",
  message: `Update to 0.1.0a2 failed. ${reason}`,
  rolled_back: { version: "0.1.0a2", reason, by: "service" as const },
};

test("a service that has never checked shows the current version and Check", async () => {
  resetUpdates(unchecked);
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("0.1.0a1")).toBeVisible();
  expect(screen.getByRole("button", { name: "Найти обновление" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a check already running in the service shows its wheel in the check button", async () => {
  resetUpdates({ ...unchecked, state: "checking", message: "Checking for releases." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("Ищем…")).toBeVisible();
  const button = screen.getByRole("button", { name: "Найти обновление" });
  expect(button.querySelector(".setwheel")).toBeInTheDocument();
});

test.each([
  ["ready", ready.message],
  ["restarting", "Restarting into 0.1.0a2."],
] as const)("an older service in %s has no restart action", async (state, message) => {
  resetUpdates({ state, message });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("amemo перезапустится")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Перезапустить" })).toBeNull();
});

test.each([
  ["check", unchecked, "Найти обновление", "Ищем…"],
  ["install", updates, "Обновить", "Ставим…"],
  ["retry", rolled, "Повторить", "0.1.0a1"],
  ["restart", ready, "Перезапустить", "amemo перезапустится"],
] as const)("the %s button keeps its place and label while waiting", async (path, status, label, value) => {
  resetUpdates(status);
  let release: () => void = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  server.use(
    http.post(`/api/v1/updates/${path}`, async () => {
      await wait;
      if (path === "restart") return HttpResponse.json({ ...updates, ...ready, can_restart: false });
      if (path === "install")
        return HttpResponse.json(
          { ...updates, state: "installing", message: "Installing 0.1.0a2." },
          { status: 202 },
        );
      return HttpResponse.json(updates);
    }),
  );
  const { client } = await renderWithApp(<UpdatesSection />);
  const button = await screen.findByRole("button", { name: label });
  try {
    await userEvent.click(button);
    await waitFor(() => expect(button.querySelector(".setwheel")).not.toBeNull());
    expect(screen.getByRole("button", { name: label })).toBe(button);
    expect(screen.getByRole("status")).toHaveTextContent(value);
  } finally {
    release();
  }
  await waitFor(() => expect(client.isMutating()).toBe(0));
});

test("версия, доступный релиз и автообновление включено по умолчанию", async () => {
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByRole("link", { name: "Есть 0.1.0a2" })).toHaveAttribute(
    "href",
    expect.stringContaining("/releases/tag/v0.1.0a2"),
  );
  expect(screen.getByRole("switch", { name: "Обновлять автоматически" })).toBeChecked();
  // one button at a time: what to do now
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("«Обновить» — установка в фоне, затем результат в той же строке", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <UpdatesSection />
      <SettingsMessage />
    </>,
  );
  const install = await screen.findByRole("button", { name: "Обновить" });
  await user.click(install);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Ставим…"));
  expect(install.querySelector(".setwheel")).toBeInTheDocument();
  const restart = await screen.findByRole("button", { name: "Перезапустить" }, { timeout: 4000 });
  expect(screen.getByRole("status")).toHaveTextContent("amemo перезапустится");
  await user.click(restart);
  expect(await screen.findByText("0.1.0a2")).toBeVisible();
  expect(await screen.findByText("Стоит 0.1.0a2")).toBeVisible();
});

test("a failed scheduled check leaves the known offer and its install button", async () => {
  const failed =
    "Update check failed: GitHub: HTTP 429 (rate limit). Will retry at the next scheduled check.";
  resetUpdates({
    auto: false,
    message: `Version 0.1.0a2 is available. Select Update or run amemo update install.\n${failed}`,
  });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByRole("link", { name: "Есть 0.1.0a2" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Обновить" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
});

test("a later release after a refused check offers Update explicitly", async () => {
  resetUpdates(unchecked);
  server.use(http.post("/api/v1/updates/check", () => problem(500, "internal")));
  const { client } = await renderWithApp(<UpdatesSection />);
  await userEvent.click(await screen.findByRole("button", { name: "Найти обновление" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не проверено");
  expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled();

  resetUpdates();
  await act(() => client.refetchQueries({ queryKey: ["updates"] }));
  const link = await screen.findByRole("link", { name: "Есть 0.1.0a2" });
  expect(link).toHaveAttribute("href", updates.latest.url);
  expect(screen.getByRole("button", { name: "Обновить" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an install refused before download gives the backup requirement behind the fault", async () => {
  const detail = "Version 0.1.0a2 has new migrations, but the database cannot be backed up: no space";
  server.use(
    http.post("/api/v1/updates/install", () =>
      problem(409, "backup_required", { detail, backup_issue: "no_space" }),
    ),
  );
  await renderWithApp(<UpdatesSection />);
  await userEvent.click(await screen.findByRole("button", { name: "Обновить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не обновилось");
  expect(screen.getByRole("tooltip")).toHaveTextContent("Освободите место для бэкапа.");
  expect(screen.getByRole("tooltip")).not.toHaveTextContent(detail);
  expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled();
});

test("a refused check gives the service error instead of blaming the release site", async () => {
  resetUpdates(unchecked);
  server.use(http.post("/api/v1/updates/check", () => problem(500, "internal")));
  await renderWithApp(<UpdatesSection />);
  await userEvent.click(await screen.findByRole("button", { name: "Найти обновление" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не проверено");
  expect(screen.getByRole("tooltip")).toHaveTextContent("Не получилось.");
});

test("the service's own line about the button is not repeated: the row has the button", () => {
  const line = "Version 0.1.0a2 is available. Select Update or run amemo update install.";
  expect(readMessage(line)).toEqual({ known: [], raw: "" });
});

test.each([
  ["ru", "Не обновилось", "Повторить"],
  ["en", "Not updated", "Try again"],
] as const)(
  "the row tells the %s status from the service diagnostic, which is behind «!»",
  async (locale, status, again) => {
    await changeLocale(locale);
    resetUpdates(rolled);
    await renderWithApp(<UpdatesSection />);
    const fault = await screen.findByRole("alert");
    expect(fault.querySelector(".setfault__words")?.textContent).toBe(status);
    expect(screen.getByRole("status")).toHaveTextContent("0.1.0a1");
    expect(screen.getByRole("tooltip").textContent).toContain(reason);
    expect(screen.getByRole("button", { name: again })).toBeInTheDocument();
  },
);

test("a postponed download shows its reason behind the fault and retries installation", async () => {
  const message = "Update to 0.1.0a2 postponed: PyPI amemo 0.1.0a2: HTTP 503";
  resetUpdates({ state: "available", message });
  const install = vi.fn();
  server.use(
    http.post("/api/v1/updates/install", () => {
      install();
      return HttpResponse.json(
        { ...updates, state: "installing", message: "Installing 0.1.0a2." },
        { status: 202 },
      );
    }),
  );
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Не обновилось");
  expect(screen.getByRole("status")).toHaveTextContent("0.1.0a1");
  expect(screen.getByRole("tooltip")).toHaveTextContent(
    `Файл не скачался до конца. Прежняя версия работает. ${message}`,
  );
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(install).toHaveBeenCalledOnce());
  expect(await screen.findByText("Ставим…")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed update with no recorded detail uses the short download explanation", async () => {
  resetUpdates({ state: "failed", message: "Update failed." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Не обновилось");
  expect(screen.getByRole("tooltip")).toHaveTextContent(
    "Файл не скачался до конца. Прежняя версия работает.",
  );
  expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled();
});

const FAILED = { ru: "Не проверено", en: "Not checked" };
test.each([
  ["ru", "GitHub: HTTP 403 (rate limit)", FAILED],
  ["en", "GitHub: HTTP 429 (rate limit)", FAILED],
  ["ru", "api.github.com: [Errno 11001] getaddrinfo failed", FAILED],
  ["en", "PyPI amemo 0.1.0a2: HTTP 503", FAILED],
] as const)("a failed check in %s is one plain line without «%s»", async (locale, reason, text) => {
  await changeLocale(locale);
  const message = `Update check failed: ${reason}. Will retry at the next scheduled check.`;
  resetUpdates({ state: "idle", latest: null, message });
  const { container } = await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText(text[locale])).toBeVisible();
  expect(screen.queryByText(/обновлений нет|no updates/i)).toBeNull();
  expect(container).not.toHaveTextContent(/HTTP|rate limit|getaddrinfo|Will retry/);
  expect(screen.getByRole("button", { name: locale === "ru" ? "Повторить" : "Try again" })).toBeEnabled();
  if (locale === "ru" && !reason.includes("GitHub"))
    expect(screen.getByRole("tooltip")).toHaveTextContent("Нет связи с сайтом, где лежат обновления.");
});

test.each([
  ["ru", "Обновлять автоматически", "Автообновление выключено в amemo.toml или AMEMO_AUTO_UPDATE."],
  ["en", "Update by itself", "Automatic updates are off in amemo.toml or AMEMO_AUTO_UPDATE."],
] as const)("failed setting change in %s says where to turn it on", async (lang, label, text) => {
  await changeLocale(lang);
  const user = userEvent.setup();
  await renderWithApp(<UpdatesSection />);
  const sw = await screen.findByRole("switch", { name: label });
  await user.click(sw);
  await waitFor(() => expect(sw).not.toBeChecked());
  const detail =
    "Enable auto_update in amemo.toml or set AMEMO_AUTO_UPDATE to true to allow automatic updates.";
  server.use(http.put("/api/v1/updates", () => problem409("auto_update_off", detail)));
  await user.click(sw);
  expect((await screen.findByRole("alert")).textContent).toBe(text);
});

test.each([
  ["ru", "0.1.0a17 не встала: pack core 2.0.0: already loaded", "Повторить"],
  ["en", "0.1.0a17 did not install: pack core 2.0.0: already loaded", "Try again"],
] as const)("обновление не встало: причина и «Повторить» (%s)", async (lang, text, retry) => {
  await changeLocale(lang);
  resetUpdates({
    install: "pip",
    latest: null,
    state: "idle",
    message: "The update to 0.1.0a17 failed: pack core 2.0.0: already loaded\nNo updates available.",
    rolled_back: { version: "0.1.0a17", reason: "pack core 2.0.0: already loaded", by: "app" },
  });
  const user = userEvent.setup();
  await renderWithApp(<UpdatesSection />);
  const fault = await screen.findByRole("alert");
  const status = lang === "ru" ? "Не обновилось" : "Not updated";
  expect(fault.querySelector(".setfault__words")?.textContent).toBe(status);
  expect(screen.getByRole("tooltip")).toHaveTextContent(text);
  // строка сообщения службы не повторяется за «!»
  expect(screen.getAllByText(/0\.1\.0a17/)).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: retry }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("приложение для Windows не перешло на новую версию: «Повторить», без «Обновить»", async () => {
  const version = "0.1.0a2";
  resetUpdates({
    auto_locked: true,
    install: "source",
    state: "available",
    rolled_back: { version, reason: "amemo backup create --json: no space left", by: "app" },
  });
  vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn() } });
  try {
    await renderWithApp(<UpdatesSection />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не обновилось");
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent(version);
    expect(tip).toHaveTextContent("amemo перезапустится и попробует снова");
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // приложение уже этой версии: «Обновить» ответила бы «Обновлений нет»
    expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull();
    // приложение обновляет службу само: переключателя службы нет
    expect(screen.queryByRole("switch")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Docker: кнопки установки нет, строка говорит, как обновить", async () => {
  resetUpdates({
    install: "docker",
    message: "Version 0.1.0a2 is available. Update the image: git pull, then docker compose up -d --build",
  });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("Обновите образ")).toBeVisible();
  expect(screen.getByRole("tooltip")).toHaveTextContent("amemo работает в Docker, сам себя он не обновит.");
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull();
});

test.each([["source", "Есть 0.1.0a2", "Автообновление — в меню значка amemo"]] as const)(
  "автообновление заперто (%s), в браузере один совет, а не два",
  async (install, line, tip) => {
    resetUpdates({ install, auto_locked: true });
    await renderWithApp(<UpdatesSection />);
    // служба приложения для Windows (source): обновит само приложение, «тем же способом» её не ставят
    expect((await screen.findByRole("status")).textContent).toBe(line);
    expect(screen.getByRole("tooltip")).toHaveTextContent(tip);
    expect(screen.queryByRole("switch")).toBeNull();
  },
);

test("обновлять нечего — совета, как обновить, нет", async () => {
  resetUpdates({ install: "source", latest: null, state: "idle", message: "No updates available." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("0.1.0a1, последняя")).toBeInTheDocument();
  expect(screen.queryByText(/Обновите тем же способом/)).toBeNull();
});

test("служба без /updates — видна только версия, ошибок нет", async () => {
  server.use(
    http.get("/api/v1/updates", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Не найдено", status: 404 },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText(session.amem_version)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("служба перезапустилась на новой версии — сообщение остаётся до закрытия", async () => {
  resetUpdates({ latest: null, state: "idle", message: "No updates available." });
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <UpdatesSection />
      <ReloadBanner />
    </>,
  );
  await screen.findByText("0.1.0a1, последняя");
  expect(screen.queryByText("amemo обновлён")).toBeNull();
  resetUpdates({ current: "0.1.0a2", latest: null, state: "idle", message: "" });
  await user.click(screen.getByRole("button", { name: "Найти обновление" }));
  expect(await screen.findByText("amemo обновлён")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перезагрузить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByText("amemo обновлён")).toBeNull();

  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.post("/api/v1/submit", () => problem(403, "session_old")),
  );
  const url = `${location.origin}/api/v1`;
  const write = () => ownFetch(`${url}/submit`, { method: "POST", body: "{}" });
  await act(write);
  expect(await screen.findByText("Окно устарело.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Закрыть" })).toBeNull();
  const recover = async () => {
    await ownFetch(`${url}/session`);
    await ownFetch(`${url}/updates`);
  };
  await act(recover);
  expect(screen.queryByText("Окно устарело.")).toBeNull();
  expect(screen.queryByText("amemo обновлён")).toBeNull();
  await act(write);
  expect(await screen.findByRole("button", { name: "Обновить" })).toBeEnabled();
  await act(recover);
});

test("опрос: часто, пока идёт установка; раз в 10 минут в покое", () => {
  const base = {
    current: "1",
    latest: null,
    channel: "stable",
    install: "pip",
    auto: true,
    checked_at: null,
    message: "",
  } as const;
  expect(pollEvery({ ...base, state: "installing" })).toBe(2_000);
  expect(pollEvery({ ...base, state: "ready" })).toBe(5_000);
  expect(pollEvery({ ...base, state: "idle" })).toBe(600_000);
});

test.each([
  ["ru", "0.1.0a1, последняя"],
  ["en", "0.1.0a1, latest"],
] as const)("a known service message in %s is translated, with nothing behind «!»", async (locale, text) => {
  await changeLocale(locale);
  resetUpdates({ state: "idle", latest: null, message: "No updates available." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText(text)).toBeVisible();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("в приложении для Windows «Обновить» просит само приложение, а совет службы на английском не виден", async () => {
  resetUpdates({
    auto_locked: true,
    install: "source",
    state: "available",
    message:
      "Version 0.1.0a2 is available. Install the new version using the same method as the current version.",
  });
  const invoke = vi.fn(async () => "0.1.0a2");
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<UpdatesSection />);
    await user.click(await screen.findByRole("button", { name: "Обновить" }));
    expect(invoke).toHaveBeenCalledWith("update_now", {});
    expect(await screen.findByText("amemo ставит новую версию и перезапустится")).toBeInTheDocument();
    expect(screen.queryByText(/Install the new version/)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("в приложении для Windows «Обновить» отвечает: ставится, новой пока нет, не встало", async () => {
  resetUpdates({ auto_locked: true, install: "source", state: "available" });
  let answer!: (found: string | null) => void;
  const reason = "обновление до 0.1.0a2: error sending request";
  const invoke = vi.fn(
    () =>
      new Promise<string | null>((done) => {
        answer = done;
      }),
  );
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<UpdatesSection />);
    await user.click(await screen.findByRole("button", { name: "Обновить" }));
    // приложение ещё качает и ничего не ответило, а строка уже есть
    expect(await screen.findByText("amemo ставит новую версию и перезапустится")).toBeInTheDocument();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    answer(null);
    // служба видит 0.1.0a2: «Обновлений нет» ей противоречила бы
    expect(await screen.findByText("Для Windows новой версии пока нет")).toBeInTheDocument();
    expect(screen.queryByText("Обновлений нет")).toBeNull();
    invoke.mockRejectedValueOnce(reason);
    await user.click(screen.getByRole("button", { name: "Обновить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Не обновилось/);
    // причина от приложения — за «!», а не в строке
    expect(screen.getByRole("tooltip")).toHaveTextContent(reason);
    expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("новая cookie не помогла окну: плашка говорит, что оно устарело, и даёт «Обновить»", async () => {
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.post("/api/v1/submit", () => problem(403, "session_old")),
  );
  await renderWithApp(<ReloadBanner />);
  expect(screen.queryByRole("status")).toBeNull();
  await act(() => ownFetch(`${location.origin}/api/v1/submit`, { method: "POST", body: "{}" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Окно устарело.");
  expect(screen.getByRole("button", { name: "Обновить" })).toBeInTheDocument();
});
