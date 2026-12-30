import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Retractions } from "./Retractions";

test("the retraction count is followed by a link for each work", async () => {
  const ids = ["0193b7c2-5e1a-7d40-9f2e-000000000001", "0193b7c2-5e1a-7d40-9f2e-000000000002"];
  server.use(
    http.post("*/api/v1/documents/retractions/check", () =>
      HttpResponse.json({
        checked: 50,
        retracted: ids,
        written: 2,
        proposals: 0,
        source: "https://api.crossref.org",
        fetched: "2026-12-28T09:00:00+00:00",
      }),
    ),
    http.get("*/api/v1/documents/:id", ({ params }) =>
      HttpResponse.json({
        id: params.id,
        card: params.id,
        revision: params.id,
        label: params.id,
        records: 1,
        files: [],
        type: "book",
        status: "checked",
        bib: {},
        bib_by: {},
        bib_en: null,
        proposals: 0,
      }),
    ),
  );
  await renderWithApp(<Retractions onClose={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Проверить" }));
  expect(await screen.findByText("Отозвано 2 из 50")).toBeVisible();
  for (const id of ids) expect(await screen.findByRole("link", { name: id })).toBeVisible();
});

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
