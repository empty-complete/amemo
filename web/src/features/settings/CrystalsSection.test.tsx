import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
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
  expect(main).toHaveTextContent("основной");
  expect(main).toHaveTextContent(/\d+ атом/);
  expect(within(main as HTMLElement).getByRole("button", { name: /нельзя влить/ })).toBeDisabled();
  expect(within(main as HTMLElement).getByRole("button", { name: "Переименовать" })).toBeEnabled();
  expect(screen.getByText(/Пока у вас один кристалл/)).toBeInTheDocument();
});

test("create in the row: a taken name is said under it and Save is off; Enter saves, Esc cancels", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Создать кристалл" }));
  const field = screen.getByRole("textbox", { name: "Имя нового кристалла" });
  expect(field).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Создать кристалл" })).not.toBeInTheDocument();
  await user.type(field, "основной");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Кристалл «Основной» уже есть. Регистр букв в именах не различается.",
  );
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Создать кристалл" })).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Создать кристалл" }));
  await user.type(screen.getByRole("textbox", { name: "Имя нового кристалла" }), "Чтение{Enter}");
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[1]).toHaveTextContent("Чтение");
  expect(rows()[1]).toHaveTextContent("0 атомов");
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
  expect(work).toHaveTextContent("2 атома");
  await user.click(within(work).getByRole("button", { name: "Влить в другой кристалл" }));
  const dialog = await screen.findByRole("dialog", { name: "Влить «Работа» в другой кристалл" });
  expect(dialog).toHaveTextContent("Все 2 атома перейдут в выбранный кристалл");
  expect(within(dialog).getByRole("combobox", { name: "Влить в" })).toHaveValue(db.crystals[0]?.id);
  await user.click(within(dialog).getByRole("button", { name: "Влить 2 атома в «Основной»" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Кристалл «Работа» влит в «Основной»: перенесено 2 атома.",
  );
  await waitFor(() => expect(rows()).toHaveLength(1));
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
  await user.selectOptions(within(form).getByRole("combobox", { name: "Кристалл" }), "Основной");
  await user.click(within(form).getByRole("button", { name: "Привязать" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("уже привязана к другому кристаллу");
  expect(db.projects[0]?.crystal).toBe(WORK);
  await user.click(within(form).getByRole("button", { name: "Заменить" }));
  await waitFor(() => expect(db.projects.map((p) => p.crystal_name)).toEqual(["Основной"]));
  expect(
    await screen.findByText("Папка привязана к «Основной». Закоммитьте .amemo.toml."),
  ).toBeInTheDocument();
  const list = await screen.findByRole("list", { name: "Проекты" });
  const [row] = within(list).getAllByRole("listitem");
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Отвязать" }));
  expect(within(row as HTMLElement).getByRole("alert")).toHaveTextContent("Удалить .amemo.toml");
  await user.click(
    within(within(row as HTMLElement).getByRole("alert")).getByRole("button", { name: "Отвязать" }),
  );
  await waitFor(() => expect(db.projects).toEqual([]));
  expect(await screen.findByText("Папка отвязана: .amemo.toml удалён.")).toBeInTheDocument();
});

test("projects: without the local service there is nothing to bind", async () => {
  await renderWithApp(<CrystalsSection />);
  await screen.findByRole("list", { name: "Кристаллы" });
  expect(screen.queryByRole("button", { name: "Привязать папку" })).not.toBeInTheDocument();
});
