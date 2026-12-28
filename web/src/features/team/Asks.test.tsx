// Заявки (net-14): «Попросить» sends name and message, then «Заявка отправлена»; a server without `ask` — «Сервер
// старее.»; the own requests with their buttons; «Заявки: N» of an administrator, «Впустить» with the chosen role.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import common from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { dayOf } from "../../test/day";
import { renderWithApp } from "../../test/render";
import { chooseValue } from "../../test/select";
import { shownId } from "../settings/identity/api";
import { AskForm, MyAsks, TeamAsks } from "./Asks";
import { ConnectDialog } from "./ConnectDialog";
import ru from "./i18n/ru.json";

const A = ru.team.ask;
const S = ru.team.asks;
const LINK = "https://team.example.org/about#abc";
const REMOVED = dayOf("2026-12-03T10:00:00Z");
const asked = (id: string, state: string) => ({
  id,
  url: "https://team.example.org",
  crystal: null,
  name: "Кухня",
  link: LINK,
  state,
  role: state === "yes" ? "reader" : null,
  created_at: "2026-12-26T10:00:00Z",
  checked_at: null,
});

test("«Попросить» sends the name and the message; then «Заявка отправлена»", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/asks", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(asked("0193b7c2-0000-7000-8000-00000000f001", "waiting"), { status: 201 });
    }),
  );
  await renderWithApp(<AskForm link={LINK} features={["about", "ask"]} />);
  const name = await screen.findByLabelText(A.name);
  await waitFor(() => expect(name).toHaveValue("anna")); // the name of the Profile stands in the field
  await userEvent.clear(name);
  await userEvent.type(name, "Вера");
  await userEvent.type(screen.getByLabelText(A.note), "Я из лаборатории");
  await userEvent.click(screen.getByRole("button", { name: A.do }));
  expect(await screen.findByText(A.sent)).toBeInTheDocument();
  expect(sent).toEqual([{ link: LINK, name: "Вера", note: "Я из лаборатории" }]);
});

test("closing after a sent access request needs no discard confirmation", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json({
        crystal: { id: TEAM, name: "Кухня" },
        about: null,
        topics: [],
        records: 5,
        features: ["ask"],
        link: LINK,
      }),
    ),
    http.post("/api/v1/asks", () =>
      HttpResponse.json(asked("0193b7c2-0000-7000-8000-00000000f001", "waiting"), { status: 201 }),
    ),
  );
  await renderWithApp(<ConnectDialog onClose={close} />);
  await user.click(await screen.findByLabelText(ru.team.link));
  await user.paste(LINK);
  await user.type(await screen.findByLabelText(A.note), "О погоде");
  const send = screen.getByRole("button", { name: A.do });
  await waitFor(() => expect(send).toBeEnabled());
  await user.click(send);
  await screen.findByText(A.sent);
  await user.keyboard("{Escape}");
  expect(close).toHaveBeenCalledOnce();
});

test("a server without «ask» — «Сервер старее.», no button", async () => {
  await renderWithApp(<AskForm link={LINK} features={["about"]} />);
  expect(await screen.findByText(A.old)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: A.do })).not.toBeInTheDocument();
});

test("own requests: waiting — «Отозвать», accepted — «Подключить», declined — «Убрать»", async () => {
  const connected: string[] = [];
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({
        asks: [
          asked("0193b7c2-0000-7000-8000-00000000f001", "waiting"),
          { ...asked("0193b7c2-0000-7000-8000-00000000f002", "yes"), name: "Лаборатория" },
          { ...asked("0193b7c2-0000-7000-8000-00000000f003", "no"), name: "Дача" },
        ],
      }),
    ),
    http.post("/api/v1/asks/:aid/connect", ({ params }) => {
      connected.push(String(params.aid));
      return HttpResponse.json(
        { name: "lab", crystal: { id: "c", name: "Лаборатория" }, role: "reader" },
        { status: 201 },
      );
    }),
  );
  await renderWithApp(<MyAsks />);
  expect(await screen.findByText("Кухня · ждёт ответа")).toBeInTheDocument();
  expect(screen.getByText("Дача · отказ")).toBeInTheDocument();
  const yes = screen.getByText("Лаборатория · вас приняли").closest("li") as HTMLElement;
  await userEvent.click(within(yes).getByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(connected).toEqual(["0193b7c2-0000-7000-8000-00000000f002"]));
  expect(screen.getAllByRole("button", { name: A.drop })).toHaveLength(2);
  expect(screen.getByRole("button", { name: A.withdraw })).toBeInTheDocument();
});

test("«Подключить» on a server made again asks «созданный заново?» and sends the answer", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({ asks: [asked("0193b7c2-0000-7000-8000-00000000f002", "yes")] }),
    ),
    http.post("/api/v1/asks/:aid/connect", async ({ request }) => {
      const text = await request.text();
      bodies.push(text ? JSON.parse(text) : null);
      if (bodies.length === 1)
        return HttpResponse.json(
          { type: "about:blank", title: "q", status: 409, code: "rebuilt_question", name: "Кухня" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json(
        { name: "k", crystal: { id: "c", name: "Кухня" }, role: "reader" },
        { status: 201 },
      );
    }),
  );
  await renderWithApp(<MyAsks />);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText(ru.team.rebuilt_question.replace("{{name}}", "Кухня"))).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.team.yes }));
  await waitFor(() => expect(bodies).toEqual([null, { rebuilt: true }]));
});

