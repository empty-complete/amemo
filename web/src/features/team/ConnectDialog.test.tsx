import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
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

const paste = async (text: string) => {
  const field = await screen.findByLabelText(ru.team.link);
  await userEvent.click(field);
  await userEvent.paste(text);
};

test("вставленная ссылка проверяется сразу: кристалл, роль, «Имя» и две кнопки", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText(ru.join.crystal.replace("{{crystal}}", "Лаборатория"))).toBeInTheDocument();
  expect(asked).toEqual(["c0de"]);
  expect(screen.getByLabelText(ru.team.name)).toHaveValue("anna");
  expect(screen.getByRole("button", { name: ru.team.connect_do })).toBeEnabled();
  expect(screen.getByRole("button", { name: ru.team.cancel })).toBeInTheDocument();
  expect(screen.queryByText(ru.team.everywhere)).toBeNull();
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

test("ссылка из #open=: до «Продолжить» никуда не ходит, видно только имя сервера", async () => {
  const asked: string[] = [];
  serve(SEEN, asked);
  await renderWithApp(<ConnectDialog offered={LINK} onClose={() => {}} />);
  expect(
    await screen.findByText(ru.team.from_browser.replace("{{host}}", "team.example.org")),
  ).toBeInTheDocument();
  expect(asked).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: ru.team.go_on }));
  await screen.findByText(ru.join.crystal.replace("{{crystal}}", "Лаборатория"));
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
  await renderWithApp(<ConnectDialog onClose={() => {}} />);
  await paste(LINK);
  expect(await screen.findByText(ru.team.already)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: ru.team.open })).toBeInTheDocument();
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
