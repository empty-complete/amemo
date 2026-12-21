import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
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
  expect(notes).toHaveTextContent("208 из 212");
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
    await user.click(await screen.findByRole("button", { name: "Найти папку на компьютере" }));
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
  expect(screen.queryByRole("button", { name: "Найти папку на компьютере" })).not.toBeInTheDocument();
});
