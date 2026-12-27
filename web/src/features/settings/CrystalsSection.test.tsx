import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { CrystalsSection } from "./CrystalsSection";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000002";

const rows = () => within(screen.getByRole("list", { name: "Кристаллы" })).getAllByRole("listitem");

test("only the main crystal: its count, the mark, a hint and a merge that is off", async () => {
  await renderWithApp(<CrystalsSection />);
  const [main] = await waitFor(() => {
    const all = rows();
    expect(all).toHaveLength(1);
    return all;
  });
  expect(main).toHaveTextContent("Основной");
  // the badge «основной» goes: the name already says it
  expect(within(main as HTMLElement).queryByText("основной")).toBeNull();
  expect(main).toHaveTextContent(/\d+ запис/);
  expect(within(main as HTMLElement).getByRole("button", { name: /нельзя влить/ })).toBeDisabled();
  expect(within(main as HTMLElement).getByRole("button", { name: "Переименовать" })).toBeEnabled();
});

test("create in the row: a taken name is said under it and Save is off; Enter saves, Esc cancels", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Создать кристалл" }));
  const field = screen.getByRole("textbox", { name: "Имя нового кристалла" });
  expect(field).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Создать кристалл" })).not.toBeInTheDocument();
  await user.type(field, "основной");
  expect(screen.getByRole("alert")).toHaveTextContent("«Основной» уже есть (регистр не важен).");
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Создать кристалл" })).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Создать кристалл" }));
  await user.type(screen.getByRole("textbox", { name: "Имя нового кристалла" }), "Чтение{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[1]).toHaveTextContent("Чтение");
  expect(rows()[1]).toHaveTextContent("0 записей");
});

test("rename in place, the main crystal too", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  const [main] = await waitFor(() => rows());
  await user.click(within(main as HTMLElement).getByRole("button", { name: "Переименовать" }));
  const field = screen.getByRole("textbox", { name: "Новое имя кристалла" });
  expect(field).toHaveValue("Основной");
  await user.clear(field);
  await user.type(field, "Дом");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(rows()[0]).toHaveTextContent("Дом"));
});

