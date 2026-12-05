import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { changeLocale } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { type MaintenanceStatus, pollEvery, reasonBase } from "./api";
import { MaintenanceSection } from "./MaintenanceSection";
// снимки amemo.maintenance.status.synthetic(kind) — тот же ответ, что отдаёт служба с AMEMO_MAINTENANCE_SYNTHETIC
import synthetic from "./synthetic.json";

type Kind = keyof typeof synthetic;
const clone = (k: Kind) => structuredClone(synthetic[k]) as unknown as MaintenanceStatus;

/** Служба обслуживания в памяти: GET отдаёт состояние, PUT и POST /run меняют его, как синтетический режим службы. */
function serve(kind: Kind, opts: { session?: object } = {}) {
  const state = clone(kind);
  const calls: { method: string; body?: unknown }[] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, ...opts.session })),
    http.get("/api/v1/maintenance", () => HttpResponse.json(state)),
    http.put("/api/v1/maintenance", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: "PUT", body });
      if (typeof body.enabled === "boolean") state.enabled = body.enabled;
      if (typeof body.allow_clarity === "boolean") state.allow_clarity = body.allow_clarity;
      if (typeof body.paused === "boolean") state.paused = body.paused;
      state.state = state.paused ? "paused" : state.enabled ? "idle" : "off";
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/maintenance/run", () => {
      calls.push({ method: "POST" });
      state.last_run = { ...(synthetic.idle.last_run as NonNullable<typeof state.last_run>) };
      return HttpResponse.json(state, { status: 202 });
    }),
  );
  return { state, calls };
}

afterEach(async () => {
  await changeLocale("ru");
});

