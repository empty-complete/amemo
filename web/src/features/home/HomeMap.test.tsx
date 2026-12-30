import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { db, newId } from "../../mocks/db";
import big from "../../mocks/fixtures/graph-big.json";
import { limitOverview } from "../../mocks/handlers-c";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import type { MapModel } from "../map/model";
import { HomeMap } from "./HomeMap";

vi.mock("../map/MapCanvas", async () => {
  const { forwardRef } = await import("react");
  return {
    default: forwardRef(function Fake(p: { model: MapModel; onSelect: (id: string) => void }) {
      return (
        <div>
          {p.model.nodes.map((n) => (
            <button key={n.id} type="button" onClick={() => p.onSelect(n.id)}>
              {n.label}
            </button>
          ))}
        </div>
      );
    }),
  };
});

afterEach(() => vi.restoreAllMocks());

test("итог словами, карточка выбранного атома", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap />, "/");
  expect(await screen.findByText("30 записей · 35 связей")).toBeInTheDocument();
  // over the map stand the choice of a crystal and the filters, nothing else
  const head = within(screen.getByRole("banner"));
  expect(head.getAllByRole("button").map((b) => b.textContent)).toEqual(["Все кристаллы", "Фильтры"]);
  expect(screen.getByText("Стрелки — по связям · Enter — открыть · Esc — снять выбор")).toBeInTheDocument();
  // the canvas is a lazy part: it may land after the summary
  await user.click(await screen.findByRole("button", { name: "Датчик влажности В-2" }));
  const card = screen.getByRole("region", { name: "Выбранная запись" });
  expect(card).toHaveTextContent("Датчик влажности В-2");
  expect(card.querySelector(".kind")).not.toHaveAttribute("data-tip");
  expect(within(card).queryByRole("group")).toBeNull();
  await user.click(within(card).getByRole("button", { name: "Окрестность" }));
  expect((router.state.location.search as { center?: string }).center).toBe(
    "atm:0193b7c2-5e1a-7d40-9f2e-000000000003",
  );
});

