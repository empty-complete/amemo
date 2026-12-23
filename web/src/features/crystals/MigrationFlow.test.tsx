import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { CrystalsSection } from "../settings/CrystalsSection";
import { migrationView } from "./migrationView";

const asLocalOwner = () =>
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));

afterEach(() => {
  migrationView.set(false);
  localStorage.clear();
});

async function openFlow() {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Переехать из другого приложения" }));
  expect(await screen.findByRole("heading", { name: "Переезд из другого приложения" })).toBeInTheDocument();
  return user;
}

test("the folder path is offered only to the owner of the local service; a .zip to everyone", async () => {
  await openFlow();
  expect(screen.getByText("Шаг 1 из 3 · Источник")).toBeInTheDocument();
  expect(screen.queryByLabelText("Папка на этом компьютере")).not.toBeInTheDocument();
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
  expect(screen.getByText("Папки .obsidian, .trash и .git пропускаются.")).toBeInTheDocument();
  await user.click(within(apps).getByRole("radio", { name: /Notion/ }));
  expect(screen.getByText("Архив выгрузки .zip")).toBeInTheDocument();
  expect(screen.getByLabelText("Архив выгрузки .zip")).toHaveAttribute("accept", ".zip,application/zip");
  await user.click(within(apps).getByRole("radio", { name: /Evernote/ }));
  const files = screen.getByLabelText("Файлы .enex");
  expect(files).toHaveAttribute("accept", ".enex,.zip,application/zip");
  expect(files).toHaveAttribute("multiple");
  expect(
    screen.getByText("Зашифрованный текст, напоминания и история заметок не переносятся."),
  ).toBeInTheDocument();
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
  await user.upload(screen.getByLabelText("Файлы .enex"), [
    new File(["<en-export/>"], "Работа.enex", { type: "application/xml" }),
    new File(["<en-export/>"], "Личное.enex", { type: "application/xml" }),
  ]);
  expect(await screen.findByRole("heading", { name: "Переезд из Evernote" })).toBeInTheDocument();
  expect(sent).toEqual([{ source: "evernote", upload_id: ["up-1", "up-2"] }]);
  expect(screen.getByText("Работа.enex, Личное.enex")).toBeInTheDocument();
  expect(screen.getByText("Зашифрованный текст")).toBeInTheDocument();
  expect(screen.getByText("Напоминания")).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Evernote");
});

