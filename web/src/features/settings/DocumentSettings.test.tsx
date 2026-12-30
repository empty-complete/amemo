import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DocumentSettings } from "./DocumentSettings";
import { SettingsMessage } from "./Message";
import { SearchRows } from "./SearchRows";

const view = (over: Record<string, unknown> = {}) => ({
  docs: { path: null as string | null, exists: false, locked: false },
  search: {
    semantic: "used",
    reason: null as string | null,
    on: true,
    locked: false,
    state: "works",
    why: null as string | null,
    missing: null as number | null,
  },
  ocr: {
    mode: "auto",
    languages: ["rus", "eng"],
    choices: ["rus", "eng"],
    installed: ["eng", "rus"],
    working: ["rus", "eng"],
    locked: false,
  },
  config: "/home/anna/.config/amemo/amemo.toml",
  ...over,
});

function serve(start = view()) {
  const sent: unknown[] = [];
  let now = start;
  server.use(
    http.get("*/api/v1/settings/documents", () => HttpResponse.json(now)),
    http.put("*/api/v1/settings/documents", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      if ("semantic" in body)
        now = {
          ...now,
          search: {
            semantic: "unavailable",
            reason: "backend_disabled",
            on: !!body.semantic,
            locked: false,
            state: "off",
            why: null,
            missing: null,
          },
        };
      if ("docs" in body) now = { ...now, docs: { path: body.docs as string, exists: true, locked: false } };
      return HttpResponse.json(now);
    }),
  );
  return sent;
}

test("documents folder and scan recognition: what acts now, and changes are sent", async () => {
  const sent = serve();
  const user = userEvent.setup();
  await renderWithApp(<DocumentSettings />);
  const folder = await screen.findByRole("textbox", { name: "Папка документов" });
  expect(folder).toHaveAttribute("placeholder", "Не задана");
  // the search by meaning stands in «Общие»
  expect(screen.getByRole("switch", { name: "Распознавать сканы" })).toBeChecked();
  // the chips name the languages: no second line «Распознаёт: …»
  expect(screen.queryByText(/^Распознаёт/)).toBeNull();
  await user.type(folder, "/home/anna/Документы{Enter}");
  await waitFor(() => expect(sent).toEqual([{ docs: "/home/anna/Документы" }]));
  await user.click(screen.getByRole("button", { name: "Убрать Английский" }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ ocr_languages: ["rus"] }));
  await user.click(screen.getByRole("switch", { name: "Распознавать сканы" }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ ocr: "none" }));
});

test("the search by meaning is one switch, without a line that repeats it", async () => {
  const sent = serve();
  const user = userEvent.setup();
  await renderWithApp(<SearchRows />);
  const search = await screen.findByRole("switch", { name: "Поиск по смыслу" });
  expect(search).toBeChecked();
  await user.click(search);
  await waitFor(() => expect(search).not.toBeChecked());
  expect(sent).toEqual([{ semantic: false }]);
  expect(screen.queryByText(/^(Работает|Выключен)$/)).toBeNull();
  // the model is there: nothing to download
  expect(screen.queryByText("Модель поиска")).toBeNull();
});

test("in the desktop app the folder button opens the system dialog and saves the chosen folder", async () => {
  const sent = serve();
  const invoke = vi.fn(async () => "C:\\Users\\anna\\Документы");
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<DocumentSettings />);
    await user.click(await screen.findByRole("button", { name: "Выбрать" }));
    expect(invoke).toHaveBeenCalledWith("pick_folder", { initial: null });
    await waitFor(() => expect(sent).toEqual([{ docs: "C:\\Users\\anna\\Документы" }]));
    expect(await screen.findByText("C:\\Users\\anna\\Документы")).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a browser has no folder dialog: the path is typed", async () => {
  serve();
  await renderWithApp(<DocumentSettings />);
  await screen.findByRole("textbox", { name: "Папка документов" });
  expect(screen.queryByRole("button", { name: "Выбрать" })).toBeNull();
});

