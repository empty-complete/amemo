import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { SAMPLE_IDS } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { noKey, peopleMock } from "../../mocks/people";
import { connectTeam, ME, TEAM, TEAM_NAME, team } from "../../mocks/team";
import { dayOf } from "../../test/day";
import { renderWithApp } from "../../test/render";
import { shownId } from "../settings/identity/api";
import { settingsWindow, teamOf, useSettingsWindow } from "../settings/store";
import ru from "./i18n/ru.json";
import PersonPage from "./PersonPage";
import { personPage } from "./store";

const ANNA = "0193b000-0000-7000-8000-0000000000b1";
const SECOND = "0193b000-0000-7000-8000-0000000000b2";
const MARCH = dayOf("2026-03-03T00:00:00");

beforeEach(() => {
  peopleMock.reset();
  act(() => personPage.enable(true));
});
afterEach(() => act(() => personPage.enable(false)));

test("the page lists shared crystals and lets a person hide and restore a contact", async () => {
  const user = userEvent.setup();
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(SECOND));
  expect(await screen.findByRole("heading", { name: "Анна Петрова (2)" })).toBeInTheDocument();
  expect(screen.getByText("Общие кристаллы: Кухня")).toBeInTheDocument();
  expect(screen.getByText("Подписано записей 40 из 52")).toBeInTheDocument();
  expect(screen.getByText(`Похожее имя: Анна Петрова · Лаборатория · с ${MARCH}`)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: ru.people.different })).toBeInTheDocument();
  const field = screen.getByRole("textbox", { name: ru.people.my_name });
  await user.type(field, "Аня с кухни{Enter}");
  await waitFor(() => expect(peopleMock.rows.find((r) => r.who === SECOND)?.label).toBe("Аня с кухни"));
  expect(await screen.findByRole("heading", { name: "Аня с кухни" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: ru.people.remove }));
  expect(await screen.findByText(ru.people.removed)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: ru.people.return }));
  expect(await screen.findByRole("button", { name: "Ещё" })).toBeInTheDocument();
});

test("a failed save on blur describes the name field and leaves focus where it went", async () => {
  const user = userEvent.setup();
  server.use(http.patch("*/api/v1/people/:who", () => HttpResponse.error()));
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(SECOND));
  const field = await screen.findByRole("textbox", { name: ru.people.my_name });
  await user.type(field, "Аня");
  await user.tab();
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.people.failed);
  expect(field).toHaveAccessibleName(ru.people.my_name);
  expect(field).toHaveAccessibleDescription(ru.people.failed);
  expect(field).toHaveValue("Аня");
  expect(field).not.toHaveFocus();
});

test("a person opened again: the focus is on the window with their name, not in «Имя у меня»", async () => {
  await renderWithApp(<PersonPage />);
  const named = { name: "Анна Петрова (2)" };
  act(() => personPage.open(SECOND));
  expect(await screen.findByRole("dialog", named)).toBeInTheDocument();
  act(() => personPage.close());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 3000 });
  act(() => personPage.open(SECOND));
  expect(await screen.findByRole("dialog", named)).toHaveFocus();
});

test("the page of a person shows their card as they signed it; an address on it is a link, nothing else is", async () => {
  const user = userEvent.setup();
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(ANNA));
  const card = await screen.findByRole("article", { name: "Pass Card: Анна Петрова" });
  expect(within(card).getByText("Метеоролог")).toBeInTheDocument();
  const site = within(card).getByRole("link", { name: "anna.example.org" });
  expect(site).toHaveAttribute("href", "https://anna.example.org/");
  expect(site).toHaveAttribute("rel", "noreferrer noopener");
  expect(within(card).queryByRole("textbox")).toBeNull();
  await user.click(within(card).getByRole("button", { name: "Обратная сторона" }));
  expect(await within(card).findByText("Подпись верна")).toBeInTheDocument();
});

