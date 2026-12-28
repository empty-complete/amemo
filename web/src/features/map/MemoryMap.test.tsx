import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { forwardRef, useImperativeHandle } from "react";
import big from "../../mocks/fixtures/graph-big.json";
import { limitOverview } from "../../mocks/handlers-c";
import { server } from "../../mocks/node";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import { mapBus } from "./bus";
import { MapCard } from "./MapCard";
import { MemoryMap, useMapGraph } from "./MemoryMap";
import type { MapModel, MapNode } from "./model";
import { crystalShapes } from "./shapes";

vi.mock("./MapCanvas", () => ({
  default: forwardRef(function Fake(
    p: {
      model: MapModel;
      selected: string | null;
      onSelect: (id: string | null) => void;
      onOpen: (id: string) => void;
    },
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      add: () => {},
      fit: () => {},
      focus: () => {},
      screen: () => null,
      // атомы по кругу: у соседей разные направления
      positions: () =>
        new Map(p.model.nodes.map((n, i) => [n.id, { x: Math.cos(i) * 100, y: Math.sin(i) * 100 }])),
    }));
    return (
      <div>
        {p.model.nodes.map((n) => (
          <button
            key={n.id}
            type="button"
            aria-pressed={p.selected === n.id}
            onClick={() => p.onSelect(n.id)}
            onDoubleClick={() => p.onOpen(n.id)}
          >
            {n.label}
          </button>
        ))}
      </div>
    );
  }),
}));

const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test("the legend shares a row with the tools and names only cut crystals in hints", async () => {
  const plan = crystalShapes(
    Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: `Площадка ${i}`, main: !i })),
  );
  await renderWithApp(<MemoryMap height={440} plan={plan} />);
  const legend = await screen.findByRole("list", { name: "Кристаллы на карте" });
  expect(legend.parentElement).toHaveClass("memory-map__tools");
  expect(legend.nextElementSibling).toHaveClass("memory-map__bar");
  expect(within(legend).getByText("Площадка 8")).toHaveAttribute("data-tip", "");
});

test("выбор атома показывает панель; «Открыть» ведёт на запись", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<MemoryMap centerRef={E3} height={440} />, `/atom/${E3}`);
  await user.click(await screen.findByRole("button", { name: "Погрешность влажности В-2: ±2 %" }));
  const card = screen.getByRole("region", { name: "Выбранная запись" });
  const writeAction = within(card).getByRole<HTMLAnchorElement>("link", { name: /заметк/i });
  const writeUrl = new URL(writeAction.href);
  expect(writeAction).toHaveTextContent("Заметка об этом");
  expect(writeUrl.searchParams.get("about")).toBe(A3);
  expect(writeUrl.searchParams.has("related")).toBe(false);
  expect(card).toHaveTextContent("Погрешность влажности В-2: ±2 %");
  expect(card).not.toHaveTextContent("Ждёт проверки");
  expect(await within(card).findByRole("time")).toHaveAttribute("datetime");
  expect(
    await within(card).findByText(/только в диапазоне от 10 до 90/, {}, { timeout: 4000 }),
  ).toBeInTheDocument();
  await user.click(within(card).getByRole("link", { name: "Открыть" }));
  expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${A3}`);
});

test("folding a floating card keeps its point selected and another press brings the card back", async () => {
  const user = userEvent.setup();
  await renderWithApp(<MemoryMap card="floating" centerRef={E3} height={440} />);
  const point = await screen.findByRole("button", { name: "Погрешность влажности В-2: ±2 %" });
  const played = watchPlays();
  await user.click(point);
  const card = screen.getByRole("region", { name: "Выбранная запись" });
  expect(played).toContainEqual({ el: card, from: { opacity: 0, translate: "0 8px" }, ms: 220 });
  const fold = within(card).getByRole("button", { name: "Свернуть панель: Выбранная запись" });
  expect(fold).toHaveAttribute("aria-controls", card.id);
  await user.click(fold);
  expect(card).not.toBeInTheDocument();
  // what fades there is a picture of it
  const copy = document.querySelector<HTMLElement>("body > .mapcard");
  expect(copy).toHaveAttribute("aria-hidden", "true");
  copy?.remove();
  expect(point).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("application")).toHaveFocus();
  await user.click(point);
  expect(screen.getByRole("region", { name: "Выбранная запись" })).toBeVisible();
});

test("подпись карты говорит, сколько атомов и как ходить", async () => {
  await renderWithApp(<MemoryMap centerRef={E3} height={440} />, `/atom/${E3}`);
  expect(
    await screen.findByRole("application", {
      name: /Карта памяти. 19 записей, 21 связь. Стрелки.*Enter.*Esc/,
    }),
  ).toBeInTheDocument();
});

test("глубина 1 уменьшает окрестность", async () => {
  const user = userEvent.setup();
  await renderWithApp(<MemoryMap centerRef={E3} height={440} />, `/atom/${E3}`);
  await screen.findByRole("application", { name: /19 записей/ });
  await user.click(screen.getByRole("radio", { name: "Глубина 1" }));
  expect(await screen.findByRole("application", { name: /Карта памяти. \d запис/ })).toBeInTheDocument();
});

test("предел — честная строка", async () => {
  server.use(http.get("/api/v1/graph", () => HttpResponse.json(limitOverview(big, 300))));
  await renderWithApp(<MemoryMap centerRef={E3} height={440} />, `/atom/${E3}`);
  expect(await screen.findByText("Показано записей: 300 из 420.")).toBeInTheDocument();
});

function GroupSize() {
  const graph = useMapGraph({
    centerRef: E3,
    author: "mine",
    group: { id: "group", name: "Group", members: new Set(), links: new Set(), state: "active" },
  });
  return <output>{graph.data?.nodes.length}</output>;
}

test.each([false, true])("фильтр группы с учётом предела карты, усечена %s", async (truncated) => {
  const authors: (string | null)[] = [];
  server.use(
    http.get("/api/v1/graph", ({ request }) => {
      const author = new URL(request.url).searchParams.get("author");
      authors.push(author);
      return HttpResponse.json(
        author === "mine"
          ? limitOverview(big, 1, big.nodes.slice(-1))
          : limitOverview(big, truncated ? 300 : 500),
      );
    }),
  );
  await renderWithApp(<GroupSize />);
  await screen.findByText(truncated ? "1" : "420");
  expect(authors).toEqual(truncated ? ["all", "mine"] : ["all"]);
});

test("клавиши: стрелка выбирает, Enter открывает, Esc снимает; aria-live говорит, что выбрано", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<MemoryMap centerRef={A3} height={340} />, `/atom/${A3}`);
  const model = await screen.findByRole("application");
  await screen.findByRole("button", { name: "Погрешность влажности В-2: ±2 %", pressed: false });
  model.focus();
  await user.keyboard("{ArrowRight}");
  await waitFor(() =>
    expect(
      screen.getByText(/^Выбрано: .*«Погрешность влажности В-2: ±2 %», связей: \d+$/),
    ).toBeInTheDocument(),
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Выбранная запись" })).not.toBeInTheDocument();
  await user.keyboard("{ArrowRight}{Enter}");
  expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${A3}`);
});

