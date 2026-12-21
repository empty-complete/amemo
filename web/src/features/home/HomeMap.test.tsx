import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { db } from "../../mocks/db";
import big from "../../mocks/fixtures/graph-big.json";
import { limitOverview } from "../../mocks/handlers-c";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import type { MapModel } from "../map/model";
import { HomeMap } from "./HomeMap";

vi.mock("../map/MapCanvas", async () => {
  const { forwardRef } = await import("react");
  return {
    default: forwardRef(function Fake(p: {
      model: MapModel;
      dim: Set<string>;
      onSelect: (id: string) => void;
    }) {
      return (
        <div>
          {p.model.nodes.map((n) => (
            <button
              key={n.id}
              type="button"
              data-dim={p.dim.has(n.id) || undefined}
              onClick={() => p.onSelect(n.id)}
            >
              {n.label}
            </button>
          ))}
        </div>
      );
    }),
  };
});

test("итог словами, фильтры приглушают, карточка выбранного атома", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap pending={false} />, "/");
  expect(await screen.findByText("Карта памяти · 23 атома · 8 объектов · 35 связей")).toBeInTheDocument();
  expect(screen.getByText("Стрелки — по связям · Enter — открыть запись · Esc — снять выбор")).toBeVisible();
  // the canvas is a lazy part: it may land after the summary
  await user.click(await screen.findByRole("button", { name: "Датчик влажности В-2" }));
  const card = screen.getByRole("region", { name: "Выбранный объект" });
  expect(card).toHaveTextContent("Датчик влажности В-2");
  await user.click(within(card).getByRole("button", { name: "Окрестность" }));
  expect((router.state.location.search as { center?: string }).center).toBe(
    "atm:0193b7c2-5e1a-7d40-9f2e-000000000003",
  );
});

test("фильтр «Объекты» из адреса приглушает записи", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap families="object" pending={false} />, "/?f=object");
  expect(await screen.findByRole("button", { name: "Погрешность влажности В-2: ±2 %" })).toHaveAttribute(
    "data-dim",
    "true",
  );
  expect(screen.getByText("Выделено · Объекты")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  expect(screen.getByRole("button", { name: "Объекты" })).toHaveAttribute("aria-pressed", "true");
});

test("пустой кристалл — строка и «Записать заметку»", async () => {
  await renderWithApp(<HomeMap pending={false} project="empty" />, "/");
  expect(await screen.findByText(/В кристалле пока ничего нет/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Записать заметку" })).toBeInTheDocument();
});

test("a bounded map reports only the returned atoms, objects and links", async () => {
  await i18n.changeLanguage("en");
  try {
    server.use(http.get("/api/v1/graph", () => HttpResponse.json(limitOverview(big, 300))));
    await renderWithApp(<HomeMap pending={false} />, "/");
    expect(await screen.findByText("Showing 300 of 420 records.")).toBeVisible();
    expect(screen.getByRole("application")).toHaveAccessibleDescription("Showing 300 of 420 records.");
    expect(await screen.findByText("Memory Map · 288 atoms · 12 objects · 299 links")).toBeVisible();
    expect(
      screen.getByText("Arrow keys follow links · Enter opens the record · Esc clears selection"),
    ).toBeVisible();
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

test("a kind-filtered map identifies its scope", async () => {
  await renderWithApp(<HomeMap pending={false} scope={{ kind: "parameter" }} />, "/?kind=parameter");
  expect(await screen.findByText("По фильтрам · 10 атомов · 0 объектов · 0 связей")).toBeVisible();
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
  const { router } = await renderWithApp(
    <HomeMap pending={false} scope={{ folder: "sample" }} />,
    "/?folder=sample",
  );
  await user.click(await screen.findByRole("button", { name: "Запись А" }));
  const card = within(screen.getByRole("region", { name: "Выбранный атом" }));
  const toggle = card.getByRole("button", { name: "Связи · всего 9", expanded: false });
  expect(card.queryByRole("list")).toBeNull();
  expect(reads).toBe(0);
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(card.getByText("На этой карте: 4")).toBeVisible();
  const rows = card.getAllByRole("listitem");
  expect(rows).toHaveLength(4);
  const incoming = card.getByRole("button", { name: / · сюда · см. также.*Запись Б/i });
  const outgoing = card.getByRole("button", { name: /отсюда · см. также.*Запись Б/i });
  await screen.findByText("Записанное пояснение: Сопоставлены даты.");
  expect(incoming).toHaveAccessibleDescription("Записанное пояснение: Сопоставлены даты.");
  expect(outgoing).not.toHaveAccessibleDescription();
  expect(card.getByText(/ · сюда · см. также/i)).toHaveTextContent("Явная связь");
  expect(card.getByText(/отсюда · выведено из/i)).toHaveTextContent("Поле записи");
  expect(card.getByText(/отсюда · о$/i)).toHaveTextContent("Поле записи");
  expect(card.queryByText(/Скрытая запись|За рамками карты/)).toBeNull();
  expect(reads).toBe(1);
  incoming.focus();
  await user.keyboard("{Enter}");
  const followed = within(screen.getByRole("region", { name: "Выбранный атом" }));
  expect(followed.getByRole("heading", { name: "Запись Б" })).toBeVisible();
  expect(followed.getByRole("button", { expanded: false })).toBeVisible();
  expect(screen.getByRole("application")).toHaveFocus();
  expect(router.state.location.searchStr).toBe("?folder=sample");
  await user.click(screen.getByRole("button", { name: "Объект Г" }));
  const isolated = within(screen.getByRole("region", { name: "Выбранный объект" }));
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
  const { router } = await renderWithApp(<HomeMap pending={false} />, "/");
  await user.click(await screen.findByRole("button", { name: "Фильтры" }));
  const field = screen.getByRole("combobox", { name: "Теги" });
  await user.click(field);
  await user.click(await screen.findByRole("option", { name: /#Новинка/ }));
  expect((router.state.location.search as { tag?: string[] }).tag).toEqual(["Новинка"]);
  await user.type(field, "#ЧАСТЫЙ09");
  await user.click(await screen.findByRole("option", { name: /#частый09/ }));
  expect((router.state.location.search as { tag?: string[] }).tag).toContain("частый09");
});
