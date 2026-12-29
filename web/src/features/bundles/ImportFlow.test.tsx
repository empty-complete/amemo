import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { rememberCrystal } from "../crystals/choice";
import { settingsWindow } from "../settings/store";
import { ImportFlow } from "./ImportFlow";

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
        report: { format: "amem.bundle/2", counts: { atoms: 7, links: 3, objects: 1 }, ok: true },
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
  await renderWithApp(<ImportFlow />);
  const file = new File(["zip"], "подборка.zip", { type: "application/zip" });
  await user.upload(screen.getByLabelText(/^Подборка amemo/, { selector: "input" }), file);
  await screen.findByRole("region", { name: "В подборке" });
  return user;
}

test("a damaged bundle has the circled failure mark and cannot be imported", async () => {
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({
        upload_id: "up-1",
        report: { format: "amem.bundle/2", ok: false, damaged: ["notes"] },
      }),
    ),
  );
  await upload();
  expect(screen.getByText("Повреждены части: notes").querySelector("svg circle")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Пробный импорт" })).toBeDisabled();
});

test("new records of a bundle go to the chosen crystal; the switcher's crystal is the default", async () => {
  const sent = serve();
  db.crystals.push(
    { id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" },
    { id: HOME, name: "Дом", main: false, created_at: "2026-12-01T10:00:00Z" },
  );
  rememberCrystal(WORK);
  const user = await upload();
  const select = await waitFor(() => selectTrigger("Новые записи — в кристалл"));
  await waitFor(() => expect(select).toHaveTextContent("Работа"));
  await choose(user, "Новые записи — в кристалл", "Дом");
  await user.click(screen.getByRole("button", { name: "Пробный импорт" }));
  await user.click(await screen.findByRole("button", { name: "Влить в кристалл" }));
  expect(await screen.findByText("Влито. Новых записей в «Дом»: 4")).toBeInTheDocument();
  expect(sent.map((b) => [b.dry_run, b.crystal])).toEqual([
    [true, HOME],
    [false, HOME],
  ]);
  // read-13 records-2: the page opened under the window of settings
  const closed = vi.spyOn(settingsWindow, "close");
  await user.click(screen.getByRole("link", { name: /^Открыть/ }));
  expect(closed).toHaveBeenCalled();
});

test("with one crystal there is nothing to choose: records go to the main one", async () => {
  const sent = serve();
  const user = await upload();
  expect(screen.queryByRole("button", { name: /Новые записи — в кристалл$/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Пробный импорт" }));
  await user.click(await screen.findByRole("button", { name: "Влить в кристалл" }));
  expect(await screen.findByText("Влито. Новых записей: 4")).toBeInTheDocument();
  expect(sent.map((b) => b.crystal)).toEqual([
    "0193b000-0000-7000-8000-000000000001",
    "0193b000-0000-7000-8000-000000000001",
  ]);
});

test("what only the import could tell stands in its result (read-17 screens-lists-2)", async () => {
  const known =
    "obj:1: file 'СП 20.pdf' is already in the crystal as obj:2 — sources of the bundle refer to it";
  serve({ dry: [known], done: [known, "atm:3: the folder 'а/-' is not set: «-» cannot be a folder name"] });
  const user = await upload();
  await user.click(screen.getByRole("button", { name: "Пробный импорт" }));
  expect(await screen.findByText("Источник уже есть в кристалле: СП 20.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Влить в кристалл" }));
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
  const select = await waitFor(() => selectTrigger("Новые записи — в кристалл"));
  await waitFor(() => expect(select).toHaveTextContent("Основной"));
  await user.click(select);
  expect(await screen.findByRole("option", { name: "Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Каталист" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Работа" }));
  await user.click(screen.getByRole("button", { name: "Пробный импорт" }));
  await screen.findByRole("button", { name: "Влить в кристалл" });
  await choose(user, "Новые записи — в кристалл", "Дом");
  expect(screen.queryByRole("button", { name: "Влить в кристалл" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Пробный импорт" }));
  await user.click(await screen.findByRole("button", { name: "Влить в кристалл" }));
  await screen.findByText("Влито. Новых записей в «Дом»: 4");
  expect(sent.map((b) => b.crystal)).toEqual([WORK, HOME, HOME]);
});
