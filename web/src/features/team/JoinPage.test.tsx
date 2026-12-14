import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { auth } from "../../api/auth";
import ru from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { JoinPage, takeCode } from "./JoinPage";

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

afterEach(() => act(() => auth.clear()));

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
  expect(body).toEqual({ code: CODE, name: "Вера", device: "browser" });
  expect(auth.token()).toBe(JOINED.token);
  expect(screen.getByText(`${ru.join.role.replace("{{role}}", ru.join.roles.member)}`)).toBeInTheDocument();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  // fireEvent, а не userEvent: userEvent ставит свою заглушку буфера обмена поверх этой
  fireEvent.click(screen.getByRole("button", { name: ru.join.copy }));
  expect(writeText).toHaveBeenCalledWith(JOINED.token);
  expect(await screen.findByRole("button", { name: ru.join.copied })).toBeInTheDocument();
});

test("отказ приглашения — одно сообщение, токена нет", async () => {
  server.use(
    http.post("/api/v1/join", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "The invitation is not valid",
          status: 403,
          code: "invitation_invalid",
        },
        { status: 403, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", "/ui/join#wrong");
  render(<JoinPage />);
  await userEvent.type(screen.getByLabelText(ru.join.name), "Ева");
  await userEvent.click(screen.getByRole("button", { name: ru.join.enter }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.join.invalid);
  expect(auth.token()).toBeNull();
});

test("без кода — просьба открыть ссылку целиком", () => {
  window.history.replaceState(null, "", "/ui/join");
  render(<JoinPage />);
  expect(screen.getByRole("alert")).toHaveTextContent(ru.join.no_code);
});
