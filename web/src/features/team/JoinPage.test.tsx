import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { auth } from "../../api/auth";
import ru from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { browserDevice, JoinPage, takeCode, takeJoin } from "./JoinPage";
import { OWN_SERVICE } from "./LinkCard";

const CODE = "Q2xh-ZEZy_c2VjcmV0LWNvZGUtMDEyMzQ1Njc4OWFiY2RlZg";
const JOINED = {
  token: "amt_token-shown-once",
  token_id: "01938a4c-0000-7000-8000-000000000001",
  member: {
    uid: "01938a4c-0000-7000-8000-000000000002",
    name: "Вера",
    agent: "person:member",
    role: "member",
  },
  crystal: { id: "01938a4c-0000-7000-8000-000000000003", name: "Метеостанция" },
};

const INVALID = {
  type: "about:blank",
  title: "The invitation is not valid",
  status: 403,
  code: "invitation_invalid",
};

/** Предпросмотр приглашения: device — приглашение устройства (второе устройство или возвращение исключённого). */
function preview(device: boolean, seen: Record<string, unknown>[] = []) {
  return http.post("/api/v1/join/preview", async ({ request }) => {
    seen.push((await request.json()) as Record<string, unknown>);
    return HttpResponse.json({
      crystal: JOINED.crystal,
      role: "member",
      device,
      expires_at: "2026-12-31T00:00:00Z",
      format: "amem.sync/1",
      ...(device ? { member: { uid: JOINED.member.uid, name: "Анна" } } : {}),
    });
  });
}

beforeEach(() => {
  server.use(preview(false));
});

afterEach(() => {
  act(() => auth.clear());
  sessionStorage.clear();
  localStorage.clear();
});

test("код берётся из фрагмента один раз и сразу уходит из адреса и истории", () => {
  window.history.replaceState(null, "", `/ui/join?x=1#${CODE}`);
  const replace = vi.spyOn(window.history, "replaceState");
  expect(takeCode()).toBe(CODE);
  expect(window.location.hash).toBe("");
  expect(window.location.href).not.toContain(CODE);
  expect(replace).toHaveBeenCalledWith(null, "", "/ui/join?x=1");
  expect(takeCode()).toBe("");
  replace.mockRestore();
});

test("испорченный фрагмент не роняет страницу", () => {
  window.history.replaceState(null, "", "/ui/join#%E0%A4%A");
  expect(takeCode()).toBe("%E0%A4%A");
  expect(window.location.hash).toBe("");
});

test("перезагрузка без фрагмента берёт код из сессии вкладки; uid страница не делает", () => {
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  expect(takeJoin()).toBe(CODE);
  expect(takeJoin()).toBe(CODE);
  expect(JSON.stringify(sessionStorage)).not.toMatch(/uid/);
});

test("название браузера — «Браузер · » и шесть знаков, одни и те же в этом браузере", () => {
  const first = browserDevice();
  expect(first).toMatch(/^Браузер · [a-z0-9]{6}$/);
  expect(browserDevice()).toBe(first);
});

