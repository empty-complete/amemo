import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { ownFetch } from "../../api/renew";
import { changeLocale } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { resetUpdates } from "../../mocks/handlers-u";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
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

test("версия, доступный релиз и автообновление включено по умолчанию", async () => {
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("0.1.0a1")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Есть 0.1.0a2" })).toHaveAttribute(
    "href",
    expect.stringContaining("/releases/tag/v0.1.0a2"),
  );
  expect(screen.getByRole("switch", { name: "Обновлять автоматически" })).toBeChecked();
  // one button at a time: what to do now
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("«Обновить» — установка в фоне, затем результат в той же строке", async () => {
  const user = userEvent.setup();
  await renderWithApp(<UpdatesSection />);
  await user.click(await screen.findByRole("button", { name: "Обновить" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Ставим 0.1.0a2…"));
  const installed = "0.1.0a2 установлена, служба перезапустится сама";
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(installed), { timeout: 4000 });
});

test("the service's own line about the button is not repeated: the row has the button", () => {
  const line = "Version 0.1.0a2 is available. Select Update or run amemo update install.";
  expect(readMessage(line)).toEqual({ known: [], raw: "" });
});

test.each([
  ["ru", "Обновление не встало", "Повторить"],
  ["en", "Update failed", "Retry"],
] as const)(
  "the row tells the %s status from the service diagnostic, which is behind «!»",
  async (locale, status, again) => {
    await changeLocale(locale);
    const raw = "Не удалось восстановить версию. Run amemo backup restore /архив/снимок.json";
    resetUpdates({ state: "failed", message: raw });
    await renderWithApp(<UpdatesSection />);
    expect(await screen.findByRole("alert")).toHaveTextContent(status);
    expect(screen.getByRole("tooltip")).toHaveTextContent(raw);
    expect(screen.getByRole("button", { name: again })).toBeInTheDocument();
  },
);

const LIMITED = {
  ru: "GitHub просит подождать, проверим позже",
  en: "GitHub asks to wait; amemo checks later",
};
const FAILED = {
  ru: "Обновления не проверены, проверим позже",
  en: "Updates not checked; amemo tries later",
};
test.each([
  ["ru", "GitHub: HTTP 403 (rate limit)", LIMITED],
  ["en", "GitHub: HTTP 429 (rate limit)", LIMITED],
  ["ru", "api.github.com: [Errno 11001] getaddrinfo failed", FAILED],
  ["en", "PyPI: HTTP 503", FAILED],
] as const)("a failed check in %s is one plain line without «%s»", async (locale, reason, text) => {
  await changeLocale(locale);
  const message = `Update check failed: ${reason}. Will retry at the next scheduled check.`;
  resetUpdates({ state: "idle", latest: null, message });
  const { container } = await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText(text[locale])).toBeVisible();
  expect(screen.queryByText(/обновлений нет|no updates/i)).toBeNull();
  expect(container).not.toHaveTextContent(/HTTP|rate limit|getaddrinfo|Will retry/);
});

test.each([
  ["ru", "Обновлять автоматически", "Автообновление выключено в amemo.toml или AMEMO_AUTO_UPDATE."],
  ["en", "Update automatically", "Automatic updates are off in amemo.toml or AMEMO_AUTO_UPDATE."],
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
  ["en", "0.1.0a17 did not install: pack core 2.0.0: already loaded", "Retry"],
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
  expect(await screen.findByRole("alert")).toHaveTextContent(text);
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
    expect(await screen.findByRole("alert")).toHaveTextContent(version);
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
  resetUpdates({ install: "docker" });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByRole("status")).toHaveTextContent("Есть 0.1.0a2 · Обновите образ");
  expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull();
});

test.each([
  ["source", "Есть 0.1.0a2", "Автообновление — в меню значка amemo"],
  ["docker", "Есть 0.1.0a2 · Обновите образ", "Автообновление выключено в amemo.toml или AMEMO_AUTO_UPDATE."],
] as const)("автообновление заперто (%s), в браузере один совет, а не два", async (install, line, tip) => {
  resetUpdates({ install, auto_locked: true });
  await renderWithApp(<UpdatesSection />);
  // служба приложения для Windows (source): обновит само приложение, «тем же способом» её не ставят
  expect((await screen.findByRole("status")).textContent).toBe(line);
  expect(screen.getByRole("tooltip")).toHaveTextContent(tip);
  expect(screen.queryByRole("switch")).toBeNull();
});

test("обновлять нечего — совета, как обновить, нет", async () => {
  resetUpdates({ install: "source", latest: null, state: "idle", message: "No updates available." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("Обновлений нет")).toBeInTheDocument();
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
  await screen.findByText("0.1.0a1");
  expect(screen.queryByText("amemo обновлён")).toBeNull();
  resetUpdates({ current: "0.1.0a2", latest: null, state: "idle", message: "" });
  await user.click(screen.getByRole("button", { name: "Проверить" }));
  expect(await screen.findByText("amemo обновлён")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перезагрузить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByText("amemo обновлён")).toBeNull();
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
  ["ru", "Обновлений нет"],
  ["en", "Up to date"],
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
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Обновление не встало$/);
    // причина от приложения — за «!», а не в строке
    expect(screen.getByRole("tooltip")).toHaveTextContent(reason);
    expect(screen.getByRole("button", { name: "Обновить" })).toBeEnabled();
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