test("the first arrow on an overview selects the most connected visible record", async () => {
  const user = userEvent.setup();
  const common = { pending: false, status: "verified", author: "owner" };
  const nodes = [
    { ...common, ref: E3, label: "Датчик", family: "object", kind_or_class: "artifact", degree: 1 },
    { ...common, ref: A3, label: "Точность", family: "work", kind_or_class: "parameter", degree: 5 },
    {
      ...common,
      ref: "atm:hidden",
      label: "Замер",
      family: "source",
      kind_or_class: "note",
      degree: 9,
      author: "agent",
    },
  ];
  server.use(
    http.get("/api/v1/graph", () =>
      HttpResponse.json({ ref: null, nodes, edges: [], total: nodes.length, truncated: false }),
    ),
  );
  await renderWithApp(<MemoryMap author="mine" height={440} />);
  const best = await screen.findByRole("button", { name: "Точность", pressed: false });
  screen.getByRole("application").focus();
  await user.keyboard("{ArrowRight}");
  expect(best).toHaveAttribute("aria-pressed", "true");
});

test("событие «запись создана» добавляет атом и выбирает его", async () => {
  await renderWithApp(<MemoryMap centerRef={E3} height={440} />, `/atom/${E3}`);
  await screen.findByRole("application", { name: /19 записей/ });
  mapBus.emit({
    node: {
      id: "atm:new",
      label: "Новая заметка",
      kind: "note",
      family: "work",
      status: "draft",
      degree: 1,
      depth: 1,
      r: 2.6,
    },
    links: [{ source: "atm:new", target: E3, rel: "about" }],
  });
  await waitFor(() => expect(screen.getByText(/Выбрано: .*«Новая заметка»/)).toBeInTheDocument());
});

test("карточка заметки показывает её слова без знаков разметки", async () => {
  const node: MapNode = {
    id: "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e",
    label: "Проверить крепление мачты после ветра",
    kind: "note",
    family: "object",
    status: "draft",
    degree: 0,
    depth: 0,
    r: 2.6,
  };
  const alone = { center: null, nodes: [node], links: [], byId: new Map(), neighbours: new Map() };
  const model: MapModel = { ...alone, hubs: new Map([[node.id, 0]]), total: 1, truncated: false };
  await renderWithApp(<MapCard node={node} model={model} onFollow={() => {}} />);
  const words = "Хомуты — верхний и средний. Отвес не больше 2°. Записал после бури 3 ноября.";
  expect(await screen.findByText(words)).toBeInTheDocument();
});