test("страница сама спрашивает предпросмотр: кристалл, роль и две кнопки; код не тратится", async () => {
  const seen: Record<string, unknown>[] = [];
  let joined = false;
  server.use(
    preview(false, seen),
    http.post("/api/v1/join", () => {
      joined = true;
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  expect(
    await screen.findByText(ru.join.crystal.replace("{{crystal}}", JOINED.crystal.name)),
  ).toBeInTheDocument();
  expect(screen.getByText("Вы читаете и пишете")).toBeInTheDocument();
  const open = screen.getByRole("link", { name: ru.join.open_app });
  const link = `${window.location.origin}/join#${CODE}`;
  expect(open).toHaveAttribute("href", `${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`);
  expect(open).toHaveAttribute("target", "_blank");
  // user-event puts a clipboard into jsdom
  const user = userEvent.setup();
  expect(screen.queryByRole("button", { name: ru.join.copy_link })).toBeNull();
  await user.click(screen.getByRole("button", { name: ru.record.more }));
  await user.click(await screen.findByRole("menuitem", { name: ru.join.copy_link }));
  expect(await screen.findByRole("status")).toHaveTextContent(ru.signin.copied);
  expect(await navigator.clipboard.readText()).toBe(link);
  // a pair in the foot: one with a border, one filled; «⋯» stands at the title and takes no place beside them
  const here = screen.getByRole("button", { name: ru.join.here });
  expect(here).toHaveClass("button--primary");
  expect(within(here.parentElement as HTMLElement).getAllByRole("button")).toEqual([here]);
  expect(open).toHaveClass("button--outline");
  expect(open.nextElementSibling).toBe(here);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ code: CODE });
  expect(seen[0]).not.toHaveProperty("uid");
  expect(joined).toBe(false);
  expect(screen.queryByText(/amemo identity adopt/)).toBeNull();
});

test("«Войти здесь» → имя → вход: токен сохранён и не показан; повтор — то же устройство", async () => {
  const bodies: Record<string, unknown>[] = [];
  let lost = true;
  server.use(
    http.post("/api/v1/join", async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      if (lost) {
        lost = false;
        return HttpResponse.error(); // ответ не дошёл
      }
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.click(await screen.findByRole("button", { name: ru.join.here }));
  await userEvent.type(screen.getByLabelText(ru.join.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.failed);
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(
    await screen.findByText(ru.join.done.replace("{{crystal}}", JOINED.crystal.name)),
  ).toBeInTheDocument();
  expect(auth.token()).toBe(JOINED.token);
  expect(document.body.textContent).not.toContain(JOINED.token);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0]).toMatchObject({ code: CODE, name: "Вера" });
  expect(String(bodies[0]?.device)).toMatch(/^Браузер · /);
  expect(bodies[0]).not.toHaveProperty("uid");
  expect(screen.getByRole("link", { name: ru.join.open })).toHaveAttribute("href", "/ui/");
});

test("приглашение устройства: имя показано и не спрашивается", async () => {
  let body: Record<string, unknown> = {};
  server.use(
    preview(true),
    http.post("/api/v1/join", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  expect((await screen.findByText("Анна")).closest("p")).toHaveTextContent("Ваше имя · Анна");
  await userEvent.click(screen.getByRole("button", { name: ru.join.here }));
  expect(screen.queryByLabelText(ru.join.name)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  await screen.findByText(ru.join.done.replace("{{crystal}}", JOINED.crystal.name));
  expect(body).not.toHaveProperty("name");
});

const TOO_MANY = { type: "about:blank", title: "Too many attempts", status: 429, code: "too_many_requests" };
const DOWN = { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" };

test.each([
  [403, INVALID, null, ru.join.invalid],
  [429, TOO_MANY, "60", ru.join.too_many],
  [429, TOO_MANY, "7200", ru.join.tomorrow],
  [503, DOWN, null, ru.join.failed],
])("отказ предпросмотра %s — заголовок словами и одна кнопка", async (status, body, wait, text) => {
  // a refusal is problem+json, as the contract gives it (default: Problem)
  server.use(
    http.post("/api/v1/join/preview", () =>
      HttpResponse.json(body, {
        status,
        headers: { "content-type": "application/problem+json", ...(wait ? { "Retry-After": wait } : {}) },
      }),
    ),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  expect(await screen.findByRole("alert")).toContainElement(screen.getByRole("heading", { name: text }));
  // a dead link leads to the amemo of this computer; where a repeat can help the page asks once more
  const dead = status === 403;
  expect(screen.queryAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
    dead ? [[ru.join.open_own, `${OWN_SERVICE}/ui/`]] : [],
  );
  expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(dead ? [] : ["Повторить"]);
});

test("нет связи — «Повторить» спрашивает снова, и страница открывается", async () => {
  let down = true;
  server.use(
    http.post("/api/v1/join/preview", () =>
      down
        ? HttpResponse.error()
        : HttpResponse.json({
            crystal: JOINED.crystal,
            role: "member",
            device: false,
            expires_at: "2026-12-31T00:00:00Z",
            format: "amem.sync/1",
          }),
    ),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  const again = await screen.findByRole("button", { name: "Повторить" });
  down = false;
  await userEvent.click(again);
  expect(await screen.findByRole("button", { name: ru.join.here })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("без кода — «Ссылка неполная», запросов нет", async () => {
  let asked = false;
  server.use(
    http.post("/api/v1/join/preview", () => {
      asked = true;
      return HttpResponse.json({});
    }),
  );
  window.history.replaceState(null, "", "/ui/join");
  render(<JoinPage />);
  expect(screen.getByRole("alert")).toHaveTextContent(ru.join.no_code + ru.join.no_code_text);
  expect(asked).toBe(false);
});

// --- review of access, points 4 and 6 ---

test("приглашение для человека в браузере — «Эта ссылка — для вашего amemo.» и «Открыть в amemo» (door-4, F4)", async () => {
  server.use(
    http.post("/api/v1/join", () =>
      HttpResponse.json(
        { type: "about:blank", title: "mismatch", status: 409, code: "identity_mismatch" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.click(await screen.findByRole("button", { name: ru.join.here }));
  await userEvent.type(screen.getByLabelText(ru.join.name), "Анна");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.not_yours);
  expect(screen.queryByRole("button", { name: ru.join.here })).toBeNull();
  expect(screen.getByRole("link", { name: ru.join.open_app })).toHaveClass("button--primary");
});

test("имя, которое сервер не принял, — слово об имени, не «Нет связи» (client-7)", async () => {
  server.use(
    http.post("/api/v1/join", () =>
      HttpResponse.json(
        { type: "about:blank", title: "bad", status: 400, code: "bad_request" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.click(await screen.findByRole("button", { name: ru.join.here }));
  await userEvent.type(screen.getByLabelText(ru.join.name), "Ан\u200dна");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(ru.join.bad_name);
  // under the field of the name, and the cursor is in it
  expect(screen.getByLabelText(ru.join.name)).toHaveAttribute("aria-describedby", alert.id);
  expect(screen.getByLabelText(ru.join.name)).toHaveFocus();
});

test("скрытый знак в имени — одна короткая строка без кода знака", async () => {
  server.use(
    http.post("/api/v1/join", () =>
      HttpResponse.json(
        { type: "about:blank", title: "hidden", status: 400, code: "hidden_character" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.click(await screen.findByRole("button", { name: ru.join.here }));
  await userEvent.type(screen.getByLabelText(ru.join.name), "Ан\u200dна");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(ru.join.hidden);
  expect(alert.textContent).not.toMatch(/U\+/);
});

test("браузер уже вошёл — сначала «Открыть», токен меняется только после «Войти заново» (rights-6)", async () => {
  act(() => auth.set("amt_kept", true));
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  expect(await screen.findByText(ru.join.signed_in)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: ru.join.open })).toHaveAttribute("href", "/ui/");
  expect(screen.queryByRole("button", { name: ru.join.here })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: ru.join.again }));
  expect(screen.getByRole("button", { name: ru.join.here })).toBeInTheDocument();
  expect(auth.token()).toBe("amt_kept");
});