test("«Подключить» refused for a known id: «Заявка ждёт администратора.» and the row waits again", async () => {
  let state = "yes";
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({ asks: [asked("0193b7c2-0000-7000-8000-00000000f002", state)] }),
    ),
    http.post("/api/v1/asks/:aid/connect", () => {
      state = "waiting"; // the server keeps the refusal as a request again
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "t",
          status: 409,
          code: "identity_taken",
          reason: "known",
          asked: true,
        },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<MyAsks />);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText(ru.team.error.identity_taken_asked)).toBeInTheDocument();
  expect(await screen.findByText("Кухня · ждёт ответа")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.team.connect_do })).not.toBeInTheDocument();
});

test("«Подключить» after the key changed: the row is over, and the line says to ask again (read-28)", async () => {
  let state = "yes";
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({ asks: [asked("0193b7c2-0000-7000-8000-00000000f003", state)] }),
    ),
    http.post("/api/v1/asks/:aid/connect", () => {
      state = "closed";
      return HttpResponse.json(
        { type: "about:blank", title: "t", status: 400, code: "proof_invalid", reason: "other_id" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<MyAsks />);
  await userEvent.click(await screen.findByRole("button", { name: ru.team.connect_do }));
  expect(await screen.findByText(ru.team.error.proof_other)).toBeInTheDocument();
  expect(await screen.findByText("Кухня · заявка закрыта")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.team.connect_do })).not.toBeInTheDocument();
});

test("«Заявки: 1»: who and by which link; «Впустить» sends the role", async () => {
  const answered: unknown[] = [];
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/asks`, () =>
      HttpResponse.json({
        asks: [
          {
            id: "0193b7c2-0000-7000-8000-00000000f009",
            name: "Вера",
            note: "см. https://example.org",
            created_at: "2026-12-26T10:00:00Z",
            link: "для лаборатории",
            no_address: false,
          },
        ],
      }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/team/asks/:aid`, async ({ request }) => {
      answered.push(await request.json());
      return HttpResponse.json({ id: "0193b7c2-0000-7000-8000-00000000f009", state: "yes", role: "reader" });
    }),
  );
  connectTeam({ role: "admin" });
  await renderWithApp(<TeamAsks place={{ kind: "remote", crystal: TEAM }} />);
  expect(await screen.findByRole("heading", { name: "Ждёт вас" })).toBeInTheDocument();
  expect(screen.getByText(S.waits)).toBeInTheDocument();
  expect(screen.getByText("Называет себя: Вера")).toBeInTheDocument();
  expect(screen.getByText("по ссылке «для лаборатории»")).toBeInTheDocument();
  // the message is plain text: an address in it is no link
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: S.accept }));
  await waitFor(() => expect(answered).toEqual([{ accept: true, role: "reader" }]));
});

test("a refused join of a known id: «по приглашению от …», «Называет себя автором N записей» · «Это автор»; a removed one — «Вернуть»", async () => {
  const answered: unknown[] = [];
  const offered = "A".repeat(43);
  const known = "B".repeat(42) + "A";
  const row = (id: string, over: Record<string, unknown>) => ({
    id,
    name: "Анна",
    note: null,
    created_at: "2026-12-26T10:00:00Z",
    link: null,
    no_address: false,
    invited_at: "2026-12-21T10:00:00Z",
    uid: "0193b7c2-0000-7000-8000-00000000a0a0",
    records: 128,
    removed_at: null,
    proven: false,
    ...over,
  });
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/asks`, () =>
      HttpResponse.json({
        asks: [
          row("0193b7c2-0000-7000-8000-00000000f00a", {
            known: "author",
            role: "member",
            person_id: offered,
            accepted_id: known,
          }),
          row("0193b7c2-0000-7000-8000-00000000f00b", {
            name: "Ольга",
            known: "removed",
            role: "reader",
            records: 3,
            removed_at: "2026-12-03T10:00:00Z",
          }),
        ],
      }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/team/asks/:aid`, async ({ request, params }) => {
      answered.push([params.aid, await request.json()]);
      return HttpResponse.json({ id: String(params.aid), state: "yes", role: "reader" });
    }),
  );
  connectTeam({ role: "admin" });
  await renderWithApp(<TeamAsks place={{ kind: "remote", crystal: TEAM }} />);
  expect(await screen.findByText("Называет себя автором 128 записей")).toBeInTheDocument();
  expect(screen.getByText("Просит · " + shownId(offered))).toBeInTheDocument();
  expect(screen.getByText("Автор 128 записей · " + shownId(known))).toBeInTheDocument();
  expect(screen.getAllByText(`по приглашению от ${dayOf("2026-12-21T10:00:00Z")}`)).toHaveLength(2);
  expect(screen.getByText(`Называет себя: Ольга · доступ закрыт ${REMOVED}`)).toBeInTheDocument();
  // no «Впустить» and no role for a known id: only the separate answers
  expect(screen.queryByRole("button", { name: S.accept })).not.toBeInTheDocument();
  // the first press sends nothing: a window shows the full id to check by voice, and only its button answers
  await userEvent.click(screen.getByRole("button", { name: S.is_author }));
  let dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("id: 0193b7c2-0000-7000-8000-00000000a0a0")).toBeInTheDocument();
  expect(within(dialog).getByText(/участник/)).toBeInTheDocument(); // the role the click gives (read-11)
  expect(answered).toEqual([]);
  await userEvent.click(within(dialog).getByRole("button", { name: S.is_author }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: S.readmit }));
  dialog = await screen.findByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: S.readmit }));
  await waitFor(() =>
    expect(answered).toEqual([
      ["0193b7c2-0000-7000-8000-00000000f00a", { accept: true, role: "reader", as: "author" }],
      ["0193b7c2-0000-7000-8000-00000000f00b", { accept: true, role: "reader", as: "readmit" }],
    ]),
  );
});