describe("the words of a card", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("a letter in the desktop app is text to copy; a press that selects nothing turns the card", async () => {
    vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn() } });
    const user = userEvent.setup();
    await renderWithApp(<PersonPage />);
    act(() => personPage.open(ANNA));
    const card = await screen.findByRole("article", { name: "Pass Card: Анна Петрова" });
    const letter = within(card).getByText("anna@example.org");
    expect(letter.closest("a")).toBeNull();
    document.getSelection()?.selectAllChildren(letter);
    fireEvent.mouseUp(letter);
    expect(String(document.getSelection())).toBe("anna@example.org");
    expect(within(card).queryByText("Подпись верна")).toBeNull();
    await user.click(letter);
    expect(await within(card).findByText("Подпись верна")).toBeInTheDocument();
  });

  test("they lie above the button that turns the card, otherwise the mouse could not select them", () => {
    const css = readFileSync(resolve(process.cwd(), "src/features/people/pcard.css"), "utf8");
    expect(css).toMatch(/\.pcard__said :is\(p, input\),\s+\.pcard__whole \{\s+pointer-events: auto;/);
    expect(css).toMatch(/\.pcard__said p,\s+\.pcard__whole \{\s+user-select: text;/);
  });

  test("the back aligns the pattern with the text and shares the available space evenly", () => {
    const css = readFileSync(resolve(process.cwd(), "src/features/people/pcard.css"), "utf8");
    expect(css).toMatch(/\.pcard__behind \{[^}]*justify-content: space-between;/);
    expect(css).toMatch(/\.people__own \.pcard__dots \{[^}]*align-self: flex-start;[^}]*width: auto;/);
    expect(css).not.toMatch(/\.pcard__behind \.pcard__number \{[^}]*margin-top: auto;/);
  });

  test("what the face had to cut stands whole on the back, and nothing else does", async () => {
    const about = "Метеоролог, наблюдаю облака и ветер";
    const site = "https://station.example.org/archive/2026/observations/clouds/morning";
    Object.assign(peopleMock.rows[0]?.card ?? {}, { about, site, link: "anna.example.org" });
    // jsdom has no layout: a letter is one pixel wide here, and a line has room for thirty
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(30);
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
      return this.textContent?.length ?? 0;
    });
    const user = userEvent.setup();
    await renderWithApp(<PersonPage />);
    act(() => personPage.open(ANNA));
    const card = await screen.findByRole("article", { name: "Pass Card: Анна Петрова" });
    // the host is kept apart from the path: on a line too short for both the path is cut
    expect(within(card).getByText("https://station.example.org")).toBeInTheDocument();
    expect(within(card).queryByText(site)).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Обратная сторона" }));
    expect(await within(card).findByText(site)).toBeInTheDocument();
    expect(within(card).getAllByText(about)).toHaveLength(2);
    expect(within(card).getAllByText("anna.example.org")).toHaveLength(1);
  });
});

test("the own signed card that no crystal has says «Видите только вы»", async () => {
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(db.person.uid));
  expect(await screen.findByRole("article", { name: `Pass Card: ${db.person.name}` })).toBeInTheDocument();
  expect(await screen.findByText(ru.people.card.only_you)).toBeInTheDocument();
});

test("the own page names you and says that the card is not shown; a failed answer says so", async () => {
  const user = userEvent.setup();
  noKey();
  server.use(http.get(`*/api/v1/people/${db.person.uid}`, () => HttpResponse.error(), { once: true }));
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(db.person.uid));
  expect(await screen.findByText(ru.people.failed)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("heading", { name: ru.people.you })).toBeInTheDocument();
  expect(screen.getByText(db.person.name)).toBeInTheDocument();
  expect(screen.getByText(ru.people.card_gone)).toBeInTheDocument();
});

test("«Объединить с…» joins two rows, «Разделить» parts them", async () => {
  const user = userEvent.setup();
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(SECOND));
  const join = await screen.findByRole("button", { name: ru.people.one });
  expect(join).toHaveClass("button--outline");
  await user.click(join);
  await user.click(await screen.findByRole("menuitem", { name: "Анна Петрова" }));
  expect(await screen.findByRole("button", { name: ru.people.separate })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: ru.people.separate }));
  await waitFor(() => expect(screen.queryByRole("button", { name: ru.people.separate })).toBeNull());
});

