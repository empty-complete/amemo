import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import people from "../people/i18n/ru.json";
import { ConnectDialog } from "./ConnectDialog";
import dialogs from "./i18n/ru.json";

const ru = {
  ...main,
  team: { ...main.team, ...dialogs.team, error: { ...main.team.error, ...dialogs.team.error } },
};
const LINK = "https://team.example.org/join#c0de";
const SEEN = {
  url: "https://team.example.org",
  crystal: { id: "01938a4c-0000-7000-8000-000000000003", name: "Лаборатория" },
  role: "member",
  label: "Лаборатория",
  device: false,
  expires_at: "2026-12-31T00:00:00Z",
  name: "laboratoriya",
  connected: false,
  detached: false,
};

function serve(
  seen: Record<string, unknown> = SEEN,
  asked: string[] = [],
  sent: Record<string, unknown>[] = [],
) {
  server.use(
    http.post("/api/v1/remotes/preview", async ({ request }) => {
      asked.push(((await request.json()) as { code: string }).code);
      return HttpResponse.json(seen);
    }),
    http.post("/api/v1/remotes", async ({ request }) => {
      sent.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { name: "laboratoriya", crystal: { id: SEEN.crystal.id, name: "Лаборатория" }, role: "member" },
        { status: 201 },
      );
    }),
  );
}

