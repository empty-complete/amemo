import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { SettingsView } from "../settings/SettingsView";
import { migrationView } from "./migrationView";

let folder: string | null;
const asLocalOwner = () => {
  folder = null;
  vi.stubGlobal("__TAURI__", { core: { invoke: async () => folder } });
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
};

async function pick(user: ReturnType<typeof userEvent.setup>, path: string) {
  folder = path;
  await user.click(await screen.findByRole("button", { name: "Выбрать папку" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeEnabled());
}

afterEach(() => {
  vi.unstubAllGlobals();
  migrationView.set(false);
  localStorage.clear();
});

async function openFlowWithClient() {
  const user = userEvent.setup();
  const { client } = await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести заметки" }));
  expect(await screen.findByRole("dialog", { name: "Перенести заметки" })).toBeInTheDocument();
  return { user, client };
}

async function openFlow() {
  return (await openFlowWithClient()).user;
}

test("the folder path is offered only to the owner of the local service; a .zip to everyone", async () => {
  await openFlow();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeDisabled();
  expect(screen.queryByLabelText("Папка")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
});

test("one window offers three apps and accepts the files of the chosen app", async () => {
  const user = await openFlow();
  expect(selectTrigger("Откуда")).toHaveTextContent("Obsidian");
  await choose(user, "Откуда", "Notion");
  expect(screen.getByText("Архив выгрузки .zip")).toBeInTheDocument();
  expect(screen.getByLabelText("Архив выгрузки .zip")).toHaveAttribute("accept", ".zip,application/zip");
  await choose(user, "Откуда", "Evernote");
  const files = screen.getByLabelText("Файлы .enex или .zip");
  expect(files).toHaveAttribute("accept", ".enex,.zip,application/zip");
  expect(files).toHaveAttribute("multiple");
  const skipped = screen.getByText("Не переносятся: шифрованный текст, напоминания, история.");
  expect(skipped.closest('[role="tooltip"]')).toBeInTheDocument();
  expect(skipped.closest(".settings__row")).toHaveTextContent("Откуда");
});

test("several .enex files are uploaded one by one and previewed as one Evernote source", async () => {
  const sent: unknown[] = [];
  let n = 0;
  server.use(
    http.post("*/api/v1/bundles/inspect", () => HttpResponse.json({ upload_id: `up-${++n}`, report: {} })),
    http.post("*/api/v1/migrations/inspect", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({
        source: "evernote",
        name: "Evernote",
        counts: {
          notes: 6,
          atoms: 6,
          folders: 2,
          tags: 4,
          links: 1,
          dangling: 2,
          files: 3,
          unused: 1,
          rejected: 0,
        },
        dangling: [],
        unused: [],
        unsupported: [
          { kind: "encrypted", count: 1 },
          { kind: "reminder", count: 1 },
        ],
        rejected: [],
        warnings: [],
      });
    }),
  );
  const user = await openFlow();
  await choose(user, "Откуда", "Evernote");
  await user.upload(screen.getByLabelText("Файлы .enex или .zip"), [
    new File(["<en-export/>"], "Работа.enex", { type: "application/xml" }),
    new File(["<en-export/>"], "Личное.enex", { type: "application/xml" }),
  ]);
  expect(await screen.findByLabelText("Имя нового кристалла")).toHaveValue("Evernote");
  expect(screen.getByText("Заметок: 6, связей: 1")).toBeVisible();
  expect(screen.queryByText(/^Не перенесём/)).toBeNull();
  expect(sent).toEqual([{ source: "evernote", upload_id: ["up-1", "up-2"] }]);
  await user.keyboard("{Escape}");
  expect(await screen.findByText("Выбор пропадёт.")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByText("Работа.enex, Личное.enex").parentElement).toHaveAttribute("data-tip", "");
  expect(screen.getByText("Зашифрованный текст")).toBeInTheDocument();
  expect(screen.getByText("Напоминания")).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Evernote");
});

test("a Notion folder: the preview names the app and its not-carried kinds", async () => {
  asLocalOwner();
  const user = await openFlow();
  await choose(user, "Откуда", "Notion");
  await pick(user, "/home/sample/Export-1");
  expect(await screen.findByLabelText("Имя нового кристалла")).toHaveValue("Notion");
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Notion")).toBeInTheDocument();
  expect(screen.getByText("Базы данных: виды, формулы и сам CSV")).toBeInTheDocument();
  expect(screen.getByText("Встраивания внешних сервисов")).toBeInTheDocument();
  expect(selectTrigger("Откуда")).toHaveTextContent("Notion");
});

test("preview with the service's numbers, the name of the new crystal, the run and «Остановить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await pick(user, "/home/sample/Vault");
  expect(await screen.findByText("Заметок: 208, связей: 640")).toBeVisible();
  expect(screen.getByRole("button", { name: "Другая папка" })).toBeEnabled();
  const dialog = screen.getByRole("dialog", { name: "Перенести заметки" });
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard("{Escape}");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Выбор пропадёт.");
  await user.click(within(dialog).getByRole("button", { name: "Назад" }));
  expect(within(dialog).getByText("Заметок: 208, связей: 640")).toBeVisible();
  // the last folder of a long path is never the part that is cut
  const folder = screen.getByText("Vault", { selector: ".migr__path > :last-child" });
  expect(folder.parentElement).toHaveTextContent("/home/sample/Vault");
  expect(screen.getByText("Не перенесём: 2")).toBeVisible();
  expect(screen.getByText("Холсты .canvas")).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Подробно" }));
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Obsidian")).toBeVisible();
  expect(screen.getByText("Холсты .canvas")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести" }).parentElement).toHaveClass("modal__foot");
  // the documents of the vault are not copied, so the vault must stay
  expect(screen.getByText(/Останутся в папке: 31 · Не нужны заметкам: 5/)).toBeInTheDocument();
  const field = screen.getByLabelText("Имя нового кристалла");
  const start = screen.getByRole("button", { name: "Перенести" });
  expect(field).toHaveValue("Vault");
  await user.clear(field);
  await user.type(field, "  основной  ");
  expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
  expect(field).toHaveFocus();
  expect(start).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(field).toHaveValue("  основной  ");
  await user.clear(field);
  await user.type(field, "Vault");
  expect(field).not.toHaveAttribute("aria-invalid");
  expect(start).toBeEnabled();
  await user.click(start);
  expect(await screen.findByText("Переносим в кристалл «Vault»")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Остановить" }));
  expect(await screen.findByText("Перенос в «Vault» остановлен")).toBeInTheDocument();
  expect(screen.getByText(/^Перенесен[аоы] \d+ замет/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Продолжить перенос" })).toBeInTheDocument();
});

test("an error says the service's message and offers «Повторить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await pick(user, "/home/sample/нет");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Не получилось");
  expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("a window out of date offers «Обновить» instead of «Повторить»", async () => {
  asLocalOwner();
  server.use(http.post("*/api/v1/migrations/inspect", () => problem(403, "session_old")));
  const user = await openFlow();
  await pick(user, "/home/sample/vault");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Окно устарело.");
  expect(within(alert).getByRole("button", { name: "Обновить" })).toBeInTheDocument();
  expect(within(alert).queryByRole("button", { name: "Повторить" })).toBeNull();
});

test("a vault without notes: nothing to start, other sources offered", async () => {
  asLocalOwner();
  const user = await openFlow();
  await pick(user, "/home/sample/пусто");
  const empty = await screen.findByText("В ней нет заметок");
  expect(empty.querySelector('.roundsign[data-tone="warning"]')).toBeInTheDocument();
  expect(empty.previousElementSibling).toHaveTextContent("Папка");
  expect(screen.getByRole("button", { name: "Другая папка" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeDisabled();
  folder = "/home/sample/Vault";
  await user.click(screen.getByRole("button", { name: "Другая папка" }));
  expect(await screen.findByLabelText("Имя нового кристалла")).toHaveValue("Vault");
});

test("in the desktop app the folder dialog picks the folder and previews it", async () => {
  asLocalOwner();
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/migrations/inspect", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(
        { type: "about:blank", title: "stop here", status: 503, code: "db_unavailable" },
        { status: 503, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  const invoke = vi.fn(async () => "C:\\Users\\anna\\Obsidian\\Vault");
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = await openFlow();
    // in the desktop app «Выбрать папку» itself opens the system dialog
    await user.click(await screen.findByRole("button", { name: "Выбрать папку" }));
    expect(invoke).toHaveBeenCalledWith("pick_folder", { initial: null });
    await waitFor(() =>
      expect(sent).toEqual([{ source: "obsidian", path: "C:\\Users\\anna\\Obsidian\\Vault" }]),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the browser offers archives even to a local owner, with no path input", async () => {
  asLocalOwner();
  vi.unstubAllGlobals();
  await openFlow();
  expect(screen.queryByRole("button", { name: "Выбрать папку" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeEnabled();
});

function watchStarts() {
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/migrations", async ({ request }) => {
      sent.push(await request.clone().json());
      return undefined;
    }),
  );
  return sent;
}

const otherCrystal = (name: string) => ({
  id: "0193b7c2-0000-7000-8000-00000000c0f1",
  name,
  main: false,
  created_at: "2026-12-01T10:00:00Z",
});

test("Enter sends nothing for a listed name in either NFC or decomposed form", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  db.crystals.push(otherCrystal("Ёлка"));
  const sent = watchStarts();
  const user = await openFlow();
  await pick(user, "/home/sample/Vault");
  const field = await screen.findByLabelText("Имя нового кристалла");
  const start = screen.getByRole("button", { name: "Перенести" });
  for (const name of ["ёлка", "  Е\u0308лка  "]) {
    await user.clear(field);
    await user.type(field, name);
    expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
    expect(start).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(field).toHaveValue(name);
    expect(field).toHaveFocus();
  }
  expect(sent).toEqual([]);
});

test("after a 409 the same preview can be submitted with a corrected name", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  const sent = watchStarts();
  const user = await openFlow();
  await pick(user, "/home/sample/Vault");
  const field = await screen.findByLabelText("Имя нового кристалла");
  const start = screen.getByRole("button", { name: "Перенести" });
  db.crystals.push(otherCrystal("Сад")); // created elsewhere after the list was read
  await user.clear(field);
  await user.type(field, "Сад");
  expect(start).toBeEnabled();
  expect(field).not.toHaveAttribute("aria-invalid");
  await user.click(start);
  expect(await screen.findByRole("alert")).toHaveTextContent("Кристалл с таким именем уже есть.");
  expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
  expect(field).toHaveValue("Сад");
  await waitFor(() => expect(field).toHaveFocus());
  expect(start).toBeDisabled();
  await user.type(field, " ");
  expect(start).toBeDisabled();
  await user.keyboard("{Enter}");
  await user.clear(field);
  await user.type(field, "сад{Enter}");
  expect(start).toBeDisabled();
  expect(sent).toHaveLength(1);
  expect(screen.getByText("Заметок: 208, связей: 640")).toBeVisible();
  await user.clear(field);
  await user.type(field, "Сад 2");
  expect(field).toHaveValue("Сад 2");
  expect(field).not.toHaveAttribute("aria-invalid");
  expect(start).toBeEnabled();
  await user.click(start);
  expect(await screen.findByText("Переносим в кристалл «Сад 2»")).toBeVisible();
  const source = { source: "obsidian", path: "/home/sample/Vault" };
  expect(sent).toEqual([
    { ...source, name: "Сад" },
    { ...source, name: "Сад 2" },
  ]);
});

test("only a fresh list showing the refused name free allows another submission", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  const sent = watchStarts();
  const { user, client } = await openFlowWithClient();
  await pick(user, "/home/sample/Vault");
  const field = await screen.findByLabelText("Имя нового кристалла");
  const start = screen.getByRole("button", { name: "Перенести" });
  const queryKey = q.crystals().queryKey;
  const before = client.getQueryData(queryKey);
  let release = () => {};
  const delayed = new Promise<void>((ready) => {
    release = ready;
  });
  server.use(
    http.get(
      "*/api/v1/crystals",
      async () => {
        await delayed;
        return HttpResponse.json(before);
      },
      { once: true },
    ),
  );
  const stale = client.invalidateQueries({ queryKey });
  const other = otherCrystal("Ёлка");
  db.crystals.push(other);
  try {
    await user.clear(field);
    await user.type(field, "Ёлка{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Кристалл с таким именем уже есть.");
  } finally {
    release();
    await act(() => stale);
  }
  expect(start).toBeDisabled();
  await user.clear(field);
  const typed = " Е\u0308лка ";
  await user.type(field, typed);
  expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
  const refresh = () => act(() => client.invalidateQueries({ queryKey }));
  act(() => {
    client.setQueryData(queryKey, (old) => old && { ...old });
  });
  expect(start).toBeDisabled();
  server.use(http.get("*/api/v1/crystals", () => problem(503, "db_unavailable"), { once: true }));
  await refresh();
  expect(start).toBeDisabled();
  await refresh();
  expect(start).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(sent).toHaveLength(1);
  other.name = "Зима";
  await refresh();
  await waitFor(() => expect(start).toBeEnabled());
  expect(field).toHaveValue(typed);
  expect(field).toHaveFocus();
  expect(field).not.toHaveAttribute("aria-invalid");
  expect(screen.getByText("Заметок: 208, связей: 640")).toBeVisible();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("progressbar")).toBeVisible();
  expect(sent[1]).toEqual({ source: "obsidian", path: "/home/sample/Vault", name: typed.trim() });
});

test("again into an existing crystal: changed and edited notes are listed, own edits stay unless replaced", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  db.crystals.push({
    id: "0193b7c2-0000-7000-8000-00000000c0f1",
    name: "Vault",
    main: false,
    created_at: "2026-12-01T10:00:00Z",
  });
  const sent: unknown[] = [];
  const listen = ({ request }: { request: Request }) => {
    if (request.method === "POST" && new URL(request.url).pathname === "/api/v1/migrations")
      void request
        .clone()
        .json()
        .then((b) => sent.push(b));
  };
  server.events.on("request:start", listen);
  try {
    const user = await openFlow();
    await pick(user, "/home/sample/Vault");
    expect(await screen.findByText("Заметок: 208, связей: 640")).toBeVisible();
    expect(screen.getByRole("button", { name: "Перенести" })).toBeDisabled();
    expect(screen.getByLabelText("Имя нового кристалла")).toHaveAccessibleDescription(
      "Кристалл с таким именем уже есть.",
    );
    // the crystal that already holds this source is chosen by itself
    await user.click(screen.getByRole("radio", { name: "В существующий" }));
    expect(selectTrigger("Кристалл")).toHaveTextContent("Vault");
    const changes = await screen.findByRole("region", { name: "Что изменится" });
    const line = (name: string) => within(changes).getByText(name).closest(".migr__line") as HTMLElement;
    expect(within(changes).queryByText("Заметок: 8, связей: 4")).toBeNull();
    expect(line("Всего заметок")).toHaveTextContent("212");
    expect(within(changes).getByText("Новых 3, изменённых 5, 4 связи")).toBeVisible();
    expect(screen.getByRole("button", { name: "Перенести" }).parentElement).toHaveClass("modal__foot");
    expect(line("Нет в источнике")).toHaveTextContent("2");
    expect(within(changes).getByText("Проекты/Мачта.md")).toBeInTheDocument();
    expect(within(changes).getByText("Проекты/Растяжки.md")).toBeInTheDocument();
    expect(
      within(changes).getByText("2 записей больше нет в источнике: они останутся в кристалле"),
    ).toBeInTheDocument();
    expect(within(changes).queryByText("Эти записи остаются в кристалле")).not.toBeInTheDocument();
    const mine = within(changes).getByRole("radiogroup", { name: "Мои правки в amemo: 1" });
    expect(within(mine).getByRole("radio", { name: "Оставить" })).toBeChecked();
    expect(within(changes).queryByRole("checkbox", { name: "Заменить заметки другой папки" })).toBeNull();
    expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
    await user.click(within(mine).getByRole("radio", { name: "Заменить текстом из Obsidian" }));
    expect(within(changes).getByText("Новых 3, изменённых 6, 4 связи")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Перенести" }));
    expect(await screen.findByText("Переносим в кристалл «Vault»")).toBeInTheDocument();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ crystal: "0193b7c2-0000-7000-8000-00000000c0f1", overwrite: true });
  } finally {
    server.events.removeListener("request:start", listen);
  }
});

test("«В существующий» chooses nothing by itself; a crystal without this source moves the notes", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  db.crystals.push(
    {
      id: "0193b7c2-0000-7000-8000-00000000c0f2",
      name: "Работа",
      main: false,
      created_at: "2026-12-01T10:00:00Z",
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000c0f3",
      name: "Каталист",
      main: false,
      purpose: "catalyst",
      created_at: "2026-12-01T10:00:00Z",
    },
  );
  const user = await openFlow();
  await pick(user, "/home/sample/Сад");
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  const select = selectTrigger("Кристалл");
  expect(select).toHaveTextContent("Выберите кристалл");
  expect(screen.getByRole("button", { name: "Перенести" })).toBeDisabled();
  await user.click(select);
  expect(await screen.findByRole("option", { name: "Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Каталист" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Работа" }));
  expect(await screen.findByText("В этом кристалле ещё нет заметок из этого источника.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
});

const none: string[] = [];
/** A preview as the service answers it; into only when a crystal is asked about. */
function inspected(
  counts: Record<string, number>,
  into?: Record<string, unknown>,
  more?: Record<string, unknown>,
) {
  return {
    source: "obsidian",
    name: "Рецепты",
    counts: {
      notes: 3,
      atoms: 3,
      folders: 0,
      tags: 0,
      links: 0,
      dangling: 0,
      files: 0,
      unused: 0,
      rejected: 0,
      ...counts,
    },
    dangling: [],
    unused: [],
    unsupported: [],
    rejected: [],
    warnings: [],
    holders: [],
    elsewhere_list: none,
    edited_list: none,
    cloud_list: [],
    away_list: [],
    ...more,
    ...(into
      ? {
          into: {
            ...{
              known: true,
              new: 0,
              changed: 0,
              same: 0,
              same_elsewhere: 0,
              edited: 0,
              other: 0,
              retired: 0,
            },
            ...{ moved: 0, elsewhere: 0, cloud: 0, away: 0, links: 0, missing: 0, missing_list: [] },
            ...{ changed_list: none, edited_list: none, edited_elsewhere_list: none, other_list: none },
            ...{ elsewhere_list: none, cloud_list: [], away_list: [], foreign: false },
            ...into,
          },
        }
      : {}),
  };
}

/** The crystal «Личное» and a preview of it with into; the requests to start a run are collected. */
async function intoLichnoe(into: Record<string, unknown>) {
  const { db } = await import("../../mocks/db");
  db.crystals.push({
    id: "0193b7c2-0000-7000-8000-00000000c0f2",
    name: "Личное",
    main: false,
    created_at: "2026-12-01T10:00:00Z",
  });
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/migrations/inspect", async ({ request }) => {
      const body = (await request.clone().json()) as { crystal?: string };
      if (!body.crystal) return undefined;
      return HttpResponse.json(inspected({}, { crystal: { id: body.crystal, name: "Личное" }, ...into }));
    }),
    http.post("*/api/v1/migrations", async ({ request }) => {
      sent.push((await request.clone().json()) as Record<string, unknown>);
      return undefined;
    }),
  );
  const user = await openFlow();
  await pick(user, "/home/sample/Рецепты");
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  await choose(user, "Кристалл", "Личное");
  return { user, sent };
}

test("notes of another vault at the same paths get their own box; a first move counts the notes written apart", async () => {
  asLocalOwner();
  const { user, sent } = await intoLichnoe({
    known: false,
    new: 1,
    same: 1,
    other: 2,
    other_list: ["README.md", "index.md"],
    foreign: true,
  });
  const other = "Уже есть 2 такие заметки из другой папки: добавятся вторые";
  const foreign = "Заметки из других источников не изменятся.";
  expect(await screen.findByText(other)).toBeInTheDocument();
  expect(screen.getByText(foreign)).toBeInTheDocument();
  // «Новые» counts the notes written apart; one identical file does not make it a pull of changes
  const line = (name: string) => screen.getByText(name).closest(".migr__line") as HTMLElement;
  expect(line("Новые")).toHaveTextContent("3");
  expect(screen.getByText("В этом кристалле ещё нет заметок из этого источника.")).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup", { name: /^Мои правки/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
  await user.click(screen.getByRole("checkbox", { name: "Заменить заметки другой папки" }));
  expect(screen.queryByText(other)).toBeNull();
  expect(screen.queryByText(foreign)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Перенести" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ replace_other: true, overwrite: false });
});

test("notes moved in the source count as changed; replacing names the records of other crystals it changes", async () => {
  asLocalOwner();
  const { user } = await intoLichnoe({
    changed: 2,
    moved: 2,
    same: 5,
    same_elsewhere: 1,
    retired: 1,
    edited: 1,
    changed_list: ["Архив/А.md", "Архив/Б.md"],
    edited_list: ["Чужая.md"],
    edited_elsewhere_list: ["Чужая.md"],
    cloud: 1,
    cloud_list: [{ path: "Общая.md", reason: "x", code: "cloud_detached" }],
  });
  const line = (name: string) => screen.getByText(name).closest(".migr__line") as HTMLElement;
  expect(await screen.findByText("Изменённые")).toBeInTheDocument();
  expect(line("Изменённые")).toHaveTextContent("2");
  expect(screen.getByText("Архив/А.md")).toBeInTheDocument();
  expect(line("Уже есть в других кристаллах, без изменений")).toHaveTextContent("1");
  expect(line("Слиты или устарели — пропускаются")).toHaveTextContent("1");
  expect(screen.getByText("Не перенесём: 3")).toBeVisible();
  expect(screen.getByText("Пропущена 1 заметка: её облачный кристалл отключён")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
  expect(screen.queryByText("Изменятся в других кристаллах")).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Заменить текстом из Obsidian" }));
  expect(line("Изменятся в других кристаллах")).toHaveTextContent("1");
  expect(screen.getByText("Изменённых 2")).toBeVisible();
  expect(screen.getByText("Не перенесём: 2")).toBeVisible();
  expect(screen.getAllByText("Чужая.md").at(0)).toBeVisible();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
});

test("exported notes that changed are not a first move, even when the crystal has no import of them yet", async () => {
  asLocalOwner();
  await intoLichnoe({ known: false, changed: 1, changed_list: ["Записка.md"] });
  await screen.findByRole("region", { name: "Что изменится" });
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
  expect(screen.queryByText("В этом кристалле ещё нет заметок из этого источника.")).toBeNull();
});

test("an exported note edited in amemo: nothing to do while it is kept, one change when replaced", async () => {
  asLocalOwner();
  const { user, sent } = await intoLichnoe({ known: false, edited: 1, edited_list: ["Записка.md"] });
  expect(await screen.findByRole("button", { name: "Изменений нет" })).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "Заменить текстом из Obsidian" }));
  await user.click(screen.getByRole("button", { name: "Перенести" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ overwrite: true });
});

test("the preview separates notes to move, one left out and the total in the source", async () => {
  asLocalOwner();
  const preview = inspected({ notes: 8, atoms: 7, links: 7, same_elsewhere: 1 });
  server.use(http.post("*/api/v1/migrations/inspect", () => HttpResponse.json(preview)));
  const user = await openFlow();
  await pick(user, "/home/sample/Выгрузка");
  expect(await screen.findByText("Заметок: 7, связей: 7")).toBeVisible();
  expect(screen.getByText("Не перенесём: 1")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Подробно" }));
  expect(screen.getByText("Всего заметок").closest(".migr__line")).toHaveTextContent("8");
  try {
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByText("Notes: 7, links: 7")).toBeVisible();
    expect(screen.getByText("Not moved: 1")).toBeVisible();
    expect(screen.getByText("Total notes").closest(".migr__line")).toHaveTextContent("8");
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

test("a new crystal of notes that are all unchanged in other crystals says so and has nothing to do", async () => {
  asLocalOwner();
  server.use(
    http.post("*/api/v1/migrations/inspect", () =>
      HttpResponse.json(inspected({ notes: 5, atoms: 0, same_elsewhere: 5, elsewhere: 0, edited: 0 })),
    ),
  );
  const user = await openFlow();
  await pick(user, "/home/sample/Выгрузка");
  const line = (await screen.findByText("Уже есть в других кристаллах, без изменений")).closest(
    ".migr__line",
  ) as HTMLElement;
  expect(line).toHaveTextContent("5");
  expect(screen.getByText("0 заметок")).toBeVisible();
  expect(screen.getByText("Не перенесём: 5")).toBeVisible();
  expect(screen.getByRole("button", { name: "Изменений нет" })).toBeDisabled();
});

test("the preview and result count the same notes left out and the list explains each reason", async () => {
  asLocalOwner();
  const counts = { notes: 6, atoms: 1, same_elsewhere: 2 };
  const away = { path: "Справочник.md", code: "away", crystal: "Команда", reason: "x" };
  const cloud = { path: "Общая.md", code: "cloud", reason: "x" };
  const preview = inspected({ ...counts, edited: 1 }, undefined, {
    name: "Сад",
    edited_list: ["Своя.md"],
    away_list: [away],
    cloud_list: [cloud],
  });
  server.use(
    http.post("*/api/v1/migrations/inspect", () => HttpResponse.json(preview)),
    http.get("*/api/v1/migrations/:id", ({ params }) =>
      HttpResponse.json({
        id: String(params.id),
        source: "obsidian",
        state: "done",
        crystal: { id: "0193b7c2-0000-7000-8000-00000000c0f9", name: "Сад" },
        progress: { phase: "links", done: counts.notes, total: counts.notes },
        started_at: "2026-12-22T10:00:00Z",
        finished_at: "2026-12-22T10:01:00Z",
        existing: false,
        overwrite: false,
        replace_other: false,
        report: {
          crystal: { id: "0193b7c2-0000-7000-8000-00000000c0f9", name: "Сад" },
          counts: { ...counts, revised: 0, same: 0, kept: 1, elsewhere: 0, links: 0 },
          rejected: [],
          unused: [],
          missing: [],
          kept: ["Своя.md"],
          kept_during: [],
          elsewhere: [],
          skipped: [away, cloud],
          unsupported: [],
          warnings: ["Книга.md: the text below the amemo marker is not brought in: move it above the marker"],
        },
      }),
    ),
  );
  const user = await openFlow();
  await pick(user, "/home/sample/Сад");
  expect(await screen.findByText("Не перенесём: 5")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Перенести" }));
  expect(await screen.findByText("Перенесена 1 заметка")).toBeInTheDocument();
  const dialog = screen.getByRole("dialog", { name: "Перенести заметки" });
  expect(within(dialog).getByText("Сад")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Подробно" }));
  // the warnings of the run are on the result too, not only in the preview
  expect(
    screen.getByText("Книга.md: текст под отметкой amemo не перенесён: поднимите его выше"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Не перенесено 5 заметок" }));
  const why = (path: string) => screen.getByText(path).closest("li");
  expect(why("Справочник.md")).toHaveTextContent("лежит в кристалле «Команда»");
  expect(why("Общая.md")).toHaveTextContent("облачный кристалл: меняйте там");
  expect(why("Своя.md")).toHaveTextContent("изменена в amemo, осталась как есть");
  const unchanged = "Уже есть в других кристаллах, без изменений — 2";
  expect(screen.getByText(unchanged).closest("li")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Скопировать список" }));
  expect(await navigator.clipboard.readText()).toContain(unchanged);
});

test("the result of a run into an existing crystal says the changes were moved and what stayed", async () => {
  asLocalOwner();
  const { db } = await import("../../mocks/db");
  db.crystals.push({
    id: "0193b7c2-0000-7000-8000-00000000c0f1",
    name: "Vault",
    main: false,
    created_at: "2026-12-01T10:00:00Z",
  });
  const user = await openFlow();
  await pick(user, "/home/sample/Vault");
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  await screen.findByRole("region", { name: "Что изменится" });
  await user.click(screen.getByRole("button", { name: "Перенести" }));
  expect(
    await screen.findByText("Изменения перенесены в «Vault»", {}, { timeout: 8000 }),
  ).toBeInTheDocument();
  // one filled button: the rest of the result is one line and two that open
  expect(screen.getByRole("button", { name: "Открыть" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подробно" })).toHaveAttribute("aria-expanded", "false");
}, 15_000);

test("switching targets keeps the typed name and the chosen crystal", async () => {
  asLocalOwner();
  const user = await openFlow();
  await pick(user, "/home/sample/Сад");
  await user.type(await screen.findByLabelText("Имя нового кристалла"), " 2");
  await user.click(screen.getByRole("radio", { name: "В существующий" }));
  await choose(user, "Кристалл", "Основной");
  expect(await screen.findByRole("region", { name: "Что изменится" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Имя нового кристалла")).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "В новый кристалл" }));
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Сад 2");
  await user.keyboard("{Escape}");
  await user.click(await screen.findByRole("button", { name: "Назад" }));
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Сад 2");
  await user.click(screen.getByRole("radio", { name: "В существующий" }));
  expect(selectTrigger("Кристалл")).toHaveTextContent("Основной");
});

test("a new crystal tells which records of other crystals the notes with amemo_id change", async () => {
  asLocalOwner();
  server.use(
    http.post("*/api/v1/migrations/inspect", () =>
      HttpResponse.json({
        source: "obsidian",
        name: "Выгрузка",
        counts: {
          notes: 7,
          atoms: 3,
          folders: 0,
          tags: 0,
          links: 0,
          dangling: 0,
          files: 0,
          unused: 0,
          rejected: 0,
          elsewhere: 2,
          edited: 1,
        },
        dangling: [],
        unused: [],
        unsupported: [],
        rejected: [],
        warnings: [],
        holders: [],
        elsewhere_list: ["Записка.md", "Вторая.md"],
        edited_list: ["Своя.md"],
        cloud_list: [{ path: "Общая.md", reason: "connected cloud crystal", code: "cloud" }],
        away_list: [],
      }),
    ),
  );
  const user = await openFlow();
  await pick(user, "/home/sample/Выгрузка");
  const line = (await screen.findByText("Изменятся в других кристаллах")).closest(
    ".migr__line",
  ) as HTMLElement;
  expect(line).toHaveTextContent("2");
  expect(screen.getByText("3 заметки")).toBeVisible();
  expect(screen.getByText("Записка.md")).toBeInTheDocument();
  const stays = screen.getByText("Останутся как есть").closest(".migr__line") as HTMLElement;
  expect(stays).toHaveTextContent("1");
  expect(screen.getByText("Своя.md")).toBeInTheDocument();
  expect(screen.getByText("1 заметка из облачного кристалла пропущена: меняйте её там")).toBeInTheDocument();
  expect(screen.getByText("Не перенесём: 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Перенести" })).toBeEnabled();
});

test("«Продолжить перенос» continues the same run: the service keeps its choice", async () => {
  asLocalOwner();
  const sent: Record<string, unknown>[] = [];
  const listen = ({ request }: { request: Request }) => {
    if (request.method === "POST" && new URL(request.url).pathname === "/api/v1/migrations")
      void request
        .clone()
        .json()
        .then((b) => sent.push(b as Record<string, unknown>));
  };
  server.events.on("request:start", listen);
  try {
    const user = await openFlow();
    await pick(user, "/home/sample/Сад");
    await user.click(await screen.findByRole("button", { name: "Перенести" }));
    await user.click(await screen.findByRole("button", { name: "Остановить" }));
    await user.click(await screen.findByRole("button", { name: "Продолжить перенос" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ again_of: expect.any(String), crystal: expect.any(String) });
    // the service keeps the choice of the first run: the crystal was created by it
    expect(await screen.findByText("Перенесено 208 заметок")).toBeInTheDocument();
  } finally {
    server.events.removeListener("request:start", listen);
  }
});

test("the folder dialog can be tried again unless the desktop app lacks the command", async () => {
  asLocalOwner();
  const invoke = vi.fn().mockRejectedValue("Command pick_folder not found");
  invoke.mockRejectedValueOnce(new Error("unavailable"));
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = await openFlow();
    await user.click(await screen.findByRole("button", { name: "Выбрать папку" }));
    expect(await screen.findByText("Не удалось открыть окно выбора папки.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Выбрать папку" })).toBeNull();
    expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});
