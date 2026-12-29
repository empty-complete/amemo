import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DuplicatePairs } from "./DuplicatePairs";

const A = "atm:019a0000-0000-7000-8000-000000000001";
const B = "atm:019a0000-0000-7000-8000-000000000002";
const ITEM = "5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4eff";
const side = (ref: string) => ({ ref, revision: 1, label: "Пальчиковский В.В.", kind: "person" });

test("пара из ответа Каталиста: обе записи и два дела — «Оставить обе» и «Объединить»", async () => {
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
        { a: side(A), b: side(B), rule: "same_name", item: ITEM, clear: true, state: "open", claim: null },
      ]}
    />,
  );
  expect(await screen.findByRole("list", { name: "Пары дубликатов" })).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "Пальчиковский В.В." })).toHaveLength(2);
  const card = screen.getByRole("region", { name: "Пальчиковский В.В. · Пальчиковский В.В." });
  expect(card.querySelector(".chatdup__date")).toBeNull();
  expect(within(card).queryByText(/Одно название/)).toBeNull();
  const actions = within(card).getAllByRole("button");
  expect(actions.map((b) => b.textContent)).toEqual(["Оставить обе", "Объединить"]);
  for (const button of actions) expect(button).toHaveClass("button--outline");
  // «Новое» с той же парой ссылкой не открывается: оба дела здесь
  expect(screen.getAllByRole("link")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Оставить обе" }));
  expect(await screen.findByRole("status")).toHaveTextContent(/^Остались обе$/);
  expect(sent).toEqual([{ a: A, b: B, review_item: ITEM }]);
});

test("«Объединить» открывает окно объединения и у пары, ещё не предложенной в очереди", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        { a: side(A), b: side(B), rule: "initials", item: null, clear: false, state: "open", claim: null },
      ]}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Объединить" }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
});

test("a decided pair shows its outcome, with no actions, and a model's guess is left out", async () => {
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        { a: side(A), b: side(B), rule: "same_name", item: null, clear: false, state: "merged", claim: null },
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
  expect(screen.getByText("Остались обе", { selector: "[role=status] span" })).toBeInTheDocument();
  expect(screen.queryByText(/Отец и сын/)).toBeNull();
  expect(screen.getAllByRole("button", { name: "Объединить" })).toHaveLength(1);
});

test("a card names its pair and tells the two records apart by the date and the first line", async () => {
  const other = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
  await renderWithApp(
    <DuplicatePairs
      pairs={[
        {
          a: side(A),
          b: side(other),
          rule: "same_name",
          item: ITEM,
          clear: false,
          state: "open",
          claim: null,
        },
      ]}
    />,
  );
  const card = await screen.findByRole("region", { name: "Пальчиковский В.В. · Пальчиковский В.В." });
  expect(await within(card).findByText(/^Когда на решётке В-2 иней/)).toBeInTheDocument();
  const dates = [...card.querySelectorAll(".chatdup__date")].map((d) => d.textContent);
  expect(dates).toEqual([expect.stringMatching(/\d/), expect.stringMatching(/\d/)]);
});

type ServerState = "open" | "different";

/** Панель чата, которая остаётся открытой: кнопка «server» — перечитанная история с новым исходом пары. */
function Panel() {
  const [state, setState] = useState<ServerState>("open");
  return (
    <>
      <button type="button" onClick={() => setState(state === "open" ? "different" : "open")}>
        server
      </button>
      <DuplicatePairs
        pairs={[{ a: side(A), b: side(B), rule: "same_name", item: null, clear: false, state, claim: null }]}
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
  await user.click(await screen.findByRole("button", { name: "Оставить обе" }));
  expect(await screen.findByRole("status")).toHaveTextContent(/^Остались обе$/);
  await user.click(screen.getByRole("button", { name: "server" })); // история перечитана: разные
  expect(screen.getByText("Остались обе", { selector: "[role=status] span" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "server" })); // отметку сняли на странице записи
  expect(await screen.findByRole("button", { name: "Оставить обе" })).toBeInTheDocument();
  expect(screen.queryByRole("status")).toBeNull();
});