test("«Номер» copies the Profile number and shortens the former number to four characters", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const NOW = "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0";
  const WAS = "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  server.use(
    http.get("*/api/v1/people/u-anna", () =>
      HttpResponse.json({
        who: "u-anna",
        name: "Анна",
        num: null,
        label: null,
        met: [{ crystal: "Лаборатория", host: null }],
        removed: false,
        also: [],
        me: false,
        ids: [
          { id: NOW, now: true, by: "Лаборатория" },
          { id: WAS, now: false, until: "2026-03-03", by: "Лаборатория" },
        ],
        like: null,
        same_id: null,
        card: null,
        claim: null,
        claims: 0,
      }),
    ),
  );
  await renderWithApp(<PersonPage />);
  act(() => personPage.open("u-anna"));
  expect(shownId(NOW)).toMatch(/^([2-9A-Z]{4}-){4}[2-9A-Z]{4}$/);
  expect((await screen.findByText("Номер:")).closest("p")).toHaveTextContent(shownId(NOW));
  expect(screen.queryByText(NOW, { exact: false })).toBeNull();
  expect(screen.getByText(`раньше: ${shownId(WAS).slice(0, 4)} · до ${MARCH}`)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(write).toHaveBeenCalledWith(shownId(NOW));
  expect(await screen.findByText("Скопировано")).toBeInTheDocument();
});

test("a former id by both cards without a row of its own: «Разделить» at its line (read-28)", async () => {
  const user = userEvent.setup();
  const NOW = "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0";
  const WAS = "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  let parted = false;
  server.use(
    http.get(`*/api/v1/people/${NOW}`, () =>
      HttpResponse.json({
        who: NOW,
        name: "Анна",
        num: null,
        label: null,
        met: [],
        removed: false,
        also: [],
        me: false,
        ids: [
          { id: NOW, now: true, by: null },
          ...(parted ? [] : [{ id: WAS, now: false, until: "2026-03-03", by: null, both: true }]),
        ],
        like: null,
        same_id: null,
        card: { name: "Анна", about: "", at: "2026-03-03", gone: false },
        claim: null,
        claims: 0,
      }),
    ),
    http.delete(`*/api/v1/people/${NOW}/one`, () => {
      parted = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(NOW));
  await user.click(await screen.findByRole("button", { name: ru.people.separate }));
  await waitFor(() => expect(screen.queryByText(/^раньше:/)).toBeNull());
});

test("«Мой прежний номер» on a card of nobody here puts its id into the own draft", async () => {
  const user = userEvent.setup();
  const OLD = "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  server.use(
    http.get(`*/api/v1/people/${OLD}`, () =>
      HttpResponse.json({
        who: OLD,
        name: "Анна",
        num: null,
        label: null,
        met: [],
        removed: false,
        also: [],
        me: false,
        ids: [{ id: OLD, now: true, by: null }],
        like: null,
        same_id: null,
        card: { name: "Анна", about: "", at: "2026-03-03", gone: false },
        claim: null,
        claims: 0,
      }),
    ),
  );
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(OLD));
  await user.click(await screen.findByRole("button", { name: ru.people.my_old_id }));
  await waitFor(() => expect(peopleMock.own.draft.was).toEqual([OLD]));
});

test("тот же адрес в «Чем занимаетесь»: строка «Тот же адрес» называет другого человека", async () => {
  const WHO = "K7QFyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyA";
  server.use(
    http.get(`*/api/v1/people/${WHO}`, () =>
      HttpResponse.json({
        who: WHO,
        name: "Аня",
        num: null,
        label: null,
        met: [],
        removed: false,
        also: [],
        me: false,
        ids: [{ id: WHO, now: true, by: null }],
        like: { who: "u-anna", name: "Анна", num: null, crystal: "Лаборатория", why: "address", since: null },
        same_id: null,
        card: { name: "Аня", about: "lab.example.org", at: "2026-03-03", gone: false },
        claim: null,
        claims: 0,
      }),
    ),
  );
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(WHO));
  expect(await screen.findByRole("button", { name: "Тот же адрес: Анна · Лаборатория" })).toBeInTheDocument();
  expect(screen.queryByText(/Похожее имя/)).toBeNull();
});