test("merge asks once, names the count and the target, and reports the result", async () => {
  db.crystals.push({ id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
  db.placement[STATION] = WORK;
  db.placement[SENSOR] = WORK;
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await waitFor(() => expect(rows()).toHaveLength(2));
  const work = rows()[1] as HTMLElement;
  expect(work).toHaveTextContent("2 записи");
  await user.click(within(work).getByRole("button", { name: "Влить в другой кристалл" }));
  const dialog = await screen.findByRole("dialog", { name: "Влить «Работа» в другой кристалл" });
  expect(dialog).toHaveTextContent("Все 2 записи со связями перейдут в выбранный");
  expect(selectTrigger("Влить в", dialog)).toHaveTextContent("Основной");
  await user.click(within(dialog).getByRole("button", { name: "Влить 2 записи в «Основной»" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "«Работа» влит в «Основной»: перенесено 2 записи.",
  );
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
  await renderWithApp(<CrystalsSection />);
  await waitFor(() => expect(rows()).toHaveLength(2));
  const work = rows()[1] as HTMLElement;
  expect(work).toHaveTextContent("2 записи");
  await user.click(within(work).getByRole("button", { name: "Влить в другой кристалл" }));
  const dialog = await screen.findByRole("dialog", { name: "Влить «Работа» в другой кристалл" });
  expect(dialog).toHaveTextContent("Все 5 записей со связями перейдут в выбранный");
  expect(within(dialog).getByRole("button", { name: "Влить 5 записей в «Основной»" })).toBeEnabled();
});

test("projects: a waiting one is trusted or declined here, a trusted one is withdrawn", async () => {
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
  await renderWithApp(<CrystalsSection />);
  const list = await screen.findByRole("list", { name: "Проекты" });
  const [pending, trusted] = within(list).getAllByRole("listitem");
  expect(pending).toHaveTextContent("/home/ann/robot"); // путь целиком
  expect(pending).toHaveTextContent(/запрос .*2026.*, ждёт вас/);
  expect(within(trusted as HTMLElement).getByRole("button", { name: "Отозвать" })).toBeEnabled();
  await user.click(within(pending as HTMLElement).getByRole("button", { name: "Доверять" }));
  await waitFor(() =>
    expect(decided).toEqual([{ root: "/home/ann/robot", crystal: WORK, decision: "trust" }]),
  );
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
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Привязать папку" }));
  const form = screen.getByRole("form", { name: "Привязать папку" });
  await user.type(within(form).getByRole("textbox", { name: "Папка проекта" }), "/home/ann/robot");
  await choose(user, "Кристалл", "Основной", form);
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent(
    "Папка привязана к «Манипулятор». Привязать к «Основной» вместо него?",
  );
  expect(db.projects[0]?.crystal).toBe(WORK);
  await user.click(within(form).getByRole("button", { name: "Заменить" }));
  await waitFor(() => expect(db.projects.map((p) => p.crystal_name)).toEqual(["Основной"]));
  expect(await screen.findByText("Привязано к «Основной».")).toBeInTheDocument();
  const list = await screen.findByRole("list", { name: "Проекты" });
  const [row] = within(list).getAllByRole("listitem");
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Отвязать" }));
  expect(within(row as HTMLElement).getByRole("alert")).toHaveTextContent("Удалить .amemo.toml");
  await user.click(
    within(within(row as HTMLElement).getByRole("alert")).getByRole("button", { name: "Отвязать" }),
  );
  await waitFor(() => expect(db.projects).toEqual([]));
  expect(await screen.findByText("Папка отвязана.")).toBeInTheDocument();
});

test("projects: without the local service there is nothing to bind", async () => {
  await renderWithApp(<CrystalsSection />);
  await screen.findByRole("list", { name: "Кристаллы" });
  expect(screen.queryByRole("button", { name: "Привязать папку" })).not.toBeInTheDocument();
});

test("projects: an empty list has only the button; the form takes focus, Esc closes it and gives focus back", async () => {
  const { http, HttpResponse } = await import("msw");
  const { server } = await import("../../mocks/node");
  const session = (await import("../../mocks/fixtures/session.json")).default;
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  const open = await screen.findByRole("button", { name: "Привязать папку" });
  await user.click(open);
  const form = screen.getByRole("form", { name: "Привязать папку" });
  expect(within(form).getByRole("textbox", { name: "Папка проекта" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("form", { name: "Привязать папку" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Привязать папку" })).toHaveFocus());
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
      root: "/home/ann/gone",
      crystal: "0193b000-0000-7000-8000-000000000001",
      crystal_name: "Основной",
      state: "trusted",
      requested_at: "2026-12-14T10:00:00Z",
      decided_at: "2026-12-14T10:05:00Z",
    },
  ];
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Привязать папку" }));
  const form = screen.getByRole("form", { name: "Привязать папку" });
  await user.type(within(form).getByRole("textbox", { name: "Папка проекта" }), "/home/ann/plain");
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent(
    "Это не репозиторий git: выберите папку проекта с .git.",
  );
  code = "folder_missing";
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByText("Папка не найдена.")).toBeInTheDocument();
  const [row] = within(screen.getByRole("list", { name: "Проекты" })).getAllByRole("listitem");
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Отвязать" }));
  await user.click(
    within(within(row as HTMLElement).getByRole("alert")).getByRole("button", { name: "Отвязать" }),
  );
  expect(await screen.findByText("Папка отвязана: файла .amemo.toml в ней уже нет.")).toBeInTheDocument();
});

test("a purpose badge that repeats the crystal's name is not shown; another name keeps it", async () => {
  const at = "2026-12-01T00:00:00Z";
  db.crystals.push(
    {
      id: "0193b7c2-0000-7000-8000-00000000c0a1",
      name: "От агентов",
      main: false,
      purpose: "agent_inbox",
      created_at: at,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000c0a2",
      name: "Почта",
      main: false,
      purpose: "inbox",
      created_at: at,
    },
  );
  await renderWithApp(<CrystalsSection />);
  await waitFor(() => expect(rows().length).toBeGreaterThan(2));
  const row = (name: string) =>
    rows().find((li) => li.querySelector(".cryrow__name")?.textContent === name) as HTMLElement;
  expect(row("От агентов").querySelector(".cryrow__badge")).toBeNull();
  expect(row("Почта")).toHaveTextContent("ваши записи");
});
