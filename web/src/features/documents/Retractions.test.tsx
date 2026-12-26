// «Отозванные» (lit-28): without the list, «40 DOI уйдут в Crossref.» and the same «Проверить» send them there.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Retractions } from "./Retractions";

test("список не скачался: строка «40 DOI уйдут в Crossref.», нажатие шлёт via crossref", async () => {
  const user = userEvent.setup();
  const bodies: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/retractions/check", async ({ request }) => {
      const body = (await request.json()) as { via?: string };
      bodies.push(body);
      if (!body.via)
        return HttpResponse.json(
          { type: "about:blank", title: "busy", status: 503, code: "lookup_busy", dois: 40 },
          { status: 503, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({
        checked: 40,
        retracted: ["019a0000-0000-7000-8000-000000000001"],
        written: 1,
        proposals: 0,
        source: "https://api.crossref.org",
        fetched: "2026-12-28T09:00:00+00:00",
      });
    }),
  );
  await renderWithApp(<Retractions onClose={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Проверить" }));
  expect(await screen.findByText("40 DOI уйдут в Crossref.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Проверить" }));
  expect(await screen.findByText("Отозвано: 1")).toBeInTheDocument();
  expect(screen.getByText("Источник: api.crossref.org")).toBeInTheDocument();
  expect(bodies).toEqual([{}, { via: "crossref" }]);
});
