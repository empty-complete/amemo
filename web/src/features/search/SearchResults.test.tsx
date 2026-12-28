import { useLocation, useSearch } from "@tanstack/react-router";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useMemo } from "react";
import { db } from "../../mocks/db";
import search from "../../mocks/fixtures/search.json";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { useAuthors } from "../find/authors";
import { recent } from "../find/recent";
import { findWindow, useFindWindow } from "../find/store";
import { dropDraft, loadDraft, ownDraftKey } from "../write/drafts";
import { resetQueue } from "../write/submitQueue";
import { searchParams } from "./params";
import { SearchResults } from "./SearchResults";

/** The page as its route gives it: the filters stand in the address. */
function Page() {
  const path = useLocation({ select: (at) => at.pathname });
  const address = useSearch({ strict: false });
  const params = useMemo(() => searchParams.parse(address), [address]);
  return path === "/search" ? <SearchResults params={params} /> : null;
}
const open = (q: string, more = "") => renderWithApp(<Page />, `/search?q=${encodeURIComponent(q)}${more}`);

const hit = (n: number, more: object = {}) => ({
  ...search.items[0],
  ref: `atm:0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`,
  label: `Запись ${n}`,
  snippet: "",
  ...more,
});
const answer = (items: object[], count = items.length) =>
  server.use(
    http.get("/api/v1/search", () => HttpResponse.json({ ...search, candidate_count: count, items })),
  );
const authors = () => renderHook(() => useAuthors()).result;

afterEach(() => {
  resetQueue();
  recent.forget();
  const chosen = authors();
  act(() => {
    chosen.current[1]([]);
    findWindow.close();
  });
});

test("rows highlight the title or the text and show a value or a kind", async () => {
  answer([
    hit(1, { label: "Ветер для остановки", kind: "parameter", value: { amount: 15, unit: "m/s" } }),
    hit(2, {
      label: "Как снимать людей",
      kind: "parameter",
      recorded_at: "2026-12-01T10:00:00Z",
      place: { text: "…При ветре спуск не начинают", marks: [[5, 10]] },
    }),
  ]);
  await open("ветер");
  const title = await screen.findByRole("link", { name: /^Ветер для остановки/ });
  expect(within(title).getByText("Ветер").tagName).toBe("B");
  expect(title).toHaveTextContent("15 м/с");
  const text = screen.getByRole("link", { name: /^Как снимать людей/ });
  expect(within(text).getByText("ветре").tagName).toBe("B");
  await waitFor(() => expect(text).toHaveTextContent("Параметр"));
  expect(text.querySelector("time")).toHaveAttribute("datetime", "2026-12-01T10:00:00Z");
  expect(document.querySelectorAll(".rowgrid__open[tabindex='0']")).toHaveLength(1);
  act(() => title.focus());
  await userEvent.keyboard("{ArrowDown}");
  expect(text).toHaveFocus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  expect(await screen.findByRole("menuitem", { name: "Открыть в новой вкладке" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Скопировать ссылку" })).toBeVisible();
});

test("a repeated title gives way to the next excerpt and keeps the marks of the found place", async () => {
  const place = { text: "Ветер", marks: [[0, 5]] };
  answer([
    hit(1, { label: "Ветер", place, snippet: "Ветер. Ветер. На берегу" }),
    hit(2, { label: "Море", place: { text: "Море. Ветер стих", marks: [[6, 11]] } }),
    hit(3, { label: "Штиль", place: { text: "Штиль…", marks: [] } }),
  ]);
  await open("ветер");
  expect(await screen.findByRole("link", { name: /^Ветер/ })).toHaveTextContent("На берегу");
  const sea = screen.getByRole("link", { name: /^Море/ });
  expect(within(sea).getByText("Ветер").tagName).toBe("B");
  expect(screen.getByRole("link", { name: /^Штиль/ }).textContent?.match(/Штиль/g)).toHaveLength(1);
});

test("a question on a record also stands once on its search hit", async () => {
  const record = db.records.find((row) => row.ref === search.items[0]?.ref);
  if (!record) throw new Error("Missing sample");
  record.asks = true;
  await open("погрешность");
  const link = await screen.findByRole("link", { name: /^Погрешность влажности/ });
  expect(within(link).getByText("Есть вопрос")).toBeVisible();
  expect(link.querySelectorAll(".rowgrid__need")).toHaveLength(1);
});

test("putting a hit away removes it from this person's recent things and the results", async () => {
  db.session.local = true;
  const owner = JSON.stringify([session.base, session.agent]);
  const seen = { of: "record", id: search.items[0]?.ref ?? "", name: "Погрешность" } as const;
  recent.add(owner, seen);
  recent.add("other", seen);
  await open("погрешность");
  const link = await screen.findByRole("link", { name: /^Погрешность влажности/ });
  act(() => link.focus());
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await userEvent.click(await screen.findByRole("menuitem", { name: "Убрать запись" }));
  await waitFor(() => expect(link).not.toBeInTheDocument());
  expect(recent.of(owner)).toEqual([]);
  expect(recent.of("other")).toEqual([seen]);
});

test("old status filters are ignored and only put-away records have a state", async () => {
  const asked: string[][] = [];
  const states = [
    "draft",
    "needs_review",
    "verified",
    "auto_verified",
    "deprecated",
    "superseded",
    "rejected",
    "superseded",
  ];
  server.use(
    http.get("/api/v1/search", ({ request }) => {
      asked.push(new URL(request.url).searchParams.getAll("status"));
      const items = states.map((status, n) => hit(n, { status, merged: n === 7 }));
      return HttpResponse.json({ ...search, candidate_count: items.length, items });
    }),
  );
  const { unmount } = await open("запись");
  const rows = await screen.findAllByRole("link");
  for (const row of rows.slice(0, 4)) expect(row).not.toHaveTextContent(/Черновик|Ждёт|Проверено/);
  for (const row of rows.slice(4, 7)) expect(row).toHaveTextContent("Убрана");
  expect(rows[7]).toHaveTextContent("Объединена");
  expect(asked).toEqual([["draft", "needs_review", "auto_verified", "verified"]]);
  unmount();
  await open("запись", "&status=deprecated");
  await screen.findAllByRole("link");
  expect(screen.queryByRole("button", { name: "Убрать фильтр «Устарело»" })).toBeNull();
  expect(asked[1]).toEqual(["draft", "needs_review", "auto_verified", "verified"]);
});

test("the number stands there only when all were found; «Показать ещё» asks for twenty more", async () => {
  const page = Array.from({ length: 20 }, (_, n) => hit(n));
  answer(page, 50);
  const { unmount } = await open("запись");
  await screen.findAllByRole("link");
  expect(screen.queryByText(/\d записей/)).toBeNull();
  unmount();
  answer(page, 49);
  const { router } = await open("запись");
  expect(await screen.findByText("49 записей")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ q: "запись", limit: 40 }));
});

test("an address with an author sets the choice of the whole program and keeps it no more", async () => {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/search", ({ request }) => {
      asked.push(new URL(request.url).searchParams.getAll("author").join());
      return HttpResponse.json(search);
    }),
  );
  const { router } = await open("запись", "&author=mine");
  const chip = await screen.findByRole("button", { name: "Убрать фильтр «Я»" });
  const chosen = authors();
  await waitFor(() => expect(chosen.current[0]).toEqual(["mine"]));
  await waitFor(() => expect(router.state.location.href).not.toContain("author"));
  expect(new Set(asked)).toEqual(new Set(["mine"]));
  await userEvent.click(chip);
  expect(chosen.current[0]).toEqual([]);
  await waitFor(() => expect(asked.at(-1)).toBe(""));
});

