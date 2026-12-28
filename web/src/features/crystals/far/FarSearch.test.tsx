import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { FarSearch } from "./FarSearch";

const crystal = { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" };

test("the words leave by a press alone; nothing found is one line, and what else can be done stays", async () => {
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/v1/search/far", () => HttpResponse.json({ crystals: [{ ...crystal, topics: [] }] })),
    http.post("*/api/v1/search/far", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ q: "ножи", groups: [{ crystal, state: "fresh", items: [] }] });
    }),
  );
  await renderWithApp(
    <FarSearch q="ножи">
      <button type="button">Новая запись</button>
    </FarSearch>,
  );
  const button = await screen.findByRole("button", { name: "Искать в чужих кристаллах" });
  expect(asked).toEqual([]);
  await userEvent.click(button);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("В чужих кристаллах ничего нет"));
  expect(asked).toEqual([{ q: "ножи", crystals: [crystal.id] }]);
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("button", { name: "Искать в чужих кристаллах" })).toBeNull();
  expect(screen.getByRole("button", { name: "Новая запись" })).toBeInTheDocument();
});