test("a Notion folder: the preview names the app and its not-carried kinds", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.click(screen.getByRole("radio", { name: /Notion/ }));
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Export-1");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Переезд из Obsidian" })).toBeInTheDocument();
  const notes = screen.getByText("Заметки").closest(".migr__line") as HTMLElement;
  // «Заметки» counts only what lies in the new crystal
  expect(notes).toHaveTextContent("208");
  expect(notes).not.toHaveTextContent("из");
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Obsidian")).toBeInTheDocument();
  expect(screen.getByText("Холсты .canvas")).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Vault");
  await user.clear(screen.getByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "основной");
  expect(screen.getByRole("alert")).toHaveTextContent("Кристалл «Основной» уже есть.");
  expect(screen.getByRole("button", { name: "Перенести 208 заметок" })).toBeDisabled();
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/нет");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Не получилось");
  expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("a vault without notes: nothing to start, other sources offered", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/пусто");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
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

test("a browser has no folder dialog: only the typed path", async () => {
  asLocalOwner();
  await openFlow();
  expect(await screen.findByLabelText("Папка на этом компьютере")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать папку" })).toBeDisabled();
});

test("again into an existing crystal: a taken name leads there; changed and edited notes are listed, edits stay unless ticked", async () => {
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
    await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
    await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
    expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Кристалл «Vault» уже есть.");
    await user.click(screen.getByRole("button", { name: "Подтянуть изменения в «Vault»" }));
    expect(screen.getByRole("radio", { name: "В существующий" })).toBeChecked();
    expect(selectTrigger("Кристалл")).toHaveTextContent("Vault");
    expect(screen.getByRole("heading", { name: "В источнике" })).toBeInTheDocument();
    const changes = await screen.findByRole("region", { name: "Что изменится" });
    const line = (name: string) => within(changes).getByText(name).closest(".migr__line") as HTMLElement;
    expect(line("Новые")).toHaveTextContent("3");
    expect(line("Изменённые")).toHaveTextContent("5");
    expect(line("Нет в источнике")).toHaveTextContent("2");
    expect(within(changes).getByText("Проекты/Мачта.md")).toBeInTheDocument();
    expect(within(changes).getByText("1 заметка изменена в amemo — останется как есть")).toBeInTheDocument();
    expect(
      within(changes).getByText("2 записей больше нет в источнике: они останутся в кристалле"),
    ).toBeInTheDocument();
    expect(within(changes).queryByText("Эти записи остаются в кристалле")).not.toBeInTheDocument();
    const box = within(changes).getByRole("checkbox", { name: "Заменить и изменённые в amemo" });
    expect(box).not.toBeChecked();
    expect(within(changes).queryByRole("checkbox", { name: "Заменить заметки другой папки" })).toBeNull();
    expect(screen.getByRole("button", { name: "Подтянуть 8 изменений" })).toBeEnabled();
    await user.click(box);
    // the sentence that says the opposite of the ticked box goes away
    expect(within(changes).queryByText("1 заметка изменена в amemo — останется как есть")).toBeNull();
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Рецепты");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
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
  const other =
    "2 заметки с теми же путями есть в другой папке Obsidian этого кристалла: будут записаны отдельно";
  const foreign = "В кристалле есть заметки другого источника: они не трогаются.";
  expect(await screen.findByText(other)).toBeInTheDocument();
  expect(screen.getByText(foreign)).toBeInTheDocument();
  // «Новые» counts the notes written apart; one identical file does not make it a pull of changes
  const line = (name: string) => screen.getByText(name).closest(".migr__line") as HTMLElement;
  expect(line("Новые")).toHaveTextContent("3");
  expect(screen.getByText("В этом кристалле ещё нет заметок из этого источника.")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Заменить и изменённые в amemo" })).toBeNull();
  expect(screen.getByRole("button", { name: "Перенести 3 заметки" })).toBeEnabled();
  await user.click(screen.getByRole("checkbox", { name: "Заменить заметки другой папки" }));
  expect(screen.queryByText(other)).toBeNull();
  expect(screen.queryByText(foreign)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Подтянуть 3 изменения" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ replace_other: true, overwrite: false });
});

test("notes moved in the source count as changed; the box names the records of other crystals it changes", async () => {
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
  expect(
    screen.getByText(
      "1 заметка относится к отключённому облачному кристаллу: подключите его, чтобы изменить",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подтянуть 2 изменения" })).toBeEnabled();
  expect(screen.queryByText("Изменятся в других кристаллах")).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Заменить и изменённые в amemo" }));
  expect(line("Изменятся в других кристаллах")).toHaveTextContent("1");
  expect(screen.getByText("Чужая.md")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подтянуть 3 изменения" })).toBeEnabled();
});

test("exported notes that changed are not a first move, even when the crystal has no import of them yet", async () => {
  asLocalOwner();
  await intoLichnoe({ known: false, changed: 1, changed_list: ["Записка.md"] });
  expect(await screen.findByRole("button", { name: "Подтянуть 1 изменение" })).toBeEnabled();
  expect(screen.queryByText("В этом кристалле ещё нет заметок из этого источника.")).toBeNull();
});

test("an exported note edited in amemo: nothing to do without the box, one change with it", async () => {
  asLocalOwner();
  const { user, sent } = await intoLichnoe({ known: false, edited: 1, edited_list: ["Записка.md"] });
  expect(await screen.findByRole("button", { name: "Изменений нет" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "Заменить и изменённые в amemo" }));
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Выгрузка");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  await user.click(await screen.findByRole("button", { name: "Перенести 208 заметок" }));
  expect(await screen.findByText("Кристалл «Сад» создан")).toBeInTheDocument();
  expect(screen.getByText("1 запись осталась как есть: изменена в amemo")).toBeInTheDocument();
  expect(screen.getByText("Справочник.md — лежит в кристалле «Команда»")).toBeInTheDocument();
  // the warnings of the run are on the result too, not only in the preview
  expect(
    screen.getByText("Книга.md: текст под отметкой amemo не перенесён: поставьте его выше отметки"),
  ).toBeInTheDocument();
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  await user.click(await screen.findByRole("button", { name: "Подтянуть изменения в «Vault»" }));
  await user.click(await screen.findByRole("button", { name: "Подтянуть 8 изменений" }));
  expect(
    await screen.findByText("Изменения перенесены в «Vault»", {}, { timeout: 8000 }),
  ).toBeInTheDocument();
  expect(screen.getByText("1 запись осталась как есть: изменена в amemo")).toBeInTheDocument();
  expect(screen.queryByText(/Позже его можно влить/)).not.toBeInTheDocument();
}, 15_000);

test("«Новый кристалл» goes back to the name", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Сад");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  await user.click(await screen.findByRole("radio", { name: "В существующий" }));
  await choose(user, "Кристалл", "Основной");
  expect(await screen.findByRole("region", { name: "Что изменится" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Имя нового кристалла")).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "Новый кристалл" }));
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Сад");
});

test("a desktop shell that refuses the dialog hides it and asks to type the path", async () => {
  asLocalOwner();
  const invoke = vi.fn(async () => {
    throw new Error("unavailable");
  });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = await openFlow();
    await user.click(await screen.findByRole("button", { name: "Выбрать папку" }));
    expect(await screen.findByText("Окно выбора не открылось: впишите путь.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выбрать папку" })).toBeDisabled();
    await user.type(screen.getByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
    expect(screen.getByRole("button", { name: "Выбрать папку" })).toBeEnabled();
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
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Выгрузка");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  const line = (await screen.findByText("Изменятся в других кристаллах")).closest(
    ".migr__line",
  ) as HTMLElement;
  expect(line).toHaveTextContent("2");
  expect(screen.getByText("Записка.md")).toBeInTheDocument();
  const stays = screen.getByText("Останутся как есть").closest(".migr__line") as HTMLElement;
  expect(stays).toHaveTextContent("1");
  expect(screen.getByText("Своя.md")).toBeInTheDocument();
  expect(
    screen.getByText("1 заметка относится к облачному кристаллу: пропускается, меняйте её там"),
  ).toBeInTheDocument();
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
    await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Сад");
    await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
    await user.click(await screen.findByRole("button", { name: "Перенести 208 заметок" }));
    await user.click(await screen.findByRole("button", { name: "Остановить" }));
    await user.click(await screen.findByRole("button", { name: "Продолжить перенос" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ again_of: expect.any(String), crystal: expect.any(String) });
    // the service keeps the choice of the first run: the crystal was created by it
    expect(await screen.findByText(/Кристалл «Сад» создан/)).toBeInTheDocument();
  } finally {
    server.events.removeListener("request:start", listen);
  }
});