test("a signed request: «Анна · автор 128 записей» is accepted at once with the chosen role; a removed one — in the window", async () => {
  const answered: unknown[] = [];
  const row = {
    note: null,
    created_at: "2026-12-26T10:00:00Z",
    link: "для лаборатории",
    no_address: false,
    invited_at: null,
    uid: "0193b7c2-0000-7000-8000-00000000a0a0",
    proven: true,
  };
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/asks`, () =>
      HttpResponse.json({
        asks: [
          {
            ...row,
            id: "0193b7c2-0000-7000-8000-00000000f00c",
            name: "Анна",
            known: "author",
            records: 128,
            removed_at: null,
          },
          {
            ...row,
            id: "0193b7c2-0000-7000-8000-00000000f00d",
            name: "Анна",
            known_name: "Ольга",
            known: "removed",
            records: 3,
            removed_at: "2026-12-03T10:00:00Z",
          },
        ],
      }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/team/asks/:aid`, async ({ request, params }) => {
      answered.push([params.aid, await request.json()]);
      return HttpResponse.json({ id: String(params.aid), state: "yes", role: "reader" });
    }),
  );
  connectTeam({ role: "admin" });
  await renderWithApp(<TeamAsks place={{ kind: "remote", crystal: TEAM }} />);
  const author = (await screen.findByText("Анна · автор 128 записей")).closest("li") as HTMLElement;
  const removed = screen.getByText(`Ольга · доступ закрыт ${REMOVED}`).closest("li") as HTMLElement;
  expect(within(author).queryByText(/Называет себя/)).not.toBeInTheDocument();
  // the signature proves the uid, not the name typed beside it
  expect(within(removed).getByText("Называет себя: Анна")).toBeInTheDocument();
  const user = userEvent.setup();
  await chooseValue(user, "Роль: читатель", "member", author);
  await user.click(within(author).getByRole("button", { name: S.accept }));
  await waitFor(() =>
    expect(answered).toEqual([
      ["0193b7c2-0000-7000-8000-00000000f00c", { accept: true, role: "member", as: "author", proven: true }],
    ]),
  );
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  await user.click(within(removed).getByRole("button", { name: S.readmit }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(`Ольга · доступ закрыт ${REMOVED} · читатель`)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: S.readmit }));
  await waitFor(() => expect(answered).toHaveLength(2));
  expect(answered[1]).toEqual([
    "0193b7c2-0000-7000-8000-00000000f00d",
    { accept: true, role: "reader", as: "readmit", proven: true },
  ]);
});

test("the id of a signed request was declined meanwhile: «Этот id здесь отклонён», and the row is a claim", async () => {
  let proven = true;
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/asks`, () =>
      HttpResponse.json({
        asks: [
          {
            id: "0193b7c2-0000-7000-8000-00000000f00e",
            name: "Анна",
            note: null,
            created_at: "2026-12-26T10:00:00Z",
            link: "для лаборатории",
            no_address: false,
            invited_at: null,
            uid: "0193b7c2-0000-7000-8000-00000000a0a0",
            known: "author",
            records: 128,
            removed_at: null,
            proven,
          },
        ],
      }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/team/asks/:aid`, () => {
      proven = false;
      return HttpResponse.json(
        { type: "about:blank", title: "t", status: 409, code: "barred", detail: "not accepted here" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  connectTeam({ role: "admin" });
  await renderWithApp(<TeamAsks place={{ kind: "remote", crystal: TEAM }} />);
  await userEvent.click(await screen.findByRole("button", { name: S.accept }));
  expect(await screen.findByText(common.error.code.barred)).toBeInTheDocument();
  expect(await screen.findByText("Называет себя автором 128 записей")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: S.is_author })).toBeInTheDocument();
});
