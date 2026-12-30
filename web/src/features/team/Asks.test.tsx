// Заявки (net-14). Sending a name and message, servers without `ask`, personal and admin actions.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { teamApi } from "../../api/queries/teamSection";
import common from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { dayOf } from "../../test/day";
import { renderWithApp } from "../../test/render";
import { chooseValue } from "../../test/select";
import { shownId } from "../settings/identity/api";
import { AskForm, MyAsks, NeighbourAsk, TeamAsks } from "./Asks";
import { ConnectDialog } from "./ConnectDialog";
import ru from "./i18n/ru.json";
import { NewIds } from "./NewIds";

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

test("«Попросить доступ» sends the name and the message; then «Заявка отправлена»", async () => {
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
  await userEvent.click(screen.getByRole("button", { name: "Попросить доступ" }));
  expect(await screen.findByText(A.sent)).toBeInTheDocument();
  expect(sent).toEqual([{ link: LINK, name: "Вера", note: "Я из лаборатории" }]);
});

test("a neighbour request can be closed from the row without sending it", async () => {
  const sent = vi.fn(() => HttpResponse.json({}));
  server.use(http.post("/api/v1/asks", sent));
  await renderWithApp(<NeighbourAsk crystal="other" link={LINK} via={TEAM} />);
  await userEvent.click(screen.getByRole("button", { name: A.do }));
  const cancel = screen.getByRole("button", { name: ru.team.cancel });
  expect(cancel.nextElementSibling).toBe(screen.getByRole("button", { name: A.do }));
  await userEvent.click(cancel);
  expect(screen.queryByLabelText(A.note)).toBeNull();
  const opener = screen.getByRole("button", { name: A.do });
  expect(opener).toBeVisible();
  await waitFor(() => expect(opener).toHaveFocus());
  expect(sent).not.toHaveBeenCalled();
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
  const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
  expect(await screen.findByText(A.page.waiting)).toBeInTheDocument();
  expect(row("Кухня")).toHaveTextContent(A.page.waiting);
  expect(row("Дача")).toHaveTextContent(A.page.declined);
  expect(row("Лаборатория")).toHaveTextContent(A.page.accepted);
  expect(row("Кухня").querySelector(".setitem__mark svg")).not.toBeNull();
  const connect = within(row("Лаборатория")).getByRole("button", { name: ru.team.connect_do });
  expect(connect).toHaveClass("button--outline");
  await userEvent.click(connect);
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
  expect(await screen.findByText(A.page.waiting)).toBeInTheDocument();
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
  expect(await screen.findByText(A.page.closed)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.team.connect_do })).not.toBeInTheDocument();
});

test("a request: the name and «Просит впустить»; where it came from is behind the sign", async () => {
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
  expect(screen.getByText("Вера")).toBeInTheDocument();
  expect(screen.getByText(S.waits)).toBeInTheDocument();
  const origin = screen.getByRole("tooltip", { hidden: true });
  expect(within(origin).getByText("Называет себя: Вера")).toBeInTheDocument();
  expect(within(origin).getByText("По ссылке «для лаборатории»")).toBeInTheDocument();
  expect(screen.getByText("см. https://example.org")).toBeInTheDocument();
  // neither answer is filled: there may be many rows
  for (const word of ["Отказать", S.accept])
    expect(screen.getByRole("button", { name: word })).toHaveClass("button--outline");
  // the message is plain text: an address in it is no link
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: S.accept }));
  await waitFor(() => expect(answered).toEqual([{ accept: true, role: "reader" }]));
});

test("a refused join of a known person: the two numbers stand once, in the window of «Это автор»", async () => {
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
  expect(screen.queryByText(shownId(offered))).not.toBeInTheDocument();
  expect(screen.getAllByText(`По приглашению от ${dayOf("2026-12-21T10:00:00Z")}`)).toHaveLength(2);
  expect(screen.getByText(`Доступ закрыт ${REMOVED}`)).toBeInTheDocument();
  expect(screen.getByText("Называет себя: Ольга")).toBeInTheDocument();
  // no «Впустить» and no role for a known id: only the separate answers
  expect(screen.queryByRole("button", { name: S.accept })).not.toBeInTheDocument();
  // the first press sends nothing: a window shows the numbers to check by voice, and only its button answers
  await userEvent.click(screen.getByRole("button", { name: S.is_author }));
  let dialog = await screen.findByRole("alertdialog", { name: S.compare });
  const rows = [...dialog.querySelectorAll(".settings__row")].map((r) => r.textContent);
  expect(rows).toEqual([S.number_asks + shownId(offered), S.number_was + shownId(known)]);
  expect([...dialog.querySelectorAll("code")].map((el) => el.textContent)).toEqual([
    shownId(offered),
    shownId(known),
  ]);
  expect(within(dialog).getByText("Называет себя автором 128 записей")).toBeInTheDocument();
  // the role the click gives (read-11)
  expect(within(dialog).getByText("Анна · Участник")).toBeInTheDocument();
  expect(answered).toEqual([]);
  await userEvent.click(within(dialog).getByRole("button", { name: S.accept }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: S.readmit }));
  dialog = await screen.findByRole("alertdialog", { name: S.readmit });
  expect(dialog).not.toHaveTextContent("0193b7c2-0000-7000-8000-00000000a0a0");
  expect(dialog.querySelector(".settings__row")).toBeNull();
  await userEvent.click(within(dialog).getByRole("button", { name: S.readmit }));
  await waitFor(() =>
    expect(answered).toEqual([
      ["0193b7c2-0000-7000-8000-00000000f00a", { accept: true, role: "reader", as: "author" }],
      ["0193b7c2-0000-7000-8000-00000000f00b", { accept: true, role: "reader", as: "readmit" }],
    ]),
  );
});

