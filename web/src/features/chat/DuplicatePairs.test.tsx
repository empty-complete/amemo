import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DuplicatePairs } from "./DuplicatePairs";

const A = "atm:019a0000-0000-7000-8000-000000000001";
const B = "atm:019a0000-0000-7000-8000-000000000002";
const ITEM = "5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4eff";
const side = (ref: string) => ({
  ref,
  revision: 1,
  label: "Пальчиковский В.В.",
  kind: "person",
});

test("пара из ответа Каталиста: обе записи, признак, «Объединить», «Это разные» и ссылка на пункт очереди", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/duplicates/distinct", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ a: A, b: B, reason: "" }, { status: 201 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        {
          a: side(A),
          b: side(B),
          rule: "same_name",
          item: ITEM,
          clear: true,
          state: "open",
          claim: null,
        },
      ]}
    />,
  );
  expect(
    await screen.findByRole("list", { name: "Пары дубликатов" }),
  ).toBeInTheDocument();
  expect(
    screen.getAllByRole("link", { name: "Пальчиковский В.В." }),
  ).toHaveLength(2);
  expect(screen.getByText(/Одно название/)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Объединить" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Сравнить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Это разные" }));
  expect(
    await screen.findByText("Запомнено: это разные записи."),
  ).toBeInTheDocument();
  expect(sent).toEqual([{ a: A, b: B, review_item: ITEM }]);
});

test("пара, ещё не предложенная в очереди, — без ссылки на пункт; «Объединить» открывает окно объединения", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        {
          a: side(A),
          b: side(B),
          rule: "initials",
          item: null,
          clear: false,
          state: "open",
          claim: null,
        },
      ]}
    />,
  );
  expect(await screen.findByText(/Одна фамилия/)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Сравнить" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Объединить" }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
});

test("a decided pair shows its outcome from the server, with no actions, and a model's reason is shown", async () => {
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        {
          a: side(A),
          b: side(B),
          rule: "same_name",
          item: null,
          clear: false,
          state: "merged",
          claim: null,
        },
        {
          a: side(B),
          b: side(A),
          rule: "same_name",
          item: null,
          clear: false,
          state: "different",
          claim: null,
        },
        {
          a: side(A),
          b: side(B),
          rule: "initials",
          item: null,
          clear: false,
          state: "open",
          claim: { agent: "model:claude", reason: "Отец и сын." },
        },
      ]}
    />,
  );
  expect(await screen.findByText("Записи объединены.")).toBeInTheDocument();
  expect(screen.getByText("Запомнено: это разные записи.")).toBeInTheDocument();
  expect(
    screen.getByText("Модель считает, что это разные: Отец и сын."),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Объединить" })).toHaveLength(1);
});

test("a card names its pair for its actions and tells the two records apart by their creation time", async () => {
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        {
          a: side(A),
          b: side(B),
          rule: "same_name",
          item: ITEM,
          clear: false,
          state: "open",
          claim: null,
        },
      ]}
    />,
  );
  const group = await screen.findByRole("group", {
    name: "Пальчиковский В.В. · Пальчиковский В.В.",
  });
  expect(group).toHaveClass("chatdup__acts");
  for (const link of screen.getAllByRole("link", {
    name: "Пальчиковский В.В.",
  }))
    expect(link).not.toHaveClass("navlink");
  expect(screen.getAllByText(/· \d/).length).toBe(2);
});

type ServerState = "open" | "different";

/** Панель чата, которая остаётся открытой: кнопка «server» — перечитанная история с новым исходом пары. */
function Panel() {
  const [state, setState] = useState<ServerState>("open");
  return (
    <>
      <button
        type="button"
        onClick={() => setState(state === "open" ? "different" : "open")}
      >
        server
      </button>
      <DuplicatePairs
        pairs={[
          {
            a: side(A),
            b: side(B),
            rule: "same_name",
            item: null,
            clear: false,
            state,
            claim: null,
          },
        ]}
      />
    </>
  );
}

test("a card follows the server again after a merge is undone while the chat stays open", async () => {
  server.use(
    http.post("*/api/v1/duplicates/distinct", () =>
      HttpResponse.json({ a: A, b: B, reason: "" }, { status: 201 }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<Panel />);
  await user.click(await screen.findByRole("button", { name: "Это разные" }));
  expect(
    await screen.findByText("Запомнено: это разные записи."),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "server" })); // история перечитана: разные
  expect(screen.getByText("Запомнено: это разные записи.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "server" })); // отметку сняли на странице записи
  expect(
    await screen.findByRole("button", { name: "Это разные" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Запомнено: это разные записи.")).toBeNull();
});
