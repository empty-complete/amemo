// The links and the mentions on the page of a record: a closed line asks for nothing, an open one reaches every row, and
// what is done with a link can be taken back.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const QUESTION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000018";
const TERM = "atm:0193b7c2-5e1a-7d40-9f2e-000000000014";
const FACTS = 118;

const fact = (n: number) => ({
  ref: `atm:0193b7c2-5e1a-7d40-9f2e-1000${String(n).padStart(8, "0")}`,
  target: "atom",
  label: `Замер ${n}`,
  kind_or_class: "fact",
  status: "verified",
  // the first is the newest, each of a day of its own
  recorded_at: new Date(Date.UTC(2026, 10, 30 - n)).toISOString(),
  agent: "person:anna",
});

/** The sensor is named in 118 facts; asked: the pages that were read for them. */
function manyFacts() {
  const asked: (string | null)[] = [];
  const all = Array.from({ length: FACTS }, (_, i) => fact(i + 1));
  server.use(
    http.get("/api/v1/records", ({ request }) => {
      const search = new URL(request.url).searchParams;
      if (search.get("about") !== SENSOR) return undefined;
      const from = Number(search.get("cursor") ?? 0);
      const limit = Number(search.get("limit"));
      const next = from + limit < FACTS ? String(from + limit) : null;
      const page = { items: all.slice(from, from + limit), total: FACTS, next_cursor: next };
      if (!search.has("kind"))
        return HttpResponse.json({ ...page, kinds: [{ kind: "fact", count: FACTS, tags: ["зима"] }] });
      expect(search.getAll("kind")).toEqual(["fact"]);
      asked.push(search.get("cursor"));
      return HttpResponse.json(page);
    }),
  );
  return asked;
}

const page = (ref: string) =>
  renderWithApp(
    <>
      <RecordPage recordRef={ref} />
      <UndoToasts />
    </>,
    `/atom/${ref}`,
  );

afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
});

test("закрытая линия ничего не спрашивает и не держит строк; открытая доходит до последней", async () => {
  const user = userEvent.setup();
  const asked = manyFacts();
  await page(SENSOR);
  const line = await screen.findByRole("button", { name: /^Факты 118/ });
  expect(line).toHaveAttribute("aria-expanded", "false");
  expect(line).toHaveTextContent("зима");
  expect(screen.queryByRole("list", { name: "Факты" })).toBeNull();
  expect(asked).toEqual([]);

  await user.click(line);
  const list = within(await screen.findByRole("list", { name: "Факты" }));
  await waitFor(() => expect(list.getAllByRole("link")).toHaveLength(8));
  expect(list.getAllByRole("link")[0]).toHaveTextContent("Замер 1");
  expect(asked).toEqual([null]);

  // the next ones stand under these, and the focus is on the first of them
  await user.click(screen.getByRole("button", { name: "Ещё 110" }));
  await waitFor(() => expect(list.getAllByRole("link")).toHaveLength(58));
  await waitFor(() => expect(list.getByRole("link", { name: "Замер 9" })).toHaveFocus());
  expect(screen.getByRole("button", { name: "Ещё 60" })).toBeInTheDocument();

  await user.type(screen.getByRole("textbox", { name: "Найти" }), "замер 118");
  expect(await list.findByRole("link", { name: "Замер 118" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Факты 1 из 118/ })).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: "Найти" }), "9");
  expect(await screen.findByText("Не нашлось")).toBeInTheDocument();
});

