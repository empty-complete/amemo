import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import search from "../../mocks/fixtures/search.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SearchResults } from "./SearchResults";

const p = (q: string) => ({ q, kind: [], status: [], limit: 10, author: "all" as const });

test("точное совпадение кода идёт первым с подписью", async () => {
  await renderWithApp(<SearchResults params={p("погрешность")} />);
  expect(await screen.findByText("Точное совпадение кода")).toBeInTheDocument();
  const rows = screen.getAllByRole("link");
  expect(rows[0]).toHaveTextContent("Погрешность влажности В-2");
});

test("сведения о поиске доступны в фильтрах, список виден сразу", async () => {
  await renderWithApp(<SearchResults params={p("без смысла")} />);
  expect(await screen.findAllByRole("link")).toHaveLength(3);
  expect(screen.queryByText(/Поиск по смыслу недоступен/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /^Фильтры/ }));
  expect(await screen.findByText(/Поиск по смыслу недоступен/)).toBeVisible();
});

test("обычные статусы скрыты, неактуальные записи явно подписаны", async () => {
  const statuses = [
    "draft",
    "needs_review",
    "verified",
    "auto_verified",
    "deprecated",
    "superseded",
    "rejected",
    "superseded",
  ];
  const items = statuses.map((status, i) => ({
    ...search.items[0],
    ref: `atm:0193b7c2-5e1a-7d40-9f2e-00000000000${i}`,
    status,
    ...(i === 7 ? { merged: true } : {}),
  }));
  server.use(
    http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: items.length, items })),
  );
  await renderWithApp(<SearchResults params={p("погрешность")} />);
  const rows = await screen.findAllByRole("link");
  for (const row of rows.slice(0, 4)) expect(row).not.toHaveTextContent(/Черновик|Ждёт проверки|Проверено/);
  expect(rows[4]).toHaveTextContent("Убрана");
  expect(rows[5]).toHaveTextContent("Убрана");
  expect(rows[6]).toHaveTextContent("Убрана");
  expect(rows[7]).toHaveTextContent("Объединена");
  expect(document.querySelectorAll(".rowgrid__open[tabindex='0']")).toHaveLength(1);
});

test("ошибка службы — что сломалось и «Повторить»", async () => {
  await renderWithApp(<SearchResults params={p("ошибка")} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("База не отвечает");
  expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("пустой запрос — подсказка, без запроса к службе", async () => {
  await renderWithApp(<SearchResults params={p("")} />);
  expect(screen.getByText(/Введите запрос/)).toBeInTheDocument();
});

test("исходник и две его части — одна группа с раскрытием, фокус остаётся на кнопке", async () => {
  const id = (n: number) => `atm:0193b7c2-5e1a-7d40-9f2e-1000000000${n}0`;
  const hit = (n: number, label: string, extra: object) => ({
    ...search.items[0],
    ref: id(n),
    label,
    ...extra,
  });
  const items = [
    hit(1, "Часть о креплении", { part_of: id(3), author: "owner" }),
    hit(2, "Чужая заметка", { author: "person" }),
    hit(3, "Исходник целиком", { parts: [id(1), id(4)], author: "agent" }),
    hit(4, "Часть о покрытиях", { part_of: id(3), author: "owner" }),
  ];
  server.use(
    http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: items.length, items })),
  );
  await renderWithApp(<SearchResults params={p("крепление")} />);
  const toggle = await screen.findByRole("button", { name: "Показать 2 части" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  const group = () => screen.queryByRole("list", { name: "Части записи «Исходник целиком»" });
  expect(group()).not.toBeInTheDocument();
  // the parts are not repeated as top-level rows: original, the other note
  expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual([
    expect.stringContaining("Чужая заметка"),
    expect.stringContaining("Исходник целиком"),
  ]);
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAccessibleName("Скрыть 2 части");
  expect(toggle).toHaveFocus();
  expect(group()).toHaveAttribute("id", toggle.getAttribute("aria-controls"));
  const parts = within(group() as HTMLElement).getAllByRole("link");
  expect(parts.map((a) => decodeURIComponent(a.getAttribute("href") ?? ""))).toEqual([
    `/atom/${id(1)}`,
    `/atom/${id(4)}`,
  ]);
  expect(parts[0]).toHaveTextContent("Часть записи выше");
  await userEvent.keyboard("{Enter}");
  expect(group()).not.toBeInTheDocument();
  expect(toggle).toHaveFocus();
});

test("часть без своего исходника в выдаче — обычная строка, исходник не назван", async () => {
  const items = [
    { ...search.items[0], part_of: "atm:0193b7c2-5e1a-7d40-9f2e-99999999999a", label: "Одна часть" },
  ];
  server.use(http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: 1, items })));
  await renderWithApp(<SearchResults params={p("часть")} />);
  expect(await screen.findByRole("link", { name: /Одна часть/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Показать/ })).toBeNull();
  expect(screen.queryByText("Часть записи выше")).toBeNull();
});

test("a split part can itself open its matching parts", async () => {
  const ref = (n: number) => `atm:0193b7c2-5e1a-7d40-9f2e-00000000000${n}`;
  const items = [
    { ...search.items[0], ref: ref(1), label: "Оригинал", parts: [ref(2)] },
    { ...search.items[0], ref: ref(2), label: "Раздел", part_of: ref(1), parts: [ref(3)] },
    { ...search.items[0], ref: ref(3), label: "Отрывок", part_of: ref(2) },
  ];
  server.use(http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: 3, items })));
  await renderWithApp(<SearchResults params={p("часть")} />);
  await userEvent.click(await screen.findByRole("button", { name: /Показать/ }));
  expect(screen.queryByRole("link", { name: /Отрывок/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Показать/ }));
  expect(screen.getByRole("link", { name: /Отрывок/ })).toHaveAttribute(
    "href",
    expect.stringContaining(ref(3).slice(4)),
  );
});