test("settings the service environment sets are shown and cannot be changed here", async () => {
  serve(
    view({
      docs: { path: "/srv/docs", exists: true, locked: true },
      search: {
        semantic: "unavailable",
        reason: "backend_disabled",
        on: false,
        locked: true,
        state: "off",
        why: null,
        missing: null,
      },
    }),
  );
  await renderWithApp(
    <>
      <DocumentSettings />
      <SearchRows />
    </>,
  );
  expect(await screen.findByRole("textbox", { name: "Папка документов" })).toBeDisabled();
  expect(screen.getByRole("switch", { name: "Поиск по смыслу" })).toBeDisabled();
  expect(screen.getAllByText("Задано администратором")).toHaveLength(2);
});

test("a configured language that is not downloaded is not chosen, and turning recognition on says what it downloads", async () => {
  const sent: unknown[] = [];
  let release: () => void = () => {};
  server.use(
    http.get("*/api/v1/settings/documents", () =>
      HttpResponse.json(
        view({
          ocr: {
            mode: "none",
            languages: ["rus", "eng", "deu"],
            choices: ["rus", "eng", "deu"],
            installed: ["deu"],
            working: ["deu"],
            locked: false,
          },
        }),
      ),
    ),
    http.put("*/api/v1/settings/documents", async ({ request }) => {
      sent.push(await request.json());
      await new Promise<void>((done) => {
        release = done;
      });
      return HttpResponse.json(view());
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentSettings />);
  const toggle = await screen.findByRole("switch", { name: "Распознавать сканы" });
  expect(screen.queryByRole("combobox")).toBeNull();
  await user.click(toggle);
  expect(await screen.findByText("Скачиваем: Русский")).toBeInTheDocument();
  expect(screen.getByText("Скачиваем: Английский")).toBeInTheDocument();
  expect(toggle).toBeChecked();
  expect(toggle).toBeEnabled();
  expect(sent).toEqual([{ ocr: "tesseract" }]);
  release();
});

test("recognition is on, but no language is downloaded: the row says why", async () => {
  const ocr = { languages: ["rus"], choices: ["rus", "eng"], installed: [], working: [], locked: false };
  serve(view({ ocr: { mode: "auto", ...ocr } }));
  await renderWithApp(<DocumentSettings />);
  const label = await screen.findByText("Языки сканов");
  const sign = label.querySelector("button");
  if (!sign) throw new Error("Missing language warning");
  await userEvent.click(sign);
  expect(await screen.findByText("Без языка сканы не читаются.")).toBeInTheDocument();
});

test.each(["success", "failure"])("folder and switch save during a language download: %s", async (end) => {
  const sent: unknown[] = [];
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const ocr = { ...view().ocr, mode: "tesseract", languages: ["rus"], installed: ["rus"], working: ["rus"] };
  let now = view({ ocr });
  server.use(
    http.get("*/api/v1/settings/documents", () => HttpResponse.json(now)),
    http.put("*/api/v1/settings/documents", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      if ("ocr_languages" in body) {
        const late = view({ ocr: { ...view().ocr, mode: "tesseract" } });
        await wait;
        if (end === "failure")
          return HttpResponse.json(
            { type: "about:blank", title: "Download failed", status: 502, code: "download_failed" },
            { status: 502, headers: { "Content-Type": "application/problem+json" } },
          );
        now = { ...now, ocr: { ...now.ocr, languages: ["rus", "eng"], installed: ["rus", "eng"] } };
        return HttpResponse.json(late);
      }
      if ("docs" in body) now = { ...now, docs: { path: "/docs", exists: true, locked: false } };
      if ("ocr" in body) now = { ...now, ocr: { ...now.ocr, mode: "none", working: [] } };
      return HttpResponse.json(now);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentSettings />);
  await user.click(await screen.findByRole("combobox", { name: "Языки сканов" }));
  await user.click(screen.getByRole("option", { name: "Английский" }));
  await waitFor(() => expect(sent).toEqual([{ ocr_languages: ["rus", "eng"] }]));
  expect(await screen.findByText("Скачиваем: Английский")).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Языки сканов" })).toBeDisabled();
  const folder = screen.getByRole("textbox", { name: "Папка документов" });
  const toggle = screen.getByRole("switch", { name: "Распознавать сканы" });
  expect(folder).toBeEnabled();
  expect(toggle).toBeEnabled();
  await user.type(folder, "/docs{Enter}");
  await waitFor(() => expect(sent.at(-1)).toEqual({ docs: "/docs" }));
  await waitFor(() => expect(folder).toBeEnabled());
  await user.click(toggle);
  expect(toggle).not.toBeChecked();
  await waitFor(() => expect(sent.at(-1)).toEqual({ ocr: "none" }));
  expect(screen.getByText("Скачиваем: Английский")).toBeInTheDocument();
  release();
  if (end === "failure") {
    expect(await screen.findByText("Не скачался")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeEnabled();
  }
  await waitFor(() => expect(screen.queryByText("Скачиваем: Английский")).toBeNull());
  expect(toggle).not.toBeChecked();
  expect(folder).toHaveValue("/docs");
});

test.each([
  ["unavailable", "no_package", null, "Не работает: нет пакета поиска по смыслу"],
  ["unavailable", "no_model", null, "Нужна модель, 250 МБ"],
  ["loading", null, 12, "Осталось 12 записей"],
])("the semantic search row says what is really going on: %s %s", async (state, why, missing, text) => {
  server.use(
    http.get("*/api/v1/settings/documents", () =>
      HttpResponse.json(
        view({
          search: {
            semantic: "unavailable",
            reason: "no_active_model",
            on: true,
            locked: false,
            state,
            why,
            missing,
          },
        }),
      ),
    ),
  );
  await renderWithApp(<SearchRows />);
  expect(await screen.findByText(text)).toBeInTheDocument();
});

test("a mistyped folder gets its own message under the field, not «Уже решено»", async () => {
  server.use(
    http.get("*/api/v1/settings/documents", () => HttpResponse.json(view())),
    http.put("*/api/v1/settings/documents", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "not_a_folder",
          detail: "docs: no folder /home/anna/Докуметы",
        },
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentSettings />);
  await user.type(
    await screen.findByRole("textbox", { name: "Папка документов" }),
    "/home/anna/Докуметы{Enter}",
  );
  expect(await screen.findByText("Нет папки /home/anna/Докуметы. Укажите полный путь.")).toBeInTheDocument();
  expect(screen.queryByText(/Уже решено/)).toBeNull();
});

test("a missing search model is downloaded only by «Скачать», with its size and the progress", async () => {
  const total = 250 * 1048576;
  const missing = view({
    search: {
      semantic: "unavailable",
      reason: "model_missing",
      on: true,
      locked: false,
      state: "unavailable",
      why: "no_model",
      missing: null,
      download: { state: "idle", bytes: 0, total, error: null },
    },
  });
  serve(missing);
  let posted = 0;
  const fetching = {
    ...missing,
    search: {
      ...missing.search,
      download: { state: "downloading", bytes: 120 * 1048576, total, error: null },
    },
  };
  let ready = false;
  const done = {
    ...view(),
    search: { ...view().search, download: { state: "done", bytes: total, total, error: null } },
  };
  server.use(
    http.get("*/api/v1/settings/documents", () =>
      HttpResponse.json(ready ? done : posted ? fetching : missing),
    ),
    http.post("*/api/v1/settings/documents/model", () => {
      posted += 1;
      return HttpResponse.json(fetching, { status: 202 });
    }),
  );
  const user = userEvent.setup();
  const { client } = await renderWithApp(
    <>
      <SearchRows />
      <SettingsMessage />
    </>,
  );
  expect(await screen.findByText("Нужна модель, 250 МБ")).toBeInTheDocument();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByText("Модель поиска")).toBeNull();
  expect(posted).toBe(0);
  await user.click(screen.getByRole("button", { name: "Скачать" }));
  expect(await screen.findByText("Скачано 120 из 250 МБ")).toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Модель поиска" })).toHaveAttribute(
    "value",
    String(120 * 1048576),
  );
  expect(posted).toBe(1);
  expect(screen.queryByRole("button", { name: "Скачать" })).toBeNull();
  ready = true;
  await act(() => client.invalidateQueries({ queryKey: ["settings-documents"] }));
  expect(await screen.findByText("Поиск по смыслу включён")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Поиск по смыслу" })).toBeChecked();
});
