import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { auth } from "../../api/auth";
import ru from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { JoinPage, takeCode, takeJoin } from "./JoinPage";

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
    });
  });
}

beforeEach(() => {
  server.use(preview(false));
});

afterEach(() => {
  act(() => auth.clear());
  sessionStorage.clear();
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

test("имя → вход: токен сохранён, идентификатор показан, кода в адресе нет", async () => {
  let body: Record<string, unknown> = {};
  server.use(
    http.post("/api/v1/join", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  expect(window.location.href).not.toContain(CODE);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByDisplayValue(JOINED.member.uid)).toBeInTheDocument();
  expect(body).toMatchObject({ code: CODE, name: "Вера", device: "browser" });
  expect(body.uid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(sessionStorage.getItem("amemo.join")).toBeNull(); // код потрачен — из сессии убран
  expect(auth.token()).toBe(JOINED.token);
  expect(screen.getByText(`${ru.join.role.replace("{{role}}", ru.join.roles.member)}`)).toBeInTheDocument();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  // fireEvent, а не userEvent: userEvent ставит свою заглушку буфера обмена поверх этой
  fireEvent.click(screen.getByRole("button", { name: ru.join.copy }));
  expect(writeText).toHaveBeenCalledWith(JOINED.token);
  expect(await screen.findByRole("button", { name: ru.join.copied })).toBeInTheDocument();
});

test("отказ приглашения — одно сообщение, токена нет, вход не посылается", async () => {
  let joins = 0;
  server.use(
    http.post("/api/v1/join/preview", () =>
      HttpResponse.json(INVALID, { status: 403, headers: { "Content-Type": "application/problem+json" } }),
    ),
    http.post("/api/v1/join", () => {
      joins += 1;
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", "/ui/join#wrong");
  render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Ева");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.invalid);
  expect(auth.token()).toBeNull();
  expect(joins).toBe(0);
});

test.each([
  ["второе устройство участника", "member"],
  ["возвращение исключённого участника", "reader"],
])("приглашение устройства (%s): идентификатор страницы не посылается, вход проходит", async (_, role) => {
  const seen: Record<string, unknown>[] = [];
  let body: Record<string, unknown> = {};
  server.use(
    preview(true, seen),
    http.post("/api/v1/join", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...JOINED, member: { ...JOINED.member, role } }, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Борис");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByDisplayValue(JOINED.member.uid)).toBeInTheDocument();
  expect(seen[0]).toMatchObject({ code: CODE, device: "browser" });
  expect(body).toEqual({ code: CODE, name: "Борис", device: "browser" });
  expect(auth.token()).toBe(JOINED.token);
});

test("без кода — просьба открыть ссылку целиком", () => {
  window.history.replaceState(null, "", "/ui/join");
  render(<JoinPage />);
  expect(screen.getByRole("alert")).toHaveTextContent(ru.join.no_code);
});

test("ответ не дошёл: повтор, и после перезагрузки, уходит с тем же кодом и идентификатором", async () => {
  const bodies: Record<string, unknown>[] = [];
  let lost = 2;
  server.use(
    http.post("/api/v1/join", async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      if (lost-- > 0) return HttpResponse.error();
      return HttpResponse.json(JOINED, { status: 201 });
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  const first = render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.failed);
  first.unmount(); // перезагрузка: фрагмента в адресе уже нет
  expect(window.location.hash).toBe("");
  render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.failed);
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByDisplayValue(JOINED.member.uid)).toBeInTheDocument();
  expect(bodies).toHaveLength(3);
  expect(new Set(bodies.map((b) => `${b.code} ${b.uid}`)).size).toBe(1);
  expect(bodies[0]?.code).toBe(CODE);
});

test("другой код в той же вкладке — новый идентификатор", () => {
  window.history.replaceState(null, "", "/ui/join#first");
  const one = takeJoin();
  window.history.replaceState(null, "", "/ui/join#second");
  const two = takeJoin();
  expect(two.code).toBe("second");
  expect(two.uid).not.toBe(one.uid);
  window.history.replaceState(null, "", "/ui/join");
  expect(takeJoin()).toEqual(two);
});

test("приглашение, связанное с человеком базы, в браузере — отказ короткой строкой", async () => {
  let body: Record<string, unknown> = {};
  server.use(
    http.post("/api/v1/join", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "identity_mismatch",
          detail: "this invitation is for another person",
        },
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      );
    }),
  );
  window.history.replaceState(null, "", `/ui/join#${CODE}`);
  render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Ева");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.not_yours);
  expect(typeof body.uid).toBe("string"); // не приглашение устройства: идентификатор страницы уходит
  expect(auth.token()).toBeNull();
});
