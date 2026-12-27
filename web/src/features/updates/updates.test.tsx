import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { changeLocale } from "../../app/i18n";
import { resetUpdates } from "../../mocks/handlers-u";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ReloadBanner } from "./ReloadBanner";
import { UpdateBadge } from "./UpdateBadge";
import { UpdatesSection } from "./UpdatesSection";
import { pollEvery, resetOpened } from "./updates";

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
  expect(await screen.findByText("amemo 0.1.0a1")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Доступна 0.1.0a2" })).toHaveAttribute(
    "href",
    expect.stringContaining("/releases/tag/v0.1.0a2"),
  );
  expect(screen.getByRole("switch", { name: "Обновляться автоматически" })).toBeChecked();
});

test("«Обновить сейчас» — установка в фоне, затем значок «Обновление установлено»", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <UpdatesSection />
      <UpdateBadge />
    </>,
  );
  expect(screen.queryByRole("link", { name: "Обновление установлено" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Обновить сейчас" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Идёт установка обновления"));
  expect(
    await screen.findByRole("link", { name: "Обновление установлено" }, { timeout: 4000 }),
  ).toBeInTheDocument();
});

test.each([
  [
    "ru",
    "Версия и обновления",
    "Обновление не встало",
    "Сведения службы",
    "Подробности обновления в настройках",
  ],
  ["en", "Version and updates", "Update failed", "Service details", "View update details in Settings"],
] as const)(
  "settings and badge distinguish the %s status from the service diagnostic",
  async (locale, sectionTitle, status, details, badgeTitle) => {
    await changeLocale(locale);
    const raw = "Не удалось восстановить версию. Run amemo backup restore /архив/снимок.json";
    resetUpdates({ state: "failed", message: raw });
    await renderWithApp(
      <>
        <UpdatesSection />
        <UpdateBadge />
      </>,
    );
    const section = await screen.findByRole("region", { name: sectionTitle });
    expect(within(section).getByRole("status")).toHaveTextContent(status);
    expect(within(section).getByText(details)).toBeVisible();
    expect(within(section).getByText(raw)).toBeVisible();
    expect(screen.getByRole("link", { name: status })).toHaveAttribute("title", badgeTitle);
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
  // «idle» draws no state line: it would repeat the lines below
  expect(screen.queryByText(/^(Обновление сейчас не выполняется|No update in progress)$/)).toBeNull();
  expect(screen.queryByText(/обновлений нет|no updates/i)).toBeNull();
  expect(container).not.toHaveTextContent(/HTTP|rate limit|getaddrinfo|Will retry/);
});

test.each([
  ["ru", "Обновляться автоматически", "Автообновление выключено в amemo.toml или AMEMO_AUTO_UPDATE."],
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
  ["ru", "Обновление до 0.1.0a17 не встало: pack core 2.0.0: already loaded", "Попробовать снова"],
  ["en", "The update to 0.1.0a17 failed: pack core 2.0.0: already loaded", "Try again"],
] as const)("обновление не встало: причина и «Попробовать снова» (%s)", async (lang, text, retry) => {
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
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText(text)).toBeVisible();
  // строка сообщения службы не повторяется в «Сведениях службы»
  expect(screen.getAllByText(/0\.1\.0a17/)).toHaveLength(1);
  await user.click(within(alert).getByRole("button", { name: retry }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("приложение для Windows не перешло на новую версию: значок, без «Обновить сейчас»", async () => {
  const version = "0.1.0a2";
  resetUpdates({
    auto_locked: true,
    install: "source",
    state: "available",
    rolled_back: { version, reason: "amemo backup create --json: no space left", by: "app" },
  });
  vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn() } });
  try {
    await renderWithApp(
      <>
        <UpdatesSection />
        <UpdateBadge />
      </>,
    );
    expect(await screen.findByRole("link", { name: "Обновление не встало" })).toHaveAttribute(
      "data-kind",
      "failed",
    );
    expect(screen.getByRole("button", { name: "Попробовать снова" })).toBeInTheDocument();
    // приложение уже этой версии: «Обновить сейчас» новой не нашла бы
    expect(screen.queryByRole("button", { name: "Обновить сейчас" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Docker: кнопки установки нет, объяснение — как обновить", async () => {
  resetUpdates({ install: "docker" });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText(/обновите образ/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Обновить сейчас" })).toBeNull();
});

test("обновлять нечего — совета, как обновить, нет", async () => {
  resetUpdates({ install: "source", latest: null, state: "idle", message: "No updates available." });
  await renderWithApp(<UpdatesSection />);
  expect(await screen.findByText("Обновлений нет")).toBeInTheDocument();
  expect(screen.queryByText("Обновите тем же способом, каким ставили")).toBeNull();
});

test("служба без /updates — раздела нет, ошибок нет", async () => {
  server.use(
    http.get("/api/v1/updates", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Не найдено", status: 404 },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const { container } = await renderWithApp(<UpdatesSection />);
  await new Promise((r) => setTimeout(r, 50));
  expect(container.querySelector(".upd")).toBeNull();
});

test("служба перезапустилась на новой версии — плашка «перезагрузите страницу»", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <UpdatesSection />
      <ReloadBanner />
    </>,
  );
  await screen.findByText("amemo 0.1.0a1");
  expect(screen.queryByText(/перезагрузите страницу/)).toBeNull();
  resetUpdates({ current: "0.1.0a2", latest: null, state: "idle", message: "" });
  await user.click(screen.getByRole("button", { name: "Проверить сейчас" }));
  expect(await screen.findByText("amemo обновлён до 0.1.0a2 — перезагрузите страницу")).toBeInTheDocument();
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
  ["ru", "Обновлений нет", "Сведения службы"],
  ["en", "No updates available", "Service details"],
] as const)(
  "a known service message in %s is translated, with no raw details",
  async (locale, text, details) => {
    await changeLocale(locale);
    resetUpdates({ state: "idle", latest: null, message: "No updates available." });
    await renderWithApp(<UpdatesSection />);
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.queryByText(details)).toBeNull();
  },
);

test("в приложении для Windows «Обновить сейчас» просит само приложение, а совет службы на английском не виден", async () => {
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
    await user.click(await screen.findByRole("button", { name: "Обновить сейчас" }));
    expect(invoke).toHaveBeenCalledWith("update_now", {});
    expect(await screen.findByText("amemo ставит новую версию и перезапустится")).toBeInTheDocument();
    expect(screen.queryByText(/Install the new version/)).toBeNull();
    expect(screen.queryByText("Сведения службы")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("в приложении для Windows «Обновить сейчас» отвечает: ставится, новой пока нет, не встало", async () => {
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
    await user.click(await screen.findByRole("button", { name: "Обновить сейчас" }));
    // приложение ещё качает и ничего не ответило, а строка уже есть
    expect(await screen.findByText("amemo ставит новую версию и перезапустится")).toBeInTheDocument();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    answer(null);
    // рядом стоит «Доступна 0.1.0a2»: «Обновлений нет» ей противоречила бы
    expect(await screen.findByText("Для Windows новой версии пока нет")).toBeInTheDocument();
    expect(screen.queryByText("Обновлений нет")).toBeNull();
    invoke.mockRejectedValueOnce(reason);
    await user.click(screen.getByRole("button", { name: "Обновить сейчас" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Обновление не встало$/);
    await user.click(screen.getByRole("button", { name: "Подробнее" }));
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.getByRole("button", { name: "Обновить сейчас" })).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});
