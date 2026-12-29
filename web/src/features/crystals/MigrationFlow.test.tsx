import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { SettingsView } from "../settings/SettingsView";
import { migrationView } from "./migrationView";

const asLocalOwner = () =>
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));

afterEach(() => {
  migrationView.set(false);
  localStorage.clear();
});

async function openFlow() {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести заметки" }));
  expect(await screen.findByRole("heading", { name: "Переезд из другого приложения" })).toBeInTheDocument();
  return user;
}

test("the folder path is offered only to the owner of the local service; a .zip to everyone", async () => {
  await openFlow();
  expect(screen.getByText("Шаг 1 из 3 · Источник")).toBeInTheDocument();
  expect(screen.queryByLabelText("Папка")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
});

test("the first step offers three apps; Obsidian is chosen, the others change the texts and the files taken", async () => {
  const user = await openFlow();
  const apps = screen.getByRole("radiogroup", { name: "Откуда переезжаем" });
  expect(
    within(apps)
      .getAllByRole("radio")
      .map((r) => r.getAttribute("value")),
  ).toEqual(["obsidian", "notion", "evernote"]);
  expect(within(apps).getByRole("radio", { name: /Obsidian/ })).toBeChecked();
  await user.click(within(apps).getByRole("radio", { name: /Notion/ }));
  expect(screen.getByText("Архив выгрузки .zip")).toBeInTheDocument();
  expect(screen.getByLabelText("Архив выгрузки .zip")).toHaveAttribute("accept", ".zip,application/zip");
  await user.click(within(apps).getByRole("radio", { name: /Evernote/ }));
  const files = screen.getByLabelText("Файлы .enex или .zip");
  expect(files).toHaveAttribute("accept", ".enex,.zip,application/zip");
  expect(files).toHaveAttribute("multiple");
  expect(screen.getByText("Не переносятся: шифрованный текст, напоминания, история.")).toBeInTheDocument();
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
  await user.click(screen.getByRole("radio", { name: /Evernote/ }));
  await user.upload(screen.getByLabelText("Файлы .enex или .zip"), [
    new File(["<en-export/>"], "Работа.enex", { type: "application/xml" }),
    new File(["<en-export/>"], "Личное.enex", { type: "application/xml" }),
  ]);
  expect(await screen.findByRole("heading", { name: "Переезд из Evernote" })).toBeInTheDocument();
  expect(sent).toEqual([{ source: "evernote", upload_id: ["up-1", "up-2"] }]);
  expect(screen.getByText("Работа.enex, Личное.enex").parentElement).toHaveAttribute("data-tip", "");
  expect(screen.getByText("Зашифрованный текст")).toBeInTheDocument();
  expect(screen.getByText("Напоминания")).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Evernote");
});

test("a Notion folder: the preview names the app and its not-carried kinds", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.click(screen.getByRole("radio", { name: /Notion/ }));
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Export-1");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(await screen.findByRole("heading", { name: "Переезд из Notion" })).toBeInTheDocument();
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Notion")).toBeInTheDocument();
  expect(screen.getByText("Базы данных: виды, формулы и сам CSV")).toBeInTheDocument();
  expect(screen.getByText("Встраивания внешних сервисов")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Изменить" }));
  expect(screen.getByRole("radio", { name: /Notion/ })).toBeChecked();
});

test("preview with the service's numbers, the name of the new crystal, the run and «Остановить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Переезд из Obsidian" })).toBeInTheDocument();
  // the last folder of a long path is never the part that is cut
  const folder = screen.getByText("Vault", { selector: ".migr__path > :last-child" });
  expect(folder.parentElement).toHaveTextContent("/home/sample/Vault");
  // one line counts only what lies in the new crystal; the rest is folded
  expect(screen.getByText(/^208 заметок, /)).toBeVisible();
  expect(screen.getByText("Холсты .canvas")).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Подробно" }));
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Obsidian")).toBeVisible();
  expect(screen.getByText("Холсты .canvas")).toBeInTheDocument();
  // the documents of the vault are not copied, so the vault must stay
  expect(screen.getByText(/На месте: 31/)).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Vault");
  await user.clear(screen.getByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "основной");
  await user.click(screen.getByRole("button", { name: "Перенести 208 заметок" }));
  // the reason stands at the field and the cursor is in it
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveAccessibleDescription(
    "Такой кристалл уже есть",
  );
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveFocus();
  await user.clear(screen.getByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "Vault");
  await user.click(screen.getByRole("button", { name: "Перенести 208 заметок" }));
  expect(await screen.findByText("Переносим в кристалл «Vault»")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Остановить" }));
  expect(await screen.findByText("Перенос в «Vault» остановлен")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Продолжить перенос" })).toBeInTheDocument();
});

