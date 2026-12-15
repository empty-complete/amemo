import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ClearPairs } from "./ClearPairs";

const ITEM = "5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4eff";
const A = "atm:019a0000-0000-7000-8000-000000000001";
const B = "atm:019a0000-0000-7000-8000-000000000002";

test("явные пары — одна группа: список, одно действие с числом и отмена", async () => {
  const calls: string[] = [];
  let items = [
    {
      item: ITEM,
      version: "v1",
      survivor: { ref: A, label: "Пальчиковский В.В." },
      retired: { ref: B, label: "Пальчиковский В.В." },
    },
  ];
  server.use(
    http.get("*/api/v1/duplicates/clear", () => HttpResponse.json({ items })),
    http.post("*/api/v1/duplicates/clear/merge", async ({ request }) => {
      calls.push(JSON.stringify(await request.json()));
      items = [];
      return HttpResponse.json({
        merged: [{ id: "019a0000-0000-7000-8000-0000000000aa", survivor: A, retired: B, item: ITEM }],
        skipped: [],
      });
    }),
    http.post("*/api/v1/merges/:id/undo", () => {
      calls.push("undo");
      return HttpResponse.json({ changeset_id: "x", survivor: A, retired: B, links: 0 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ClearPairs />);
  expect(await screen.findByText("1 явная пара дубликатов")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Показать" }));
  expect(screen.getByText("Пальчиковский В.В. → Пальчиковский В.В.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Объединить 1 пару" }));
  expect(await screen.findByText("Объединена 1 пара.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(calls).toEqual([JSON.stringify({ items: [{ item: ITEM, version: "v1" }] }), "undo"]);
});