/** A member of the cloud crystal «Метеостанция» whose id its server named. */
const BORIS = "0193b7c2-0000-7000-8000-00000000a002";
const HIS = "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0";
const member = (over: Record<string, unknown> = {}) =>
  http.get(`*/api/v1/people/${BORIS}`, () =>
    HttpResponse.json({
      who: BORIS,
      name: "Борис",
      num: null,
      label: null,
      met: [{ crystal: "Метеостанция", host: null }],
      removed: false,
      also: [],
      me: false,
      ids: [{ id: HIS, now: true, by: "Метеостанция" }],
      like: null,
      same_id: null,
      card: null,
      claim: null,
      claims: 0,
      ...over,
    }),
  );

test("a card whose signature is not right here stands without the seal; the cards of other ids are words", async () => {
  const words = { about: null, site: null, link: null, at: "2026-03-03", gone: false };
  const other = { ...words, id: SAMPLE_IDS.file, name: "Анна", about: "Другая Анна", by: "Кухня" };
  const card = { ...words, id: SAMPLE_IDS.made, name: "Борис", sig: "AAAA", verified: false };
  server.use(member({ card: { ...card, by: "Метеостанция", others: [other] } }));
  await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  const shown = await screen.findByRole("article", { name: "Pass Card: Борис" });
  expect(within(shown).queryByText("Постквантовая подпись")).toBeNull();
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText("Другая Анна")).toBeInTheDocument();
  expect(screen.getByText(`от ${MARCH} · по словам: Кухня`)).toBeInTheDocument();
});

test("«Убрать с сервера» turns into «Вернуть на сервер» in the same place, also after a reload", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  let closed: string[] = [];
  const asked: string[] = [];
  const OTHER = "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  server.use(
    // another crystal names another id of this person: the server is asked about the one it named itself
    member({
      ids: [
        { id: OTHER, now: true, by: "Дом", crystal_id: "0193b7c2-0000-7000-8000-00000000dada" },
        { id: HIS, now: true, by: "Метеостанция", crystal_id: TEAM },
      ],
    }),
    http.get("*/api/v1/crystals/:id/team/people", () =>
      HttpResponse.json({ brought: true, count: 0, closed }),
    ),
    http.delete("*/api/v1/crystals/:id/team/people/:card", ({ params }) => {
      asked.push(`close ${params.id} ${params.card}`);
      closed = [HIS];
      return HttpResponse.json({ id: HIS, closed: true });
    }),
    http.put("*/api/v1/crystals/:id/team/people/:card", ({ params }) => {
      asked.push(`open ${params.id} ${params.card}`);
      closed = [];
      return HttpResponse.json({ id: HIS, closed: false });
    }),
  );
  const first = await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  await user.click(await screen.findByRole("button", { name: ru.people.from_server }));
  expect(await screen.findByRole("button", { name: ru.people.to_server })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.people.from_server })).toBeNull();
  first.unmount();
  await renderWithApp(<PersonPage />);
  await user.click(await screen.findByRole("button", { name: ru.people.to_server }));
  expect(await screen.findByRole("button", { name: ru.people.from_server })).toBeInTheDocument();
  expect(asked).toEqual([`close ${TEAM} ${HIS}`, `open ${TEAM} ${HIS}`]);
});

test("«Убрать с сервера»: a refusal says so; a server that does not answer about cards has no button", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  const refused = (status: number, code: string) =>
    HttpResponse.json(
      { type: "about:blank", title: code, status, code },
      { status, headers: { "content-type": "application/problem+json" } },
    );
  server.use(
    member(),
    http.get("*/api/v1/crystals/:id/team/people", () => HttpResponse.json({ brought: true, count: 0 })),
    http.delete("*/api/v1/crystals/:id/team/people/:card", () => refused(502, "unreachable")),
  );
  const first = await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  await user.click(await screen.findByRole("button", { name: ru.people.from_server }));
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.people.failed);
  expect(screen.getByRole("button", { name: ru.people.from_server })).toBeInTheDocument();
  first.unmount();
  let older = 0;
  server.use(
    http.get("*/api/v1/crystals/:id/team/people", () => {
      older += 1;
      return refused(404, "not_found");
    }),
  );
  await renderWithApp(<PersonPage />);
  expect(await screen.findByRole("heading", { name: "Борис" })).toBeInTheDocument();
  await waitFor(() => expect(older).toBe(1));
  expect(screen.queryByRole("button", { name: ru.people.from_server })).toBeNull();
  expect(screen.queryByRole("button", { name: ru.people.to_server })).toBeNull();
});