test("an error says the service's message and offers «Повторить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/нет");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Не получилось");
  expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("a window out of date offers «Обновить» instead of «Повторить»", async () => {
  asLocalOwner();
  server.use(http.post("*/api/v1/migrations/inspect", () => problem(403, "session_old")));
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/vault");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Окно устарело.");
  expect(within(alert).getByRole("button", { name: "Обновить" })).toBeInTheDocument();
  expect(within(alert).queryByRole("button", { name: "Повторить" })).toBeNull();
});

test("a vault without notes: nothing to start, other sources offered", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/пусто");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(await screen.findByText("В этой папке нет заметок Markdown")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать другую папку" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Перенести/ })).not.toBeInTheDocument());
});

test("in the desktop app the folder dialog picks the folder and previews it; the browser keeps the typed path", async () => {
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

test("a browser has no folder dialog: «Дальше» asks for the path and goes on with it", async () => {
  asLocalOwner();
  const user = await openFlow();
  const path = await screen.findByLabelText("Папка");
  expect(screen.queryByRole("button", { name: "Выбрать папку" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(path).toHaveAccessibleDescription("Укажите папку");
  expect(path).toHaveFocus();
});

test("a name that only the service knows is refused at its field, with the preview still there", async () => {
  asLocalOwner();
  server.use(
    http.post("*/api/v1/migrations", () =>
      HttpResponse.json(
        { type: "about:blank", title: "a crystal named Сад exists", status: 409, code: "crystal_exists" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  await user.clear(await screen.findByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "Сад");
  await user.click(screen.getByRole("button", { name: "Перенести 208 заметок" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Такой кристалл уже есть");
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Сад");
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
    await user.type(await screen.findByLabelText("Папка"), "/home/sample/Vault");
    await user.click(screen.getByRole("button", { name: "Дальше" }));
    expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
    // the crystal that already holds this source is chosen by itself
    await user.click(screen.getByRole("radio", { name: "В существующий" }));
    expect(selectTrigger("Кристалл")).toHaveTextContent("Vault");
    const changes = await screen.findByRole("region", { name: "Что изменится" });
    const line = (name: string) => within(changes).getByText(name).closest(".migr__line") as HTMLElement;
    expect(within(changes).getByText("Новых 3, изменённых 5")).toBeVisible();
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
    expect(screen.getByRole("button", { name: "Подтянуть 8 изменений" })).toBeEnabled();
    await user.click(within(mine).getByRole("radio", { name: "Заменить текстом из Obsidian" }));
    await user.click(screen.getByRole("button", { name: "Подтянуть 9 изменений" }));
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
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  const select = selectTrigger("Кристалл");
  expect(select).toHaveTextContent("Выберите кристалл");
  expect(screen.getByRole("button", { name: "Выберите кристалл" })).toBeDisabled();
  await user.click(select);
  expect(await screen.findByRole("option", { name: "Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Каталист" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Работа" }));
  expect(await screen.findByText("В этом кристалле ещё нет заметок из этого источника.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести 208 заметок" })).toBeEnabled();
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
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Рецепты");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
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
  expect(screen.getByRole("button", { name: "Перенести 3 заметки" })).toBeEnabled();
  await user.click(screen.getByRole("checkbox", { name: "Заменить заметки другой папки" }));
  expect(screen.queryByText(other)).toBeNull();
  expect(screen.queryByText(foreign)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Подтянуть 3 изменения" }));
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
  expect(screen.getByText("Пропущена 1 заметка: её облачный кристалл отключён")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подтянуть 2 изменения" })).toBeEnabled();
  expect(screen.queryByText("Изменятся в других кристаллах")).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Заменить текстом из Obsidian" }));
  expect(line("Изменятся в других кристаллах")).toHaveTextContent("1");
  expect(screen.getAllByText("Чужая.md").at(0)).toBeVisible();
  expect(screen.getByRole("button", { name: "Подтянуть 3 изменения" })).toBeEnabled();
});

test("exported notes that changed are not a first move, even when the crystal has no import of them yet", async () => {
  asLocalOwner();
  await intoLichnoe({ known: false, changed: 1, changed_list: ["Записка.md"] });
  expect(await screen.findByRole("button", { name: "Подтянуть 1 изменение" })).toBeEnabled();
  expect(screen.queryByText("В этом кристалле ещё нет заметок из этого источника.")).toBeNull();
});

test("an exported note edited in amemo: nothing to do while it is kept, one change when replaced", async () => {
  asLocalOwner();
  const { user, sent } = await intoLichnoe({ known: false, edited: 1, edited_list: ["Записка.md"] });
  expect(await screen.findByRole("button", { name: "Изменений нет" })).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "Заменить текстом из Obsidian" }));
  await user.click(screen.getByRole("button", { name: "Подтянуть 1 изменение" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ overwrite: true });
});

test("a new crystal of notes that are all unchanged in other crystals says so and has nothing to do", async () => {
  asLocalOwner();
  server.use(
    http.post("*/api/v1/migrations/inspect", () =>
      HttpResponse.json(inspected({ notes: 5, atoms: 0, same_elsewhere: 5, elsewhere: 0, edited: 0 })),
    ),
  );
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Выгрузка");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  const line = (await screen.findByText("Уже есть в других кристаллах, без изменений")).closest(
    ".migr__line",
  ) as HTMLElement;
  expect(line).toHaveTextContent("5");
  expect(screen.getByRole("button", { name: "Изменений нет" })).toBeDisabled();
});

test("the result of a created crystal says which notes were kept and why others were skipped", async () => {
  asLocalOwner();
  server.use(
    http.get("*/api/v1/migrations/:id", ({ params }) =>
      HttpResponse.json({
        id: String(params.id),
        source: "obsidian",
        state: "done",
        crystal: { id: "0193b7c2-0000-7000-8000-00000000c0f9", name: "Сад" },
        progress: { phase: "links", done: 3, total: 3 },
        started_at: "2026-12-22T10:00:00Z",
        finished_at: "2026-12-22T10:01:00Z",
        existing: false,
        overwrite: false,
        replace_other: false,
        report: {
          crystal: { id: "0193b7c2-0000-7000-8000-00000000c0f9", name: "Сад" },
          counts: {
            notes: 4,
            atoms: 1,
            revised: 0,
            same: 0,
            kept: 1,
            same_elsewhere: 0,
            elsewhere: 0,
            links: 0,
          },
          rejected: [],
          unused: [],
          missing: [],
          kept: ["Своя.md"],
          kept_during: [],
          elsewhere: [],
          skipped: [
            { path: "Справочник.md", code: "away", crystal: "Команда", reason: "x" },
            { path: "Общая.md", code: "cloud", reason: "x" },
          ],
          unsupported: [],
          warnings: ["Книга.md: the text below the amemo marker is not brought in: move it above the marker"],
        },
      }),
    ),
  );
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  await user.click(await screen.findByRole("button", { name: "Перенести 208 заметок" }));
  expect(await screen.findByText("Перенесена 1 заметка")).toBeInTheDocument();
  expect(screen.getByText("Сад")).toBeVisible();
  // the warnings of the run are on the result too, not only in the preview
  expect(
    screen.getByText("Книга.md: текст под отметкой amemo не перенесён: поднимите его выше"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Не перенесены 3 заметки" }));
  const why = (path: string) => screen.getByText(path).closest("li");
  expect(why("Справочник.md")).toHaveTextContent("лежит в кристалле «Команда»");
  expect(why("Общая.md")).toHaveTextContent("облачный кристалл: меняйте там");
  expect(why("Своя.md")).toHaveTextContent("изменена в amemo, осталась как есть");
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
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  await user.click(await screen.findByRole("button", { name: "Подтянуть 8 изменений" }));
  expect(
    await screen.findByText("Изменения перенесены в «Vault»", {}, { timeout: 8000 }),
  ).toBeInTheDocument();
  // one filled button: the rest of the result is one line and two that open
  expect(screen.getByRole("button", { name: "Открыть кристалл" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подробно" })).toHaveAttribute("aria-expanded", "false");
}, 15_000);

test("«В новый кристалл» goes back to the typed name", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  await user.type(await screen.findByLabelText("Имя нового кристалла"), " 2");
  await user.click(screen.getByRole("radio", { name: "В существующий" }));
  await choose(user, "Кристалл", "Основной");
  expect(await screen.findByRole("region", { name: "Что изменится" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Имя нового кристалла")).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "В новый кристалл" }));
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Сад 2");
});

test("the folder dialog can be tried again unless the desktop app lacks the command", async () => {
  asLocalOwner();
  const invoke = vi.fn().mockRejectedValue("Command pick_folder not found");
  invoke.mockRejectedValueOnce(new Error("unavailable"));
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = await openFlow();
    await user.click(await screen.findByRole("button", { name: "Выбрать папку" }));
    expect(await screen.findByText("Окно выбора не открылось: впишите путь.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Выбрать папку" })).toBeNull();
    await user.type(screen.getByLabelText("Папка"), "/home/sample/Vault");
    await user.click(screen.getByRole("button", { name: "Дальше" }));
    expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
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
  await user.type(await screen.findByLabelText("Папка"), "/home/sample/Выгрузка");
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  const line = (await screen.findByText("Изменятся в других кристаллах")).closest(
    ".migr__line",
  ) as HTMLElement;
  expect(line).toHaveTextContent("2");
  expect(screen.getByText("Записка.md")).toBeInTheDocument();
  const stays = screen.getByText("Останутся как есть").closest(".migr__line") as HTMLElement;
  expect(stays).toHaveTextContent("1");
  expect(screen.getByText("Своя.md")).toBeInTheDocument();
  expect(screen.getByText("1 заметка из облачного кристалла пропущена: меняйте её там")).toBeInTheDocument();
  // the button counts only the notes the new crystal gets
  expect(screen.getByRole("button", { name: "Перенести 3 заметки" })).toBeEnabled();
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
    await user.type(await screen.findByLabelText("Папка"), "/home/sample/Сад");
    await user.click(screen.getByRole("button", { name: "Дальше" }));
    await user.click(await screen.findByRole("button", { name: "Перенести 208 заметок" }));
    await user.click(await screen.findByRole("button", { name: "Остановить" }));
    await user.click(await screen.findByRole("button", { name: "Продолжить перенос" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ again_of: expect.any(String), crystal: expect.any(String) });
    // the service keeps the choice of the first run: the crystal was created by it
    expect(await screen.findByText(/^Перенесено \d+ заметок$/)).toBeInTheDocument();
  } finally {
    server.events.removeListener("request:start", listen);
  }
});
