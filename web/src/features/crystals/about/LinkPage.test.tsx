import { render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import ru from "./i18n/ru.json";
import { AboutLinkPage } from "./LinkPage";

test("a stranger opens the link: the code goes to /about/look and the page shows the crystal", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/about/look", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({
        crystal: { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" },
        about: "Ножи и рецепты",
        topics: ["ножи"],
        records: 410,
      });
    }),
  );
  window.history.replaceState(null, "", "/ui/about#secret-code-1");
  render(<AboutLinkPage />);
  expect(await screen.findByRole("heading", { name: "Кухня" })).toBeInTheDocument();
  expect(screen.getByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.getByText("Записей: 410")).toBeInTheDocument();
  expect(asked).toEqual([{ link: "secret-code-1" }]);
  expect(window.location.hash).toBe("");
});

test("a closed link says «Ссылка закрыта»", async () => {
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json(
        { type: "about:blank", title: "no such page", status: 404, code: "not_found" },
        { status: 404, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", "/ui/about#closed-code-1");
  render(<AboutLinkPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.about.link_closed);
});