test("a look at a person asks a crystal kept in brief nothing; the button with its name does (read-20)", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin", sync: false });
  const asked: string[] = [];
  const twin = { crystal: "Метеостанция", crystal_id: TEAM, uid: ME, name: "Анна", num: 2 };
  let there: string[] = [];
  server.use(
    member({ same_id: twin }),
    http.all("*/api/v1/crystals/:id/team/*", ({ request }) => {
      asked.push(`${request.method} ${new URL(request.url).pathname.split("/team/")[1]}`);
      if (request.method === "GET") return HttpResponse.json({ brought: true, count: 0, closed: there });
      return HttpResponse.json({ id: HIS, closed: request.method === "DELETE" });
    }),
  );
  const first = await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  const close = await screen.findByRole("button", { name: `${ru.people.from_server} · ${TEAM_NAME}` });
  expect(await screen.findByRole("button", { name: "Тот же номер: Анна (2)" })).toBeInTheDocument();
  expect(asked).toEqual([]);
  await user.click(close);
  const open = await screen.findByRole("button", { name: `${ru.people.to_server} · ${TEAM_NAME}` });
  await user.click(open);
  expect(
    await screen.findByRole("button", { name: `${ru.people.from_server} · ${TEAM_NAME}` }),
  ).toBeInTheDocument();
  // the press looks first: an id closed there before is not closed again, it can be put back
  expect(asked).toEqual(["GET people", `DELETE people/${HIS}`, `PUT people/${HIS}`]);
  first.unmount();
  asked.length = 0;
  there = [HIS];
  await renderWithApp(<PersonPage />);
  await user.click(await screen.findByRole("button", { name: `${ru.people.from_server} · ${TEAM_NAME}` }));
  expect(
    await screen.findByRole("button", { name: `${ru.people.to_server} · ${TEAM_NAME}` }),
  ).toBeInTheDocument();
  expect(asked).toEqual(["GET people"]);
});

test("a crystal that was disconnected here has no button for its server (read-21 brief-3)", async () => {
  connectTeam({ role: "admin", sync: false, state: "detached" });
  server.use(member());
  const { client } = await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  expect(await screen.findByRole("heading", { name: "Борис" })).toBeInTheDocument();
  await waitFor(() => expect(client.getQueryData(["crystals"])).toBeDefined());
  expect(screen.queryByRole("button", { name: new RegExp(ru.people.from_server) })).toBeNull();
});

function Settings() {
  return <span data-testid="settings">{useSettingsWindow() ?? ""}</span>;
}

test("«Тот же номер» opens «Команда» while both are members", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  const twin = { crystal: "Метеостанция", crystal_id: TEAM, uid: ME, name: "Анна", num: 2 };
  server.use(member({ same_id: twin }));
  const first = await renderWithApp(
    <>
      <PersonPage />
      <Settings />
    </>,
  );
  act(() => personPage.open(BORIS));
  await user.click(await screen.findByRole("button", { name: "Тот же номер: Анна (2)" }));
  expect(screen.getByTestId("settings").textContent).toBe(teamOf(TEAM));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Борис" })).toBeNull());
  act(() => settingsWindow.close());
  first.unmount();

  team.members = team.members.map((m) => (m.uid === ME ? { ...m, removed_at: "2026-12-26T10:00:00Z" } : m));
  const { client } = await renderWithApp(<PersonPage />);
  act(() => personPage.open(BORIS));
  expect(await screen.findByRole("heading", { name: "Борис" })).toBeInTheDocument();
  await waitFor(() => expect(client.getQueryData(["team", TEAM, "members"])).toBeDefined());
  expect(screen.queryByRole("button", { name: /^Тот же номер/ })).toBeNull();
});
