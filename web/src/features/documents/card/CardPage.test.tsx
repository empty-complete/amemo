import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import views from "../../../mocks/fixtures/records-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { RecordPage } from "../../record/RecordPage";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const B = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000b1";

test("a card joined into another leads to the card that stays, with no error", async () => {
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: B,
        status: "superseded",
        sources: [],
        payload: { kind: "document", label: { ru: "Ветровые нагрузки" }, bib: { type: "article-journal" } },
        merge: {
          into: {
            id: null,
            ref: A3,
            label: "Ветровые нагрузки на здания",
            auto: true,
            at: "2026-12-20T10:00:00Z",
            agent: "person:ann",
            undoable: true,
            why: null,
          },
          merged: [],
        },
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({ code: "not_found", title: "no such document" }, { status: 404 }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={B} view="human" />, `/atom/${B}`);
  expect(await screen.findByRole("link", { name: "Ветровые нагрузки на здания" })).toBeInTheDocument();
  expect(screen.getByText(/Объединено в запись:/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