test("the neighbourhood has a back arrow and only offers to centre on a different record", async () => {
  const user = userEvent.setup();
  const center = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
  const { router } = await renderWithApp(<HomeMap center={center} />, `/?center=${center}`);
  const back = screen.getByRole("button", { name: "Вся карта памяти" });
  expect(back.textContent).toBe("");
  expect(back.nextElementSibling).toBe(screen.getByRole("heading", { name: "Карта памяти" }));
  await user.click(await screen.findByRole("button", { name: "Датчик влажности В-2" }));
  expect(screen.queryByRole("button", { name: "Окрестность" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Погрешность влажности В-2: ±2 %" }));
  expect(screen.getByRole("button", { name: "Окрестность" })).toBeVisible();
  await user.click(back);
  expect((router.state.location.search as { center?: string }).center).toBeUndefined();
});

test("a legacy map address opens without a highlight or a saved filter", async () => {
  const user = userEvent.setup();
  localStorage.setItem("amemo.map.scope", JSON.stringify({ kind: "note" }));
  try {
    const { router } = await renderWithApp(<HomeMap />, "/?f=object");
    expect(await screen.findByText("30 записей · 35 связей")).toBeVisible();
    expect(router.state.location.search).not.toHaveProperty("kind");
    await user.click(screen.getByRole("button", { name: "Фильтры" }));
    const panel = within(await screen.findByRole("dialog", { name: "Фильтры" }));
    expect(panel.queryByRole("group", { name: "Выделить на карте" })).toBeNull();
  } finally {
    localStorage.removeItem("amemo.map.scope");
  }
});

test("пустая карта — заголовок и «Новая запись»", async () => {
  await renderWithApp(<HomeMap project="empty" />, "/");
  expect(await screen.findByText("Записей пока нет")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Карта памяти" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Новая запись" })).toBeInTheDocument();
});

test("the map names the number of records the library names, also of one it does not draw", async () => {
  const [first] = db.records;
  if (!first) throw new Error("нет образцов");
  db.records.push({ ...first, ref: newId("atm"), kind_or_class: "document" });
  await renderWithApp(<HomeMap />, "/");
  expect(await screen.findByText("31 запись · 35 связей")).toBeVisible();
});

test("a bounded map says how much it shows and names no other number", async () => {
  await i18n.changeLanguage("en");
  try {
    server.use(http.get("/api/v1/graph", () => HttpResponse.json(limitOverview(big, 300))));
    await renderWithApp(<HomeMap />, "/");
    expect(await screen.findByText("Showing 300 of 420 records.")).toBeVisible();
    expect(screen.getByRole("application")).toHaveAccessibleDescription("Showing 300 of 420 records.");
    expect(screen.queryByText(/records · /)).toBeNull();
    expect(screen.getByText("Arrows follow links · Enter opens · Esc clears")).toBeInTheDocument();
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

test("a kind-filtered map identifies its scope", async () => {
  await renderWithApp(<HomeMap scope={{ kind: "parameter" }} />, "/?kind=parameter");
  expect(await screen.findByText("По фильтрам · 10 записей · 0 связей")).toBeVisible();
});

test("the selected card discloses only mounted, directed links and follows a neighbour on the same map", async () => {
  const user = userEvent.setup();
  const atom = "atm:a";
  const peer = "atm:b";
  const object = "ent:c";
  const atomNode = { kind_or_class: "note", family: "work", status: "draft", pending: false };
  const objectNode = { ...atomNode, kind_or_class: "artifact", family: "object" };
  let reads = 0;
  server.use(
    http.get("/api/v1/graph", () =>
      HttpResponse.json({
        ref: null,
        nodes: [
          { ...atomNode, ref: atom, label: "Запись А", degree: 9 },
          { ...atomNode, ref: peer, label: "Запись Б", degree: 4 },
          { ...objectNode, ref: object, label: "Объект В", degree: 2 },
          { ...objectNode, ref: "ent:d", label: "Объект Г", degree: 1 },
        ],
        edges: [
          { src: atom, dst: peer, rel: "see_also" },
          { src: peer, dst: atom, rel: "see_also" },
          { src: atom, dst: peer, rel: "derived_from" },
          { src: atom, dst: object, rel: "about" },
        ],
        truncated: false,
        total: 4,
      }),
    ),
    http.get("/api/v1/records/:ref/links", () => {
      reads++;
      return HttpResponse.json([
        {
          id: "1",
          other: { ref: peer, label: "Другой текст", kind: "note" },
          direction: "in",
          rel: "see_also",
          note: "Сопоставлены даты.",
        },
        {
          id: "2",
          other: { ref: "atm:hidden", label: "Скрытая запись", kind: "note" },
          direction: "in",
          rel: "see_also",
          note: "За рамками карты.",
        },
      ]);
    }),
  );
  const { router } = await renderWithApp(<HomeMap scope={{ folder: "sample" }} />, "/?folder=sample");
  await user.click(await screen.findByRole("button", { name: "Запись А" }));
  const card = within(screen.getByRole("region", { name: "Выбранная запись" }));
  const toggle = card.getByRole("button", { name: "Связи · всего 9", expanded: false });
  expect(card.queryByRole("list")).toBeNull();
  expect(reads).toBe(0);
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(card.getByText("На этой карте: 4")).toBeVisible();
  const rows = card.getAllByRole("listitem");
  expect(rows).toHaveLength(4);
  const incoming = card.getByRole("button", { name: /^сюда · см. также.*Запись Б/i });
  const outgoing = card.getByRole("button", { name: /отсюда · см. также.*Запись Б/i });
  await screen.findByText("Сопоставлены даты.");
  expect(incoming).toHaveAccessibleDescription("Сопоставлены даты.");
  expect(outgoing).not.toHaveAccessibleDescription();
  expect(within(incoming).getByText(/^см. также$/i)).toBeVisible();
  expect(card.getByText(/^выведено из$/i)).toBeVisible();
  expect(card.getByText(/^о чём$/i)).toBeVisible();
  expect(card.queryByText(/Скрытая запись|За рамками карты/)).toBeNull();
  expect(reads).toBe(1);
  incoming.focus();
  await user.keyboard("{Enter}");
  const followed = within(screen.getByRole("region", { name: "Выбранная запись" }));
  expect(followed.getByRole("heading", { name: "Запись Б" })).toBeVisible();
  expect(followed.getByRole("button", { expanded: false })).toBeVisible();
  expect(screen.getByRole("application")).toHaveFocus();
  expect(router.state.location.searchStr).toBe("?folder=sample");
  await user.click(screen.getByRole("button", { name: "Объект Г" }));
  const isolated = within(screen.getByRole("region", { name: "Выбранная запись" }));
  await user.click(isolated.getByRole("button", { name: "Связи · всего 1" }));
  expect(isolated.getByText("На этой карте у записи нет связей.")).toBeVisible();
  expect(reads).toBe(1);
});

test("the map tag filter reaches every tag: a tag written once among many is offered first and found by its start", async () => {
  const user = userEvent.setup();
  // more frequent tags than one list holds; the newest record carries a new tag, once
  const old = Array.from({ length: 12 }, (_, i) => `частый${String(i).padStart(2, "0")}`);
  for (const r of db.records.slice(1)) r.tags = old;
  const newest = db.records[0];
  if (!newest) throw new Error("нет образцов");
  newest.tags = ["Новинка"];
  const { router } = await renderWithApp(<HomeMap />, "/");
  await user.click(await screen.findByRole("button", { name: "Фильтры" }));
  const field = await screen.findByRole("combobox", { name: "Теги" });
  await user.click(field);
  await user.click(await screen.findByRole("option", { name: /#Новинка/ }));
  expect((router.state.location.search as { tag?: string[] }).tag).toEqual(["Новинка"]);
  await user.type(field, "#ЧАСТЫЙ09");
  await user.click(await screen.findByRole("option", { name: /#частый09/ }));
  expect((router.state.location.search as { tag?: string[] }).tag).toContain("частый09");
});

test("on a phone the filters open in a sheet that «Показать» closes", async () => {
  const real = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.assign(real(query), { matches: query === "(max-width: 40rem)" }),
  );
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap />, "/");
  await user.click(await screen.findByRole("button", { name: "Фильтры" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Фильтры" }));
  const show = sheet.getByRole("button", { name: "Показать" });
  // not the field of the tags: the keyboard of the phone would cover the sheet
  await waitFor(() => expect(show).toHaveFocus());
  await user.click(sheet.getByRole("button", { name: /Чьи записи/ }));
  await user.click(await screen.findByRole("option", { name: "Я" }));
  expect((router.state.location.search as { author?: string }).author).toBe("mine");
  await user.click(show);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
