import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Retractions } from "./Retractions";

test("retry compares locally and does not send the DOIs", async () => {
  const user = userEvent.setup();
  const bodies: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/retractions/check", async ({ request }) => {
      const body = (await request.json()) as { via?: string };
      bodies.push(body);
      if (bodies.length === 1)
        return HttpResponse.json(
          { type: "about:blank", title: "busy", status: 503, code: "lookup_busy", dois: 40 },
          { status: 503, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({
        checked: 40,
        retracted: [],
        written: 0,
        proposals: 0,
        source: "https://api.crossref.org",
        fetched: "2026-12-28T09:00:00+00:00",
      });
    }),
  );
  await renderWithApp(<Retractions onClose={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Проверить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Сервис занят");
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Отозванных нет")).toBeInTheDocument();
  expect(screen.getByText("Сравнили 40 документов с номером DOI")).toBeInTheDocument();
  expect(bodies).toEqual([{}, {}]);
});