test("пусто — словами", async () => {
  await renderWithApp(<MemoryMap project="empty" height={440} />, "/");
  expect(await screen.findByText("Связей пока нет. Появятся, когда найдётся причина.")).toBeInTheDocument();
});

test("точный граф находки: ровно её атомы на глубине 0", async () => {
  const id = (n: number) => `0193b7c2-5e1a-7d40-9f2e-0000000000f${n}`;
  const node = (n: number) => ({
    ref: `atm:${id(n)}`,
    label: `Запись ${n}`,
    kind_or_class: "note",
    family: "source",
    status: "verified",
    pending: false,
    degree: 2,
    depth: 0,
  });
  server.use(
    http.get("/api/v1/graph", () =>
      HttpResponse.json({
        ref: null,
        nodes: [node(1), node(2), node(3)],
        edges: [
          { src: `atm:${id(1)}`, dst: `atm:${id(2)}`, rel: "supports" },
          { src: `atm:${id(2)}`, dst: `atm:${id(3)}`, rel: "supports" },
        ],
        truncated: false,
        total: 3,
      }),
    ),
    http.post("*/api/v1/catalyst/dialogue/context", () =>
      HttpResponse.json({
        nodes: [1, 2].map((n) => ({ atom: id(n), revision: id(n), number: 1, degree: 1 })),
        sources: [],
        edges: [{ src: `atm:${id(1)}`, dst: `atm:${id(2)}`, rel: "supports" }],
      }),
    ),
  );
  await renderWithApp(<MemoryMap height={440} exact={[`atm:${id(1)}`, `atm:${id(2)}`]} />);
  expect(await screen.findByRole("button", { name: "Запись 1" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Запись 3" })).toBeNull());
  expect(screen.getByRole("button", { name: "Запись 2" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /0$/, pressed: true })).toBeInTheDocument();
});

test("точный граф: запись вне обзора показана, недоступная — названа числом", async () => {
  const id = (n: number) => `0193b7c2-5e1a-7d40-9f2e-0000000000e${n}`;
  const node = {
    ref: `atm:${id(1)}`,
    label: "Запись 1",
    kind_or_class: "note",
    family: "source",
    status: "verified",
    pending: false,
    degree: 1,
    depth: 0,
  };
  const cite = (n: number) => ({
    atom: id(n),
    crystal: id(9),
    number: 1,
    revision: id(n),
    field: "body",
    language: "ru",
    start: 0,
    end: 9,
    quote: `Слитая ${n}`,
  });
  server.use(
    http.get("/api/v1/graph", () =>
      HttpResponse.json({ ref: null, nodes: [node], edges: [], truncated: false, total: 1 }),
    ),
    // the merged record 2 is not on the overview; record 3 is no longer available. Like the server: the chat
    // request refuses the set, the map request gets the readable records and the number of the others
    http.post("*/api/v1/catalyst/dialogue/context", async ({ request }) => {
      const body = (await request.json()) as { atoms: string[]; map?: boolean };
      const known = [1, 2].map(id).filter((a) => body.atoms.includes(a));
      if (!body.map && known.length !== body.atoms.length)
        return HttpResponse.json({ error: { code: "source_unavailable" } }, { status: 403 });
      return HttpResponse.json({
        nodes: known.map((a, i) => ({
          atom: a,
          revision: a,
          number: 1,
          degree: 1,
          status: i === 1 ? "superseded" : "verified",
          title: i === 1 ? "Слитая 2" : "Запись 1",
          kind: "note",
          crystal: { id: id(9), name: "Работа" },
        })),
        sources: known.map((a, i) => cite(i + 1)),
        edges: [{ src: `atm:${id(1)}`, dst: `atm:${id(2)}`, rel: "supports" }],
        ...(body.map ? { missing: body.atoms.length - known.length } : {}),
      });
    }),
  );
  await renderWithApp(<MemoryMap height={440} exact={[`atm:${id(1)}`, `atm:${id(2)}`, `atm:${id(3)}`]} />);
  expect(await screen.findByRole("button", { name: "Слитая 2" })).toBeInTheDocument();
  expect(await screen.findByText("Недоступно записей: 1")).toBeInTheDocument();
  // «Спросить» takes both drawn records, also the one the overview leaves out
  expect(screen.getByRole("button", { name: /\(2\)$/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /0$/, pressed: true })).toBeInTheDocument();
});
