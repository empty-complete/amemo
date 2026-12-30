import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setDoorCode } from "../../../api/client";
import { SAMPLE_IDS } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { connectTeam, TEAM } from "../../../mocks/team";
import { renderWithApp } from "../../../test/render";
import { shownId } from "../../settings/identity/api";
import team from "../../team/i18n/ru.json";
import { About } from "./About";
import ru from "./i18n/ru.json";

const A = ru.about;
const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const page = (role: string) => ({
  crystal: { id: ID, name: "Кухня" },
  about: "Ножи и рецепты",
  chosen: ["ножи"],
  topics: [{ name: "ножи", tag: "ножи", n: 38 }],
  records: 412,
  owner: { uid: "u", name: "Анна" },
  neighbours: [],
  role,
  url: "https://team.example",
  kept: true,
  fetched_at: "2026-12-21T10:00:00Z",
});

const key = (state: string) =>
  http.get("/api/v1/identity", () =>
    HttpResponse.json({
      uid: ID,
      name: "Анна",
      agent: "person:anna",
      id: SAMPLE_IDS.made,
      key: { state, saved: null },
    }),
  );
const noLinks = http.get(`/api/v1/crystals/${ID}/about/links`, () => HttpResponse.json([]));

test("a reader sees what it is about, topics, the number and the owner; no editing", async () => {
  server.use(http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("reader"))));
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.getByText(A.record_count).closest(".settings__row")).toHaveTextContent("412");
  expect(screen.getByText(A.updated)).toBeVisible();
  expect(screen.getByText(A.owner_label).closest(".settings__row")).toHaveTextContent("Анна");
  expect(screen.getByText("Анна")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "ножи · 38" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: A.edit })).toBeNull();
});

test("a line break in the text goes to the service as a space: it takes one line only", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () => HttpResponse.json([])),
    http.put(`/api/v1/crystals/${ID}/about`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(page("admin"));
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  const edit = await screen.findByRole("button", { name: A.edit });
  expect(edit.closest(".settings__row")).toHaveTextContent(A.what);
  await userEvent.click(edit);
  const field = screen.getByLabelText(A.what);
  await userEvent.clear(field);
  await userEvent.type(field, "Ножи{Enter}Рецепты");
  await userEvent.click(screen.getByRole("button", { name: A.save }));
  await waitFor(() => expect(sent).toEqual([expect.objectContaining({ about: "Ножи Рецепты" })]));
});

test("an administrator creates a link: it is shown once with «Скопировать»", async () => {
  const made: unknown[] = [];
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () => HttpResponse.json([])),
    http.post(`/api/v1/crystals/${ID}/about/links`, async ({ request }) => {
      made.push(await request.json());
      return HttpResponse.json({ id: ID, code: "abc", label: "Вера" }, { status: 201 });
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  const links = await screen.findByRole("button", { name: A.links });
  expect(links).toHaveClass("settings__row--page");
  expect(screen.queryByLabelText(A.whom)).toBeNull();
  expect(screen.queryByLabelText(A.crystal_link)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: A.add }));
  expect(screen.getByLabelText(A.crystal_link)).toBeVisible();
  await userEvent.click(links);
  await userEvent.type(await screen.findByLabelText(A.whom), "Вера");
  await userEvent.click(screen.getByRole("button", { name: A.make }));
  await waitFor(() => expect(made).toEqual([{ label: "Вера" }]));
  expect(await screen.findByText("https://team.example/about#abc")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: A.copy })).toBeInTheDocument();
});

test("«Новый адрес» stands only for the owner whose id this amemo remembered", async () => {
  const id = SAMPLE_IDS.made;
  let remembered: string = id;
  server.use(
    key("open"),
    http.get(`/api/v1/crystals/${ID}/about`, () =>
      HttpResponse.json({
        ...page("admin"),
        owner: { uid: "u", name: "Анна", id },
        owner_id: remembered,
      }),
    ),
    noLinks,
  );
  const { unmount } = await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByRole("button", { name: A.new_address })).toHaveClass("settings__row--page");
  unmount();
  // named the owner without a signature: the members' amemo knows the first one, a statement of this one would not
  // count there
  remembered = SAMPLE_IDS.file;
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Анна")).toBeInTheDocument();
  await screen.findByRole("button", { name: A.links });
  expect(screen.queryByRole("button", { name: A.new_address })).toBeNull();
  // the former owner signed the change: every amemo follows to this one
  remembered = id;
  await userEvent.click(screen.getByRole("button", { name: A.refresh }));
  expect(await screen.findByRole("button", { name: A.new_address })).toBeInTheDocument();
});