test("вещь из серой строки, которая сама называет эту запись, не стоит второй раз и не считается", async () => {
  const user = userEvent.setup();
  const items = Array.from({ length: 7 }, (_, i) => fact(i + 1));
  // the station the sensor is a part of
  items.push({ ...fact(8), ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000001" });
  const kinds = [{ kind: "fact", count: items.length, tags: [] }];
  server.use(
    http.get("/api/v1/records", () =>
      HttpResponse.json({ items, total: items.length, next_cursor: null, kinds }),
    ),
  );
  await page(SENSOR);
  await user.click(await screen.findByRole("button", { name: /^Факты 8/ }));
  expect(await screen.findByRole("button", { name: /^Факты 7/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Ещё \d/ })).toBeNull();
});

test("«Открыть списком» — та же линия в списке записей", async () => {
  const user = userEvent.setup();
  manyFacts();
  const { router } = await page(SENSOR);
  const line = await screen.findByRole("button", { name: /^Факты 118/ });
  await user.click(line);
  const top = line.closest(".line__top") as HTMLElement;
  await user.click(within(top).getByRole("button", { name: "Меню" }));
  await user.click(await screen.findByRole("menuitem", { name: "Открыть списком" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(router.state.location.search).toEqual({ about: SENSOR, kind: ["fact"] });
});

test("значения вещи — строками с записью каждого, спор — обеими; среди упоминаний их уже нет", async () => {
  const value = (id: string, label: string) => ({
    ...fact(1),
    ref: `atm:0193b7c2-5e1a-7d40-9f2e-${id}`,
    label,
    kind_or_class: "parameter",
  });
  const items = [
    value("00000000001d", "Диапазон влажности В-2: 0…100 %"),
    value("00000000000b", "Погрешность влажности В-2: ±2 %"),
    value("000000000016", "Погрешность при инее"),
    value("0000000000aa", "Масса В-2"),
  ];
  const kinds = [{ kind: "parameter", count: items.length, tags: [] }];
  server.use(
    http.get("/api/v1/records", () =>
      HttpResponse.json({ items, total: items.length, next_cursor: null, kinds }),
    ),
  );
  await page(SENSOR);
  const row = (await screen.findByText("Диапазон")).closest(".facts__row") as HTMLElement;
  expect(within(row).getByRole("link")).toHaveAttribute("href", expect.stringContaining("00000000001d"));
  expect(within(row).getByRole("link")).toHaveTextContent("0…100 %");
  const both = screen.getAllByText("Погрешность").map((x) => x.nextElementSibling?.textContent);
  // a number and its sign stay in one line
  expect(both).toEqual(["±2\u00a0%", "до 12\u00a0%"]);
  expect(screen.getByText("Шифр").nextElementSibling).toHaveTextContent("В-2");
  // what is not known, or is asked, says nothing here
  expect(screen.queryByText("Рабочая температура")).toBeNull();
  // one record is left; the value of the thing over this one (IP65) takes nothing from the count
  expect(await screen.findByRole("link", { name: "Масса В-2" })).toBeInTheDocument();
  expect(screen.getByText("IP65")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /^Диапазон влажности В-2: 0…100\s%$/ })).toBeNull();
});

test("пять значений вещи на виду, остальные под «Ещё» на том же месте; шифр — под ними", async () => {
  const user = userEvent.setup();
  const field = (_: unknown, i: number) => ({
    property: `size_${i}`,
    label: `Размер ${i + 1}`,
    state: "known",
    value: { amount: i + 1 },
    atoms: [TERM],
  });
  const card = {
    format: "amem.card/2",
    record: { ref: SENSOR, label: "Датчик влажности В-2" },
    fields: Array.from({ length: 7 }, field),
    summary: {},
  };
  server.use(http.get("/api/v1/records/:ref/properties", () => HttpResponse.json(card)));
  await page(SENSOR);
  await user.click(await screen.findByRole("button", { name: "Ещё 2" }));
  expect(screen.getAllByText(/^Размер/)).toHaveLength(7);
  const less = screen.getByRole("button", { name: "Свернуть" });
  // a list of words and values holds no button of its own: a reader of the screen counts its rows by it
  expect(less.closest("dl")).toBeNull();
  expect(less.nextElementSibling).toHaveTextContent("Шифр");
  await user.click(less);
  expect(screen.getAllByText(/^Размер/)).toHaveLength(5);
});

test("«Связать» из похожих: строка сразу, «Отменить» и «Вернуть», на сервер уходит одна связь", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/records", () =>
      HttpResponse.json({ items: [], total: 0, next_cursor: null, kinds: [] }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(((await request.json()) as { links: unknown }).links);
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [],
        queued: [],
        report: {},
      });
    }),
  );
  await page(QUESTION);
  const near = await screen.findByRole("button", { name: /^Похожие 3/ });
  expect(near).toHaveAttribute("aria-expanded", "false");
  await user.click(near);
  const list = within(await screen.findByRole("list", { name: "Похожие" }));
  await user.click(list.getAllByRole("button", { name: "Связать" })[0] as HTMLElement);
  const row = () => screen.findByText("Связано с");
  expect((await row()).closest(".facts__row")).toHaveTextContent("Диапазон влажности В-2: 0…100 %");
  // the others stay: one ties the second one too
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(screen.queryByText("Связано с")).toBeNull());
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  expect(await row()).toBeInTheDocument();
  expect(sent).toEqual([]);
  act(flushAll);
  await waitFor(() => expect(sent).toHaveLength(1));
  const dst = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001d";
  expect(sent[0]).toEqual([{ rel: "see_also", src: QUESTION, dst }]);
});

