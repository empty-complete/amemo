import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import search from "../../mocks/fixtures/search.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SearchResults } from "./SearchResults";
import type { Scope } from "./scope";

const p = (q: string, author: Scope = "all") => ({ q, kind: [], status: [], limit: 10, author });
const hit = (i: number, author: string) => ({
  ...search.items[0],
  ref: `atm:0193b7c2-5e1a-7d40-9f2e-00000000010${i}`,
  label: `Запись ${i}`,
  snippet: "",
  author,
});

test("one author dropdown «Все / Мои / Агентов / Каталиста»; changing it keeps the query", async () => {
  const { router } = await renderWithApp(
    <SearchResults params={p("погрешность")} />,
    "/search?q=погрешность",
  );
  const scope = await screen.findByRole("button", { name: /Чьи записи/ });
  expect(screen.queryAllByRole("radio")).toEqual([]);
  expect(scope).toHaveTextContent("Все");
  await userEvent.click(scope);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
    "Все",
    "Мои",
    "Агентов",
    "Каталиста",
  ]);
  await userEvent.click(screen.getByRole("option", { name: "Каталиста" }));
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ q: "погрешность", author: "keeper" }),
  );
});

test("the scope goes to the service, and each row names its author", async () => {
  const asked: (string | null)[] = [];
  server.use(
    http.get("/api/v1/search", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("author"));
      const items = [hit(1, "owner"), hit(2, "agent"), hit(3, "keeper"), hit(4, "person"), hit(5, "unknown")];
      return HttpResponse.json({ ...search, candidate_count: items.length, items });
    }),
  );
  await renderWithApp(<SearchResults params={p("запись", "mine")} />);
  const rows = await screen.findAllByRole("link");
  expect(asked).toEqual(["mine"]);
  expect(rows.map((r) => r.querySelector(".search-author")?.textContent)).toEqual([
    "Моя",
    "Агент",
    "Каталист",
    "Другой человек",
    "Автор неизвестен",
  ]);
  expect(screen.getByRole("button", { name: /Чьи записи/ })).toHaveTextContent("Мои");
});

test("Mine shows recent personal records before a query", async () => {
  const asked: (string | null)[] = [];
  server.use(
    http.get("/api/v1/records", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("author"));
      return HttpResponse.json({
        items: [
          {
            ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000201",
            target: "atom",
            label: "Свежая своя мысль",
            kind_or_class: "note",
            status: "draft",
            recorded_at: "2026-12-04T10:00:00Z",
            agent: "person:ann",
            author: "owner",
          },
        ],
        total: 1,
        next_cursor: null,
      });
    }),
  );
  await renderWithApp(<SearchResults params={p("", "mine")} />);
  expect(await screen.findByRole("link", { name: /Свежая своя мысль/ })).toBeInTheDocument();
  expect(asked).toEqual(["mine"]);
  expect(screen.getByRole("heading", { name: "Недавние мои записи" })).toBeInTheDocument();
});

test("empty Mine offers to search the whole base with the same query", async () => {
  server.use(
    http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: 0, items: [] })),
  );
  const { router } = await renderWithApp(<SearchResults params={p("редкое", "mine")} />, "/search?q=редкое");
  await userEvent.click(await screen.findByRole("button", { name: "Искать во всём кристалле" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ q: "редкое" }));
  expect(router.state.location.search).not.toHaveProperty("author", "mine");
});

// last in the file: its own search may still be answering when the test ends
test("an older «ИИ» address stays readable in the dropdown", async () => {
  await renderWithApp(<SearchResults params={p("погрешность", "ai")} />, "/search?q=погрешность&author=ai");
  const scope = await screen.findByRole("button", { name: /Чьи записи/ });
  expect(scope).toHaveTextContent("ИИ");
  await userEvent.click(scope);
  expect(screen.getByRole("option", { name: "ИИ" })).toBeInTheDocument();
});