test.each([
  { change: { able: true, mine: true }, line: A.handover_not_here },
  { change: { able: true, mine: false }, line: "Передачу подписывает Вера в своём amemo." },
  { change: { able: false, mine: false }, line: A.handover_nobody },
])("a change of the owner nobody signed: «$line»", async ({ change, line }) => {
  let role = "admin";
  server.use(
    key("open"),
    http.get(`/api/v1/crystals/${ID}/about`, () =>
      HttpResponse.json({ ...page(role), handover: { uid: "v", name: "Вера", to: null, ...change } }),
    ),
    noLinks,
  );
  const { unmount } = await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: A.sign })).toBeNull();
  unmount();
  role = "reader"; // it is the business of the administrators
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Анна")).toBeInTheDocument();
  expect(screen.queryByText(line)).toBeNull();
});

test("the former owner signs later: the id stands there, a locked key asks for the password", async () => {
  const sent: unknown[] = [];
  const to = SAMPLE_IDS.file;
  const waits = { uid: "v", name: "Вера", able: true, mine: true, to };
  server.use(
    key("locked"),
    http.get(`/api/v1/crystals/${ID}/about`, () =>
      HttpResponse.json({ ...page("admin"), ...(sent.length ? {} : { handover: waits }) }),
    ),
    http.post(`/api/v1/crystals/${ID}/about/owner`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(page("admin"));
    }),
    noLinks,
  );
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByRole("heading", { name: A.handover })).toBeInTheDocument();
  expect(screen.getByText(shownId(to)).closest(".settings__row")).toHaveTextContent("Номер");
  expect(screen.getByLabelText("Пароль").closest(".settings__row")).toHaveTextContent("Пароль");
  expect(screen.getByRole("button", { name: A.sign })).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Пароль"), "липа-Кедр-47");
  await userEvent.click(screen.getByRole("button", { name: A.sign }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: A.handover })).toBeNull());
  expect(sent).toEqual([{ uid: "u", to, window: expect.any(String), opener: { password: "липа-Кедр-47" } }]);
});

test("in a plain browser «Подписать» asks for the code of this computer once", async () => {
  const doors: (string | null)[] = [];
  const to = SAMPLE_IDS.file;
  let signed = false;
  server.use(
    key("open"),
    http.get(`/api/v1/crystals/${ID}/about`, () =>
      HttpResponse.json({
        ...page("admin"),
        ...(signed ? {} : { handover: { uid: "v", name: "Вера", able: true, mine: true, to } }),
      }),
    ),
    http.post("/api/v1/identity/window", ({ request }) => {
      const door = request.headers.get("X-Amemo-Door");
      doors.push(door);
      if (door === "the-code") return HttpResponse.json({ window: "w-door" });
      return HttpResponse.json(
        { type: "about:blank", title: "door", status: 403, code: "door" },
        { status: 403, headers: { "content-type": "application/problem+json" } },
      );
    }),
    http.post(`/api/v1/crystals/${ID}/about/owner`, ({ request }) => {
      signed = request.headers.get("X-Amemo-Door") === "the-code";
      return HttpResponse.json(page("admin"));
    }),
    noLinks,
  );
  await renderWithApp(<About crystal={ID} />);
  await userEvent.click(await screen.findByRole("button", { name: A.sign }));
  const dialog = await screen.findByRole("dialog", { name: "Код из терминала" });
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Код" }), "the-code");
  await userEvent.click(within(dialog).getByRole("button", { name: "Дальше" }));
  await waitFor(() => expect(signed).toBe(true));
  expect(doors).toEqual([null, "the-code"]);
  setDoorCode(null);
});

