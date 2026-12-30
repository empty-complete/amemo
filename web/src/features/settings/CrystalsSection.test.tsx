import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { connectTeam, TEAM } from "../../mocks/team";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { rememberTarget } from "../crystals/choice";
import { SettingsView } from "./SettingsView";

afterEach(() => rememberTarget(null));

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000002";

const rows = () => within(screen.getByRole("list", { name: "Кристаллы" })).getAllByRole("listitem");

test("the list opens the main crystal with its count, name and no merge action", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  const [main] = await waitFor(() => rows());
  expect(main).toHaveTextContent(/\d+ запис/);
  await user.click(await screen.findByRole("button", { name: "Основной" }));
  expect(await screen.findByRole("textbox", { name: "Имя" })).toHaveValue("Основной");
  expect(screen.queryByText("Влить в другой")).toBeNull();
  expect(screen.getByText("Сюда пишутся новые записи")).toBeInTheDocument();
});

test("the first migration window keeps its opener visible while loading and returns focus", async () => {
  let release = () => {};
  const loading = new Promise<void>((ready) => {
    release = ready;
  });
  vi.doMock("../crystals/MigrationFlow", async (original) => {
    await loading;
    return original<typeof import("../crystals/MigrationFlow")>();
  });
  try {
    const user = userEvent.setup();
    await renderWithApp(<SettingsView initial="storage" />);
    const add = await screen.findByRole("button", { name: "Добавить" });
    await user.click(add);
    await user.click(await screen.findByRole("menuitem", { name: "Перенести заметки" }));
    await waitFor(() => expect(add).toHaveFocus());
    expect(add).toBeVisible();
    release();
    const dialog = await screen.findByRole("dialog", { name: "Перенести заметки" });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(add).toHaveFocus());
  } finally {
    release();
    vi.doUnmock("../crystals/MigrationFlow");
  }
});

test("creation rejects a duplicate, keeps the name on Back, and saves on Enter", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Новый кристалл" }));
  const field = await screen.findByRole("textbox", { name: "Имя" });
  await user.type(field, "основной");
  expect(field).toHaveAccessibleDescription("Кристалл с таким именем уже есть.");
  expect(field.nextElementSibling).toBe(screen.getByRole("alert"));
  expect(screen.getByRole("button", { name: "Создать" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(field).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Назад" }));
  const kept = screen.getByRole("textbox", { name: "Имя" });
  expect(kept).toHaveValue("основной");
  await user.clear(kept);
  await user.type(kept, "Чтение{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[1]).toHaveTextContent("Чтение");
  expect(rows()[1]).toHaveTextContent("Записей пока нет");
});

test("Enter renames the main crystal and changes the title", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}`} />);
  const field = await screen.findByRole("textbox", { name: "Имя" });
  await user.clear(field);
  await user.type(field, "Дом{Enter}");
  expect(await screen.findByRole("heading", { name: "Дом" })).toBeInTheDocument();
});

test("a saved name survives a failed refresh and Escape in a clean field goes back", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}`} />);
  const field = await screen.findByRole("textbox", { name: "Имя" });
  await user.clear(field);
  await user.type(field, "Дома");
  server.use(http.get("/api/v1/crystals", () => HttpResponse.error()));
  await user.tab();
  expect(await screen.findByRole("heading", { name: "Дома" })).toBeVisible();
  await screen.findByRole("alert");
  expect(field).toHaveValue("Дома");
  await user.click(field);
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("list", { name: "Кристаллы" })).toBeVisible();
});

