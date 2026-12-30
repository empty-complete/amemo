import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { rememberCrystal } from "../crystals/choice";
import { settingsWindow } from "../settings/store";
import ImportPage from "./ImportPage";

const WORK = "0193b7c2-0000-7000-8000-00000000c0b1";
const HOME = "0193b7c2-0000-7000-8000-00000000c0b2";

afterEach(() => rememberCrystal(null));

/** The upload answers without reading the form (a file body does not pass through fetch in jsdom); the import
 * keeps what it was sent. */
function serve(warnings: { dry?: string[]; done?: string[] } = {}) {
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({
        upload_id: "up-1",
        report: {
          format: "amem.bundle/2",
          agent: "person:alice",
          created_at: "2025-04-04T12:00:00Z",
          counts: { atoms: 7, links: 3, objects: 1 },
          ok: true,
        },
      }),
    ),
    http.post("*/api/v1/bundles/import", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      return HttpResponse.json({
        complete: true,
        counts: { new: 4, same: 2, changed: 1 },
        queued: [],
        warnings: (body.dry_run === false ? warnings.done : warnings.dry) ?? [],
        collisions: [],
        report: { dry_run: body.dry_run !== false },
        changeset_id: null,
      });
    }),
  );
  return sent;
}

async function upload() {
  const user = userEvent.setup();
  await renderWithApp(<ImportPage />);
  const file = new File(["zip"], "подборка.zip", { type: "application/zip" });
  await user.upload(screen.getByLabelText("Выбрать файл", { selector: "input" }), file);
  await screen.findByText("подборка.zip");
  return user;
}

test("an uploaded archive keeps its preview after Escape and Back", async () => {
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({ upload_id: "up-zip", report: { format: "markdown", ok: true } }),
    ),
  );
  const user = await upload();
  const bring = await screen.findByRole("button", { name: "Перенести заметки" });
  expect(bring.closest(".settings__row")).toHaveTextContent("208");
  await user.click(bring);
  const dialog = await screen.findByRole("dialog", { name: "Перенести заметки" });
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard("{Escape}");
  expect(await screen.findByText("Выбор пропадёт.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Назад" }));
  expect(screen.getByText("Заметок: 208, связей: 640")).toBeVisible();
  expect(screen.getByText("подборка.zip")).toBeVisible();
  // The archive can open the same form without loading the settings first.
  const field = screen.getByLabelText("Имя нового кристалла");
  await user.clear(field);
  await user.type(field, "основной");
  expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
  expect(screen.getByRole("button", { name: "Перенести" })).toBeDisabled();
});

test("a damaged bundle has the circled failure mark and cannot be imported", async () => {
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({
        upload_id: "up-1",
        report: { format: "amem.bundle/2", ok: false, damaged: ["notes", "tags"] },
      }),
    ),
  );
  await upload();
  expect(await screen.findByRole("alert")).toHaveTextContent("Повреждены части: notes, tags");
  expect(screen.queryByRole("button", { name: /^Добавить/ })).toBeNull();
});

test("new records of a bundle go to the chosen crystal; the switcher's crystal is the default", async () => {
  const sent = serve();
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    { id: HOME, name: "Дом", main: false, created_at: "2026-12-01T10:00:00Z" },
  );
  rememberCrystal(WORK);
  const user = await upload();
  const select = await waitFor(() => selectTrigger("В кристалл"));
  await waitFor(() => expect(select).toHaveTextContent("Работа"));
  await screen.findByRole("button", { name: "Добавить 5" });
  expect(screen.getByRole("button", { name: "Отмена" })).toHaveClass("button--outline");
  await choose(user, "В кристалл", "Дом");
  await user.click(await screen.findByRole("button", { name: "Добавить 5" }));
  await screen.findByRole("link", { name: "Открыть" });
  expect(sent.map((b) => [b.dry_run, b.crystal])).toEqual([
    [true, WORK],
    [true, HOME],
    [false, HOME],
  ]);
  // read-13 records-2: the page opened under the window of settings
  const closed = vi.spyOn(settingsWindow, "close");
  await user.click(screen.getByRole("link", { name: /^Открыть/ }));
  expect(closed).toHaveBeenCalled();
});

test("switching trust runs a fresh trial before adding to the main crystal", async () => {
  const sent = serve();
  const user = await upload();
  await screen.findByRole("button", { name: "Добавить 5" });
  const origin = screen.getByText(/alice · .*2025/);
  const trust = screen.getByRole("radiogroup", { name: "Записи из файла" });
  expect(origin.compareDocumentPosition(trust) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(screen.getByRole("radio", { name: /Не доверять/ }));
  await user.click(await screen.findByRole("button", { name: "Добавить 5" }));
  await screen.findByRole("link", { name: "Открыть" });
  expect(sent.map((b) => [b.trust, b.dry_run])).toEqual([
    ["keep", true],
    ["review", true],
    ["review", false],
  ]);
  expect(sent.at(-1)?.crystal).toBe("0193b000-0000-7000-8000-000000000001");
});

test("what only the import could tell stands in its result (read-17 screens-lists-2)", async () => {
  const known =
    "obj:1: file 'СП 20.pdf' is already in the crystal as obj:2 — sources of the bundle refer to it";
  serve({ dry: [known], done: [known, "atm:3: the folder 'а/-' is not set: «-» cannot be a folder name"] });
  const user = await upload();
  expect(await screen.findByText("Источник уже есть в кристалле: СП 20.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Добавить 5" }));
  expect(await screen.findByText("Папка «а/-» не подходит, запись — без папки")).toBeInTheDocument();
  expect(screen.queryByText(/Источник уже есть/)).toBeNull();
});

test("a new crystal after the trial asks for a new trial; Catalyst's memory is not offered", async () => {
  const sent = serve();
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    { id: HOME, name: "Дом", main: false, created_at: "2026-12-01T10:00:00Z" },
    {
      id: "0193b7c2-0000-7000-8000-00000000c0b3",
      name: "Каталист",
      main: false,
      purpose: "catalyst",
      created_at: "2026-12-01T10:00:00Z",
    },
  );
  rememberCrystal("0193b7c2-0000-7000-8000-00000000c0b3");
  const user = await upload();
  const select = await waitFor(() => selectTrigger("В кристалл"));
  await waitFor(() => expect(select).toHaveTextContent("Основной"));
  await screen.findByRole("button", { name: "Добавить 5" });
  await user.click(select);
  expect(await screen.findByRole("option", { name: "Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Каталист" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Работа" }));
  await screen.findByRole("button", { name: "Добавить 5" });
  await choose(user, "В кристалл", "Дом");
  await user.click(await screen.findByRole("button", { name: "Добавить 5" }));
  await screen.findByRole("link", { name: "Открыть" });
  expect(sent.slice(-3).map((b) => b.crystal)).toEqual([WORK, HOME, HOME]);
});