test("«Закрыть» takes the link off the screen: the answer 204 has no body", async () => {
  let open = true;
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () =>
      HttpResponse.json(
        open ? [{ id: ID, label: "Вера", created_at: "2026-12-21T10:00:00Z", closed_at: null }] : [],
      ),
    ),
    http.delete(`/api/v1/crystals/${ID}/about/links/${ID}`, () => {
      open = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  await userEvent.click(await screen.findByRole("button", { name: A.links }));
  expect(await screen.findByText("Вера")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: A.close }));
  await waitFor(() => expect(screen.queryByText("Вера")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a neighbour shows the server before asking and lets existing members open it", async () => {
  const T = team.team.ask;
  const sent: unknown[] = [];
  const far = "0190a4b2-7c3d-7e5f-8a9b-00000000aa01";
  const mine = TEAM; // connected here: «Открыть»
  const neighbour = (id: string, crystal: string, name: string, url: string) => ({
    id,
    crystal,
    url,
    link: `${url}/about#code-${name}`,
    name,
    topics: ["ножи"],
    records: 40,
  });
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () =>
      HttpResponse.json({
        ...page("reader"),
        neighbours: [
          neighbour("0190a4b2-7c3d-7e5f-8a9b-00000000bb01", far, "Дача", "https://dacha.example"),
          neighbour("0190a4b2-7c3d-7e5f-8a9b-00000000bb02", mine, "Сад", "https://sad.example"),
        ],
      }),
    ),
    http.get("/api/v1/asks", () => HttpResponse.json({ asks: [] })),
    http.post("/api/v1/asks", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ state: "waiting" }, { status: 201 });
    }),
  );
  connectTeam({ state: "in_sync" });
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByRole("link", { name: A.open })).toBeInTheDocument();
  const details = screen.getByText("Дача").closest(".setitem")?.querySelector(".setitem__sub");
  expect(details).toHaveTextContent("ножи · около 40 записей dacha.example");
  expect(screen.getByText("dacha.example").parentElement).toBe(details);
  expect(screen.getByRole("button", { name: A.look })).toHaveClass("button--outline");
  const ask = await screen.findByRole("button", { name: T.do });
  expect(ask).toHaveClass("button--outline");
  await userEvent.click(ask);
  expect(sent).toEqual([]); // the first click only opens the form
  expect(screen.getByText("Кому: dacha.example")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: T.do }));
  await waitFor(() =>
    expect(sent).toEqual([{ link: "https://dacha.example/about#code-Дача", name: "anna", via: ID }]),
  );
});

test("closing a link with waiting requests asks: «Заявки по ней: 2» · «Оставить» · «Закрыть»", async () => {
  const closed: string[] = [];
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () =>
      HttpResponse.json([
        { id: ID, label: "Вера", created_at: "2026-12-21T10:00:00Z", closed_at: null, asks: 2 },
      ]),
    ),
    http.delete(`/api/v1/crystals/${ID}/about/links/${ID}`, ({ request }) => {
      closed.push(new URL(request.url).search);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  await userEvent.click(await screen.findByRole("button", { name: A.links }));
  await userEvent.click(await screen.findByRole("button", { name: A.close }));
  expect(closed).toEqual([]); // nothing closes without the answer
  expect(screen.getByText("Заявки по ней: 2")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: A.keep }));
  await waitFor(() => expect(closed).toEqual(["?keep=1"]));
  await userEvent.click(await screen.findByRole("button", { name: A.close }));
  await userEvent.click(
    within(screen.getByText("Заявки по ней: 2").parentElement as HTMLElement).getByRole("button", {
      name: A.close,
    }),
  );
  await waitFor(() => expect(closed).toEqual(["?keep=1", ""]));
});

test("a crystal in brief: its server is asked for the links only after «Ссылки»", async () => {
  let asked = 0;
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json({ ...page("admin"), brief: true })),
    http.get(`/api/v1/crystals/${ID}/far/recent`, () => HttpResponse.json({ items: [] })),
    http.get(`/api/v1/crystals/${ID}/about/links`, () => {
      asked += 1;
      return HttpResponse.json([]);
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  const links = await screen.findByRole("button", { name: A.links });
  expect(asked).toBe(0);
  await userEvent.click(links);
  expect(await screen.findByRole("heading", { name: A.links })).toBeInTheDocument();
  await waitFor(() => expect(asked).toBe(1));
});

test("a topic opens below all the chips", async () => {
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json({ ...page("reader"), brief: true })),
    http.get(`/api/v1/crystals/${ID}/far/recent`, () => HttpResponse.json({ items: [] })),
    http.get(`/api/v1/crystals/${ID}/far/records`, () =>
      HttpResponse.json({ state: "fresh", items: [{ wire: ID, label: "Точилка" }], next_cursor: "2" }),
    ),
  );
  await renderWithApp(<About crystal={ID} />);
  const topic = await screen.findByRole("button", { name: "ножи · 38" });
  await userEvent.click(topic);
  expect(topic).toHaveAttribute("aria-expanded", "true");
  const record = await screen.findByRole("link", { name: "Точилка" });
  expect(record.closest(".about__topics")).toBeNull();
  expect(record.closest("ul")).toHaveClass("setlist");
  expect(screen.getByRole("button", { name: "Показать ещё" })).toHaveClass("button--outline");
});

test("the role is a word of the team section, not a code", async () => {
  server.use(http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))));
  server.use(http.get(`/api/v1/crystals/${ID}/about/links`, () => HttpResponse.json([])));
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Администратор")).toBeInTheDocument();
  expect(screen.queryByText("admin")).toBeNull();
});