/** The link of a second computer, as the first one makes it: amemo-add:<base64url of JSON>. */
function secondLink() {
  const doc = {
    v: 1,
    uid: "u",
    name: "Анна",
    crystals: [
      { url: "https://a", crystal: "c1" },
      { url: "https://b", crystal: "c2" },
    ],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(doc));
  return `amemo-add:${btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
}

const paste = async (text: string) => {
  const field = await screen.findByLabelText(ru.team.link);
  await userEvent.click(field);
  await userEvent.paste(text);
};

test("signing back in refuses an invitation to another crystal", async () => {
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, [], sent);
  await renderWithApp(<ConnectDialog login={{ id: TEAM, name: TEAM_NAME }} onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText(ru.team.wrong_crystal)).toBeVisible();
  expect(screen.queryByLabelText(ru.team.name)).toBeNull();
  expect(sent).toEqual([]);
});

test("the invitation says what I can do and the number of records before joining", async () => {
  const sent: Record<string, unknown>[] = [];
  serve({ ...SEEN, role: "reader", record_count: 21 }, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText("Вы только читаете · 21 запись")).toBeInTheDocument();
  expect(sent).toEqual([]);
});

test("ссылка проверяется сразу; на её месте — кристалл, право, сервер, «Имя» и две кнопки", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText("Лаборатория")).toBeInTheDocument();
  expect(asked).toEqual(["c0de"]);
  // the right is said once: beside the address there is no role
  expect(screen.getByText(ru.team.read_write)).toBeInTheDocument();
  expect(screen.getByText("team.example.org")).toBeInTheDocument();
  expect(screen.queryByLabelText(ru.team.link)).toBeNull();
  expect(screen.getByLabelText(ru.team.name)).toHaveValue("anna");
  expect(screen.getByLabelText(ru.team.name)).toHaveFocus();
  expect(screen.getByRole("button", { name: ru.team.connect_do })).toBeEnabled();
  expect(screen.getByRole("button", { name: ru.team.cancel })).toBeInTheDocument();
  expect(screen.queryByText(ru.team.everywhere)).toBeNull();
});

test("пока сервер отвечает, окно ждёт: × выключен, потом закрывает", async () => {
  let answer: () => void = () => {};
  const slow = new Promise<void>((done) => {
    answer = done;
  });
  server.use(
    http.post("/api/v1/remotes/preview", async () => {
      await slow;
      return HttpResponse.json(SEEN);
    }),
  );
  const closed = vi.fn();
  await renderWithApp(<ConnectDialog onClose={closed} />);
  await paste(LINK);
  await waitFor(() => expect(screen.getByRole("button", { name: "Закрыть" })).toBeDisabled());
  answer();
  await waitFor(() => expect(screen.getByRole("button", { name: "Закрыть" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(closed).not.toHaveBeenCalled();
  await screen.findByText("Набранное пропадёт.");
  await userEvent.keyboard("{Escape}");
  expect(screen.getByLabelText(ru.team.name)).toHaveValue("anna");
  await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  await userEvent.click(screen.getByText("Закрыть"));
  expect(closed).toHaveBeenCalledOnce();
});

test("Pass Card с включённым переключателем не дошла: окно говорит об этом, а не молчит", async () => {
  serve({ ...SEEN, people: true });
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("switch", { name: people.people.card.switch }));
  expect(await screen.findByRole("article", { name: "Pass Card: anna" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  // the crystal is connected, but the service does not name it among those of the card
  expect(await screen.findByText(people.people.card.not_sent)).toBeInTheDocument();
});

test("«Имя изменится везде.» — только при другом имени, и только тогда everywhere", async () => {
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  const name = await screen.findByLabelText(ru.team.name);
  await userEvent.clear(name);
  await userEvent.type(name, "Анна");
  expect(screen.getByText(ru.team.everywhere)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ url: SEEN.url, code: "c0de", name: "Анна", everywhere: true });
});

test("прежнее имя — строки нет и everywhere не уходит", async () => {
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ name: "anna", everywhere: false });
});

test("a local copy asks to turn off the named switch after joining", async () => {
  serve();
  server.use(
    http.post("/api/v1/remotes", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Conflict", status: 409, code: "copy_here", detail: "Copy here" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  const copy = await screen.findByRole("switch", { name: ru.team.local_copy });
  await userEvent.click(copy);
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Копия уже здесь. Подключите с ней, затем выключите её на странице кристалла.",
  );
  expect(copy).toBeChecked();
});

test("the local copy is on by default and turning it off sends keep brief", async () => {
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  const keep = await screen.findByRole("switch", { name: ru.team.local_copy });
  expect(keep).toBeChecked();
  await userEvent.click(keep);
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ keep: "brief" });
});

test("a crystal kept in brief has the local copy switched off after moving", async () => {
  serve();
  await renderWithApp(<ConnectDialog offered="https://team.example.org" moved brief onClose={() => {}} />);
  await userEvent.clear(await screen.findByLabelText(ru.team.link));
  await paste(LINK);
  expect(await screen.findByRole("switch", { name: ru.team.local_copy })).not.toBeChecked();
});

test("a new link to a crystal kept in brief here keeps it in brief (read-21 brief-2)", async () => {
  const sent: Record<string, unknown>[] = [];
  connectTeam({ sync: false, state: "revoked" });
  serve({ ...SEEN, crystal: { id: TEAM, name: TEAM_NAME } }, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await waitFor(() => expect(screen.getByRole("switch", { name: ru.team.local_copy })).not.toBeChecked());
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ keep: "brief" });
});

test("ссылка из #open=: до «Продолжить» никуда не ходит, видно только имя сервера", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog offered={LINK} onClose={() => {}} />);
  expect(
    await screen.findByText(ru.team.from_browser.replace("{{host}}", "team.example.org")),
  ).toBeInTheDocument();
  expect(asked).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: ru.team.go_on }));
  await screen.findByText("Лаборатория");
  expect(asked).toEqual(["c0de"]);
});

test("ссылка из #open= по http не идёт: «Нужен адрес https.»", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog offered="http://team.example.org/join#c0de" onClose={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.go_on }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.not_https);
  expect(asked).toEqual([]);
});

test.each([
  [{ you: { author: 412 } }, ru.team.you_author_many.replace("{{count}}", "412")],
  [
    { device: true, member: { uid: "01938a4c-0000-7000-8000-00000000000a", name: "Анна" } },
    ru.team.you_there.replace("{{name}}", "Анна"),
  ],
  [{ detached: true }, ru.team.detached],
])("строка предпросмотра %o", async (extra, text) => {
  serve({ ...SEEN, ...extra });
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText(text)).toBeInTheDocument();
});

test("уже подключён — «Уже подключён» и «Открыть»", async () => {
  serve({ ...SEEN, connected: true });
  const closed = vi.fn();
  await renderWithApp(<ConnectDialog onClose={closed} />);
  await paste(LINK);
  expect(await screen.findByText(ru.team.already)).toBeInTheDocument();
  // the field that had the focus is gone: the button takes it, so that Escape still closes the window
  await waitFor(() => expect(screen.getByRole("button", { name: ru.team.open })).toHaveFocus());
  await userEvent.keyboard("{Escape}");
  expect(closed).toHaveBeenCalledOnce();
});

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

test.each([
  [problem(403, "invitation_invalid"), ru.team.error.invitation_invalid],
  [problem(409, "identity_taken", { reason: "member" }), ru.team.error.identity_taken_member],
  [problem(409, "identity_taken", { reason: "known" }), ru.team.error.identity_taken],
  [problem(429, "too_many_requests", { retry_after: 60 }), ru.team.error.too_many],
  [problem(429, "too_many_requests", { retry_after: 7200 }), ru.team.error.tomorrow],
  [problem(503, "unreachable"), ru.team.error.unreachable],
  [problem(409, "server_old"), ru.team.error.server_old],
  [problem(409, "update_required"), ru.team.error.update_required],
  [problem(400, "not_https"), ru.team.error.not_https],
  [problem(400, "bad_address"), ru.team.error.not_https],
  [problem(409, "crystal_taken"), ru.team.error.crystal_not_its_own],
])("отказ подключения — строка окна", async (answer, text) => {
  serve();
  server.use(http.post("/api/v1/remotes", () => answer));
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByRole("alert")).toHaveTextContent(text);
});

test("нет связи после «Подключить» — «Повторить» шлёт тот же код ещё раз", async () => {
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, [], sent);
  let lost = true;
  server.use(
    http.post("/api/v1/remotes", async ({ request }) => {
      sent.push((await request.json()) as Record<string, unknown>);
      if (lost) {
        lost = false;
        return problem(503, "unreachable");
      }
      return HttpResponse.json(
        { name: "laboratoriya", crystal: { id: SEEN.crystal.id, name: "Лаборатория" }, role: "member" },
        { status: 201 },
      );
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  await userEvent.click(await screen.findByRole("button", { name: ru.team.retry }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatchObject({ code: "c0de" });
});

// --- review of access, point 4: no dead ends in the connect window ---

test("адрес без https:// — тот же адрес; набранный код проверяется по Enter (client-6, F5)", async () => {
  const asked: string[] = [];
  const urls: string[] = [];
  server.use(
    http.post("/api/v1/remotes/preview", async ({ request }) => {
      const body = (await request.json()) as { code: string; url: string };
      asked.push(body.code);
      urls.push(body.url);
      return HttpResponse.json(SEEN);
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await userEvent.type(await screen.findByLabelText(ru.team.link), "team.example.org");
  const code = await screen.findByLabelText(ru.team.code);
  await userEvent.type(code, "c0de{Enter}");
  expect(await screen.findByText("Лаборатория")).toBeInTheDocument();
  expect(asked.at(-1)).toBe("c0de");
  expect(urls.at(-1)).toBe("https://team.example.org");
});

test("ссылка внутри сообщения берётся; без кода — «Ссылка не действует»; прочее — «Нужен адрес https.» (F8)", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("https://team.example.org/join#");
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.invitation_invalid);
  const field = screen.getByLabelText(ru.team.link);
  await userEvent.clear(field);
  await userEvent.paste("привет");
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.not_https);
  await userEvent.clear(field);
  await userEvent.paste(`Заходи: ${LINK} — до пятницы`);
  await screen.findByText("Лаборатория");
  expect(asked).toEqual(["c0de"]);
});

test("пустое поле — «Продолжить» серая; чего не хватает, сказано под полем", async () => {
  const asked: string[] = [];
  const sent: Record<string, unknown>[] = [];
  serve(SEEN, asked, sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  const go = await screen.findByRole("button", { name: ru.team.go_on });
  expect(go).toBeDisabled();
  await userEvent.type(screen.getByLabelText(ru.team.link), "team.example.org");
  expect(go).toBeEnabled();
  await userEvent.click(go);
  expect(screen.getByLabelText(ru.team.code)).toHaveAccessibleDescription(ru.team.error.no_code);
  expect(asked).toEqual([]);
  await userEvent.type(screen.getByLabelText(ru.team.code), "c0de{Enter}");
  await userEvent.clear(await screen.findByLabelText(ru.team.name));
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  expect(screen.getByLabelText(ru.team.name)).toHaveAccessibleDescription(ru.team.error.no_name);
  expect(sent).toEqual([]);
});

test("отказ, которому поможет только другая ссылка, возвращает её поле", async () => {
  serve();
  server.use(http.post("/api/v1/remotes", () => problem(403, "invitation_invalid")));
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  const field = await screen.findByLabelText(ru.team.link);
  expect(field).toHaveAccessibleDescription(ru.team.error.invitation_invalid);
  expect(field).toHaveFocus();
});

test("пока записи идут, есть только ×; потом «Открыть кристалл» показывает его записи", async () => {
  const team = { id: TEAM, name: TEAM_NAME };
  server.use(
    http.post("/api/v1/remotes/preview", () =>
      HttpResponse.json({ ...SEEN, crystal: team, record_count: 27 }),
    ),
  );
  const { router } = await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  // it is not connected yet: the window keeps its title and says how far it is
  expect(await screen.findByText(/^\d+ из 27$/)).toBeInTheDocument();
  const reading = screen.getByRole("dialog", { name: ru.team.connect_title });
  expect(within(reading).getAllByRole("button")).toHaveLength(1);
  const open = await screen.findByRole("button", { name: ru.team.open_crystal }, { timeout: 4000 });
  const done = screen.getByRole("dialog", { name: ru.team.connected.replace("{{name}}", TEAM_NAME) });
  expect(within(done).getByRole("status")).toHaveTextContent(/^Получен/);
  await userEvent.click(open);
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(router.state.location.search).toEqual({ crystal: TEAM });
});

test("копия уже была здесь: её записи не названы полученными", async () => {
  connectTeam({ state: "detached", sync: false });
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText(ru.team.state.in_sync, {}, { timeout: 4000 })).toBeInTheDocument();
});

test("первая проверка не дошла — «Повторить» проверяет ссылку ещё раз (F6)", async () => {
  let lost = true;
  server.use(
    http.post("/api/v1/remotes/preview", () => {
      if (lost) {
        lost = false;
        return problem(503, "unreachable");
      }
      return HttpResponse.json(SEEN);
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.unreachable);
  await userEvent.click(screen.getByRole("button", { name: ru.team.retry }));
  expect(await screen.findByText("Лаборатория")).toBeInTheDocument();
});

test("поздний ответ на прежнюю ссылку не заменяет ответ на нынешнюю (client-11, F7)", async () => {
  let release: () => void = () => {};
  const slow = new Promise<void>((done) => {
    release = done;
  });
  server.use(
    http.post("/api/v1/remotes/preview", async ({ request }) => {
      const { code } = (await request.json()) as { code: string };
      if (code === "slow") {
        await slow;
        return HttpResponse.json({ ...SEEN, crystal: { ...SEEN.crystal, name: "Чужой" } });
      }
      return HttpResponse.json(SEEN);
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("https://other.example.org/join#slow");
  const field = screen.getByLabelText(ru.team.link);
  await userEvent.clear(field);
  await userEvent.paste(LINK);
  await screen.findByText("Лаборатория");
  release();
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByText("Чужой")).toBeNull();
  expect(screen.getByText("Лаборатория")).toBeInTheDocument();
});

test.each([
  [problem(500, "connect_failed"), ru.team.error.connect_failed],
  [problem(502, "http_502"), ru.team.error.unreachable],
  [problem(409, "identity_remote"), ru.team.error.identity_remote],
  [problem(400, "bad_request"), ru.team.error.bad_name],
  [problem(400, "too_long"), ru.team.error.bad_name],
  [problem(400, "hidden_character"), ru.team.error.hidden_character],
])("у каждого отказа своя строка (F10, F3, client-10)", async (answer, text) => {
  serve();
  server.use(http.post("/api/v1/remotes", () => answer));
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByRole("alert")).toHaveTextContent(text);
});

test("«Уже подключён» · «Открыть» выбирает этот кристалл (F13)", async () => {
  serve({ ...SEEN, connected: true });
  const closed: unknown[] = [];
  await renderWithApp(<ConnectDialog onClose={(s) => closed.push(s)} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.open }));
  expect(localStorage.getItem("amemo.crystal")).toBe(SEEN.crystal.id);
  expect(closed).toHaveLength(1);
});

test("ссылка на кристалл …/about#… показывает его страницу; код приглашения не спрашивается (net-8)", async () => {
  const looked: unknown[] = [];
  server.use(
    http.post("/api/v1/about/look", async ({ request }) => {
      looked.push(await request.json());
      return HttpResponse.json({
        crystal: { id: "01938a4c-0000-7000-8000-000000000009", name: "Кухня" },
        about: "Ножи и рецепты",
        topics: ["ножи"],
        records: 410,
        features: ["ask"],
        link: "https://team.example.org/about#abc",
      });
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("смотри https://team.example.org/about#abc");
  expect(await screen.findByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.getByText("ножи").matches(".about__topics > li > span")).toBe(true);
  expect(screen.getByText("Записей: 410")).toBeInTheDocument();
  expect(looked).toEqual([{ link: "https://team.example.org/about#abc" }]);
  await userEvent.type(screen.getByLabelText(ru.team.ask.note), "О погоде");
  await userEvent.keyboard("{Escape}");
  const dialog = screen.getByRole("dialog", { name: ru.team.connect_title });
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Набранное пропадёт.");
  const back = within(dialog).getByRole("button", { name: "Назад" });
  expect(back).toHaveFocus();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  // the question stands in the foot: what is typed is seen all the time
  expect(screen.getByDisplayValue("О погоде")).toBeVisible();
  await userEvent.click(back);
  expect(screen.getByDisplayValue("О погоде")).toBeVisible();
  expect(screen.queryByLabelText(ru.team.code)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.team.connect_do })).not.toBeInTheDocument();
});

test("ссылка на кристалл из #open=: до «Продолжить» никуда не ходит, потом показывает его страницу", async () => {
  const looked: unknown[] = [];
  server.use(
    http.post("/api/v1/about/look", async ({ request }) => {
      looked.push(await request.json());
      return HttpResponse.json({
        crystal: { id: "01938a4c-0000-7000-8000-000000000009", name: "Кухня" },
        about: "Ножи и рецепты",
        topics: [],
        records: 410,
      });
    }),
  );
  const link = "https://team.example.org/about#abc";
  await renderWithApp(<ConnectDialog offered={link} onClose={() => {}} />);
  expect(
    await screen.findByText(ru.team.from_browser.replace("{{host}}", "team.example.org")),
  ).toBeInTheDocument();
  expect(looked).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: ru.team.go_on }));
  expect(await screen.findByText("Ножи и рецепты")).toBeInTheDocument();
  expect(looked).toEqual([{ link }]);
});

test.each(["http://team.example.org/about#abc", "https://team.example.org/?to=other.example.org/about#abc"])(
  "ссылка на кристалл из #open= не по https или с другим сервером внутри не идёт: %s",
  async (link) => {
    const looked: unknown[] = [];
    server.use(
      http.post("/api/v1/about/look", async ({ request }) => {
        looked.push(await request.json());
        return HttpResponse.json({});
      }),
    );
    await renderWithApp(<ConnectDialog offered={link} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: ru.team.go_on }));
    expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.not_https);
    expect(looked).toEqual([]);
  },
);

test("приглашение другого сервера внутри адреса из #open= не принимается", async () => {
  await renderWithApp(
    <ConnectDialog
      offered="https://team.example.org/?to=https://other.example.org/join#c0de"
      onClose={() => {}}
    />,
  );
  await userEvent.click(await screen.findByRole("button", { name: ru.team.go_on }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.team.error.not_https);
});

test("«Перейти» на сервер, созданный заново: «Попросите новую ссылку», и окно берёт ссылку на кристалл", async () => {
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json({
        crystal: { id: "01938a4c-0000-7000-8000-000000000009", name: "Кухня" },
        about: "Ножи и рецепты",
        topics: [],
        records: 410,
        link: "https://new.example.org/about#abc",
        features: ["ask"],
      }),
    ),
  );
  await renderWithApp(<ConnectDialog moved offered="https://new.example.org" onClose={() => {}} />);
  expect(await screen.findByText(ru.team.ask_invite)).toBeInTheDocument();
  await paste("https://new.example.org/about#abc");
  expect(await screen.findByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.queryByText(ru.team.ask_invite)).not.toBeInTheDocument();
  const ask = await screen.findByRole("button", { name: ru.team.ask.do });
  // the two answers of the window stand together, and «Отмена» is there once
  expect(screen.getByRole("button", { name: ru.team.cancel }).parentElement).toBe(ask.parentElement);
});

test("закрытая ссылка на кристалл — «Ссылка закрыта»", async () => {
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 404, code: "not_found", detail: "x" },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste("https://team.example.org/about#gone");
  expect(await screen.findByRole("alert")).toHaveTextContent("Ссылка закрыта");
});

const REBUILT = {
  crystal: "01938a4c-0000-7000-8000-000000000004",
  name: "Работа",
  url: SEEN.url,
  by: "address",
  matched: 27,
};

test.each([
  [ru.team.yes, true],
  [ru.team.no, false],
])("«созданный заново?» — отдельный шаг: до «%s» нет ни имени, ни «Подключить»", async (answer, rebuilt) => {
  const sent: Record<string, unknown>[] = [];
  serve({ ...SEEN, rebuilt: REBUILT }, [], sent);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  const asked = await screen.findByText("Это кристалл «Работа», созданный заново?");
  // no answer is chosen beforehand: the question has the focus
  expect(asked).toHaveFocus();
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.queryByLabelText(ru.team.name)).toBeNull();
  expect(screen.queryByRole("button", { name: ru.team.connect_do })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: answer }));
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ code: "c0de", rebuilt });
});

test("служба спросила «созданный заново?» только при подключении — вопрос тот же", async () => {
  const sent: Record<string, unknown>[] = [];
  serve();
  server.use(
    http.post("/api/v1/remotes", async ({ request }) => {
      sent.push((await request.json()) as Record<string, unknown>);
      return problem(409, "rebuilt_question", { name: "Работа" });
    }),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText("Это кристалл «Работа», созданный заново?")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: ru.team.yes }));
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatchObject({ rebuilt: true });
});

test("ссылка второго компьютера: «Анна · кристаллов: 2», «Подключить» — строка на кристалл (net-10)", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/remotes/pair", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({
        name: "Анна",
        crystals: [
          { crystal: "c1", name: "Лаборатория", state: "connected" },
          { crystal: "c2", name: "Кухня", state: "unreachable" },
        ],
      });
    }),
  );
  const link = secondLink();
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(link);
  expect(await screen.findByText("Анна · кристаллов: 2")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText("Нет связи: Кухня")).toBeInTheDocument();
  expect(screen.getByText("Лаборатория")).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: ru.team.connect_title })).toBeInTheDocument();
  expect(sent).toEqual([{ link }]);
});

test("amemo под другим номером на том сервере: сказано, что делать, а не «доступ закрыт»", async () => {
  server.use(
    http.post("/api/v1/remotes/pair", () =>
      HttpResponse.json({
        name: "Анна",
        crystals: [
          { crystal: "c1", name: "Лаборатория", state: "other_id" },
          { crystal: "c2", name: "Кухня", state: "other_id" },
        ],
      }),
    ),
  );
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(secondLink());
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText("Другой номер: Лаборатория")).toBeInTheDocument();
  expect(screen.getByText("Другой номер: Кухня")).toBeInTheDocument();
  expect(screen.getByLabelText(ru.team.link)).toHaveAccessibleDescription(ru.team.error.identity_remote);
  expect(screen.queryByText(ru.team.pair.new_link)).not.toBeInTheDocument();
});

/** The answers of «Подключить» by the link of a second computer, one for each press. */
function servePair(...answers: Record<string, string>[]) {
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/remotes/pair", async ({ request }) => {
      sent.push(await request.json());
      const states = answers[Math.min(sent.length, answers.length) - 1] ?? {};
      return HttpResponse.json({
        name: "Анна",
        crystals: Object.entries(states).map(([name, state]) => ({ crystal: name, name, state })),
      });
    }),
  );
  return sent;
}

test("«ждёт первого компьютера» — «Повторить» той же ссылкой, потом остаётся «Закрыть» (a20)", async () => {
  const sent = servePair(
    { Лаборатория: "connected", Кухня: "waits" },
    { Лаборатория: "connected", Кухня: "connected" },
  );
  const link = secondLink();
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(link);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText("Ждёт первого компьютера: Кухня")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.team.cancel })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.team.retry }));
  expect(await screen.findByRole("dialog", { name: "Кристаллы подключены" })).toBeInTheDocument();
  expect(screen.getByText("Кухня")).toBeInTheDocument();
  expect(sent).toEqual([{ link }, { link }]);
  expect(screen.queryByRole("button", { name: ru.team.retry })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
});

test.each([
  ["нет связи ни с одним", { Лаборатория: "unreachable", Кухня: "waits" }, true],
  ["ждать не через что", { Лаборатория: "refused", Кухня: "waits" }, false],
])("%s: «Повторить» или «Нужна новая ссылка.», не оба (a20)", async (_, states, again) => {
  servePair(states);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(secondLink());
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText("Ждёт первого компьютера: Кухня")).toBeInTheDocument();
  expect(screen.queryAllByRole("button", { name: ru.team.retry })).toHaveLength(again ? 1 : 0);
  expect(screen.queryAllByText(ru.team.pair.new_link)).toHaveLength(again ? 0 : 1);
});