test("связь убирают из «⋯» её строки, без вопросов; «Отменить» возвращает её, «Вернуть» убирает снова", async () => {
  const user = userEvent.setup();
  const link = (id: string) => ({
    id,
    rel: "see_also",
    direction: "out",
    other: { ref: QUESTION, label: "Нужен ли обогрев В-2 зимой?", kind: "question" },
    note: null,
    confidence: null,
  });
  let now = [link("l-1")];
  const calls: string[] = [];
  server.use(
    http.get("/api/v1/records/:ref/links", () => HttpResponse.json(now)),
    http.post("/api/v1/links/:id/withdraw", ({ params }) => {
      calls.push(`withdraw ${params.id}`);
      now = [];
      return HttpResponse.json({ veto_id: "v-1", retired_link_id: String(params.id), withdrawn: 1 });
    }),
    http.post("/api/v1/link-vetoes/:id/restore", ({ params }) => {
      calls.push(`restore ${params.id}`);
      return HttpResponse.json({ veto_id: String(params.id), restored: true });
    }),
    http.post("/api/v1/submit", () => {
      calls.push("submit");
      // the link is made again: it has another id
      now = [link("l-2")];
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [],
        queued: [],
        report: {},
      });
    }),
  );
  await page(A3);
  const title = { name: "Нужен ли обогрев В-2 зимой?" };
  const row = async () => (await screen.findByText("Связано с")).closest(".facts__row") as HTMLElement;
  await user.click(within(await row()).getByRole("button", { name: "Меню" }));
  await user.click(await screen.findByRole("menuitem", { name: "Убрать связь" }));
  await waitFor(() => expect(screen.queryByText("Связано с")).toBeNull());
  await user.click(await screen.findByRole("button", { name: "Отменить" }));
  expect(within(await row()).getByRole("link", title)).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(screen.queryByText("Связано с")).toBeNull());
  expect(calls).toEqual(["withdraw l-1", "submit", "restore v-1", "withdraw l-2"]);
});

test("чем заменена запись, говорит серая строка, а среди связей этого больше нет", async () => {
  const link = (rel: string, ref: string, label: string) => ({
    id: ref,
    rel,
    direction: "in",
    other: { ref, label, kind: "note" },
    note: null,
    confidence: null,
  });
  const next = "Анкер заменили бетонным основанием";
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[A3], status: "superseded" })),
    http.get("/api/v1/records/:ref/links", () =>
      HttpResponse.json([link("supersedes", QUESTION, next), link("answers", TERM, "Анкер держит")]),
    ),
  );
  await page(A3);
  expect(await screen.findByRole("link", { name: "Анкер держит" })).toBeInTheDocument();
  expect(document.querySelector(".rec__meta")).toHaveTextContent(`Заменена на «${next}»`);
  expect(screen.getAllByRole("link", { name: next })).toHaveLength(1);
});

test("связь, которая есть на сервере, здесь не убирают: ни строки, ни молчаливого отказа", async () => {
  const user = userEvent.setup();
  const link = (label: string, cloud: boolean) => ({
    id: label,
    rel: "see_also",
    direction: "out",
    other: { ref: cloud ? QUESTION : TERM, label, kind: "note" },
    note: null,
    confidence: null,
    cloud,
  });
  server.use(
    http.get("/api/v1/records/:ref/links", () =>
      HttpResponse.json([link("На сервере", true), link("Ушла туда только что", false)]),
    ),
    http.post("/api/v1/links/:id/withdraw", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Conflict", status: 409, code: "cloud_link", detail: "on the server" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await page(A3);
  const menu = async (label: string) => {
    const row = (await screen.findByRole("link", { name: label })).closest("dd") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Меню" }));
    await screen.findByRole("menuitem", { name: "Почему связаны" });
  };
  await menu("На сервере");
  expect(screen.queryByRole("menuitem", { name: "Убрать связь" })).toBeNull();
  await user.keyboard("{Escape}");
  await menu("Ушла туда только что");
  await user.click(screen.getByRole("menuitem", { name: "Убрать связь" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Связь уже на сервере. Здесь её не убрать");
  expect(screen.getByRole("link", { name: "Ушла туда только что" })).toBeInTheDocument();
});