test("«Фильтры» stays open, ← goes back and the last row clears all filters", async () => {
  await open("погрешность", "&status=verified");
  await screen.findAllByRole("link");
  const button = screen.getByRole("button", { name: "Фильтры" });
  await userEvent.click(button);
  const kinds = await screen.findByRole("listbox", { name: "Фильтры" });
  expect(
    within(kinds)
      .getAllByRole("option")
      .map((x) => x.textContent),
  ).toEqual(["Кристалл", "Автор", "Вид", "Тег", "Когда"]);
  await userEvent.click(within(kinds).getByRole("option", { name: "Автор" }));
  const people = await screen.findByRole("listbox", { name: "Автор" });
  await userEvent.click(within(people).getByRole("option", { name: "Агенты" }));
  await userEvent.click(await within(people).findByRole("option", { name: "Другие" }));
  expect(await within(people).findByRole("option", { name: "Агенты, выбрано" })).toBeInTheDocument();
  expect(authors().current[0]).toEqual(["agents", "others"]);
  await userEvent.keyboard("{ArrowLeft}");
  await screen.findByRole("listbox", { name: "Фильтры" });
  await userEvent.click(screen.getByRole("option", { name: "Сбросить фильтры" }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(authors().current[0]).toEqual([]);
  // the state came with the address, the menu has no row for it
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Убрать фильтр/ })).toBeNull());
});

test("no hits offers to clear filters first, then to make a record with the words", async () => {
  const { router } = await open("нет такого");
  await screen.findByText("Ничего не нашлось");
  const chosen = authors();
  act(() => chosen.current[1](["keeper"]));
  await userEvent.click(await screen.findByRole("button", { name: "Сбросить фильтры" }));
  expect(chosen.current[0]).toEqual([]);
  await userEvent.click(await screen.findByRole("button", { name: "Новая запись" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
  const key = ownDraftKey(String((router.state.location.search as { draft?: string }).draft));
  expect(loadDraft(key)?.label).toBe("нет такого");
  dropDraft(key);
});

test("without words, open search over all records with the same filters", async () => {
  const asked = renderHook(() => useFindWindow()).result;
  const { router } = await renderWithApp(<Page />, "/search?period=week");
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(router.state.location.search).toMatchObject({ period: "week" });
  expect(asked.current).toMatchObject({ tab: false, text: "" });
});

test("a failure says what broke and asks again", async () => {
  await open("ошибка");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не получилось найти");
  expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});