test("a signed request of an author is accepted at once with the chosen role; a removed one — in the window", async () => {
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
  const proven = await screen.findByText("Просит впустить · автор 128 записей");
  const author = proven.closest("li") as HTMLElement;
  const removed = screen.getByText(`Доступ закрыт ${REMOVED}`).closest("li") as HTMLElement;
  expect(within(author).getByText("Анна")).toBeInTheDocument();
  expect(within(removed).getByText("Ольга")).toBeInTheDocument();
  expect(within(author).queryByText(/Называет себя/)).not.toBeInTheDocument();
  // the signature proves the uid, not the name typed beside it
  expect(within(removed).getByText("Называет себя: Анна")).toBeInTheDocument();
  const user = userEvent.setup();
  await chooseValue(user, "Роль: Читатель", "member", author);
  await user.click(within(author).getByRole("button", { name: S.accept }));
  await waitFor(() =>
    expect(answered).toEqual([
      ["0193b7c2-0000-7000-8000-00000000f00c", { accept: true, role: "member", as: "author", proven: true }],
    ]),
  );
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  await user.click(within(removed).getByRole("button", { name: S.readmit }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("Ольга · Читатель")).toBeInTheDocument();
  expect(within(dialog).getByText(`Доступ закрыт ${REMOVED} · Называет себя: Анна`)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: S.readmit }));
  await waitFor(() => expect(answered).toHaveLength(2));
  expect(answered[1]).toEqual([
    "0193b7c2-0000-7000-8000-00000000f00d",
    { accept: true, role: "reader", as: "readmit", proven: true },
  ]);
});

test("the id of a signed request was declined meanwhile: «Этот номер здесь отклонён», and the row is a claim", async () => {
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

test("«Новый номер»: the name whole and the number under it; «Отказать» asks first", async () => {
  const decided: unknown[] = [];
  const row = { since: "2026-12-26T10:00:00Z", days: null, first: false, stolen: false };
  const waiting = [
    { ...row, uid: "u1", name: "Вера", id: "a", shown: "VV-VV", computer: "телефон", first: true, days: 3 },
    { ...row, uid: "u2", name: "Борис", id: "b", shown: "KK-KK", computer: "ноутбук", stolen: true },
  ];
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/ids`, () => HttpResponse.json({ waiting, same: [] })),
    http.post(`/api/v1/crystals/${TEAM}/team/ids/:uid`, async ({ request, params }) => {
      decided.push([params.uid, await request.json()]);
      return HttpResponse.json({ waiting: waiting.slice(0, 1), same: [] });
    }),
  );
  connectTeam({ role: "admin" });
  const place = { kind: "remote", crystal: TEAM } as const;
  await renderWithApp(<NewIds api={teamApi(place)} place={place} />);
  expect(await screen.findByRole("heading", { name: "Новый номер" })).toBeInTheDocument();
  const first = screen.getByText("Вера").closest("li") as HTMLElement;
  expect(within(first).getByText("VV-VV · телефон")).toBeInTheDocument();
  expect(within(first).getByText("Примется само через 3 дня")).toBeInTheDocument();
  expect(within(first).queryByRole("button", { name: ru.team.ids.decline })).not.toBeInTheDocument();
  const other = screen.getByText("Борис").closest("li") as HTMLElement;
  expect(within(other).getByText("KK-KK · ноутбук")).toBeInTheDocument();
  expect(within(other).getByText("Прежний ключ украден")).toBeInTheDocument();
  expect(within(other).getByRole("button", { name: ru.team.ids.accept })).toHaveClass("button--outline");
  const decline = within(other).getByRole("button", { name: "Отказать" });
  await userEvent.click(decline);
  const dialog = await screen.findByRole("alertdialog", { name: "Отказать: Борис?" });
  const computers = "Участник потеряет доступ со всех компьютеров с номером KK-KK.";
  const issued = "Выданные с них доступы и приглашения тоже перестанут действовать.";
  expect(within(dialog).getByText(computers)).toBeVisible();
  expect(within(dialog).getByText(issued)).toBeVisible();
  expect(dialog).toHaveAccessibleDescription(`${computers} ${issued}`);
  expect(decided).toEqual([]);
  await userEvent.click(within(dialog).getByRole("button", { name: ru.team.cancel }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(decided).toEqual([]);
  await userEvent.click(decline);
  const again = await screen.findByRole("alertdialog", { name: "Отказать: Борис?" });
  await userEvent.click(within(again).getByRole("button", { name: ru.team.ids.decline }));
  await waitFor(() => expect(decided).toEqual([["u2", { id: "b", accept: false }]]));
  await waitFor(() => expect(screen.queryByText("Борис")).not.toBeInTheDocument());
});
