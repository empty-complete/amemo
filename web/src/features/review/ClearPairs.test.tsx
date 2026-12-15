import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ClearPairs } from "./ClearPairs";

const ITEM = "5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4eff";
const ITEM2 = "5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4efe";
const A = "atm:019a0000-0000-7000-8000-000000000001";
const B = "atm:019a0000-0000-7000-8000-000000000002";

const side = (ref: string, line: string) => ({
  ref,
  label: "Пальчиковский В.В.",
  kind: "person",
  first_line: line,
  folder: "Люди",
  created_at: "2026-11-15T10:00:00Z",
  sources: 0,
});
const pair = (item: string) => ({
  item,
  version: `v-${item}`,
  survivor: side(A, "Главный инженер проекта."),
  retired: side(B, "Подписал акт приёмки."),
});

function serve(start: ReturnType<typeof pair>[]) {
  const calls: string[] = [];
  let items = start;
  server.use(
    http.get("*/api/v1/duplicates/clear", () => HttpResponse.json({ items })),
    http.post("*/api/v1/duplicates/clear/merge", async ({ request }) => {
      calls.push(JSON.stringify(await request.json()));
      const merged = items.map((i) => ({ id: `m-${i.item}`, survivor: A, retired: B, item: i.item }));
      items = [];
      return HttpResponse.json({ merged: merged.slice(0, 1), skipped: [] });
    }),
    http.post("*/api/v1/merges/:id/undo", () => {
      calls.push("undo");
      return HttpResponse.json({ changeset_id: "x", survivor: A, retired: B, links: 0 });
    }),
  );
  return calls;
}

test("явные пары — одна группа: что их различает, одно действие с числом и отмена", async () => {
  const calls = serve([pair(ITEM)]);
  const user = userEvent.setup();
  await renderWithApp(<ClearPairs />);
  expect(await screen.findByText("1 явная пара дубликатов")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Показать" }));
  expect(screen.getByText("Подписал акт приёмки.")).toBeInTheDocument();
  expect(screen.getByText("Главный инженер проекта.")).toBeInTheDocument();
  expect((await screen.findAllByText(/· Человек/)).length).toBe(2);
  expect(screen.getByRole("link", { name: "Сравнить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Объединить 1 пару" }));
  expect(await screen.findByText("Объединена 1 пара.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(calls).toEqual([JSON.stringify({ items: [{ item: ITEM, version: `v-${ITEM}` }] }), "undo"]);
});

test("пару можно убрать из группы: объединяются только оставшиеся показанные", async () => {
  const calls = serve([pair(ITEM), pair(ITEM2)]);
  const user = userEvent.setup();
  await renderWithApp(<ClearPairs />);
  await user.click(await screen.findByRole("button", { name: "Показать" }));
  const [, second] = screen.getAllByRole("button", { name: "Убрать из группы" });
  await user.click(second as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Объединить 1 пару" }));
  await screen.findByText("Объединена 1 пара.");
  expect(calls).toEqual([JSON.stringify({ items: [{ item: ITEM, version: `v-${ITEM}` }] })]);
});