test("merge asks once, names the count and the target, and reports the result", async () => {
  db.crystals.push({ id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
  rememberTarget(WORK);
  db.placement[STATION] = WORK;
  db.placement[SENSOR] = WORK;
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  await waitFor(() => expect(rows()).toHaveLength(2));
  const work = rows()[1] as HTMLElement;
  expect(work).toHaveTextContent("2 записи");
  await user.click(within(work).getByRole("button", { name: "Работа" }));
  await user.click(await screen.findByRole("button", { name: "Выбрать" }));
  const dialog = await screen.findByRole("dialog", { name: "Влить «Работа» в другой" });
  expect(dialog).toHaveTextContent(
    "2 записи: все перейдут в кристалл «Основной», а «Работа» закроется. Отменить нельзя.",
  );
  expect(selectTrigger("Куда", dialog)).toHaveTextContent("Основной");
  await user.click(within(dialog).getByRole("button", { name: "Влить" }));
  expect(await screen.findByText("2 записи теперь в кристалле «Основной», новые тоже")).toBeVisible();
  await waitFor(() => expect(rows()).toHaveLength(1));
});

test("merge counts the records that were put away too: they move with the rest", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const made = { created_at: "2026-12-01T10:00:00Z" };
  server.use(
    http.get("/api/v1/crystals", () =>
      HttpResponse.json({
        crystals: [
          { id: MAIN_CRYSTAL, name: "Основной", main: true, atoms: 7, atoms_all: 9, ...made },
          { id: WORK, name: "Работа", main: false, atoms: 2, atoms_all: 5, ...made },
        ],
      }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  await waitFor(() => expect(rows()).toHaveLength(2));
  const work = rows()[1] as HTMLElement;
  expect(work).toHaveTextContent("2 записи");
  await user.click(within(work).getByRole("button", { name: "Работа" }));
  await user.click(await screen.findByRole("button", { name: "Выбрать" }));
  const dialog = await screen.findByRole("dialog", { name: "Влить «Работа» в другой" });
  expect(dialog).toHaveTextContent("5 записей: все перейдут в кристалл «Основной»");
  expect(within(dialog).getByRole("button", { name: "Влить" })).toBeEnabled();
});

test("projects: only pending folders ask for trust on the list", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const decided: unknown[] = [];
  server.use(
    http.get("/api/v1/projects", () =>
      HttpResponse.json({
        projects: [
          {
            root: "/home/ann/robot",
            crystal: WORK,
            crystal_name: "Манипулятор",
            state: "pending",
            requested_at: "2026-12-15T10:00:00Z",
            decided_at: null,
          },
          {
            root: "/home/ann/site",
            crystal: WORK,
            crystal_name: "Манипулятор",
            state: "trusted",
            requested_at: "2026-12-14T10:00:00Z",
            decided_at: "2026-12-14T10:05:00Z",
          },
        ],
      }),
    ),
    http.post("/api/v1/projects/decide", async ({ request }) => {
      const body = (await request.json()) as { root: string; crystal: string; decision: string };
      decided.push(body);
      return HttpResponse.json({ root: body.root, crystal: body.crystal, state: "trusted" });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  const list = await screen.findByRole("list", { name: "Проекты" });
  expect(list.parentElement).toHaveClass("setgroup__rows");
  expect(list.closest('[role="group"]')).toHaveAccessibleName("Не закончено");
  const pending = within(list).getByRole("listitem");
  expect(pending).toHaveTextContent("/home/ann/robot"); // путь целиком
  expect(pending).toHaveTextContent("Её агенты хотят писать в «Манипулятор»");
  expect(within(pending).getByRole("button", { name: "Отказать" })).toBeVisible();
  await user.click(within(pending).getByRole("button", { name: "Разрешить" }));
  await waitFor(() =>
    expect(decided).toEqual([{ root: "/home/ann/robot", crystal: WORK, decision: "trust" }]),
  );
  const notice = await screen.findByText("robot пишет в кристалл «Манипулятор»");
  expect(notice).toHaveAttribute("role", "status");
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(decided.at(-1)).toMatchObject({ decision: "withdraw" }));
});

test("a member can bind a folder to a cloud crystal", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const session = (await import("../../mocks/fixtures/session.json")).default;
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  connectTeam({ role: "member" });
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(await screen.findByRole("button", { name: "Папки" }));
  expect(await screen.findByRole("button", { name: "Добавить папку" })).toBeVisible();
});

test("projects: the person of the local service binds a folder, replaces another binding and unbinds", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const session = (await import("../../mocks/fixtures/session.json")).default;
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  db.crystals.push({ id: WORK, name: "Манипулятор", main: false, created_at: "2026-12-01T10:00:00Z" });
  db.projects = [
    {
      root: "/home/ann/robot",
      crystal: WORK,
      crystal_name: "Манипулятор",
      state: "trusted",
      requested_at: "2026-12-14T10:00:00Z",
      decided_at: "2026-12-14T10:05:00Z",
    },
  ];
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}/folders`} />);
  await user.click(await screen.findByRole("button", { name: /^Добавить/ }));
  const form = screen.getByRole("form", { name: "Папка для агентов" });
  await user.type(within(form).getByRole("textbox", { name: "Папка" }), "/home/ann/robot");
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("Она уже пишет в кристалл «Манипулятор»");
  expect(within(form).getByRole("textbox").nextElementSibling).toBe(within(form).getByRole("alert"));
  expect(db.projects[0]?.crystal).toBe(WORK);
  await user.click(within(form).getByRole("button", { name: "Писать сюда" }));
  await waitFor(() => expect(db.projects.map((p) => p.crystal_name)).toEqual(["Основной"]));
  expect(await screen.findByText("Привязано к «Основной».")).toHaveAttribute("role", "status");
  const list = await screen.findByRole("list", { name: "Проекты" });
  const [row] = within(list).getAllByRole("listitem");
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Отвязать" }));
  await waitFor(() => expect(db.projects).toEqual([]));
  const notice = await screen.findByText("robot отвязана");
  expect(notice).toHaveClass("set-message");
  const result = within(notice);
  await user.click(result.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(db.projects[0]?.crystal).toBe(MAIN_CRYSTAL));
});

test("projects: without the local service there is nothing to bind", async () => {
  await renderWithApp(<SettingsView initial="storage" />);
  await screen.findByRole("list", { name: "Кристаллы" });
  expect(screen.queryByRole("button", { name: "Добавить папку" })).not.toBeInTheDocument();
});

test("projects: a failed desktop picker gives the cursor to the path field", async () => {
  db.session.local = true;
  const invoke = vi.fn().mockRejectedValue(new Error("Cannot open dialog"));
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}/folders`} />);
    await user.click(await screen.findByRole("button", { name: "Добавить папку" }));
    const form = within(screen.getByRole("form", { name: "Папка для агентов" }));
    await user.click(form.getByRole("button", { name: "Выбрать" }));
    expect(invoke).toHaveBeenCalledWith("pick_folder", { initial: null });
    expect(await form.findByRole("textbox", { name: "Папка" })).toHaveFocus();
    expect(form.getByText("Окно выбора не открылось: впишите путь.")).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("projects: an empty list explains the button and Esc gives it focus back", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const session = (await import("../../mocks/fixtures/session.json")).default;
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}/folders`} />);
  const open = await screen.findByRole("button", { name: "Добавить папку" });
  expect(open.closest(".settings__row")).toHaveTextContent("Агенты в папке будут писать в этот кристалл");
  await user.click(open);
  const form = screen.getByRole("form", { name: "Папка для агентов" });
  expect(within(form).getByRole("textbox", { name: "Папка" })).toHaveFocus();
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(form.closest(".modal-overlay")).toHaveAttribute("inert");
  await waitFor(() => expect(open).toHaveFocus());
  await leave.done();
  expect(form).not.toBeInTheDocument();
  expect(open).toHaveFocus();
});

test("projects: refusals in the person's language, and a stale project unbinds with a true sentence", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const session = (await import("../../mocks/fixtures/session.json")).default;
  const refuse = (code: string) =>
    HttpResponse.json(
      { type: "about:blank", title: "x", status: 422, code, detail: "english detail" },
      { status: 422, headers: { "content-type": "application/problem+json" } },
    );
  let code = "not_a_repository";
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.post("*/api/v1/projects/bind", () => refuse(code)),
    http.post("*/api/v1/projects/unbind", async ({ request }) => {
      const body = (await request.json()) as { root: string; crystal: string };
      return HttpResponse.json({ ...body, removed: false, file: "absent" });
    }),
  );
  db.projects = [
    {
      root: "C:\\work\\gone",
      crystal: "0193b000-0000-7000-8000-000000000001",
      crystal_name: "Основной",
      state: "trusted",
      requested_at: "2026-12-14T10:00:00Z",
      decided_at: "2026-12-14T10:05:00Z",
    },
  ];
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}/folders`} />);
  await user.click(await screen.findByRole("button", { name: /^Добавить/ }));
  const form = screen.getByRole("form", { name: "Папка для агентов" });
  await user.type(within(form).getByRole("textbox", { name: "Папка" }), "/home/ann/plain");
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent(
    "Это не репозиторий git: выберите папку проекта с .git.",
  );
  code = "folder_missing";
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByText("Папка не найдена.")).toBeInTheDocument();
  await user.click(within(form).getByRole("button", { name: "Отмена" }));
  const guard = screen.getByRole("dialog", { name: "Папка для агентов" });
  expect(within(guard).getByText("Набранное пропадёт.").closest(".modal__foot")).toBeTruthy();
  expect(form).toBeVisible();
  expect(within(guard).getByRole("button", { name: "Назад" })).toHaveFocus();
  await user.click(within(guard).getByText("Закрыть"));
  const [row] = within(screen.getByRole("list", { name: "Проекты" })).getAllByRole("listitem");
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Отвязать" }));
  expect(await screen.findByText("gone отвязана")).toHaveClass("set-message");
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
});

test("the new-record destination follows the same choice as capture", async () => {
  const user = userEvent.setup();
  db.crystals.push({ id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
  await renderWithApp(<SettingsView initial="storage" />);
  await screen.findByText("Новые записи");
  await choose(user, "Новые записи", "Работа");
  expect(selectTrigger("Новые записи")).toHaveTextContent("Работа");
  await user.click(screen.getByRole("button", { name: "Работа" }));
  expect(await screen.findByText("Сюда пишутся новые записи")).toBeVisible();
});