test("владелец видит состояние, итог прохода и включает, приостанавливает, продолжает и запускает проход", async () => {
  const user = userEvent.setup();
  const { calls } = serve("off");
  await renderWithApp(<MaintenanceSection />);
  const status = await screen.findByText("Выключено");
  expect(status.closest("[role=status]")).toHaveAttribute("data-state", "off");
  expect(screen.getByText("Проходов ещё не было.")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Включить" }));
  expect(await screen.findByText("Включено, ждёт следующего прохода")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Приостановить" }));
  expect(await screen.findByText("На паузе")).toBeInTheDocument();
  // на паузе проход сейчас не запускается
  expect(screen.getByRole("button", { name: "Запустить проход сейчас" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(await screen.findByRole("button", { name: "Запустить проход сейчас" }));
  expect(await screen.findByText("Проход запущен.")).toBeInTheDocument();
  expect(screen.getByText("Завершён")).toBeInTheDocument();
  expect(calls).toEqual([
    { method: "PUT", body: { enabled: true } },
    { method: "PUT", body: { paused: true } },
    { method: "PUT", body: { paused: false } },
    { method: "POST" },
  ]);
});

test("рецензент без удостоверенной модели: связи не публикуются, причина и ожидание простыми словами", async () => {
  serve("waiting");
  await renderWithApp(<MaintenanceSection />);
  expect(await screen.findByText(/Сейчас связи не могут быть опубликованы/)).toBeInTheDocument();
  const review = screen
    .getByText(/Сейчас связи не могут быть опубликованы/)
    .closest(".mnt__review") as HTMLElement;
  expect(review).toHaveAttribute("data-ok", "false");
  expect(
    within(review).getByText(/Программа рецензента не сообщает, какая модель ответила/),
  ).toBeInTheDocument();
  expect(within(review).getByText("gpt-5.5-codex")).toBeInTheDocument();
  expect(screen.getByText("3 предложенные связи ждут.")).toBeInTheDocument();
  expect(screen.getByText(/Проверять их вручную не нужно/)).toBeInTheDocument();
  // место, где владелец выбирает другого рецензента, открыто само
  const choose = screen.getByText("Выбрать модели").closest("details") as HTMLDetailsElement;
  expect(choose.open).toBe(true);
  expect(screen.getByRole("textbox", { name: "Проверяет независимо" })).toHaveValue("codex:gpt-5.5-codex");
});

test("смена рецензента уходит в PUT как client:exact-model, ошибка службы видна", async () => {
  const user = userEvent.setup();
  const { calls } = serve("waiting");
  server.use(
    http.put("/api/v1/maintenance", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Bad Request",
          status: 400,
          code: "model_unpinned",
          detail: "sonnet: alias",
        },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<MaintenanceSection />);
  const field = await screen.findByRole("textbox", { name: "Проверяет независимо" });
  await user.clear(field);
  await user.type(field, "claude-code:sonnet");
  await user.click(screen.getByRole("button", { name: "Сохранить модели" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Нужен точный идентификатор модели");
  expect(calls).toEqual([]);
});

test("расписание не установилось: ответ системы виден, повтор — тем же включением", async () => {
  const user = userEvent.setup();
  const { state, calls } = serve("idle");
  state.schedule = {
    ...state.schedule,
    installed: false,
    error: "systemctl --user enable: exit code 1 no bus",
  };
  await renderWithApp(<MaintenanceSection />);
  expect(
    await screen.findByText("Не удалось установить ежедневное системное расписание. Ответ системы:"),
  ).toBeInTheDocument();
  expect(screen.getByText("systemctl --user enable: exit code 1 no bus")).toBeInTheDocument();
  expect(screen.getByText(/Включено, но ежедневное системное расписание не установлено/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Повторить установку расписания" }));
  await waitFor(() => expect(calls).toEqual([{ method: "PUT", body: { enabled: true } }]));
});

test("читатель без права записи видит состояние, но не кнопки", async () => {
  serve("idle", { session: { can_write: false, agent: "person:reader" } });
  await renderWithApp(<MaintenanceSection />);
  expect(await screen.findByText("Включено, ждёт следующего прохода")).toBeInTheDocument();
  expect(
    screen.getByText("Менять фоновое связывание может только владелец с правом записи."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Приостановить" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Запустить проход сейчас" })).toBeNull();
  expect(screen.queryByText("Выбрать модели")).toBeNull();
});

test("агент-модель с правом записи не получает кнопок владельца", async () => {
  serve("idle", { session: { agent: "model:helper" } });
  await renderWithApp(<MaintenanceSection />);
  expect(await screen.findByText(/только владелец/)).toBeInTheDocument();
});

test("неудачный проход и недоступная модель — по-английски", async () => {
  await changeLocale("en");
  serve("failed");
  await renderWithApp(<MaintenanceSection />);
  expect(await screen.findByText("Failed; the same notes are read again next time")).toBeInTheDocument();
  expect(
    screen.getAllByText("The model was unavailable. The next pass will try again.").length,
  ).toBeGreaterThan(0);
});

test("проход уже идёт: 409 показывает причину и обновляет состояние", async () => {
  const user = userEvent.setup();
  serve("idle");
  server.use(
    http.post("/api/v1/maintenance/run", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "maintenance_running",
          detail: "running",
        },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<MaintenanceSection />);
  await user.click(await screen.findByRole("button", { name: "Запустить проход сейчас" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Проход уже идёт.");
});

test("старая служба без /maintenance — раздел говорит, что связывания нет", async () => {
  server.use(
    http.get("/api/v1/maintenance", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Not Found", status: 404, code: "not_found" },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<MaintenanceSection />);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Эта служба amemo не поддерживает фоновое связывание.",
    ),
  );
});

test("коды причин и частота опроса", () => {
  expect(reasonBase("model_unavailable:claude")).toBe("model_unavailable");
  expect(reasonBase("exit_3")).toBe("exit");
  expect(pollEvery(clone("running") as never)).toBe(3_000);
  expect(pollEvery(clone("idle") as never)).toBe(60_000);
});

test("только владелец включает и выключает отдельное разрешение на правку текста", async () => {
  const { calls } = serve("off", { session: { owner: true } });
  const user = userEvent.setup();
  await renderWithApp(<MaintenanceSection />);
  const toggle = await screen.findByRole("checkbox", { name: /Разрешить ИИ уточнять/ });
  expect(toggle).not.toBeChecked();
  await user.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  await user.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(calls).toEqual([
    { method: "PUT", body: { allow_clarity: true } },
    { method: "PUT", body: { allow_clarity: false } },
  ]);
});
